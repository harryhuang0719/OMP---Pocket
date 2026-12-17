import AppKit
import Foundation
import ServiceManagement

// A native macOS login item. Starting the app does not create an OMP conversation.
private let root = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("omp-pocket")
private let control: URL = {
    let config = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config")
    return config.appendingPathComponent("omp-pocket")
}()
private let pocketVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
private let title = "OMP Pocket " + pocketVersion
private let service = SMAppService.mainApp
private func loginState() -> String {
    switch service.status {
    case .enabled: return "enabled"
    case .notRegistered: return "disabled"
    case .requiresApproval: return "approval"
    case .notFound: return "unavailable"
    @unknown default: return "unknown"
    }
}
private func switchLogin(_ value: Bool) throws {
    if value {
        if service.status != .enabled && service.status != .requiresApproval { try service.register() }
    } else if service.status == .enabled || service.status == .requiresApproval {
        try service.unregister()
    }
}
private func invoke(_ command: String) -> Bool {
    let p = Process()
    p.executableURL = root.appendingPathComponent("omp-pocket")
    p.arguments = [command]
    p.currentDirectoryURL = root
    p.environment = ["PATH":"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin","HOME":NSHomeDirectory(),"LANG":"en_US.UTF-8"]
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run(); p.waitUntilExit(); return p.terminationStatus == 0 } catch { return false }
}
@MainActor
private final class MacCompanion: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let projects = ProjectMenu(base: root)
    private var item: NSStatusItem!
    private var indicator: NSMenuItem!
    private var toggle: NSMenuItem!
    private var launch: NSMenuItem!
    private var busy = false
    private var stage = "启动中"
    private var started = Date()
    private var attempts = 0
    private func record() {
        let info:[String:Any] = [
         "version":pocketVersion,"login":loginState(),"app":Bundle.main.bundleIdentifier ?? "","pid":ProcessInfo.processInfo.processIdentifier,
         "launchTime":started.timeIntervalSince1970,"state":stage,"attempts":attempts
        ]
        if let data=try? JSONSerialization.data(withJSONObject:info) {
            let path=control.appendingPathComponent("mac-app-state.json")
            try? data.write(to:path,options:.atomic)
            try? FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:path.path)
        }
    }
    @discardableResult
    private func entry(_ title:String,_ sel:Selector?,_ key:String="",_ menu:NSMenu)->NSMenuItem {
        let button=NSMenuItem(title:title,action:sel,keyEquivalent:key)
        button.target=self; menu.addItem(button)
        return button
    }
    func applicationDidFinishLaunching(_ notification:Notification) {
        if ProcessInfo.processInfo.arguments.contains("--enable-login") {try? switchLogin(true)}
        item=NSStatusBar.system.statusItem(withLength:NSStatusItem.squareLength)
        if let image=Bundle.main.image(forResource:"pocket"){image.size=NSSize(width:18,height:18);item.button?.image=image}
        else {item.button?.title="π"}
        item.button?.toolTip=title
        rebuildMenu()
        launchService()
    }
    private func rebuildMenu() {
        let menu=NSMenu()
        menu.delegate=self
        indicator=entry(title,nil,"",menu)
        menu.addItem(.separator())
        entry(localized("手机连接指南…", "Connect a Device…"),#selector(guide),"",menu)
        entry(localized("管理会话…", "Manage Sessions…"),#selector(console),"",menu)
        entry(localized("添加项目…", "Add Project…"),#selector(addProject),"",menu)
        entry(localized("项目目录…", "Projects…"),#selector(manageProjects),"",menu)
        entry(localized("核对手机编号…", "Verify Device Code…"),#selector(pair),"",menu)
        entry(localized("复制 Mac 分享命令", "Copy Mac Sharing Command"),#selector(copyShare),"",menu)
        menu.addItem(.separator())
        launch=entry(localized("启动 Pocket 服务", "Start Pocket Service"),#selector(launchService),"",menu)
        toggle=entry(localized("登录时自动启动", "Open at Login"),#selector(toggleLogin),"",menu)
        let chooser = entry(localized("语言", "Language"), nil, "", menu)
        let submenu = NSMenu()
        for language in PocketLanguage.allCases {
            let option = entry(language.title, #selector(setLanguage(_:)), "", submenu)
            option.representedObject = language.rawValue
            option.state = language == PocketLanguage.selection ? .on : .off
        }
        chooser.submenu = submenu
        entry(localized("系统登录项设置…", "Login Items Settings…"),#selector(systemSettings),"",menu)
        menu.addItem(.separator())
        entry(localized("退出菜单栏，保留服务", "Quit Menu Bar and Keep Service Running"),#selector(quit),"q",menu)
        item.menu=menu
    }
    @objc private func setLanguage(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String,
              let language = PocketLanguage(rawValue: raw) else { return }
        UserDefaults.standard.set(language.rawValue, forKey: PocketLanguage.key)
        rebuildMenu()
        item.button?.toolTip = title + " · " + visibleStage
    }
    private var visibleStage: String {
        switch stage {
        case "启动中": return localized(stage, "Starting")
        case "已停止": return localized(stage, "Stopped")
        case "连接中": return localized(stage, "Connecting")
        case "运行中": return localized(stage, "Running")
        case "连接未完成": return localized(stage, "Connection incomplete")
        default: return stage
        }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !busy {launchService()}
        return true
    }
    func menuWillOpen(_ menu:NSMenu) {
        let enabled=loginState()
        toggle.title=enabled=="approval" ? localized("登录时自动启动（待系统允许）", "Open at Login (Approval Needed)"):localized("登录时自动启动", "Open at Login")
        toggle.state=enabled=="enabled" ? .on : .off
        if !busy && !FileManager.default.fileExists(atPath:control.appendingPathComponent("control.sock").path){stage="已停止"}
        indicator.title=title+" · "+visibleStage
        launch.title=busy ? localized("正在连接…", "Connecting…") : localized("检查并启动服务", "Check and Start Service")
        launch.isEnabled = !busy
        record()
    }
    @objc func addProject() { projects.presentAdd() }
    @objc func manageProjects() { projects.present() }
    @objc func guide(){NSWorkspace.shared.open(root.appendingPathComponent(localized("进入手机终端.html", "Open Pocket.html")))}
    @objc func console(){NSWorkspace.shared.open(root.appendingPathComponent("OMP Pocket.command"))}
    @objc func pair(){NSWorkspace.shared.open(root.appendingPathComponent("Mac 配对.command"))}
    @objc func copyShare(){
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("/collab ws://127.0.0.1:17864",forType:.string)
    }
    @objc func systemSettings(){SMAppService.openSystemSettingsLoginItems()}
    @objc func toggleLogin(){
        do {
            if service.status == .requiresApproval {systemSettings();return}
            try switchLogin(service.status != .enabled);record()
            if service.status == .requiresApproval {systemSettings()}
        } catch {NSAlert(error:error).runModal()}
    }
    @objc func launchService(){
        if busy {return}
        busy=true;stage="连接中";attempts+=1;record()
        DispatchQueue.global(qos:.utility).async { [weak self] in
            let ok=invoke("login")
            DispatchQueue.main.async { [weak self] in
                guard let self else {return}
                self.busy=false
                self.stage=ok ? "运行中":"连接未完成"
                self.item.button?.toolTip=title+" · "+self.visibleStage
                self.record()
            }
        }
    }
    @objc func quit(){NSApp.terminate(nil)}
}
@main
struct Main {
    @MainActor static func main(){
        let args=ProcessInfo.processInfo.arguments
        if args.contains("--version") {print(title);return}
        if args.contains("--login-status") {print(loginState());return}
        if args.contains("--register") || args.contains("--unregister") {
            do {try switchLogin(args.contains("--register"));print(loginState())}
            catch {let err=error as NSError;print("result",err.domain,err.code,loginState());exit(1)}
            return
        }
        let app=NSApplication.shared
        app.setActivationPolicy(.accessory)
        let companion=MacCompanion()
        app.delegate=companion
        withExtendedLifetime(companion){app.run()}
    }
}

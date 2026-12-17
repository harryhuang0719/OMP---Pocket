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
        let menu=NSMenu()
        menu.delegate=self
        indicator=entry(title,nil,"",menu)
        menu.addItem(.separator())
        entry("手机连接指南…",#selector(guide),"",menu)
        entry("管理会话…",#selector(console),"",menu)
        entry("添加项目…",#selector(addProject),"",menu)
        entry("项目目录…",#selector(manageProjects),"",menu)
        entry("核对手机编号…",#selector(pair),"",menu)
        entry("复制 Mac 分享命令",#selector(copyShare),"",menu)
        menu.addItem(.separator())
        launch=entry("启动 Pocket 服务",#selector(launchService),"",menu)
        toggle=entry("登录时自动启动",#selector(toggleLogin),"",menu)
        entry("系统登录项设置…",#selector(systemSettings),"",menu)
        menu.addItem(.separator())
        entry("退出菜单栏，保留服务",#selector(quit),"q",menu)
        item.menu=menu
        launchService()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !busy {launchService()}
        return true
    }
    func menuWillOpen(_ menu:NSMenu) {
        let enabled=loginState()
        toggle.title=enabled=="approval" ? "登录时自动启动（待系统允许）":"登录时自动启动"
        toggle.state=enabled=="enabled" ? .on : .off
        if !busy && !FileManager.default.fileExists(atPath:control.appendingPathComponent("control.sock").path){stage="已停止"}
        indicator.title=title+" · "+stage
        launch.title=busy ? "正在连接…" : "检查并启动服务"
        launch.isEnabled = !busy
        record()
    }
    @objc func addProject() { projects.presentAdd() }
    @objc func manageProjects() { projects.present() }
    @objc func guide(){NSWorkspace.shared.open(root.appendingPathComponent("进入手机终端.html"))}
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
                self.item.button?.toolTip=title+" · "+self.stage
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

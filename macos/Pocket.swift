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
private func invoke(_ command: String) -> Int32 {
    let p = Process()
    p.executableURL = root.appendingPathComponent("omp-pocket")
    p.arguments = [command]
    p.currentDirectoryURL = root
    p.environment = ["PATH":"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin","HOME":NSHomeDirectory(),"LANG":"en_US.UTF-8"]
    p.standardInput = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    do { try p.run(); p.waitUntilExit(); return p.terminationReason == .exit ? p.terminationStatus : -1 }
    catch { return -1 }
}
@MainActor
private func stopConfirmation() -> NSAlert {
    let alert = NSAlert()
    alert.alertStyle = .warning
    alert.messageText = localized("停止 Pocket 服务？", "Stop Pocket Services?")
    alert.informativeText = localized(
        "手机将断开，直到你选择「检查并启动服务」。请先保存手机上的草稿。\n\n已保存的记录、文件和设备配对都会保留。原有的 OMP 终端不受影响，登录启动设置不变。",
        "Your phone will disconnect until you choose Check and Start Service. Save any drafts on your phone first.\n\nSaved history, files and device pairings stay on this Mac. Existing OMP terminals stay open. Open at Login won’t change."
    )
    alert.addButton(withTitle: localized("取消", "Cancel")).keyEquivalent = "\r"
    alert.addButton(withTitle: localized("停止服务", "Stop Services")).keyEquivalent = ""
    return alert
}
@MainActor
private final class MacCompanion: NSObject, NSApplicationDelegate, NSMenuDelegate, NSMenuItemValidation {
    private let projects = ProjectMenu(base: root)
    private let parts = WaitingParts(system: MacSystem(), centre: MacCentre(), ask: { WaitingClient(folder: control).ask($0) }, set: { WaitingClient(folder: control).set($0) })
    private var waiting: WaitingMenu { parts.waiting }
    private var item: NSStatusItem!
    private var indicator: NSMenuItem!
    private var toggle: NSMenuItem!
    private var launch: NSMenuItem!
    private var stop: NSMenuItem!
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
    // The answer to a notification that started the app is given to who listens by now.
    func applicationWillFinishLaunching(_ notification: Notification) { parts.prepare() }
    func applicationDidFinishLaunching(_ notification:Notification) {
        if ProcessInfo.processInfo.arguments.contains("--enable-login") {try? switchLogin(true)}
        item=NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        if let image=Bundle.main.image(forResource:"pocket"){image.size=NSSize(width:18,height:18);item.button?.image=image}
        item.button?.toolTip=title
        if let button = item.button { showNumber("", on: button) }
        rebuildMenu()
        parts.login.start = { [weak self] in
            if let self, !self.busy, self.stage != "已停止" { self.runService("login") }
        }
        parts.login.skipped = { [weak self] in
            guard let self, self.stage == "启动中" else { return }
            self.stage = "状态未确认"
            self.item.button?.toolTip = title + " · " + self.visibleStage
            self.record()
        }
        parts.login.began(.launch(byNotification: notification.userInfo?[NSApplication.launchUserNotificationUserInfoKey] != nil))
        parts.open = { [weak self] in
            guard let self else { return }
            openMenu({ self.waiting.openings }, click: { self.item.button?.performClick(nil) },
                     popUp: { self.item.menu?.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil) })
        }
        parts.refused = { [weak self] in self?.showMinutesKept() }
        waiting.changed = { [weak self] in
            if let self, let button = self.item.button { showNumber(self.waiting.number, on: button) }
        }
        waiting.stopped = { [weak self] in ["正在停止", "已停止"].contains(self?.stage) }
        parts.start()
    }
    // Nobody is left who would take them away.
    func applicationWillTerminate(_ notification: Notification) { parts.reminders.clear() }
    private func rebuildMenu() {
        let menu=NSMenu()
        indicator=entry(title,nil,"",menu)
        menu.addItem(.separator())
        entry(localized("手机连接指南…", "Connect a Device…"),#selector(guide),"",menu)
        entry(localized("管理会话…", "Manage Sessions…"),#selector(console),"",menu)
        entry(localized("添加项目…", "Add Project…"),#selector(addProject),"",menu)
        entry(localized("项目目录…", "Projects…"),#selector(manageProjects),"",menu)
        entry(localized("核对手机编号…", "Verify Device Code…"),#selector(pair),"",menu)
        entry(localized("复制 Mac 分享命令", "Copy Mac Sharing Command"),#selector(copyShare),"",menu)
        menu.addItem(.separator())
        launch=entry(localized("检查并启动服务", "Check and Start Service"),#selector(launchService),"",menu)
        stop=entry(localized("停止 Pocket 服务…", "Stop Pocket Services…"),#selector(stopService),"",menu)
        toggle=entry(localized("登录时自动启动", "Open at Login"),#selector(toggleLogin),"",menu)
        parts.entries.add(to: menu)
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
        // Now that every entry is there: the delegate changes some of them.
        menu.delegate=self
        item.menu=menu
    }
    @objc private func setLanguage(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String,
              let language = PocketLanguage(rawValue: raw) else { return }
        UserDefaults.standard.set(language.rawValue, forKey: PocketLanguage.key)
        rebuildMenu()
        item.button?.toolTip = title + " · " + visibleStage
        // Its words for a screen reader are in the language of the menu.
        if let button = item.button { showNumber(waiting.number, on: button) }
    }
    private var visibleStage: String {
        switch stage {
        case "启动中": return localized(stage, "Starting")
        case "已停止": return localized(stage, "Stopped")
        case "正在停止": return localized(stage, "Stopping")
        case "服务忙碌": return localized(stage, "Service busy")
        case "状态未确认": return localized(stage, "Status unknown")
        case "连接中": return localized(stage, "Connecting")
        case "运行中": return localized(stage, "Running")
        case "连接未完成": return localized(stage, "Connection incomplete")
        default: return stage
        }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        parts.login.began(.reopen)
        return true
    }
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem === stop { return !busy && stage != "已停止" }
        if menuItem === launch { return !busy }
        return true
    }
    // The section comes last, with parts.fill(): a check mark moves the titles of the other entries, and its
    // rows start where those do.
    func menuNeedsUpdate(_ menu: NSMenu) {
        let enabled=loginState()
        toggle.title=enabled=="approval" ? localized("登录时自动启动（待系统允许）", "Open at Login (Approval Needed)"):localized("登录时自动启动", "Open at Login")
        toggle.state=enabled=="enabled" ? .on : .off
        if !busy {
            let socket = FileManager.default.fileExists(atPath: control.appendingPathComponent("control.sock").path)
            if (stage == "已停止" && socket) || (stage == "运行中" && !socket) { stage = "状态未确认" }
        }
        indicator.title=title+" · "+visibleStage
        parts.fill(menu)
    }
    func menuDidClose(_ menu: NSMenu) { waiting.closed() }
    func menuWillOpen(_ menu:NSMenu) {
        waiting.opened()
        item.button?.toolTip=indicator.title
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
    @objc func launchService() { runService("start") }
    @objc func stopService() {
        guard !busy else { return }
        NSApp.activate(ignoringOtherApps: true)
        guard stopConfirmation().runModal() == .alertSecondButtonReturn else { return }
        runService("menu-stop")
    }
    private func runService(_ command: String) {
        guard !busy else { return }
        busy = true
        let stopping = command == "menu-stop"
        if !stopping { attempts += 1 }
        stage = stopping ? "正在停止" : "连接中"
        item.button?.toolTip = title + " · " + visibleStage
        record()
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let result = invoke(command)
            // The result of a stop is a dialog. Opened from the main queue it would keep back what the system
            // asks the app about notifications.
            later { [weak self] in
                guard let self else { return }
                self.busy = false
                if stopping {
                    self.stage = result == 0 ? "已停止" : (result == 3 ? "服务忙碌" : "状态未确认")
                } else {
                    self.stage = result == 0 ? "运行中" : "连接未完成"
                }
                self.item.button?.toolTip = title + " · " + self.visibleStage
                self.record()
                if stopping && result == 0 { self.parts.reminders.clear() }
                if stopping { self.showStopResult(result) }
            }
        }
    }
    private func showStopResult(_ result: Int32) {
        let alert = NSAlert()
        switch result {
        case 0:
            alert.messageText = localized("Pocket 服务已停止", "Pocket Services Stopped")
            alert.informativeText = localized("要恢复手机连接，请在菜单栏选择「检查并启动服务」。", "Choose Check and Start Service in the menu bar to reconnect your phone.")
        case 3:
            alert.messageText = localized("仍有工作，未停止服务", "Pocket Is Busy and Wasn’t Stopped")
            alert.informativeText = localized("请先处理审批、配对申请、待发消息和手机上的草稿，等任务、文件传输和语音转写结束后再试。", "Resolve approvals, pairing requests, queued messages and drafts on the phone. Wait for tasks, transfers and transcription to finish, then try again.")
        default:
            alert.messageText = localized("无法确认服务已停止", "Couldn’t Confirm That Pocket Stopped")
            alert.informativeText = localized("未强制结束进程。请核对 Mac 上的 Pocket 版本和服务状态。要恢复连接，请选择「检查并启动服务」。", "No service was forced to quit. Check the Pocket version and service status on this Mac. To reconnect, choose Check and Start Service.")
        }
        alert.addButton(withTitle: localized("好", "OK"))
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }
    private func showMinutesKept() {
        let alert = NSAlert()
        alert.messageText = localized("提醒时间没有改", "Reminders Weren’t Changed")
        alert.informativeText = localized("Pocket 服务没有接受，提醒和以前一样。请稍后再试。", "The Pocket service didn’t accept it, so reminders stay as they were. Try again later.")
        alert.addButton(withTitle: localized("好", "OK"))
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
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

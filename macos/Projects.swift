import AppKit
import Foundation

// Keep registration on this Mac. The CLI talks to the existing owner-only
// control socket. Folder names, including spaces, never go through a shell.
struct ProjectList: Decodable {
    struct Item: Decodable {
        let id: String
        let name: String
        let root: String
        let available: Bool
    }
    let enabled: Bool
    let projects: [Item]
}

enum ProjectAction: Sendable {
    case list
    case add(path: String, name: String)
    case remove(id: String)

    var arguments: [String] {
        switch self {
        case .list: return ["project", "list", "--json"]
        case .add(let path, let name):
            return ["project", "add", "--new-only", "--json", "--name=" + name, "--", path]
        case .remove(let id): return ["project", "remove", "--json", "--", id]
        }
    }
}

struct ProjectFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct ProjectClient: Sendable {
    let base: URL
    let home: String

    init(base: URL, home: String = NSHomeDirectory()) {
        self.base = base
        self.home = home
    }

    func request(_ action: ProjectAction, language: PocketLanguage = .active) throws -> ProjectList {
        let job = Process()
        job.executableURL = base.appendingPathComponent("omp-pocket")
        job.currentDirectoryURL = base
        job.arguments = action.arguments
        job.environment = ["PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                           "HOME": home, "LANG": "en_US.UTF-8", "OMP_POCKET_LANG": language.rawValue]
        let pipe = Pipe()
        job.standardOutput = pipe
        job.standardError = FileHandle.nullDevice
        job.standardInput = FileHandle.nullDevice
        try job.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        job.waitUntilExit()
        guard job.terminationStatus == 0 else {
            let reason = String(decoding: data.prefix(512), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            throw ProjectFailure(message: reason.isEmpty ? localized("请先启动 Pocket 服务，再重试。", "Start the Pocket service and try again.") : reason)
        }
        guard let list = try? JSONDecoder().decode(ProjectList.self, from: data) else {
            throw ProjectFailure(message: localized("未能读取项目清单。请检查 Mac 上的 Pocket 源码与服务版本。", "Can’t read projects. Check the app and service versions on your Mac."))
        }
        return list
    }
}

@MainActor
final class ProjectMenu {
    private let client: ProjectClient
    private var open = false

    init(base: URL) { client = ProjectClient(base: base) }

    func present() {
        guard !open else { return }
        open = true
        run(.list)
    }

    func presentAdd() {
        guard !open else { return }
        open = true
        NSApp.activate(ignoringOtherApps: true)
        add()
    }

    private func run(_ action: ProjectAction) {
        let client = self.client
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = Result { try client.request(action) }
            // What comes is a dialog. Opened from the main queue it would keep back what the system asks the app
            // about notifications.
            later { [weak self] in
                guard let self else { return }
                NSApp.activate(ignoringOtherApps: true)
                switch result {
                case .success(let list):
                    self.manage(list)
                case .failure(let error):
                    let alert = NSAlert()
                    alert.messageText = localized("未能更新项目目录", "Unable to Update Projects")
                    alert.informativeText = error.localizedDescription
                    alert.runModal()
                    self.open = false
                }
            }
        }
    }

    private func manage(_ list: ProjectList) {
        let alert = NSAlert()
        alert.messageText = localized("项目目录", "Projects")
        alert.informativeText = list.enabled
            ? localized("已配对的设备可以从这些目录新建原生 OMP 会话。手机输入 /project 查看。", "Your paired devices can start native OMP sessions here. Use /project on your phone to see these folders.")
            : localized("原生新建尚未开启。可先登记项目，手机上暂时看不到这些入口。", "Native sessions are off. You can register projects now and enable them later.")
        alert.addButton(withTitle: localized("完成", "Done"))
        alert.addButton(withTitle: localized("添加文件夹…", "Add Folder…"))
        let menu = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 352, height: 28), pullsDown: false)
        if list.projects.isEmpty {
            alert.informativeText += localized("\n\n还没有登记目录。", "\n\nNo folders registered yet.")
        } else {
            for project in list.projects {
                let state = project.available ? "" : localized("（目录已变化）", " (folder changed)")
                menu.addItem(withTitle: project.name + state + "   " + (project.root as NSString).abbreviatingWithTildeInPath)
                menu.lastItem?.toolTip = project.root
            }
            alert.accessoryView = menu
            alert.addButton(withTitle: localized("移除入口…", "Remove Entry…"))
        }
        switch alert.runModal() {
        case .alertSecondButtonReturn: add()
        case .alertThirdButtonReturn where list.projects.indices.contains(menu.indexOfSelectedItem):
            remove(list.projects[menu.indexOfSelectedItem])
        default: open = false
        }
    }

    private func add() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.resolvesAliases = false
        panel.allowsMultipleSelection = false
        panel.prompt = localized("选择项目", "Choose Project")
        panel.message = localized("选择已有项目，或点「新建文件夹」。仅登记你信任的项目。", "Select a trusted project or click New Folder.")
        guard panel.runModal() == .OK, let url = panel.url else { open = false; return }
        let name = NSTextField(frame: NSRect(x: 0, y: 0, width: 352, height: 26))
        // The display name does not rename the Mac folder. Convert
        // punctuation OMP cannot use in a session title into spaces.
        let suggested = url.lastPathComponent.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: #"[^\p{L}\p{N} _·().-]+"#, with: " ", options: .regularExpression)
        name.stringValue = String(suggested.prefix(34)).trimmingCharacters(in: .whitespacesAndNewlines)
        name.placeholderString = localized("手机上的项目名称", "Project name on your phone")
        name.setAccessibilityLabel(localized("项目名称", "Project name"))
        let alert = NSAlert()
        alert.messageText = localized("允许从这个目录新建会话？", "Allow new sessions in this folder?")
        alert.informativeText = url.path + localized("\n\n原生 OMP 沿用项目配置和本机工具权限。若已开启 YOLO，工具可能直接读写文件。下方可改手机显示名。", "\n\nNative OMP uses this project’s settings and local tool permissions. YOLO can read and write files automatically. Change the display name below.")
        alert.accessoryView = name
        alert.addButton(withTitle: localized("登记", "Register"))
        alert.addButton(withTitle: localized("取消", "Cancel"))
        alert.window.initialFirstResponder = name
        guard alert.runModal() == .alertFirstButtonReturn else { open = false; return }
        run(.add(path: url.path, name: name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)))
    }

    private func remove(_ project: ProjectList.Item) {
        let alert = NSAlert()
        alert.messageText = localized("移除「", "Remove “") + project.name + localized("」的新建入口？", "” from Projects?")
        alert.informativeText = project.root + localized("\n\n原文件和已建会话会保留。Mac 历史会话列表不受影响。", "\n\nFiles, sessions and Mac history will stay intact.")
        alert.addButton(withTitle: localized("取消", "Cancel"))
        alert.addButton(withTitle: localized("移除入口", "Remove Entry"))
        guard alert.runModal() == .alertSecondButtonReturn else { open = false; return }
        run(.remove(id: project.id))
    }
}

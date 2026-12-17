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

    func request(_ action: ProjectAction) throws -> ProjectList {
        let job = Process()
        job.executableURL = base.appendingPathComponent("omp-pocket")
        job.currentDirectoryURL = base
        job.arguments = action.arguments
        job.environment = ["PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
                           "HOME": home, "LANG": "en_US.UTF-8"]
        let pipe = Pipe()
        job.standardOutput = pipe
        job.standardError = FileHandle.nullDevice
        job.standardInput = FileHandle.nullDevice
        try job.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        job.waitUntilExit()
        guard job.terminationStatus == 0 else {
            let reason = String(decoding: data.prefix(512), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            throw ProjectFailure(message: reason.isEmpty ? "请先启动 Pocket 服务，再重试。" : reason)
        }
        guard let list = try? JSONDecoder().decode(ProjectList.self, from: data) else {
            throw ProjectFailure(message: "未能读取项目清单。请检查 Mac 上的 Pocket 源码与服务版本。")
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
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                NSApp.activate(ignoringOtherApps: true)
                switch result {
                case .success(let list):
                    self.manage(list)
                case .failure(let error):
                    let alert = NSAlert()
                    alert.messageText = "未能更新项目目录"
                    alert.informativeText = error.localizedDescription
                    alert.runModal()
                    self.open = false
                }
            }
        }
    }

    private func manage(_ list: ProjectList) {
        let alert = NSAlert()
        alert.messageText = "项目目录"
        alert.informativeText = list.enabled
            ? "持有控制权的设备可以从这些目录新建原生 OMP 会话。手机输入 /project 查看。"
            : "原生新建尚未开启。可先登记项目，手机上暂时看不到这些入口。"
        alert.addButton(withTitle: "完成")
        alert.addButton(withTitle: "添加文件夹…")
        let menu = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 352, height: 28), pullsDown: false)
        if list.projects.isEmpty {
            alert.informativeText += "\n\n还没有登记目录。"
        } else {
            for project in list.projects {
                let state = project.available ? "" : "（目录已变化）"
                menu.addItem(withTitle: project.name + state + "   " + (project.root as NSString).abbreviatingWithTildeInPath)
                menu.lastItem?.toolTip = project.root
            }
            alert.accessoryView = menu
            alert.addButton(withTitle: "移除入口…")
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
        panel.prompt = "选择项目"
        panel.message = "选择已有项目，或点「新建文件夹」。仅登记你信任的项目。"
        guard panel.runModal() == .OK, let url = panel.url else { open = false; return }
        let name = NSTextField(frame: NSRect(x: 0, y: 0, width: 352, height: 26))
        // The display name does not rename the Mac folder. Convert
        // punctuation OMP cannot use in a session title into spaces.
        let suggested = url.lastPathComponent.precomposedStringWithCanonicalMapping
            .replacingOccurrences(of: #"[^\p{L}\p{N} _·().-]+"#, with: " ", options: .regularExpression)
        name.stringValue = String(suggested.prefix(34)).trimmingCharacters(in: .whitespacesAndNewlines)
        name.placeholderString = "手机上的项目名称"
        name.setAccessibilityLabel("项目名称")
        let alert = NSAlert()
        alert.messageText = "允许从这个目录新建会话？"
        alert.informativeText = url.path + "\n\n原生 OMP 沿用项目配置和本机工具权限。若已开启 YOLO，工具可能直接读写文件。下方可改手机显示名。"
        alert.accessoryView = name
        alert.addButton(withTitle: "登记")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = name
        guard alert.runModal() == .alertFirstButtonReturn else { open = false; return }
        run(.add(path: url.path, name: name.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)))
    }

    private func remove(_ project: ProjectList.Item) {
        let alert = NSAlert()
        alert.messageText = "移除「" + project.name + "」的新建入口？"
        alert.informativeText = project.root + "\n\n原文件和已建会话会保留。Mac 历史会话列表不受影响。"
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: "移除入口")
        guard alert.runModal() == .alertSecondButtonReturn else { open = false; return }
        run(.remove(id: project.id))
    }
}

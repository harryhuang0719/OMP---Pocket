import Foundation

// The same Process adapter as the menu, with a disposable, disconnected home.
@main struct MenuTest {
    static func main() throws {
        precondition(PocketLanguage.resolve(.system, preferred: "zh-Hant") == .zh)
        precondition(PocketLanguage.resolve(.system, preferred: "en_GB") == .en)
        precondition(PocketLanguage.resolve(.zh, preferred: "en-US") == .zh)
        precondition(PocketLanguage.resolve(.en, preferred: "zh-CN") == .en)
        let args = CommandLine.arguments
        precondition(args.count == 3)
        let home=URL(fileURLWithPath: args[2])
        precondition(home.path.hasPrefix("/private/tmp/opk-install-") && home.path == ProcessInfo.processInfo.environment["HOME"])
        let project = home.appendingPathComponent("folder with space (A) & B")
        try FileManager.default.createDirectory(at: project, withIntermediateDirectories: false)
        let client = ProjectClient(base: URL(fileURLWithPath: args[1]), home: home.path)
        let before = try client.request(.list)
        precondition(before.projects.isEmpty)
        let list = try client.request(.add(path: project.path, name: "临时项目 A"))
        precondition(list.projects.count == 1 && !list.enabled)
        let row = list.projects[0]
        precondition(row.available && row.name == "临时项目 A" && row.root == project.path)
        for lang in [PocketLanguage.zh, .en] {
            do {
                _ = try client.request(.add(path: project.path, name: "临时项目 B"), language: lang)
                preconditionFailure("duplicate picker should not replace existing settings")
            } catch let error as ProjectFailure {
                precondition(error.message.contains(lang == .zh ? "已登记" : "Already registered"))
            }
        }
        let after = try client.request(.remove(id: row.id))
        precondition(after.projects.isEmpty)
        let files = try FileManager.default.contentsOfDirectory(atPath: project.path)
        precondition(files.isEmpty)
        print("PASS owner-only menu process, folder with spaces, duplicate protection, revoke and preserve files")
    }
}

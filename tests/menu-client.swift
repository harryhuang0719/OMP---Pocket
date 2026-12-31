import AppKit
import Foundation
import IOKit.pwr_mgt

// Says what is wrong and ends, without the crash report of a precondition.
func check(_ ok: Bool, _ what: String, line: UInt = #line) {
    guard !ok else { return }
    FileHandle.standardError.write(Data("FAIL line \(line): \(what)\n".utf8))
    exit(1)
}
func same<T: Equatable>(_ got: T, _ want: T, _ what: String, line: UInt = #line) {
    check(got == want, what + "\n  got  \(got)\n  want \(want)", line: line)
}

// Stands in for the service: keeps every question, and answers when the test says so.
final class Service: @unchecked Sendable {
    private let lock = NSLock()
    private var said: [[String]] = [], next: [WaitingPoll] = [.later], held = false, now = 0, most = 0, main = false
    private func use<T>(_ work: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return work() }
    var asked: [[String]] { use { said } }
    var crowd: Int { use { most } }
    var onMain: Bool { use { main } }
    func answers(_ items: [WaitingItem], _ count: Int) { says(.answer(WaitingAnswer(items: items, count: count, notes: []))) }
    // One after the other, and the last one from then on.
    func says(_ polls: WaitingPoll...) { use { next = polls } }
    func hold(_ value: Bool) { use { held = value } }
    func ask(_ drawn: [String]) -> WaitingPoll {
        use { said.append(drawn); now += 1; most = max(most, now); main = main || Thread.isMainThread }
        repeat { usleep(2000) } while use { held }
        return use { now -= 1; return next.count > 1 ? next.removeFirst() : next[0] }
    }
}
@MainActor
func wait(_ what: String, mode: RunLoop.Mode = .default, line: UInt = #line, _ done: () -> Bool) {
    let end = Date().addingTimeInterval(10)
    while !done() {
        check(Date() < end, "never happened: " + what, line: line)
        // A mode without a timer or anything else returns at once.
        if !RunLoop.main.run(mode: mode, before: Date().addingTimeInterval(0.005)) { usleep(1000) }
    }
}
// What this process does to keep the Mac from sleeping.
func keptAwake() -> [String] {
    var given: Unmanaged<CFDictionary>?
    IOPMCopyAssertionsByProcess(&given)
    let all = given?.takeRetainedValue() as? [NSNumber: [[String: Any]]]
    return (all?[NSNumber(value: getpid())] ?? []).map { $0["AssertType"] as? String ?? "?" }
}
// Long enough for a question that must not be asked.
@MainActor
func lull() {
    let end = Date().addingTimeInterval(0.15)
    while Date() < end { RunLoop.main.run(mode: .default, before: end) }
}

// The same Process adapter as the menu, with a disposable, disconnected home.
@main struct MenuTest {
    @MainActor static func main() throws {
        // Knows menus and their run loop, and never appears on the screen.
        NSApplication.shared.setActivationPolicy(.prohibited)
        precondition(PocketLanguage.resolve(.system, preferred: "zh-Hant") == .zh)
        precondition(PocketLanguage.resolve(.system, preferred: "en_GB") == .en)
        precondition(PocketLanguage.resolve(.zh, preferred: "en-US") == .zh)
        precondition(PocketLanguage.resolve(.en, preferred: "zh-CN") == .en)
        answers()
        labels()
        knowledge()
        frames()
        edges()
        rows()
        section()
        causes()
        icon()
        asking()
        opening()
        crossing()
        silence()
        let args = CommandLine.arguments
        // Without a home: only what needs neither a service nor a file.
        if args.count == 1 { print("PASS who waits: answers, labels, failed polls, rows and the open menu"); return }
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
        try socket(home.appendingPathComponent("waiting"), service: home.appendingPathComponent(".config/omp-pocket"))
        let after = try client.request(.remove(id: row.id))
        precondition(after.projects.isEmpty)
        let files = try FileManager.default.contentsOfDirectory(atPath: project.path)
        precondition(files.isEmpty)
        print("PASS owner-only menu process, folder with spaces, duplicate protection, revoke and preserve files")
    }

    // What the service says, and what the app takes from it.
    static func answers() {
        func read(_ status: Int, _ body: String) -> WaitingPoll { .read(status: status, body: Data(body.utf8)) }
        let full = read(200, """
        {"items":[{"key":"k1","source":"codex","name":"账本对账","state":"question","at":1800000000000,"line":"三处差异","ask":"先改哪处？","seen":false,"canReply":false},
        {"key":"k2","source":"omp","name":"","state":"queued","at":1800000000000.5,"seen":true,"canReply":true,"later":[1]}],
        "count":1,"total":17,"minutes":null,"remind":[],"notes":[{"source":"omp","reason":"schema"}],"more":{}}
        """)
        same(full, .answer(WaitingAnswer(items: [
            WaitingItem(key: "k1", source: "codex", name: "账本对账", state: "question", at: 1_800_000_000_000, line: "三处差异", ask: "先改哪处？", seen: false),
            WaitingItem(key: "k2", source: "omp", name: "", state: "queued", at: 1_800_000_000_000.5, seen: true),
        ], count: 1, notes: [WaitingNote(source: "omp", reason: "schema")], total: 17)), "a full answer, with fields of a later version")
        same(read(200, #"{"items":[],"count":0,"minutes":15,"remind":[],"notes":[]}"#), .answer(WaitingAnswer(items: [], count: 0, notes: [])), "nobody waits")
        same(read(409, #"{"error":"closed"}"#), .older, "a service from before this feature")
        same(read(409, #"{"error":"busy"}"#), .later, "a service that is stopping is not an older one")
        for (status, body) in [(409, #"{"error":"refused"}"#), (409, "closed"), (400, ""), (403, ""), (404, ""), (500, #"{"error":"closed"}"#), (200, "[]"), (200, #"{"items":[{"key":"k1"}],"count":1,"notes":[]}"#)] {
            same(read(status, body), .strange, "\(status) \(body)")
        }
    }

    static func item(_ name: String, _ state: String = "finished", line: String? = nil, ask: String? = nil, seen: Bool = false, source: String = "codex", at: Double = 0) -> WaitingItem {
        WaitingItem(key: "key of " + name, source: source, name: name, state: state, at: at, line: line, ask: ask, seen: seen)
    }
    static func labels() {
        same([-1, 0, 1, 12, 13, 64].map(numberLabel), ["", "", "1", "12", "13", "64"], "the number beside the icon")
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func waited(_ seconds: Double) -> [String] {
            [PocketLanguage.zh, .en].map { waitedLabel((1_800_000_000 - seconds) * 1000, now: now, $0) }
        }
        // A clock that was set back must not show a wait from the future.
        for (seconds, zh, en) in [(-90, "刚刚", "just now"), (0, "刚刚", "just now"), (59, "刚刚", "just now"), (60, "1 分钟", "1 minute"), (119, "1 分钟", "1 minute"), (120, "2 分钟", "2 minutes"), (3599, "59 分钟", "59 minutes"), (3600, "1 小时", "1 hour"), (7200, "2 小时", "2 hours"), (86_399, "23 小时", "23 hours"), (86_400, "1 天", "1 day"), (604_800, "7 天", "7 days")] as [(Double, String, String)] {
            same(waited(seconds), [zh, en], "waited \(seconds) s")
        }
        // No service sends such a time. If one ever does, the menu bar must not vanish because of it.
        for (at, zh, en) in [(-1e30, "9999 天", "9999 days"), (-Double.greatestFiniteMagnitude, "9999 天", "9999 days"), (-Double.infinity, "9999 天", "9999 days"),
                             (1e30, "刚刚", "just now"), (.infinity, "刚刚", "just now"), (.nan, "刚刚", "just now")] {
            same([PocketLanguage.zh, .en].map { waitedLabel(at, now: now, $0) }, [zh, en], "a time of \(at)")
        }
        guard case let .answer(odd) = WaitingPoll.read(status: 200, body: Data(#"{"items":[{"key":"k","source":"codex","name":"a","state":"finished","at":-1e300,"seen":false}],"count":1,"notes":[]}"#.utf8)) else { return check(false, "an answer with such a time") }
        same(odd.items.map { waitedLabel($0.at, now: now, .zh) }, ["9999 天"], "and it can arrive")
        same(item("账本对账").title, "Codex · 账本对账", "source and name")
        same(item("Pocket", source: "omp").title, "OMP · Pocket", "source and name")
        same(item("").title, "Codex", "no name")
        func words(_ item: WaitingItem) -> [String] { [PocketLanguage.zh, .en].map(item.words) }
        same(words(item("a", line: "三处差异")), ["三处差异", "三处差异"], "the conclusion")
        same(words(item("a", "question", line: "三处差异", ask: "先改哪处？")), ["先改哪处？", "先改哪处？"], "a question comes first")
        // "…" stands for a question that must not be shown.
        same(words(item("a", "question", line: "三处差异", ask: "…")), ["三处差异", "三处差异"], "a hidden question, with a conclusion")
        same(words(item("a", "question", ask: "…")), ["有问题要问你", "Has a question for you"], "a hidden question")
        same(words(item("a", "question")), ["有问题要问你", "Has a question for you"], "a question without words")
        same(words(item("a", "queued", line: "三处差异", ask: "先改哪处？")), ["已排队", "Queued"], "a message of the owner waits")
        same(words(item("a", "failed", line: "额度用完")), ["失败：额度用完", "Failed: 额度用完"], "failed, and why")
        same(words(item("a", "failed")), ["失败", "Failed"], "failed")
        same(words(item("a")), ["写完了", "Finished"], "no line that may be shown")
        same(words(item("a", "of a later version", line: "三处差异")), ["三处差异", "三处差异"], "a state of a later version")
    }

    // A number is only shown while the service has just confirmed it.
    static func knowledge() {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        func after(_ minutes: Double) -> Date { start.addingTimeInterval(minutes * 60) }
        let answer = WaitingAnswer(items: [item("a"), item("b")], count: 2, notes: [])
        var state = WaitingState()
        same(state.number, "", "nothing is known yet")
        check(state.due(start), "the first question")
        state.took(.answer(answer), sent: [], now: start)
        same([state.number, String(state.answer == answer), String(state.due(start))], ["2", "true", "true"], "an answer")
        for poll in [WaitingPoll.later, .strange] {
            state.took(.answer(answer), sent: [], now: start)
            state.took(poll, sent: [], now: start)
            same([state.number, String(state.answer == nil), String(state.due(start))], ["", "true", "true"], "\(poll): no number, asked again at the next poll")
        }
        state.took(.answer(answer), sent: [], now: start)
        state.took(.older, sent: [], now: start)
        same([state.number, String(state.answer == nil)], ["", "true"], "an older service: nothing to show")
        same([0, 0.5, 9.9, 10, 600].map { state.due(after($0)) }, [false, false, false, true, true], "an older service is asked again after ten minutes")
        check(state.due(after(-60)), "a clock that was set back must not silence the app for an hour")
        state.took(.answer(answer), sent: [], now: after(10))
        check(state.due(after(10)), "an updated service")

        // One question may fail by chance. Two in a row, and the app says that it cannot tell.
        for (polls, silent) in [
            ([], false), ([.later], false), ([.strange], false),
            ([.later, .later], true), ([.later, .strange], true), ([.strange, .later, .later], true),
            ([.later, .later, .answer(answer)], false), ([.later, .answer(answer), .later], false), ([.later, .later, .answer(answer), .later, .later], true),
            // An older service has answered. It only does not know the question.
            ([.older, .older], false), ([.later, .older, .later], false), ([.later, .later, .older], false), ([.older, .later, .later], true),
        ] as [([WaitingPoll], Bool)] {
            var state = WaitingState()
            for poll in polls { state.took(poll, sent: [], now: start) }
            same(state.silent, silent, "\(polls.map { "\($0)".prefix(6) })")
        }

        // Keys of rows that were on screen go out until the service has them.
        state.drew(["a", "b"])
        state.drew(["b", "c"])
        same(state.drawn, ["a", "b", "c"], "each key once")
        state.took(.later, sent: ["a", "b", "c"], now: start)
        same(state.drawn, ["a", "b", "c"], "not delivered to a service that is stopping")
        state.took(.answer(answer), sent: ["a", "b"], now: start)
        same(state.drawn, ["c"], "drawn while the question was on its way")
        state.took(.strange, sent: ["c"], now: start)
        same(state.drawn, [], "what a service refuses is not sent for ever")
        state.drew(["a"])
        state.took(.older, sent: ["a"], now: start)
        same(state.drawn, [], "an older service has no use for them")
        state.drew((0..<40).map(String.init))
        same(state.drawn, (8..<40).map(String.init), "the service refuses more than 32")
    }

    static func frames() {
        func split(_ text: String) -> [String]? {
            WaitingClient.split(Data(text.utf8)).map { [String($0.status), String(decoding: $0.body, as: UTF8.self)] }
        }
        let whole = "HTTP/1.1 409 Conflict\r\nContent-Type: application/json;charset=utf-8\r\ncontent-length: 5\r\n\r\n中ab"
        same(split(whole), ["409", "中ab"], "a whole answer")
        for cut in 0..<whole.utf8.count {
            check(WaitingClient.split(Data(whole.utf8.prefix(cut))) == nil, "an answer cut off after \(cut) bytes")
        }
        same(split("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"), ["400", ""], "no body")
        for bad in ["HTTP/1.1 200 OK\r\n\r\n{}", "HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n{}", "nonsense\r\nContent-Length: 1\r\n\r\nx", "\r\n\r\n"] {
            check(split(bad) == nil, bad)
        }
    }

    // A made-up service in the disposable home, see menu_service in tests/setup.py. It has one
    // answer for each question, in the order in which they are asked here.
    static func socket(_ folder: URL, service: URL) throws {
        func mode(_ path: URL, _ value: Int) throws {
            try FileManager.default.setAttributes([.posixPermissions: value], ofItemAtPath: path.path)
        }
        // As Pocket's own programs work. A link then has mode 700, and only its kind gives it away.
        let before = umask(0o077)
        defer { umask(before) }
        func lowest() -> Int32 {
            let free = Darwin.open("/dev/null", O_RDONLY)
            Darwin.close(free)
            return free
        }
        let free = lowest()
        let client = WaitingClient(folder: folder)
        let end = folder.appendingPathComponent("control.sock")
        // No test can make a file of somebody else. So the same two are asked about for another user.
        check(WaitingClient.own(folder.path, S_IFDIR) && WaitingClient.own(end.path, S_IFSOCK), "this user's own")
        check(!WaitingClient.own(folder.path, S_IFDIR, getuid() + 1), "the folder of another user")
        check(!WaitingClient.own(end.path, S_IFSOCK, getuid() + 1), "the socket of another user")
        // Nothing is sent to a socket that somebody else could have put there: that would show in the order.
        for (path, open, own) in [(folder, 0o750, 0o700), (folder, 0o701, 0o700), (end, 0o660, 0o600), (end, 0o606, 0o600)] {
            try mode(path, open)
            same(client.ask(["refused"]), .later, "\(path.lastPathComponent) with mode \(String(open, radix: 8))")
            try mode(path, own)
        }
        let link = folder.deletingLastPathComponent().appendingPathComponent("waiting-link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: folder)
        same(WaitingClient(folder: link).ask(["refused"]), .later, "a folder that is a link")
        let above = folder.deletingLastPathComponent().appendingPathComponent("home-link")
        try FileManager.default.createSymbolicLink(at: above, withDestinationURL: folder.deletingLastPathComponent())
        same(WaitingClient(folder: above.appendingPathComponent("waiting")).ask(["refused"]), .later, "a link above the folder")
        let other = folder.deletingLastPathComponent().appendingPathComponent("waiting-other")
        try FileManager.default.createDirectory(at: other, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        same(WaitingClient(folder: other).ask([]), .later, "no service")
        try FileManager.default.createSymbolicLink(at: other.appendingPathComponent("control.sock"), withDestinationURL: end)
        same(WaitingClient(folder: other).ask(["refused"]), .later, "a socket that is a link")

        // A service that was killed leaves its socket behind, and every question finds nobody there.
        let dead = folder.deletingLastPathComponent().appendingPathComponent("waiting-dead")
        try FileManager.default.createDirectory(at: dead, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var name = sockaddr_un()
        name.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &name.sun_path) { $0.copyBytes(from: dead.appendingPathComponent("control.sock").path.utf8) }
        let bound = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        let made = withUnsafePointer(to: &name) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(bound, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        Darwin.close(bound)
        check(made == 0 && WaitingClient.own(dead.appendingPathComponent("control.sock").path, S_IFSOCK), "a socket without a service")
        for _ in 0..<5 { same(WaitingClient(folder: dead).ask([]), .later, "a service that was killed") }
        check(lowest() <= free, "a question that finds nobody closes its socket")

        let row = WaitingItem(key: "k1", source: "codex", name: "账本对账", state: "finished", at: 1_800_000_000_000, line: "三处差异", seen: false)
        same(client.ask(["k1", "k2"]), .answer(WaitingAnswer(items: [row], count: 1, notes: [])), "an answer that arrives in two parts")
        same(client.ask([]), .older, "a service from before this feature")
        same(client.ask([]), .later, "a service that is stopping")
        same(client.ask([]), .later, "a service that ends in the middle")
        let start = Date()
        same(WaitingClient(folder: folder, limit: 0.4).ask([]), .later, "a service that never answers")
        check(Date().timeIntervalSince(start) < 5, "a question has an end")
        let slow = Date()
        same(WaitingClient(folder: folder, limit: 0.4).ask([]), .later, "a service that never comes to an end")
        check(Date().timeIntervalSince(slow) < 2, "the time is for the whole question")
        // Writing to a socket that is closed already ends a program that did not see to it.
        let many = Array(repeating: "9dd11dd7-1737-c3c0-2949-3faa440e9d54", count: 32)
        for _ in 0..<2000 { same(client.ask(many), .later, "a service that hangs up") }
        let last = lowest()
        check(last >= 0 && last <= free, "every question closes its socket: \(free) was free, now \(last)")
        // The real service of this version has the list from its first answer on. Codex was switched on just now,
        // see tests/setup.py, and has an empty folder: the service finds that out within seconds of a question.
        let real = WaitingClient(folder: service), until = Date().addingTimeInterval(20)
        var said = real.ask([])
        while case let .answer(answer) = said, answer.notes.isEmpty, Date() < until {
            usleep(200_000)
            said = real.ask([])
        }
        guard case let .answer(answer) = said else { return check(false, "the real service: \(said)") }
        same([answer.items.count, answer.count], [0, 0], "nobody waits in this home")
        same(answer.notes.map { $0.source + " " + $0.reason.prefix(8) }, ["codex missing:"], "why the service cannot tell")
    }

    // The rows start where the titles of the other entries start, and a check mark moves those.
    @MainActor static func edges() {
        func of(_ title: CGFloat, _ plain: CGFloat, _ marked: CGFloat) -> [TitleEdges] {
            let edges = titleEdges(title, plain: plain, marked: marked)
            return [edges.plain, edges.marked]
        }
        // As macOS 27.3.1 measures it: a menu rounds its title up and adds 32, or 46 with a check mark.
        same(of(227.09, 260, 274), [TitleEdges(left: 16, right: 16), TitleEdges(left: 30, right: 16)], "a check mark moves the titles")
        same(of(100, 128, 128), Array(repeating: TitleEdges(left: 14, right: 14), count: 2), "a system that always keeps room for it")
        // Whatever a later system answers: the texts stay in the row.
        same(of(100, 0, 0), Array(repeating: TitleEdges(left: 8, right: 8), count: 2), "no size at all")
        same(of(100, 400, 300), Array(repeating: TitleEdges(left: 40, right: 40), count: 2), "more than any menu adds")

        // On this Mac: what was measured with one title is right for others too.
        let edges = nativeEdges()
        for title in ["Quit", "停止 Pocket 服务…", String(repeating: "W", count: 40)] {
            for (state, edge) in [(NSControl.StateValue.off, edges.plain), (.on, edges.marked)] {
                let menu = NSMenu()
                menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
                menu.addItem(withTitle: "x", action: nil, keyEquivalent: "").state = state
                let width = NSAttributedString(string: title, attributes: [.font: NSFont.menuFont(ofSize: 0)]).size().width
                same(menu.size.width, width.rounded(.up) + edge.left + edge.right, "a native menu around \(title)")
            }
        }
    }

    @MainActor static func rows() {
        let now = Date(timeIntervalSince1970: 1_800_000_000), narrow = TitleEdges(left: 16, right: 16), wide = TitleEdges(left: 30, right: 16)
        func colors(_ row: WaitingRow) -> [NSColor?] {
            [row.first, row.time, row.second].map { $0.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor }
        }
        let minute = 1_800_000_000_000 - 42 * 60_000.0
        let fresh = waitingRow(item("账本对账", line: "三处差异已定位", at: minute), now: now, .zh, narrow)
        same([fresh.first.string, fresh.time.string, fresh.second.string, fresh.key], ["Codex · 账本对账", "42 分钟", "三处差异已定位", "key of 账本对账"], "the two lines of a row")
        same(colors(fresh), [.labelColor, .labelColor, .secondaryLabelColor], "a row that nobody looked at")
        same(colors(waitingRow(item("账本对账", line: "三处差异", seen: true), now: now, .zh, narrow)), [.secondaryLabelColor, .secondaryLabelColor, .secondaryLabelColor], "a row that was seen")
        same(fresh.accessibilityLabel(), "Codex · 账本对账, 42 分钟, 三处差异已定位", "what VoiceOver reads")
        same([fresh.isAccessibilityElement(), fresh.autoresizingMask == .width], [true, true], "an element that fills the menu")
        // Two greys are not told apart by everybody, and not at all by who only listens.
        let old = waitingRow(item("账本对账", line: "三处差异已定位", seen: true, at: minute), now: now, .zh, narrow)
        func weight(_ text: NSAttributedString) -> Int { NSFontManager.shared.weight(of: text.attribute(.font, at: 0, effectiveRange: nil) as! NSFont) }
        same([weight(fresh.first) > weight(old.first), weight(fresh.time) == weight(old.time), weight(fresh.second) == weight(old.second)], [true, true, true], "only the name of a row that nobody looked at is heavier")
        same(old.accessibilityLabel(), "Codex · 账本对账, 42 分钟, 三处差异已定位, 已看", "what VoiceOver reads of a row that was seen")
        same(waitingRow(item("a", "queued", seen: true, at: minute), now: now, .en, narrow).accessibilityLabel(), "Codex · a, 42 minutes, Queued, Seen", "the same in English")

        // Whatever the texts and however wide the menu: nothing leaves the row, and the time stays free.
        let long = String(repeating: "账本对账与差异核对", count: 3)
        for name in ["", "a", "账本对账", String(long.prefix(24)), String(repeating: "W", count: 24)] {
            // The second one is as wide as this label gets.
            for at in [minute, minute - 6 * 60_000, 1_800_000_000_000 - 7 * 86_400_000.0] {
                for (language, edges) in [(PocketLanguage.zh, narrow), (.en, narrow), (.zh, wide), (.en, wide)] {
                    let row = waitingRow(item(name, line: String(repeating: "Three differences are located. ", count: 9), at: at), now: now, language, edges)
                    check((300...500).contains(row.frame.width), "the row makes the menu \(row.frame.width) wide")
                    // A name is 24 characters at most, and it is what tells one session from another.
                    check(name.count > 24 || row.places().first.width >= row.first.size().width, "the whole name: \(row.first.string)")
                    for width in [row.frame.width, 300, 640] {
                        row.setFrameSize(NSSize(width: width, height: row.frame.height))
                        let (first, time, second) = row.places()
                        let inside = row.bounds.insetBy(dx: 12, dy: 2)
                        check(inside.contains(first) && inside.contains(time) && inside.contains(second), "inside a row of \(width): \(first) \(time) \(second)")
                        check(first.width > 60 && first.maxX + 12 <= time.minX, "the name ends before the time: \(first) \(time)")
                        check(time.width >= row.time.size().width, "the time is never cut")
                        same([first.minX, second.minX, width - time.maxX, width - second.maxX], [edges.left, edges.left, edges.right, edges.right], "both lines keep to the edges of the titles")
                        check(first.maxY <= second.minY, "one line below the other")
                    }
                }
            }
        }

        // Only what was drawn may be reported as seen.
        check(!fresh.drawn, "not drawn yet")
        let picture = fresh.bitmapImageRepForCachingDisplay(in: fresh.bounds)!
        fresh.cacheDisplay(in: fresh.bounds, to: picture)
        check(fresh.drawn, "drawn")
        var colored = 0
        for x in 0..<picture.pixelsWide { for y in 0..<picture.pixelsHigh where picture.colorAt(x: x, y: y)!.alphaComponent > 0.5 { colored += 1 } }
        check(colored > 200, "the texts are on the picture, \(colored) dots")
    }
    @MainActor static func section() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let edges = TitleEdges(left: 30, right: 16)
        func texts(_ items: Int, _ count: Int, _ notes: [WaitingNote] = [], _ language: PocketLanguage = .zh) -> [String] {
            waitingSection(WaitingAnswer(items: (0..<items).map { item("\($0)") }, count: count, notes: notes), now: now, language, edges)
                .map(\.first.string)
        }
        let codex = WaitingNote(source: "codex", reason: "schema"), omp = WaitingNote(source: "omp", reason: "folder")
        same(texts(0, 0), [], "nobody waits: no section")
        same(texts(2, 1), ["在等你", "Codex · 0", "Codex · 1"], "in the order of the service")
        same(texts(1, 0, [], .en), ["Waiting for you", "Codex · 0"], "in English")
        same(texts(8, 8).count, 9, "eight rows fit")
        same(texts(9, 3).suffix(2), ["Codex · 7", "还有 1 个"], "a ninth")
        // The service lists twelve at most. The number knows of more.
        same(texts(12, 12, [], .en).suffix(2), ["Codex · 7", "4 more"], "twelve")
        same(texts(12, 20).suffix(2), ["Codex · 7", "还有 12 个"], "more than the service lists")
        // Rows that were seen and are not listed are in neither of the two. Only the total has them.
        for (count, total, zh, en) in [(0, 17, "还有 9 个", "9 more"), (3, 20, "还有 12 个", "12 more"), (14, 31, "还有 23 个", "23 more"),
                                       // An older service does not say the total. A smaller one is no reason to say less.
                                       (0, nil, "还有 4 个", "4 more"), (20, nil, "还有 12 个", "12 more"), (20, 3, "还有 12 个", "12 more"), (0, -1, "还有 4 个", "4 more")] as [(Int, Int?, String, String)] {
            let answer = WaitingAnswer(items: (0..<12).map { item("\($0)", seen: true) }, count: count, notes: [], total: total)
            same([PocketLanguage.zh, .en].map { waitingSection(answer, now: now, $0, edges).last!.first.string }, [zh, en], "twelve rows, \(count) not seen, \(total.map(String.init) ?? "no") total")
        }
        same(waitingSection(WaitingAnswer(items: [item("a")], count: 0, notes: [], total: 1), now: now, .zh, edges).count, 2, "one row and nothing more")
        same(texts(1, 1, [codex, omp]).suffix(3), ["Codex · 0", "Codex 读不了：schema", "OMP 读不了：打开的窗口都没有可以读的对话文件，请核对 ~/.omp/agent 的权限"], "sources that cannot be read")
        // This is not the same as "nobody waits".
        same(texts(0, 0, [codex], .en), ["Waiting for you", "Codex cannot be read: schema"], "only a source that cannot be read")
        // Neither is a service that does not answer at all.
        for (language, words) in [(PocketLanguage.zh, ["在等你", "暂时读不到"]), (.en, ["Waiting for you", "Cannot be read right now"])] {
            let lines = waitingSection(nil, now: now, language, edges)
            same(lines.map(\.first.string), words, "a service that does not answer")
            same(lines.map { [$0.key == nil, $0.places().first.minX == 30, $0.first.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor == .secondaryLabelColor] }, [[true, true, true], [true, true, true]], "a heading and one grey line")
        }
        let all = waitingSection(WaitingAnswer(items: (0..<9).map { item("\($0)") }, count: 9, notes: [codex]), now: now, .zh, edges)
        same(all.map { $0.key != nil }, [false] + Array(repeating: true, count: 8) + [false, false], "only rows have a key")
        same(all.map { $0.places().first.minX }, Array(repeating: 30, count: 11), "the heading and what follows the rows start where the rows do")
        for line in all where line.key == nil {
            same(line.first.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor, .secondaryLabelColor, line.first.string)
        }
    }

    // Every code that a service sends, with the longest text that can follow it. tests/linux_cli.py
    // compares the codes with src/codex.ts and with what the terminal says.
    static let reasons = [
        "codex": [
            "off", "marker", "missing:thread_history_1.sqlite", "kind:thread_history_1.sqlite-shm",
            "link:thread_history_1.sqlite-shm", "owner:thread_history_1.sqlite-shm",
            "mode:thread_history_1.sqlite-shm", "newer:thread_history_12.sqlite", "table:thread_read_receipts",
            "column:thread_read_receipts.last_published_turn", "side:thread_history_1.sqlite",
            "failed:thread_history_1.sqlite", "slow",
            // The folder itself, and a look that failed before it came to any file.
            "missing:folder", "kind:folder", "link:folder", "owner:folder", "mode:folder", "failed",
        ],
        "omp": ["lsof", "registry", "version", "folder", "failed"],
    ]
    @MainActor static func causes() {
        func words(_ source: String, _ reason: String) -> [String] {
            [PocketLanguage.zh, .en].map { waitingReason(WaitingNote(source: source, reason: reason), $0) }
        }
        for (source, reason, zh, en) in [
            ("codex", "marker", "开关文件不对，请重新执行 ./omp-pocket codex on", "the switch file is not valid, run ./omp-pocket codex on again"),
            ("codex", "missing:folder", "找不到它的文件夹，重新执行 ./omp-pocket codex on", "its folder is missing, run ./omp-pocket codex on again"),
            ("codex", "missing:state_5.sqlite", "找不到 state_5.sqlite，打开一次 Codex，还没有就更新它", "state_5.sqlite is missing, open or update Codex"),
            ("codex", "missing", "找不到 Codex 的记录，打开一次 Codex，还没有就更新它", "a record of Codex is missing, open or update Codex"),
            ("codex", "kind:folder", "它的文件夹变成了一个文件，重新执行 ./omp-pocket codex on", "its folder is now a file, run ./omp-pocket codex on again"),
            ("codex", "link:queue_1.sqlite", "queue_1.sqlite 是链接，Pocket 不跟着链接走", "queue_1.sqlite is a link, Pocket follows none"),
            ("codex", "mode:folder", "Codex 的文件夹别人也能改，在终端用 chmod go-w 去掉", "use chmod go-w to protect the Codex folder"),
            ("codex", "owner:state_5.sqlite", "state_5.sqlite 是别的用户的", "state_5.sqlite belongs to another user"),
            ("codex", "table:threads", "请更新 Pocket 和 Codex（threads）", "update Pocket and Codex (threads)"),
            ("codex", "column:a:b", "请更新 Pocket 和 Codex（a:b）", "update Pocket (a:b)"),
            ("codex", "failed:state_5.sqlite", "state_5.sqlite 打不开，重开 Codex 试试", "state_5.sqlite will not open, try to reopen Codex"),
            ("codex", "failed", "它的文件夹打不开，重新执行 ./omp-pocket codex on", "its folder will not open, run ./omp-pocket codex on again"),
            ("omp", "folder", "打开的窗口都没有可以读的对话文件，请核对 ~/.omp/agent 的权限", "no access to its conversations, check ~/.omp/agent"),
            ("omp", "failed", "读窗口时出了错，稍后会自己再试", "reading its windows failed, Pocket tries again by itself"),
            // A service of a later version. The code says more than nothing.
            ("codex", "novel:state_9.sqlite", "novel:state_9.sqlite", "novel:state_9.sqlite"),
            ("codex", "lsof", "lsof", "lsof"), ("other", "folder", "folder", "folder"), ("omp", "missing:folder", "missing:folder", "missing:folder"), ("codex", "", "", ""),
        ] {
            same(words(source, reason), [zh, en], source + " " + reason)
        }
        // The widest a menu of ours gets, with titles that a check mark has moved: the least room there is.
        let edges = nativeEdges().marked
        for (source, all) in reasons {
            for reason in all {
                let what = reason.split(separator: ":", maxSplits: 1).dropFirst().first
                for (language, words) in zip([PocketLanguage.zh, .en], words(source, reason)) {
                    check(words != reason && !words.contains("{") && what.map { $0 == "folder" || words.contains($0) } != false, "words for \(source) \(reason): \(words)")
                    same(words.unicodeScalars.contains { (0x4E00...0x9FFF).contains($0.value) }, language == .zh, "the language of \(words)")
                    let note = WaitingNote(source: source, reason: reason)
                    let line = waitingSection(WaitingAnswer(items: [], count: 0, notes: [note]), now: Date(), language, edges).last!
                    check(line.first.string.hasSuffix(words), "the line says it: \(line.first.string)")
                    check(line.first.size().width <= line.places().first.width, "one line of the menu, \(line.first.size().width) of \(line.places().first.width): \(line.first.string)")
                }
            }
        }
    }

    @MainActor static func icon() {
        let button = NSButton(), letter = NSButton()
        button.image = NSImage(size: NSSize(width: 18, height: 18))
        func look(_ number: String, _ button: NSButton) -> [String] {
            showNumber(number, on: button)
            return [button.title, String(button.imagePosition == .imageOnly)]
        }
        same(["", "2", "12", ""].map { look($0, button) }, [["", "true"], ["2", "false"], ["12", "false"], ["", "true"]], "the number beside the icon")
        // The picture is missing in the app: a letter stands for it, and it must not be hidden.
        same(["", "2", ""].map { look($0, letter) }, [["π", "false"], ["π 2", "false"], ["π", "false"]], "the number beside the letter")
        // The app names no language: it is the one of the menu. This setting ends with the test.
        for (chosen, words) in [("en", "OMP Pocket, 2 not seen yet"), ("zh", "OMP Pocket，2 个还没看过")] {
            UserDefaults.standard.register(defaults: [PocketLanguage.key: chosen])
            showNumber("2", on: button)
            same(button.accessibilityLabel(), words, "the words for the icon in the language of the menu")
        }
        UserDefaults.standard.register(defaults: [PocketLanguage.key: "system"])
        // Heard alone, "2" says nothing.
        for (number, zh, en) in [("2", "OMP Pocket，2 个还没看过", "OMP Pocket, 2 not seen yet"), ("", "OMP Pocket", "OMP Pocket")] {
            for (language, words) in [(PocketLanguage.zh, zh), (.en, en)] {
                for button in [button, letter] {
                    showNumber(number, on: button, language)
                    same(button.accessibilityLabel(), words, "what VoiceOver reads for the icon with \"\(number)\"")
                }
            }
        }
    }
    @MainActor static func asking() {
        let service = Service()
        var now = Date(timeIntervalSince1970: 1_800_000_000), changes = 0
        let menu = WaitingMenu(every: 0.03, now: { now }, ask: { service.ask($0) })
        menu.changed = { changes += 1 }
        service.answers([item("a"), item("b")], 2)
        same(menu.number, "", "nothing is known before the first answer")
        menu.start()
        wait("the first answer") { menu.number == "2" }
        check(changes > 0, "the menu bar is told")
        wait("the timer") { service.asked.count > 3 }
        same(service.asked.allSatisfy(\.isEmpty), true, "nothing was on the screen")
        same(keptAwake(), [], "the Mac may still sleep")
        // An open menu runs this mode and no other.
        let sofar = service.asked.count
        wait("the timer while a menu is open", mode: .eventTracking) { service.asked.count > sofar + 3 }
        service.says(.later)
        wait("a failed poll takes the number away") { menu.number == "" }
        service.answers([item("a")], 1)
        wait("and the next one brings it back") { menu.number == "1" }
        service.says(.older)
        wait("an older service") { menu.number == "" }
        lull()
        let quiet = service.asked.count
        lull()
        same(service.asked.count, quiet, "an older service is left alone")
        // It may have been updated since. When the Mac wakes it is asked, without the ten minutes.
        service.answers([item("a")], 1)
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil)
        wait("an older service is asked again after a wake") { menu.number == "1" }
        service.says(.older)
        wait("still the older one") { menu.number == "" }
        service.answers([item("a")], 1)
        now += 600
        wait("asked again after ten minutes") { menu.number == "1" }
        same([service.crowd, service.onMain ? 1 : 0], [1, 0], "one question at a time, never on the main thread")

        // Nobody waits for the timer after the computer wakes.
        let slow = Service(), asleep = WaitingMenu(every: 3600, ask: { slow.ask($0) })
        slow.answers([item("a")], 1)
        asleep.start()
        wait("the first answer") { asleep.number == "1" }
        slow.answers([item("a"), item("b")], 2)
        NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil)
        wait("a question after waking") { asleep.number == "2" }
        // Behind a slow answer nothing piles up.
        let before = slow.asked.count
        slow.hold(true)
        for _ in 0..<5 { asleep.poll() }
        wait("the question") { slow.asked.count > before }
        slow.hold(false)
        lull()
        same(slow.asked.count, before + 1, "one question for five wishes")
        // A question from before the sleep says nothing about now. After it comes one more, and no third.
        slow.hold(true)
        asleep.poll()
        wait("the question from before the sleep") { slow.asked.count == before + 2 }
        for _ in 0..<3 { NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.didWakeNotification, object: nil) }
        slow.says(.later, .answer(WaitingAnswer(items: [item("a")], count: 1, notes: [])))
        slow.hold(false)
        wait("the question after waking") { asleep.number == "1" }
        lull()
        same(slow.asked.count, before + 3, "one question after waking")
    }
    // A menu that is never put on the screen. show() draws its rows into a picture, as the
    // screen would.
    @MainActor static func menu() -> NSMenu {
        let menu = NSMenu()
        menu.addItem(withTitle: "Before", action: nil, keyEquivalent: "")
        menu.addItem(withTitle: "Quit", action: nil, keyEquivalent: "")
        return menu
    }
    @MainActor static func texts(_ menu: NSMenu) -> [String] {
        menu.items.map { $0.isSeparatorItem ? "-" : ($0.view as? WaitingRow)?.first.string ?? $0.title }
    }
    @MainActor static func show(_ menu: NSMenu) {
        for case let row as WaitingRow in menu.items.map(\.view) {
            row.cacheDisplay(in: row.bounds, to: row.bitmapImageRepForCachingDisplay(in: row.bounds)!)
        }
    }
    @MainActor static func bright(_ menu: NSMenu) -> [Bool] {
        menu.items.compactMap { ($0.view as? WaitingRow).flatMap { $0.key == nil ? nil : $0 } }
            .map { $0.first.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor == .labelColor }
    }
    // Wired as in Pocket.swift.
    @MainActor final class Owner: NSObject, NSMenuDelegate {
        let waiting: WaitingMenu
        var heard: [String] = []
        init(_ waiting: WaitingMenu) { self.waiting = waiting }
        func menuNeedsUpdate(_ menu: NSMenu) {
            heard.append("fill")
            waiting.fill(menu)
        }
        func menuWillOpen(_ menu: NSMenu) {
            heard.append("open")
            waiting.opened()
        }
        func menuDidClose(_ menu: NSMenu) {
            heard.append("close")
            waiting.closed()
        }
    }
    @MainActor static func opening() {
        let service = Service()
        let waiting = WaitingMenu(every: 3600, language: { .zh }, ask: { service.ask($0) })
        let a = item("a"), b = item("b"), c = item("c"), old = item("old", seen: true)
        let first = menu()
        waiting.fill(first)
        same(texts(first), ["Before", "Quit"], "nothing is known: the menu as it was")
        service.answers([a, old], 1)
        waiting.start()
        wait("the first answer") { waiting.number == "1" }
        same(texts(first), ["Before", "Quit"], "a closed menu is left alone")

        // Opened: drawn from the last answer without waiting, asked at once, and brought up to date.
        service.hold(true)
        waiting.fill(first)
        same(texts(first), ["在等你", "Codex · a", "Codex · old", "-", "Before", "Quit"], "above the entries that were there")
        same(first.items.filter { $0.view != nil && ($0.isEnabled || $0.action != nil) }.count, 0, "a click does nothing")
        // Without a label of its own such an entry is called "NSMenuItem". A title would make the menu wider.
        let words = first.items.compactMap { entry in (entry.view as? WaitingRow).map { [entry.accessibilityLabel(), $0.accessibilityLabel()] } }
        same(words.map { $0[0] }, words.map { $0[1] }, "each entry is called what its row says")
        same(words.count, 3, "the heading and two rows")
        same(first.items.filter { $0.view != nil }.map(\.title), Array(repeating: NSMenuItem().title, count: 3), "and has no title of its own")
        waiting.opened()
        show(first)
        wait("asked when the menu opens") { service.asked.count == 2 }
        service.answers([b, a, old], 2)
        service.hold(false)
        wait("the open menu is brought up to date") { texts(first).count == 7 }
        same(texts(first), ["在等你", "Codex · b", "Codex · a", "Codex · old", "-", "Before", "Quit"], "in the order of the service")
        lull()
        same(service.asked, [[], []], "new rows that were not drawn yet are not reported")
        // The new rows reach the screen. The service hears it at once, and the number goes.
        service.answers([item("b", seen: true), item("a", seen: true), old], 0)
        show(first)
        wait("the number goes at once") { waiting.number == "" }
        same(service.asked.last, [b.key, a.key, old.key], "the rows that were on the screen")
        lull()
        same(service.asked.count, 3, "told once")
        same(bright(first), [true, true, false], "what is new stays visible while the menu is open")
        // VoiceOver and other programs read the open menu. For AppKit that is an opening and a
        // closing, at most one in a second. The rows on the screen stay the same ones all the same.
        let owner = Owner(waiting), rows = first.items.map(\.view), asked = service.asked.count
        first.delegate = owner
        for n in 1...2 {
            wait("AppKit pretends to open a menu that is read") {
                _ = first.accessibilityChildren()
                return owner.heard.count >= 3 * n
            }
            lull()
            same([bright(first), zip(first.items, rows).map { $0.view === $1 }], [[true, true, false], Array(repeating: true, count: 7)], "an open menu that is read by another program, \(n)")
        }
        same(owner.heard, ["fill", "open", "close", "fill", "open", "close"], "what AppKit says then")
        same(service.asked[asked...].allSatisfy(\.isEmpty), true, "nothing is told twice")
        first.delegate = nil
        service.answers([c, item("b", seen: true)], 1)
        waiting.poll()
        wait("the number goes on") { waiting.number == "1" }
        same(texts(first).count, 7, "rows do not move under the pointer")
        waiting.closed()
        lull()
        same(service.asked.count, 4, "nothing more to tell")

        // Opened again: the row that came in between, once, and the rows from before in grey.
        waiting.fill(first)
        same(texts(first), ["在等你", "Codex · c", "Codex · b", "-", "Before", "Quit"], "filled anew")
        same(bright(first), [true, false], "seen rows are grey the next time")

        // Closed before any answer came: the owner has seen the rows all the same.
        service.hold(true)
        waiting.opened()
        show(first)
        lull()
        waiting.closed()
        service.hold(false)
        wait("told after closing") { service.asked.last == [c.key, b.key] }
        // Put on the screen and never drawn: nobody has seen anything.
        let told = service.asked.count
        waiting.fill(first)
        waiting.opened()
        lull()
        waiting.closed()
        lull()
        same(service.asked[told...].allSatisfy(\.isEmpty), true, "rows that were not on the screen")

        // The service stops while the menu is open. What is on the screen stays, the next menu is without.
        waiting.fill(first)
        service.says(.later)
        waiting.opened()
        show(first)
        wait("no number") { waiting.number == "" }
        same(texts(first).count, 6, "an open menu keeps its rows")
        waiting.closed()
        lull()
        waiting.fill(first)
        same(texts(first), ["在等你", "暂时读不到", "-", "Before", "Quit"], "not known for some time")
        // Back again: it still hears what the owner has seen. An open menu gets the section then.
        let back = service.asked.count
        service.answers([c, b], 0)
        let second = menu()
        waiting.fill(second)
        waiting.opened()
        wait("the section comes into the open menu") { texts(second).count == 6 }
        same(service.asked[back], [c.key, b.key], "told after the service came back")
        same(texts(second), ["在等你", "Codex · c", "Codex · b", "-", "Before", "Quit"], "a new menu, as after a change of language")
        waiting.closed()
        service.answers([], 0)
        waiting.fill(second)
        waiting.opened()
        wait("the section leaves the open menu") { texts(second) == ["Before", "Quit"] }
        // A new menu is filled even if the one before it never said that it was closed.
        service.answers([c], 1)
        waiting.poll()
        wait("somebody waits again") { waiting.number == "1" }
        let third = menu()
        waiting.fill(third)
        same(texts(third), ["在等你", "Codex · c", "-", "Before", "Quit"], "another menu than the open one")
        // And from the opening after that everything is as always.
        waiting.opened()
        lull()
        waiting.closed()
        let sofar = service.asked.count
        waiting.fill(third)
        waiting.opened()
        wait("asked when the menu opens again") { service.asked.count > sofar }
        waiting.closed()
        // "Open at Login" gets its check mark, and loses it.
        let edges = nativeEdges()
        for (state, left) in [(NSControl.StateValue.off, edges.plain.left), (.on, edges.marked.left), (.off, edges.plain.left)] {
            third.items.last!.state = state
            waiting.fill(third)
            same(third.items.compactMap { ($0.view as? WaitingRow)?.places().first.minX }, [left, left], "above titles that start at \(left)")
        }
    }
    // The timer has asked and nothing has come back yet when the menu opens. The rows are on the
    // screen then, and nobody waits 20 seconds for the next question.
    @MainActor static func crossing() {
        let service = Service(), a = item("a")
        let waiting = WaitingMenu(every: 3600, language: { .zh }, ask: { service.ask($0) })
        let answer = WaitingPoll.answer(WaitingAnswer(items: [a], count: 1, notes: []))
        service.says(answer)
        waiting.start()
        wait("the first answer") { waiting.number == "1" }
        func open(_ drawn: Bool, _ polls: (WaitingPoll, WaitingPoll)) -> [[String]] {
            let before = service.asked.count, menu = menu()
            service.hold(true)
            waiting.poll()
            wait("the question of the timer") { service.asked.count == before + 1 }
            waiting.fill(menu)
            waiting.opened()
            if drawn { show(menu) }
            service.says(polls.0, polls.1)
            service.hold(false)
            lull()
            let asked = Array(service.asked[(before + 1)...])
            waiting.closed()
            lull()
            return asked
        }
        same(open(true, (.later, answer)), [[], [a.key]], "it fails: asked again for the opening, and the rows are told")
        same(waiting.number, "1", "the number is back")
        same(open(true, (answer, answer)), [[a.key]], "it brings an answer: the rows are told, and that is the question")
        same(open(false, (answer, answer)), [[]], "nothing was drawn: asked again for the opening all the same")
        same(open(false, (.older, answer)), [[]], "it is an older one's: asked again for the opening, for that one may just have been updated")
        same(waiting.number, "1", "and the new one is heard")
    }
    // A service that does not answer must not look as if nobody waited.
    @MainActor static func silence() {
        let service = Service(), a = item("a")
        let waiting = WaitingMenu(every: 3600, language: { .zh }, ask: { service.ask($0) })
        let without = ["Before", "Quit"], line = ["在等你", "暂时读不到", "-", "Before", "Quit"], rows = ["在等你", "Codex · a", "-", "Before", "Quit"]
        var stopped = false, over = 0
        waiting.stopped = { stopped }
        waiting.changed = { over += 1 }
        // One question, by the timer or because the menu opens, and what comes back.
        func ask(_ poll: WaitingPoll, line: UInt = #line, _ work: () -> Void) {
            let before = over
            service.says(poll)
            work()
            wait("the end of the question", line: line) { over > before }
        }
        func poll(_ poll: WaitingPoll, line: UInt = #line) { ask(poll, line: line) { waiting.poll() } }
        func open(_ poll: WaitingPoll, line: UInt = #line) { ask(poll, line: line) { waiting.opened() } }
        let one = WaitingPoll.answer(WaitingAnswer(items: [a], count: 1, notes: [])), nobody = WaitingPoll.answer(WaitingAnswer(items: [], count: 0, notes: []))
        let menu = menu()
        poll(.later)
        waiting.fill(menu)
        same(texts(menu), without, "one question that failed")
        // The question for the opening is the second one. Nothing is on the screen that somebody reads.
        open(.later)
        same(texts(menu), line, "the line comes into the open menu")
        let views = menu.items.map(\.view)
        poll(.strange)
        same(zip(menu.items, views).map { $0.view === $1 }, Array(repeating: true, count: 5), "said once")
        poll(one)
        same([texts(menu), [waiting.number]], [rows, ["1"]], "an answer ends it, also in the open menu")
        waiting.closed()

        // Rows that are being read stay, whether an answer came for this menu or not. The next menu says it.
        for came in [one, .later] {
            poll(one)
            waiting.fill(menu)
            open(came)
            poll(.later)
            poll(.later)
            same([texts(menu), [waiting.number]], [rows, [""]], "an open menu keeps its rows")
            waiting.closed()
        }
        waiting.fill(menu)
        same(texts(menu), line, "the menu after it")
        open(nobody)
        same(texts(menu), without, "nobody waits")
        // That was the answer for this menu, but there is no row that could move.
        poll(.later)
        same(texts(menu), without, "it was so a moment ago")
        poll(.later)
        same(texts(menu), line, "it is not known any longer")
        poll(one)
        same(texts(menu), rows, "and an answer ends it")
        waiting.closed()

        // The first line of the menu says already that the service is stopped.
        poll(.later)
        poll(.later)
        waiting.fill(menu)
        same(texts(menu), line, "nobody has stopped it")
        open(.later)
        stopped = true
        poll(.later)
        same(texts(menu), without, "stopped while the menu is open")
        waiting.closed()
        waiting.fill(menu)
        open(.later)
        same(texts(menu), without, "a service that is stopped is no riddle")
        waiting.closed()
        // Started again: what failed while it was stopped says nothing about now.
        stopped = false
        waiting.fill(menu)
        same(texts(menu), without, "started again, and not asked since")
        poll(.later)
        poll(.later)
        waiting.fill(menu)
        same(texts(menu), line, "it should be there again")
        open(.older)
        same(texts(menu), without, "an older service: no section")
        waiting.closed()
        // The service was updated a moment later. The owner opens the menu to look: it is asked at once.
        waiting.fill(menu)
        open(one)
        same(waiting.number, "1", "a service that was older is asked again when the menu opens")
        waiting.closed()
        waiting.fill(menu)
        same(texts(menu), rows, "and the menu after it has the rows")
    }
}

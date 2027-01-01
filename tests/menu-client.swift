import AppKit
import Foundation
import IOKit.pwr_mgt
import UserNotifications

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
    private var said: [WaitingQuestion] = [], next: [WaitingPoll] = [.later], held = false, now = 0, most = 0, main = false
    private func use<T>(_ work: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return work() }
    // What was on the screen, question by question.
    var asked: [[String]] { use { said.map(\.drawn) } }
    var questions: [WaitingQuestion] { use { said } }
    var crowd: Int { use { most } }
    var onMain: Bool { use { main } }
    func answers(_ items: [WaitingItem], _ count: Int) { says(.answer(WaitingAnswer(items: items, count: count, notes: []))) }
    // One after the other, and the last one from then on.
    func says(_ polls: WaitingPoll...) { use { next = polls } }
    func hold(_ value: Bool) { use { held = value } }
    private var minutes: [Int?] = [], reply = MinutesReply.refused
    var chosen: [Int?] { use { minutes } }
    func replies(_ value: MinutesReply) { use { reply = value } }
    func set(_ value: Int?) -> MinutesReply {
        use {
            minutes.append(value)
            main = main || Thread.isMainThread
            return reply
        }
    }
    func ask(_ question: WaitingQuestion) -> WaitingPoll {
        use { said.append(question); now += 1; most = max(most, now); main = main || Thread.isMainThread }
        repeat { usleep(2000) } while use { held }
        return use { now -= 1; return next.count > 1 ? next.removeFirst() : next[0] }
    }
}
extension WaitingClient {
    func ask(_ drawn: [String]) -> WaitingPoll { ask(WaitingQuestion(drawn: drawn)) }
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
// Stands in for the system: the clock, the input and the screen, as the test sets them.
@MainActor final class Mac: OwnerSystem {
    var steady: TimeInterval = 10_000
    var wall: Date { Date(timeIntervalSince1970: 1_800_000_000 + steady) }
    var counter: Double? = 5000, slots: [InputSlot] = [], locked = false
    private(set) var heard: [(OwnerEvent) -> Void] = []
    func listen(_ heard: @escaping @MainActor (OwnerEvent) -> Void) { self.heard.append(heard) }
    func says(_ event: OwnerEvent) { for heard in heard { heard(event) } }
    // Somebody types, this long ago.
    func input(_ name: String = MenuTest.device, ago: Double = 1) {
        counter = ago
        slots = [InputSlot(name: name, start: wall - ago + 0.3)]
    }
    func pass(_ seconds: Double) {
        steady += seconds
        counter = counter.map { $0 + seconds }
    }
}
// Stands in for the notification centre of the system, and answers a moment later as that does.
@MainActor final class Centre: ReminderCentre {
    var state = NotifyState.allowed, refuses = false, old: [(id: String, keys: [String])] = []
    // Called when somebody asks for the state, and before the answer.
    var looked: () -> Void = {}
    private(set) var added: [Reminder] = [], removed: [String] = [], cleared = 0, asked = 0, settings = 0
    private(set) var answered: (ReminderAnswer) -> Void = { _ in }
    private var held: [() -> Void]?
    // Until release() it keeps what it would answer to itself.
    func hold() { held = [] }
    func release() {
        let waiting = held ?? []
        held = nil
        for answer in waiting { answer() }
    }
    private func answer(_ work: @escaping @MainActor () -> Void) {
        if held != nil { held!.append(work) } else { soon { work() } }
    }
    func start(_ answered: @escaping @MainActor (ReminderAnswer) -> Void) { self.answered = answered }
    func state(_ done: @escaping @MainActor (NotifyState) -> Void) {
        looked()
        soon { done(self.state) }
    }
    func delivered(_ done: @escaping @MainActor ([(id: String, keys: [String])]) -> Void) { answer { done(self.old) } }
    func add(_ reminder: Reminder, _ done: @escaping @MainActor (Bool) -> Void) {
        added.append(reminder)
        let taken = !refuses
        answer { done(taken) }
    }
    func remove(_ ids: [String]) { removed += ids }
    func removeAll() { cleared += 1 }
    func ask(_ done: @escaping @MainActor () -> Void) {
        asked += 1
        answer(done)
    }
    func openSettings() { settings += 1 }
}
// Long enough for a question that must not be asked.
@MainActor
func lull() {
    // Every timer of ours that was due before this one has run then, however slow the computer is.
    var over = false
    later(0.15) { over = true }
    while !over { RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.15)) }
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
        questions()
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
        dialog()
        input()
        crowded()
        screen()
        presence()
        reminder()
        permission()
        request()
        system()
        reminding()
        displaying()
        kept()
        front()
        settled()
        starting()
        answering()
        choices()
        paces()
        let args = CommandLine.arguments
        // Without a home: only what needs neither a service nor a file.
        if args.count == 1 { print("PASS who waits: answers, labels, failed polls, rows and the open menu; reminders: the owner's input, the lock, each reply once, a click and the minutes"); return }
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
        ], count: 1, notes: [WaitingNote(source: "omp", reason: "schema")], total: 17, remind: [])), "a full answer, with fields of a later version")
        same(read(200, #"{"items":[],"count":0,"minutes":15,"remind":[],"notes":[]}"#), .answer(WaitingAnswer(items: [], count: 0, notes: [], minutes: 15, remind: [])), "nobody waits")
        // 2.14 sends minutes and an empty list as well, and never reminds.
        func reminders(_ body: String) -> [String] {
            guard case let .answer(answer) = read(200, #"{"items":[],"count":0,"notes":[]"# + body + "}") else { return ["strange"] }
            return [String(answer.reminding), answer.minutes.map(String.init) ?? "off", (answer.remind ?? []).joined(separator: " ")]
        }
        same(reminders(#","minutes":15,"remind":[]"#), ["false", "15", ""], "an answer of 2.14 has no reminders")
        same(reminders(#","minutes":30,"remind":["k1","k2"],"reminds":true"#), ["true", "30", "k1 k2"], "a service that reminds")
        same([reminders(#","minutes":null,"remind":[],"reminds":true"#), reminders(#","minutes":null,"remind":[]"#)], [["true", "off", ""], ["false", "off", ""]], "off is not the same as not said")
        same(reminders(#","minutes":15,"remind":[],"reminds":false"#)[0], "false", "a service that says it does not")
        same(read(409, #"{"error":"closed"}"#), .older, "a service from before this feature")
        same(read(409, #"{"error":"busy"}"#), .later, "a service that is stopping is not an older one")
        for (status, body) in [(409, #"{"error":"refused"}"#), (409, "closed"), (400, ""), (403, ""), (404, ""), (500, #"{"error":"closed"}"#), (200, "[]"), (200, #"{"items":[{"key":"k1"}],"count":1,"notes":[]}"#)] {
            same(read(status, body), .strange, "\(status) \(body)")
        }
    }

    // What the app says with a question. One wrong field, and the service refuses all of it.
    static func questions() {
        func body(_ question: WaitingQuestion) -> String { String(decoding: question.body, as: UTF8.self) }
        same(body(WaitingQuestion()), "{}", "a report names only what is known")
        same(body(WaitingQuestion(owner: OwnerReport(idle: 12.5, locked: false, notify: .allowed), drawn: ["k1"], shown: ["k2", "k3"])),
             #"{"drawn":["k1"],"idle":12.5,"locked":false,"notify":"allowed","shown":["k2","k3"]}"#, "all of it")
        same(body(WaitingQuestion(owner: OwnerReport(locked: true))), #"{"locked":true}"#, "only the lock")
        same([NotifyState.allowed, .denied, .unknown].map(\.rawValue), ["allowed", "denied", "unknown"], "the words of the service")
        // JSON has no such number. The whole question would fail for it, at every poll.
        for idle in [Double.nan, .infinity, -.infinity, -1] {
            same(body(WaitingQuestion(owner: OwnerReport(idle: idle, locked: true), shown: ["k"])), #"{"locked":true,"shown":["k"]}"#, "an idle time that is no number is left out: \(idle)")
        }
        same(body(WaitingQuestion(owner: OwnerReport(idle: 0))), #"{"idle":0}"#, "input just now")

        // The minutes have a route of their own.
        same([MinutesReply.body(nil), MinutesReply.body(30)].map { String(decoding: $0, as: UTF8.self) }, [#"{"minutes":null}"#, #"{"minutes":30}"#], "off is said, not left out")
        func read(_ status: Int, _ body: String) -> MinutesReply { .read(status: status, body: Data(body.utf8)) }
        same([read(200, #"{"minutes":30}"#), read(200, #"{"minutes":null}"#)], [.holds(30), .holds(nil)], "what holds then")
        for (status, body) in [(200, "{}"), (200, "[]"), (200, ""), (200, #"{"minutes":"30"}"#), (400, #"{"error":"minutes"}"#), (409, #"{"error":"closed"}"#), (409, #"{"error":"busy"}"#), (404, "")] {
            same(read(status, body), .refused, "\(status) \(body)")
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

        // A reminder that was displayed is told until the service has answered. One that it does not hear of
        // is due again after the next start of the app.
        state.showed(["a", "b"])
        state.showed(["b", "c"])
        same(state.shown, ["a", "b", "c"], "each key once")
        for poll in [WaitingPoll.later, .strange, .older] {
            state.took(poll, sent: [], shown: ["a", "b", "c"], now: start)
            same(state.shown, ["a", "b", "c"], "told until the service has it, \(poll)")
        }
        state.took(.answer(answer), sent: [], shown: ["a", "b"], now: start)
        same(state.shown, ["c"], "displayed while the question was on its way")
        state.showed((0..<40).map(String.init))
        same(state.question.shown, ["c"] + (0..<31).map(String.init), "the service refuses more than 32")
        state.took(.answer(answer), sent: [], shown: state.question.shown, now: start)
        same(state.question.shown, (31..<40).map(String.init), "and the others come after them")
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
        let whole = WaitingQuestion(owner: OwnerReport(idle: 2.5, locked: false, notify: .unknown), drawn: ["k1", "k2"], shown: ["k3"])
        same(client.ask(whole), .answer(WaitingAnswer(items: [row], count: 1, notes: [], minutes: 15, remind: [])), "an answer that arrives in two parts")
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
        // The minutes go to a route of their own. This one answers a single question.
        for (n, (minutes, answer, reply)) in [(30, "200 OK|{\"minutes\":30}", .holds(30)), (nil, "200 OK|{\"minutes\":null}", .holds(nil)), (5, "409 Conflict|{\"error\":\"closed\"}", .refused), (60, "", .refused)].enumerated() as EnumeratedSequence<[(Int?, String, MinutesReply)]> {
            let place = folder.deletingLastPathComponent().appendingPathComponent("waiting-minutes-\(n)")
            try FileManager.default.createDirectory(at: place, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            let heard = once(place, answer)
            same(WaitingClient(folder: place).set(minutes), reply, "\(minutes.map(String.init) ?? "off"): \(answer)")
            let body = "{\"minutes\":\(minutes.map(String.init) ?? "null")}"
            same(heard(), "POST /remind HTTP/1.1\r\nHost: pocket.local\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: \(body.utf8.count)\r\n\r\n" + body, "what the service hears")
        }
        same(WaitingClient(folder: other).set(15), .refused, "nobody there")
        check(lowest() <= free, "these questions close their sockets too")
        // The real service of this version has the list from its first answer on. Codex was switched on just now,
        // see tests/setup.py, and has an empty folder: the service finds that out within seconds of a question.
        let real = WaitingClient(folder: service), until = Date().addingTimeInterval(20)
        // It takes all that the app can say, as 2.14 does. One field that it does not know would cost the answer.
        var said = real.ask(WaitingQuestion(owner: OwnerReport(idle: 2.5, locked: false, notify: .allowed), drawn: [many[0]], shown: [many[0]]))
        while case let .answer(answer) = said, answer.notes.isEmpty, Date() < until {
            usleep(200_000)
            said = real.ask([])
        }
        guard case let .answer(answer) = said else { return check(false, "the real service: \(said)") }
        same([answer.items.count, answer.count], [0, 0], "nobody waits in this home")
        same(answer.notes.map { $0.source + " " + $0.reason.prefix(8) }, ["codex missing:"], "why the service cannot tell")
        check(answer.reminding, "this service reminds")
        same([real.set(30), real.set(nil), real.set(15)], [.holds(30), .holds(nil), .holds(15)], "the minutes, on the real route")
    }

    // A service for one question. What it returns waits for that question, and says what it was.
    static func once(_ folder: URL, _ answer: String) -> () -> String {
        final class Heard: @unchecked Sendable { var text = "" }
        let heard = Heard(), done = DispatchSemaphore(value: 0)
        var name = sockaddr_un()
        name.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &name.sun_path) { $0.copyBytes(from: folder.appendingPathComponent("control.sock").path.utf8) }
        let door = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        let made = withUnsafePointer(to: &name) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(door, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        check(made == 0 && listen(door, 1) == 0, "a service for one question")
        Thread.detachNewThread {
            let fd = accept(door, nil, nil)
            var got = Data(), part = [UInt8](repeating: 0, count: 4096)
            // The body of this question ends with the only closing brace.
            while got.last != UInt8(ascii: "}") {
                let n = recv(fd, &part, part.count, 0)
                guard n > 0 else { break }
                got.append(contentsOf: part[..<n])
            }
            heard.text = String(decoding: got, as: UTF8.self)
            let parts = answer.components(separatedBy: "|")
            if parts.count == 2 {
                let data = Data("HTTP/1.1 \(parts[0])\r\nContent-Length: \(parts[1].utf8.count)\r\n\r\n\(parts[1])".utf8)
                _ = data.withUnsafeBytes { send(fd, $0.baseAddress, $0.count, 0) }
            }
            Darwin.close(fd)
            Darwin.close(door)
            done.signal()
        }
        return {
            check(done.wait(timeout: .now() + 10) == .success, "the question never came")
            return heard.text
        }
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
    // While a dialog that was opened from the main queue is open, nothing else of that queue runs. An app that says
    // nothing for 90 seconds counts as gone, and the phone would ring: the answers must not need that queue.
    @MainActor static func dialog() {
        let service = Service(), a = item("a"), b = item("b")
        let waiting = WaitingMenu(every: 0.03, language: { .zh }, ask: { service.ask($0) })
        service.answers([a], 1)
        waiting.start()
        wait("the first answer") { waiting.number == "1" }
        var closed = false
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                service.answers([a, b], 2)
                wait("an answer arrives while a dialog is open", mode: .modalPanel) { waiting.number == "2" }
                let menu = menu(), before = service.asked.count
                waiting.fill(menu)
                waiting.opened()
                wait("the first answer for the menu", mode: .modalPanel) { service.asked.count > before + 1 }
                show(menu)
                wait("rows are told while a dialog is open", mode: .modalPanel) { service.asked[before...].contains([a.key, b.key]) }
                waiting.closed()
                closed = true
            }
        }
        wait("the end of the dialog") { closed }
        // A dialog or menu of our own is opened by later(). Given to soon() it would hold back what was
        // given to soon() in the same moment.
        var heard = 0, over = false
        later {
            wait("what was due together with the dialog", mode: .modalPanel) { heard == 2 }
            over = true
        }
        later { heard += 1 }
        later { soon { heard += 1 } }
        wait("the end of the second dialog") { over }
    }

    static let noon = Date(timeIntervalSince1970: 1_800_000_000)
    static let device = "com.apple.iohideventsystem.queue.tickle serviceID:100000abc service:AppleUserHIDEventService product:Example Mouse 4 M eventType:17"
    static func program(_ name: String) -> String { "com.apple.iohideventsystem.queue.tickle.nxevent service:IOHIDSystem pid:812 process:" + name }
    // What the system says at a moment, after this input. Its entry follows the input by 0.3 s.
    static func look(_ input: inout OwnerInput, _ events: [(at: Double, name: String)], at now: Double, entry: Bool = true, set: Double = 0) -> Bool {
        let last = events.last { $0.at <= now }, named = events.last { $0.at + 0.3 <= now }
        return input.look(counter: last.map { now - $0.at } ?? now + 5000, now: now, wall: noon + now + set) {
            entry ? named.map { [InputSlot(name: $0.name, start: noon + $0.at + 0.3 + set)] } ?? [] : []
        }
    }
    // Seconds since the owner's own last input. Programs type and click on this Mac too.
    static func input() {
        func idle(_ events: [(at: Double, name: String)], _ looks: [Double], entry: Bool = true) -> [Int] {
            var input = OwnerInput(start: 0)
            return looks.map { now in
                _ = look(&input, events, at: now, entry: entry)
                return Int((input.idle(now) ?? -1).rounded())
            }
        }
        same(idle([], [10, 250, 400]), [10, 250, 400], "nothing of his is known: the start of the app counts")
        same(idle([(-900, device)], [10]), [10], "input from before the start")
        same(idle([(100, device)], [99, 101, 103, 400]), [99, 1, 3, 300], "a device is his hand")
        same(idle([(100, program("made-up-helper"))], [101, 103, 400]), [101, 103, 400], "a program is not")
        same(idle([(100, program("UURemoteServer")), (200, program("logioptionsplus_agent"))], [101, 201, 203]), [1, 1, 3], "his remote desktop and the helper of his mouse are")
        same(idle([(100, program("UURemoteServer2")), (200, program("UURemoteServer of made-up-helper"))], [101, 201, 203]), [101, 201, 203], "another name is another program")
        same(idle([(100, device), (103, program("made-up-helper"))], [102, 104, 106]), [2, 4, 6], "a program after him")
        same(idle([(100, program("made-up-helper")), (103, device)], [102, 104, 106]), [102, 1, 3], "he after a program")
        same(idle([(100, program("made-up-helper")), (101, device)], [100.5, 102.5]), [101, 2], "he, a second after a program")
        // The entry follows the input. At 100.1 it still names the one before, and only the next look can tell.
        same(idle([(50, device), (100, program("made-up-helper"))], [52, 100.1, 102.1]), [2, 50, 52], "the entry is late, and it was a program")
        same(idle([(50, program("made-up-helper")), (100, device)], [52, 100.1, 102.1]), [52, 100, 2], "the entry is late, and it was him")

        // Without such an entry, as another system may have it, the counter of the system has to do. Not at
        // once: the entry of the first input after a pause may still be on its way.
        same(idle([(100, device), (200, device)], [100.5, 103, 105, 200.5, 203], entry: false), [101, 3, 5, 101, 3], "no entry: the counter")
        var typing: [(at: Double, name: String)] = []
        for n in 0..<100 { typing.append((Double(n), device)) }
        same(idle(typing, [2.5, 4.5, 6.5, 8.5], entry: false), [3, 3, 3, 3], "no entry while he goes on typing: one look late")
        // The entry is released some time after the display went to sleep.
        var input = OwnerInput(start: 0)
        _ = look(&input, [(100, program("made-up-helper"))], at: 101)
        _ = look(&input, [(100, program("made-up-helper"))], at: 1300, entry: false)
        _ = look(&input, [(100, program("made-up-helper"))], at: 1302, entry: false)
        same(input.idle(1302), 1302, "input that was put down to a program stays there when the entry goes")
        // There is none at first, and the first input after that comes from a program.
        input = OwnerInput(start: 0)
        _ = look(&input, [], at: 1100, entry: false)
        for now in [1101.1, 1102.1, 1104.1] { _ = look(&input, [(1101, program("made-up-helper"))], at: now) }
        same(input.idle(1104), 1104, "a program that types first after a long pause")
        // A counter that says nothing sensible, and no entry either: then the app cannot tell.
        for counter in [nil, Double.nan, .infinity, -1] as [Double?] {
            var input = OwnerInput(start: 0)
            _ = input.look(counter: counter, now: 100, wall: noon + 100) { [] }
            same(input.idle(100), nil, "no counter and no entry: \(counter.map { "\($0)" } ?? "none")")
            _ = input.look(counter: counter, now: 102, wall: noon + 102) { [InputSlot(name: device, start: noon + 101)] }
            same(input.idle(102), 1, "the entry alone is enough")
        }

        // The clock of the Mac is set while nobody touches it, and with the next input.
        for set in [-3600, 3600] as [Double] {
            var input = OwnerInput(start: 0)
            _ = look(&input, [(100, device)], at: 101)
            _ = look(&input, [(100, device)], at: 400, set: set)
            _ = input.look(counter: 300, now: 401, wall: noon + 401 + set) { [InputSlot(name: device, start: noon + 100.3)] }
            same(input.idle(401).map { $0.rounded() }, 301, "the clock was set by \(set) s")
        }

        // Set back right after his input. The entry is from the future then, and must not keep him there for an hour.
        var ahead = OwnerInput(start: 0)
        _ = ahead.look(counter: 5, now: 105, wall: noon + 105 - 3600) { [InputSlot(name: device, start: noon + 100.3)] }
        same(ahead.idle(500), 400, "an entry from the future")

        // The system is only asked for the entry when there was input since.
        var reads = 0, quiet = OwnerInput(start: 0)
        for now in stride(from: 2.0, to: 60, by: 2) {
            _ = quiet.look(counter: now - 1, now: now, wall: noon + now) { reads += 1; return [InputSlot(name: device, start: noon + 1.3)] }
        }
        same(reads, 1, "one input, one reading")

        // He comes back: said once, and only after half a minute without him. Not after less.
        func back(_ events: [(at: Double, name: String)], _ looks: [Double]) -> [Bool] {
            var input = OwnerInput(start: 0)
            return looks.map { look(&input, events, at: $0) }
        }
        same(back([(1, device), (400, device), (402, device)], [2, 399, 401, 403]), [false, false, true, false], "he is back after 400 s")
        same(back([(1, device), (30, device), (60, device), (62, device)], [2, 29, 31, 59, 61, 63]), [false, false, false, false, true, false], "29 s and 30 s without him")
        same(back([(1, device), (400, program("made-up-helper"))], [2, 399, 401, 403]), [false, false, false, false], "a program is no return")

        // What the power management answers, with what else is in there.
        let all: [[String: Any]] = [
            ["AssertType": "UserIsActive", "AssertName": device, "AssertStartWhen": noon],
            ["AssertType": "UserIsActive", "AssertName": "Wake Up Display", "AssertStartWhen": noon],
            ["AssertType": "UserIsActive", "AssertName": "com.apple.powermanagement.kernel.useractive", "AssertStartWhen": noon],
            ["AssertType": "PreventUserIdleSystemSleep", "AssertName": device, "AssertStartWhen": noon],
            ["AssertType": "UserIsActive", "AssertName": program("made-up-helper")], ["AssertType": 3], [:],
        ]
        same(inputSlots(all), [InputSlot(name: device, start: noon)], "only the entries about input, and only with a time")
    }

    // Programs that type while he is away, and while he works. Both were decided wrongly by a rule that
    // compared two ages instead of reading the name.
    static func crowded() {
        // The same numbers in every run.
        var seed: UInt64 = 20_270_101
        func random(_ low: Double, _ high: Double) -> Double {
            seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
            return low + (high - low) * Double(seed >> 33) / Double(UInt64(1) << 31)
        }
        func times(_ low: Double, _ high: Double, _ name: String) -> [(at: Double, name: String)] {
            var at = 0.0, found: [(at: Double, name: String)] = []
            while at < 10_800 { at += random(low, high); found.append((at, name)) }
            return found
        }
        func longest(_ events: [(at: Double, name: String)], from: Double) -> (least: Double, most: Double) {
            let events = events.sorted { $0.at < $1.at }
            var input = OwnerInput(start: 0), least = Double.infinity, most = 0.0, n = 0
            for now in stride(from: lookPace, to: 10_800, by: lookPace) {
                while n < events.count, events[n].at <= now { n += 1 }
                _ = look(&input, Array(events[max(0, n - 12)..<n]), at: now)
                guard now >= from, let idle = input.idle(now) else { continue }
                least = min(least, idle)
                most = max(most, idle)
            }
            return (least, most)
        }
        for _ in 0..<10 {
            let alone = longest(times(1.5, 4, program("made-up-helper")), from: 300)
            check(alone.least >= 300, "nobody is there for three hours, and a program works: idle \(alone.least) s")
            // One event, a key that goes down and up, half a second of the mouse. A program this busy hides many
            // single ones, and a look every two seconds finds too few of them.
            for parts in [[0], [0, 0.08], [0, 0.1, 0.2, 0.3, 0.4]] {
                let touches = times(5, 25, device).flatMap { touch in parts.map { (at: touch.at + $0, name: touch.name) } }
                let both = longest(touches + times(0.5, 2, program("made-up-helper")), from: 0)
                check(both.most < 300, "he reads and a program works: idle \(both.most) s with touches of \(parts.count)")
            }
        }
    }

    static func screen() {
        func locked(_ session: [String: Any]?, _ asleep: Bool = false) -> Bool { screenLocked(session: session, asleep: asleep) }
        let open: [String: Any] = ["kCGSSessionOnConsoleKey": 1, "kCGSessionLoginDoneKey": 1]
        same(locked(open), false, "his session, on the screen and not locked")
        same(locked(open, true), true, "the display is asleep")
        same(locked(nil), true, "no session at all")
        same(locked(open.merging(["CGSSessionScreenIsLocked": 1]) { $1 }), true, "locked")
        same(locked(open.merging(["CGSSessionScreenIsLocked": 0]) { $1 }), false, "said to be not locked")
        same(locked(open.merging(["kCGSSessionOnConsoleKey": 0]) { $1 }), true, "another user has the screen")
        same(locked(["kCGSessionLoginDoneKey": 1]), true, "not known to have the screen")
    }
    @MainActor static func presence() {
        let mac = Mac(), watch = OwnerWatch(system: mac, every: 3600)
        var asked = 0
        watch.changed = { asked += 1 }
        watch.start()
        func said() -> [String] {
            let report = watch.report()
            return [report.idle.map { String(Int($0.rounded())) } ?? "-", report.locked.map(String.init) ?? "-"]
        }
        mac.pass(40)
        same(said(), ["40", "false"], "he started the app, and did nothing since")
        mac.input()
        same(said(), ["1", "false"], "each report looks for itself")

        // The screen is locked. What the system answers then may be from a moment before.
        for (gone, back) in [(OwnerEvent.locked, OwnerEvent.unlocked), (.slept, .woke), (.left, .returned)] {
            asked = 0
            mac.says(gone)
            same([String(asked)] + said(), ["1", "1", "true"], "\(gone): told at once, and by the event itself")
            same(said()[1], "true", "\(gone): a second question right after it")
            mac.pass(4)
            watch.look()
            same([String(asked), said()[1]], ["1", "true"], "\(gone): and no other")
            mac.says(back)
            same([String(asked), said()[1]], ["2", "false"], "\(back): told at once")
            mac.input()
            _ = said()
        }
        // The word of an event does not hold for ever. The system itself has to say the same.
        for (locked, later) in [(true, "true"), (false, "false")] {
            mac.says(.locked)
            mac.locked = locked
            mac.pass(11)
            same(said()[1], later, "the system says \(locked)")
            mac.locked = false
            _ = said()
        }
        // An event that comes before the system knows, or that never comes.
        mac.locked = true
        _ = said()
        asked = 0
        mac.says(.unlocked)
        same([String(asked), said()[1]], ["1", "true"], "unlocked, and the system does not know it yet")
        watch.look()
        same(asked, 1, "nothing new")
        mac.locked = false
        watch.look()
        same([String(asked), said()[1]], ["2", "false"], "told as soon as it does")
        mac.locked = true
        watch.look()
        same([String(asked), said()[1]], ["3", "true"], "a lock without an event")
        mac.locked = false
        _ = said()

        // Back after half a minute and more: nobody waits for the next question of the timer. He may have
        // answered on a phone in that time, and that alone counts as away.
        asked = 0
        mac.input()
        watch.look()
        mac.pass(29)
        mac.input()
        watch.look()
        same(asked, 0, "he was there all the time")
        mac.pass(30)
        watch.look()
        mac.input()
        watch.look()
        watch.look()
        same([String(asked), said()[0]], ["1", "1"], "told at once, after 30 s")
        asked = 0
        mac.pass(400)
        watch.look()
        mac.input(program("made-up-helper"))
        watch.look()
        same([String(asked), said()[0]], ["0", "401"], "a program is no return")
        mac.pass(2)
        mac.input()
        watch.look()
        watch.look()
        same([String(asked), said()[0]], ["1", "1"], "told at once, and once")
        mac.pass(400)
        _ = said()
        mac.input()
        same([said()[0], String(asked)], ["1", "1"], "found by a question: that one tells it already")

        // By itself, also while a menu or a dialog of ours is open.
        let other = Mac(), often = OwnerWatch(system: other, every: 0.02)
        var heard = 0
        often.changed = {
            heard += 1
            _ = often.report()
        }
        often.start()
        _ = often.report()
        for (n, mode) in [RunLoop.Mode.default, .eventTracking, .modalPanel].enumerated() {
            other.locked.toggle()
            wait("a look in \(mode.rawValue)", mode: mode) { heard == n + 1 }
        }
    }

    // What one notification says, for all that is due at the same moment.
    static func reminder() {
        let asks = item("账本对账", "question", line: "三处差异", ask: "先改哪处？", at: 2), hidden = item("行情", "question", ask: "…", source: "omp", at: 3)
        let failed = item("", "failed", line: "额度用完", at: 1)
        func says(_ keys: [String], _ items: [WaitingItem]) -> [[String]] {
            [PocketLanguage.zh, .en].map {
                let reminder = Reminder(keys, WaitingAnswer(items: items, count: 9, notes: []), $0)
                return [reminder.title, reminder.body, reminder.about ?? "-"]
            }
        }
        let all = [hidden, asks, failed]
        same(says([asks.key], all), [["Codex · 账本对账", "先改哪处？", asks.key], ["Codex · 账本对账", "先改哪处？", asks.key]], "one: whose it is and what its row says")
        same(says([failed.key], all), [["Codex", "失败：额度用完", failed.key], ["Codex", "Failed: 额度用完", failed.key]], "one without a name")
        same(says([hidden.key], all), [["OMP · 行情", "有问题要问你", hidden.key], ["OMP · 行情", "Has a question for you", hidden.key]], "a hidden question stays hidden")
        same(says([failed.key, asks.key], all), [["有 2 个会话在等你", "Codex · 账本对账", "-"], ["2 sessions are waiting for you", "Codex · 账本对账", "-"]], "several are one, and the newest is named")
        // The list ends at twelve rows, and what is due is the oldest.
        same(says([asks.key, "k13", "k14"], all), [["有 3 个会话在等你", "Codex · 账本对账", "-"], ["3 sessions are waiting for you", "Codex · 账本对账", "-"]], "a due row without words only counts")
        // It names no reply, so nobody can have seen which one it was.
        same(says(["k13"], all), [["有 1 个会话在等你", "", "-"], ["1 session is waiting for you", "", "-"]], "one that has no words at all")

        // A notification goes when nothing of it waits any more.
        func over(_ keys: [String], _ items: [WaitingItem], _ total: Int?) -> Bool {
            nothingLeft(of: keys, in: WaitingAnswer(items: items, count: 0, notes: [], total: total))
        }
        let a = item("a"), b = item("b"), seen = item("b", seen: true)
        same([over([a.key], [a, b], 2), over([b.key], [a, seen], 2), over([a.key, b.key], [a, seen], 2)], [false, true, false], "seen")
        same([over(["gone"], [a], 1), over(["gone", b.key], [a, seen], 2), over(["gone", a.key], [a], 1)], [true, true, false], "gone")
        // Thirteen wait, and the one that is due is the thirteenth. It is not gone.
        same([over(["gone"], [a], 2), over(["gone"], [a], nil)], [false, false], "not in a list that is not all of it")
    }

    // `allowed` has to mean that something appears. Otherwise a reminder counts as given and was none.
    static func permission() {
        for (status, alert, style, state) in [
            (.notDetermined, .enabled, .banner, .unknown), (.notDetermined, .disabled, .none, .unknown), (.denied, .enabled, .banner, .denied),
            (.authorized, .enabled, .banner, .allowed), (.authorized, .enabled, .alert, .allowed), (.authorized, .enabled, .none, .denied),
            (.authorized, .disabled, .banner, .denied), (.authorized, .notSupported, .banner, .denied), (.provisional, .enabled, .banner, .denied),
        ] as [(UNAuthorizationStatus, UNNotificationSetting, UNAlertStyle, NotifyState)] {
            same(notifyState(status, alert: alert, style: style), state, "what the system settings mean: \(status.rawValue) \(alert.rawValue) \(style.rawValue)")
        }
    }

    // What the system gets. These are plain objects: the notification centre itself is never asked for here.
    static func request() {
        let one = "9dd11dd7-1737-c3c0-2949-3faa440e9d54", two = "00000000-1737-c3c0-2949-3faa440e9d54"
        let row = WaitingItem(key: one, source: "codex", name: "a", state: "finished", at: 0, line: "三处差异", seen: false)
        let single = Reminder([one], WaitingAnswer(items: [row], count: 1, notes: []), .zh), several = Reminder([two, one], WaitingAnswer(items: [row], count: 1, notes: []), .zh)
        for reminder in [single, several] {
            let request = reminder.request, content = request.content
            same([request.identifier, content.title, content.body], [reminder.keys[0], reminder.title, reminder.body], "its words, under its newest key")
            check(request.trigger == nil && content.sound == nil && content.badge == nil && content.subtitle.isEmpty && content.attachments.isEmpty, "at once, without a sound or a badge")
            // Without the category the system keeps to itself that it was dismissed.
            same([content.categoryIdentifier, String(Reminder.category.options.contains(.customDismissAction))], [Reminder.category.identifier, "true"], "a dismissal is told")
            let read = Reminder.keys(content.userInfo)
            same([read.keys, read.about.map { [$0] } ?? []], [reminder.keys, reminder.about.map { [$0] } ?? []], "after a start of the app the keys are read again")
        }
        for odd in [[:], ["keys": "x"], ["keys": [1]], ["keys": ["x", one.uppercased(), one + "0", "", "../" + one]], ["about": "x"]] as [[AnyHashable: Any]] {
            let read = Reminder.keys(odd)
            check(read.keys.isEmpty && read.about == nil, "nothing that the service would refuse: \(odd)")
        }
    }

    // What the app really asks. It needs no permission and shows nothing. The notification centre itself is
    // left out: the system ends a program without a bundle that asks for it.
    @MainActor static func system() {
        let mac = MacSystem(), before = mac.steady
        usleep(20_000)
        check((0.02..<5).contains(mac.steady - before), "a clock in seconds")
        check(abs(mac.wall.timeIntervalSinceNow) < 1, "the time of day")
        // The entries as the system really has them. One is of this process, held for this moment only: it is called
        // as the owner's input and is none, by its type.
        let called = device + " of test \(getpid())", held = ProcessInfo.processInfo.beginActivity(options: .idleSystemSleepDisabled, reason: called)
        let all = mac.entries
        ProcessInfo.processInfo.endActivity(held)
        var own = all.filter { $0["AssertName"] as? String == called }
        same([own.count, inputSlots(all).filter { $0.name == called }.count], [1, 0], "what this process does is listed, and is no input")
        // Had it the type, it would be taken: the fields have the names and the kinds that the choice reads.
        own[0]["AssertType"] = "UserIsActive"
        let taken = inputSlots(own)
        same(taken.map(\.name), [called], "an entry of the system can be read")
        check(abs(taken[0].start.timeIntervalSince(mac.wall)) < 5, "with the time of its start")
        // There may be none on a computer that nobody touches.
        wait("the same entries, chosen") { mac.slots == inputSlots(mac.entries) }
        check(mac.slots.allSatisfy { $0.start <= mac.wall + 1 }, "the entries about input, if there are any")
        _ = (mac.counter, mac.locked)
        // A computer that runs tests may have no screen. The events are only those of this process.
        var heard: [OwnerEvent] = []
        mac.listen { heard.append($0) }
        for name in [NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification, NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            NSWorkspace.shared.notificationCenter.post(name: name, object: nil)
        }
        same(heard, [.slept, .woke, .left, .returned], "the display, and another user")
        // The lock comes from another program. AppKit keeps such news back for an app that is not in front.
        let name = "local.pocket.menu-test." + UUID().uuidString, far = MacSystem(lock: [name: .locked]), news = DistributedNotificationCenter.default()
        heard = []
        far.listen { heard.append($0) }
        news.suspended = true
        news.postNotificationName(Notification.Name(name), object: nil, userInfo: nil, deliverImmediately: false)
        wait("the lock is heard at once") { heard == [.locked] }
        news.suspended = false
        same(["com.apple.screenIsLocked", "com.apple.screenIsUnlocked"].map { MacSystem.lock[$0] }, [.locked, .unlocked], "the names for the lock, which no header has")

        // A method with a wrong name would just never be called.
        for method in [#selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:willPresent:withCompletionHandler:)), #selector(UNUserNotificationCenterDelegate.userNotificationCenter(_:didReceive:withCompletionHandler:))] {
            check(CentreEar.instancesRespond(to: method), "\(method)")
        }
        same(CentreEar.presented, [.banner, .list], "displayed also while the app is in front")
        let key = "9dd11dd7-1737-c3c0-2949-3faa440e9d54"
        same([UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier, "x"].map { ReminderAnswer(action: $0, ["about": key]) },
             [ReminderAnswer(act: .click, about: key), ReminderAnswer(act: .dismissal, about: key), ReminderAnswer(act: .other, about: key)], "what he did with it")
    }

    // The whole of it, put together as in the app.
    @MainActor final class Bench {
        let service = Service(), mac = Mac(), centre = Centre()
        private(set) var parts: WaitingParts!
        init(every: TimeInterval = 3600, _ state: NotifyState = .allowed, language: PocketLanguage = .zh) {
            centre.state = state
            parts = WaitingParts(system: mac, centre: centre, every: every, grace: 0.1, language: { language }, ask: { [service] in service.ask($0) }, set: { [service] in service.set($0) })
        }
        // What the service says from now on.
        func says(_ items: [WaitingItem], due: [String], total: Int? = nil, reminds: Bool? = true) {
            service.says(.answer(WaitingAnswer(items: items, count: items.count, notes: [], total: total ?? items.count, minutes: 15, remind: due, reminds: reminds)))
        }
        // Until nothing follows any more from what was asked and answered. All of it goes through the run loop.
        func settle() {
            var quiet = 0
            while quiet < 10 {
                if !RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.002)) { usleep(1000) }
                quiet = parts.waiting.asking ? 0 : quiet + 1
            }
        }
        // One more question and its answer, and what follows from it.
        func poll(line: UInt = #line) {
            settle()
            let before = service.questions.count
            parts.waiting.poll()
            settle()
            check(service.questions.count > before, "one more question", line: line)
        }
        var told: [[String]] { service.questions.map(\.shown) }
    }
    @MainActor static func reminding() {
        let a = item("a"), b = item("b")
        // What is said with the first questions of an app that has just started.
        let bench = Bench()
        bench.says([a], due: [])
        bench.parts.start()
        bench.settle()
        same(bench.service.questions.map { $0.owner.notify?.rawValue ?? "-" }, ["-", "allowed"], "what is not known is left out, and told as soon as it is")
        same(bench.service.questions.map(\.owner.locked), [false, false], "the lock")
        check(bench.service.questions.allSatisfy { $0.owner.idle == 0 }, "the start of the app counts as his input")
        bench.centre.state = .denied
        bench.poll()
        same(bench.service.questions.map { $0.owner.notify?.rawValue ?? "-" }, ["-", "allowed", "allowed", "denied"], "changed in the settings of the system")
        let before = bench.service.questions.count
        bench.mac.says(.locked)
        wait("the lock is told at once") { bench.service.questions.count > before }
        same(bench.service.questions.last!.owner.locked, true, "and by the event itself")
        bench.settle()
        same(bench.centre.added, [], "nothing was due")
        // Never asked for the permission: nothing would appear.
        let never = Bench(.unknown)
        never.says([a], due: [a.key])
        never.parts.start()
        never.settle()
        never.poll()
        same(never.centre.added, [], "nothing is displayed before the owner has allowed it")

        // A question from before the lock is on its way. Another one follows it.
        bench.mac.says(.unlocked)
        bench.settle()
        let count = bench.service.questions.count
        bench.service.hold(true)
        bench.parts.waiting.poll()
        wait("the question from before") { bench.service.questions.count == count + 1 }
        bench.mac.says(.locked)
        bench.service.hold(false)
        wait("the question after it") { bench.service.questions.count == count + 2 }
        same(bench.service.questions.suffix(2).map(\.owner.locked), [false, true], "the last word is the lock")

        // 2.14 sends these fields too. It never reminds, and what is in them means nothing.
        for reminds in [nil, false] as [Bool?] {
            let old = Bench()
            old.says([a, b], due: [a.key], reminds: reminds)
            old.parts.start()
            old.settle()
            old.poll()
            same([old.centre.added.count, old.told.flatMap { $0 }.count], [0, 0], "no notification with a service that does not remind")
        }
    }
    @MainActor static func displaying() {
        let a = item("a", line: "三处差异"), b = item("b"), c = item("c")
        let bench = Bench()
        bench.says([a, b], due: [a.key])
        bench.parts.start()
        wait("the reminder") { bench.centre.added.count == 1 }
        same(bench.centre.added[0], Reminder([a.key], WaitingAnswer(items: [a, b], count: 2, notes: []), .zh), "what it says")
        bench.settle()
        // This service goes on offering it. It is told by the timer then, and not in a circle without a pause.
        let told = bench.told
        same(told.last, [a.key], "told at once")
        bench.settle()
        same(bench.told.count, told.count, "a key offered again after it was displayed waits for the timer")
        for _ in 0..<3 { bench.poll() }
        same(bench.centre.added.count, 1, "each key is displayed once")
        same(bench.told.count, told.count + 3, "one question for each turn of the timer")
        check(bench.told.suffix(2).allSatisfy { $0 == [a.key] }, "and told again as long as it is offered")
        // Two more become due. They are one notification, and the one from before is not in it.
        bench.says([c, a, b], due: [c.key, b.key, a.key])
        bench.poll()
        same(bench.centre.added.map(\.keys), [[a.key], [c.key, b.key]], "several are one")

        // Offered again while the system has not taken it yet.
        let slow = Bench()
        slow.says([a], due: [])
        slow.parts.start()
        slow.settle()
        slow.centre.hold()
        slow.says([a], due: [a.key])
        for _ in 0..<3 { slow.poll() }
        same([slow.centre.added.count, slow.told.flatMap { $0 }.count], [1, 0], "once, and nothing is told before the system has taken it")
        slow.centre.release()
        wait("then it is told") { slow.told.last == [a.key] }

        // The system does not take it. Nothing appeared, so nothing is told, and the next turn tries again.
        let refused = Bench()
        refused.centre.refuses = true
        refused.says([a], due: [])
        refused.parts.start()
        refused.settle()
        refused.says([a], due: [a.key])
        refused.poll()
        same([refused.centre.added.count, refused.told.flatMap { $0 }.count], [1, 0], "what the system refuses is not confirmed")
        refused.centre.refuses = false
        refused.poll()
        same(refused.centre.added.count, 2, "tried again")
        same(refused.told.last, [a.key], "and told")
        refused.centre.state = .denied
        refused.poll()
        refused.says([b], due: [b.key])
        refused.poll()
        same(refused.centre.added.count, 2, "nothing is displayed without the permission")

        // Switched off in the settings of the system, or forgotten by it, since the question. It may take a reminder
        // then all the same, and nothing appears.
        for state in [NotifyState.denied, .unknown] {
            let off = Bench()
            off.says([a], due: [])
            off.parts.start()
            off.settle()
            off.says([a], due: [a.key])
            let before = off.service.questions.count
            off.service.hold(true)
            off.parts.waiting.poll()
            wait("the question") { off.service.questions.count == before + 1 }
            // By now the app knows the answer of the system to this question.
            lull()
            off.centre.state = state
            off.service.hold(false)
            off.settle()
            same([off.centre.added.count, off.told.flatMap { $0 }.count], [0, 0], "\(state): not displayed, and not told")
            same(off.service.questions.last?.owner.notify, state, "the service hears that it cannot be")
            off.centre.state = .allowed
            off.poll()
            off.poll()
            same(off.centre.added.map(\.keys), [[a.key]], "displayed when it is allowed again")
            same(off.told.last, [a.key], "and told")
        }
        // Pocket is stopped from the menu while the system is asked. Nobody would take the reminder away then.
        let gone = Bench()
        gone.says([a], due: [])
        gone.parts.start()
        gone.settle()
        gone.centre.looked = { gone.parts.reminders.clear() }
        gone.says([a], due: [a.key])
        gone.poll()
        same([gone.centre.added.count, gone.told.flatMap { $0 }.count], [0, 0], "taken away before the system had it")
        gone.centre.looked = {}
        gone.poll()
        same(gone.centre.added.count, 1, "and displayed when it is still due later")
    }
    // The service goes away with a reminder on the screen.
    @MainActor static func kept() {
        let a = item("a"), b = item("b"), bench = Bench()
        bench.says([a], due: [])
        bench.parts.start()
        bench.settle()
        bench.service.says(.answer(WaitingAnswer(items: [a, b], count: 2, notes: [], total: 2, remind: [a.key], reminds: true)), .later)
        bench.poll()
        for _ in 0..<2 { bench.poll() }
        same(bench.told.suffix(3), [[a.key], [a.key], [a.key]], "told until the service has it")
        same(bench.centre.removed, [], "a service that does not answer is no reason to take a reminder away")
        bench.says([a, b], due: [])
        bench.poll()
        bench.poll()
        same(bench.told.suffix(2), [[a.key], []], "and not after that")

        // The app starts again. What is displayed already counts, and nothing is displayed before that is known.
        let again = Bench()
        again.centre.old = [(id: a.key, keys: [a.key])]
        again.centre.hold()
        again.says([a, b], due: [b.key, a.key])
        again.parts.start()
        again.settle()
        again.poll()
        same([again.centre.added.count, again.told.flatMap { $0 }.count], [0, 0], "nothing before the list is back")
        again.centre.release()
        wait("the one that is new") { again.centre.added.count == 1 }
        same(again.centre.added[0].keys, [b.key], "the other one is there already")
        again.poll()
        again.poll()
        same(Set(again.told.last!), [a.key, b.key], "and the service hears of both")
    }
    // What he looks at is no news.
    @MainActor static func front() {
        let a = item("a"), b = item("b"), bench = Bench(), menu = menu()
        bench.says([a, b], due: [])
        bench.parts.start()
        bench.settle()
        bench.says([a, b], due: [b.key, a.key])
        bench.parts.waiting.fill(menu)
        let views = menu.items.map(\.view)
        bench.parts.waiting.opened()
        bench.settle()
        same(bench.centre.added, [], "a row in the open menu is not reminded of")
        check(zip(menu.items, views).allSatisfy { $0.view === $1 }, "an answer that differs only in what is due leaves the rows alone")
        show(menu)
        bench.settle()
        bench.parts.waiting.closed()
        same(bench.service.asked.last, [a.key, b.key], "seen")
        // The next answer is from before the service heard of it.
        let c = item("c")
        bench.says([c, a, b], due: [])
        bench.poll()
        bench.says([c, a, b], due: [c.key])
        let count = bench.service.questions.count
        bench.service.hold(true)
        bench.parts.waiting.poll()
        wait("a question on its way") { bench.service.questions.count == count + 1 }
        bench.parts.waiting.fill(menu)
        bench.parts.waiting.opened()
        show(menu)
        bench.parts.waiting.closed()
        bench.service.says(.answer(WaitingAnswer(items: [c], count: 1, notes: [], total: 1, remind: [c.key], reminds: true)), .answer(WaitingAnswer(items: [], count: 0, notes: [], total: 0, remind: [], reminds: true)))
        bench.service.hold(false)
        bench.settle()
        same([bench.centre.added.count, bench.service.asked.last?.contains(c.key) == true ? 1 : 0], [0, 1], "looked at while the answer was on its way")

        // A menu that was filled and never opened, as AppKit does to look for a key.
        let idle = Bench(), unopened = MenuTest.menu()
        idle.says([a], due: [])
        idle.parts.start()
        idle.settle()
        idle.parts.waiting.fill(unopened)
        idle.says([a], due: [a.key])
        idle.poll()
        same(idle.centre.added.count, 1, "a row in a menu that is not open is in front of nobody")

        // A row that the menu has no place for.
        let crowd = Bench(), rows = (0..<9).map { item("\($0)") }, full = MenuTest.menu()
        crowd.says(rows, due: [])
        crowd.parts.start()
        crowd.settle()
        crowd.says(rows, due: [rows[8].key, rows[7].key])
        crowd.parts.waiting.fill(full)
        crowd.parts.waiting.opened()
        crowd.settle()
        same(crowd.centre.added.map(\.keys), [[rows[8].key]], "the ninth is not in the menu")
        crowd.parts.waiting.closed()

        // While a dialog of ours is open the system may ask the app in vain whether to display anything.
        let busy = Bench()
        var dialog = true
        busy.parts.reminders.dialog = { dialog }
        busy.says([a], due: [a.key])
        busy.parts.start()
        busy.settle()
        busy.poll()
        same(busy.centre.added, [], "not while a dialog of ours is open")
        dialog = false
        busy.poll()
        same(busy.centre.added.count, 1, "but after it")
    }
    // A notification goes when nobody has to see it any more.
    @MainActor static func settled() {
        let a = item("a"), b = item("b"), bench = Bench()
        bench.centre.old = [(id: "old", keys: [b.key, "z"])]
        bench.says([a, b], due: [a.key], total: 13)
        bench.parts.start()
        wait("the reminder") { bench.centre.added.count == 1 }
        bench.settle()
        bench.says([item("b", seen: true)], due: [], total: 13)
        bench.poll()
        same(bench.centre.removed, [], "not in the list, and the list is not all of it")
        bench.service.says(.later)
        bench.poll()
        bench.poll()
        same(bench.centre.removed, [], "the service is silent")
        bench.says([item("a", seen: true), b], due: [])
        bench.poll()
        same(bench.centre.removed, [a.key], "seen")
        // Two replies in one, and he has seen one of them. Pocket starts again and has looked at Codex only.
        let pair = Bench()
        pair.says([a, b], due: [a.key, b.key])
        pair.parts.start()
        wait("both in one") { pair.centre.added.count == 1 }
        pair.settle()
        pair.says([item("a", seen: true)], due: [])
        pair.poll()
        same(pair.centre.removed, [], "one was seen, and the other is only missing")
        pair.service.says(.answer(WaitingAnswer(items: [item("a", seen: true), item("b", seen: true)], count: 0, notes: [WaitingNote(source: "codex", reason: "failed")], total: 2, remind: [], reminds: true)))
        pair.poll()
        same(pair.centre.removed, [a.key], "both were seen, and that another source cannot be read changes nothing")
        // Pocket starts again: nothing is listed until it has looked. Then OMP cannot be read for a moment.
        func silent() {
            bench.service.says(.answer(WaitingAnswer(items: [], count: 0, notes: [WaitingNote(source: "omp", reason: "lsof")], total: 0, remind: [], reminds: true)))
            bench.poll()
        }
        bench.says([], due: [])
        bench.poll()
        bench.mac.pass(60)
        bench.poll()
        bench.says([b], due: [])
        bench.poll()
        bench.mac.pass(100)
        bench.says([], due: [])
        bench.poll()
        for _ in 0..<2 {
            silent()
            bench.mac.pass(300)
        }
        // The Mac sleeps, or the service is silent, between two answers without the reply.
        bench.says([], due: [])
        bench.poll()
        bench.mac.pass(3600)
        bench.poll()
        for _ in 0..<7 {
            bench.mac.pass(17)
            bench.poll()
        }
        same(bench.centre.removed, [a.key], "missing for a moment, or not known: it stays")
        bench.mac.pass(1)
        bench.poll()
        bench.poll()
        same(bench.centre.removed, [a.key, "old"], "gone for two minutes, and taken away once")

        // Stopped from the menu, and when the app ends.
        let c = item("c"), d = item("d")
        bench.says([c], due: [c.key])
        bench.poll()
        same(bench.centre.added.count, 2, "one more")
        bench.parts.reminders.clear()
        same(bench.centre.cleared, 1, "all of them")
        bench.says([], due: [])
        bench.poll()
        same(bench.centre.removed.count, 2, "there is none left to take away")
        // One that the system takes only after that.
        bench.centre.hold()
        bench.says([d], due: [d.key])
        bench.poll()
        bench.parts.reminders.clear()
        bench.centre.release()
        bench.settle()
        same(bench.centre.removed.last, d.key, "one that came too late goes too")

        // Missing while the system had not taken it yet, which it then refused. That says nothing about the next try.
        let twice = Bench()
        twice.says([], due: [])
        twice.parts.start()
        twice.settle()
        twice.centre.hold()
        twice.centre.refuses = true
        twice.says([a], due: [a.key])
        twice.poll()
        twice.says([], due: [])
        twice.poll()
        twice.centre.release()
        twice.settle()
        twice.centre.refuses = false
        twice.mac.pass(600)
        // Pocket starts again right after it: the next answer has nothing in it.
        twice.service.says(.answer(WaitingAnswer(items: [a], count: 1, notes: [], total: 1, remind: [a.key], reminds: true)), .answer(WaitingAnswer(items: [], count: 0, notes: [], total: 0, remind: [], reminds: true)))
        twice.poll()
        same([twice.centre.added.count, twice.parts.waiting.answer?.items.count], [2, 0], "refused once, and then displayed")
        same(twice.centre.removed, [], "the two minutes begin anew")
    }

    // An answer to a notification starts the app, or brings it to the front. That is no wish to start a
    // service that somebody has stopped.
    @MainActor static func starting() {
        func starts(_ cause: StartCause, _ answer: TimeInterval?) -> Bool { startsService(cause, at: 100, answer: answer) }
        same([starts(.launch(byNotification: false), nil), starts(.reopen, nil)], [true, true], "started or opened again by the owner")
        same([starts(.launch(byNotification: true), nil), starts(.launch(byNotification: true), 50)], [false, false], "the system says what started the app")
        for cause in [StartCause.launch(byNotification: false), .reopen] {
            same([97.9, 98, 99, 100, 101, 102, 102.1].map { starts(cause, $0) }, [true, false, false, false, false, false, true], "an answer within two seconds before or after, \(cause)")
        }

        func run(_ work: (Bench) -> Void) -> [Int] {
            let bench = Bench()
            var started = 0, skipped = 0
            bench.parts.login.start = { started += 1 }
            bench.parts.login.skipped = { skipped += 1 }
            bench.parts.prepare()
            work(bench)
            same(started, 0, "not before it is known what it was")
            lull()
            return [started, skipped]
        }
        let click = ReminderAnswer(act: .click), dismissal = ReminderAnswer(act: .dismissal, about: "k"), other = ReminderAnswer(act: .other)
        same(run { $0.parts.login.began(.launch(byNotification: false)) }, [1, 0], "the app was started")
        same(run { $0.parts.login.began(.launch(byNotification: true)) }, [0, 1], "a notification started the app")
        same(run { $0.parts.login.began(.reopen) }, [1, 0], "opened again")
        for answer in [click, dismissal, other] {
            same(run {
                $0.parts.login.began(.launch(byNotification: false))
                $0.centre.answered(answer)
            }, [0, 1], "a launch without a sign, and then \(answer.act)")
            same(run {
                $0.parts.login.began(.reopen)
                $0.centre.answered(answer)
            }, [0, 0], "opened again by \(answer.act)")
            same(run {
                $0.centre.answered(answer)
                $0.parts.login.began(.reopen)
            }, [0, 0], "\(answer.act), and then opened again")
        }
        same(run {
            $0.centre.answered(click)
            $0.mac.pass(3)
            $0.parts.login.began(.reopen)
        }, [1, 0], "a click some time ago")
    }
    @MainActor static func answering() {
        let a = item("a"), bench = Bench()
        var opened: [String] = []
        bench.parts.open = { opened.append("open") }
        bench.parts.prepare()
        bench.says([a], due: [])
        bench.parts.start()
        bench.settle()
        let before = bench.service.questions.count
        bench.centre.answered(ReminderAnswer(act: .click, about: a.key))
        same(opened, [], "not while the system waits for the end of its own call")
        wait("the menu opens") { opened == ["open"] }
        bench.centre.answered(ReminderAnswer(act: .other, about: a.key))
        bench.centre.answered(ReminderAnswer(act: .dismissal))
        bench.settle()
        same([opened.count, bench.service.questions.count - before], [1, 0], "a click has seen nothing yet, and neither has a dismissal of several")
        bench.centre.answered(ReminderAnswer(act: .dismissal, about: a.key))
        wait("a dismissal of one is a look at it") { bench.service.asked.last == [a.key] }
        same(opened.count, 1, "and opens nothing")

        // A click of the program on the icon may open the menu, now or a moment later, or may not.
        func open(_ click: @escaping (_ opened: @escaping @MainActor () -> Void) -> Void) -> [Int] {
            var openings = 7, popped = 0
            openMenu({ openings }, click: { click { openings += 1 } }, popUp: { popped += 1 })
            let end = Date().addingTimeInterval(0.5)
            while Date() < end { RunLoop.main.run(mode: .default, before: end) }
            return [openings - 7, popped]
        }
        same(open { $0() }, [1, 0], "it opens the menu")
        same(open { opened in later(0.1) { opened() } }, [1, 0], "a moment later")
        same(open { _ in }, [0, 1], "it does not: the same menu at the pointer")

        // The openings that count are those of a person.
        let menu = menu()
        same(bench.parts.waiting.openings, 0, "not opened yet")
        bench.parts.waiting.opened()
        bench.parts.waiting.opened()
        same(bench.parts.waiting.openings, 1, "a program that reads the open menu does not open it")
        _ = menu
    }
    @MainActor static func choices() {
        same([nil, 5, 15, 30, 60].map(minutesChoices), Array(repeating: [nil, 5, 15, 30, 60], count: 5), "the choices for minutes")
        same([7, 20, 120].map(minutesChoices), [[nil, 5, 7, 15, 30, 60], [nil, 5, 15, 20, 30, 60], [nil, 5, 15, 30, 60, 120]], "a value from the command line has its own line")

        func answer(_ minutes: Int?, _ reminds: Bool? = true) -> WaitingPoll { .answer(WaitingAnswer(items: [], count: 0, notes: [], total: 0, minutes: minutes, remind: [], reminds: reminds)) }
        // The entries as somebody finds them who opens the menu after this answer.
        func entries(_ poll: WaitingPoll, _ state: NotifyState, _ language: PocketLanguage = .zh) -> [String] {
            let bench = Bench(state, language: language), menu = MenuTest.menu()
            bench.parts.entries.add(to: menu)
            bench.service.says(poll)
            bench.parts.prepare()
            bench.parts.fill(menu)
            same(menu.items.filter { !$0.isHidden && $0.view == nil }.count, 2, "nothing of it before the first answer")
            bench.parts.start()
            bench.settle()
            bench.parts.fill(menu)
            return menu.items.filter { !$0.isHidden && $0.view == nil && !$0.isSeparatorItem }.dropFirst(2).map { entry -> String in
                guard let options = entry.submenu?.items else { return entry.title }
                let titles = options.map { ($0.state == .on ? "*" : "") + $0.title }
                return entry.title + ": " + titles.joined(separator: ", ")
            }
        }
        same(entries(answer(15), .allowed), ["提醒: 关闭, 5 分钟, *15 分钟, 30 分钟, 60 分钟"], "the submenu")
        same(entries(answer(nil), .allowed, .en), ["Reminders: *Off, 5 minutes, 15 minutes, 30 minutes, 60 minutes"], "off")
        same(entries(answer(20), .allowed, .en), ["Reminders: Off, 5 minutes, 15 minutes, *20 minutes, 30 minutes, 60 minutes"], "another value")
        for state in [NotifyState.unknown, .denied] {
            same(entries(answer(15), state), ["提醒: 关闭, 5 分钟, *15 分钟, 30 分钟, 60 分钟", "开启系统通知…"], "the permission is missing: \(state)")
            same(entries(answer(nil), state, .en), ["Reminders: *Off, 5 minutes, 15 minutes, 30 minutes, 60 minutes"], "reminders are off: nobody needs the permission")
        }
        same(entries(answer(15), .unknown, .en).last, "Turn on notifications…", "in English")
        for poll in [answer(15, nil), answer(15, false), .later, .older, .strange] { same(entries(poll, .unknown), [], "a service that does not remind, or does not answer") }

        // Chosen, and told to the service on its own route.
        let bench = Bench(.unknown), menu = menu()
        bench.parts.entries.add(to: menu)
        bench.parts.prepare()
        bench.service.says(answer(15))
        bench.parts.start()
        bench.settle()
        bench.parts.fill(menu)
        let chooser = menu.items[2], permission = menu.items[3]
        func press(_ entry: NSMenuItem) { check(NSApp.sendAction(entry.action!, to: entry.target, from: entry), "the entry does something: \(entry.title)") }
        var refused = 0
        bench.parts.refused = { refused += 1 }
        bench.service.replies(.holds(30))
        bench.service.says(answer(30))
        press(chooser.submenu!.items[3])
        wait("the new value is asked for") { bench.parts.waiting.answer?.minutes == 30 }
        bench.parts.fill(menu)
        same([chooser.submenu!.items[3].state == .on, refused == 0], [true, true], "and ticked")
        // The terminal may have changed it since the menu was filled. So the service hears this too.
        press(chooser.submenu!.items[3])
        wait("the same value again") { bench.service.chosen == [30, 30] }
        bench.service.replies(.holds(nil))
        press(chooser.submenu!.items[0])
        wait("off") { bench.service.chosen == [30, 30, nil] }
        bench.service.replies(.refused)
        press(chooser.submenu!.items[1])
        wait("the owner hears that nothing was changed") { refused == 1 }
        same([bench.service.chosen.last, bench.service.onMain ? 1 : 0], [5, 0], "asked, and never on the main thread")

        // The permission: the question of the system, and after a refusal its settings.
        let before = bench.service.questions.count
        press(permission)
        same([bench.centre.asked, bench.centre.settings], [1, 0], "never asked: the system asks")
        bench.centre.state = .allowed
        wait("allowed, and told at once") { bench.service.questions.count > before && bench.service.questions.last?.owner.notify == .allowed }
        bench.parts.fill(menu)
        same(permission.isHidden, true, "then the entry goes")
        bench.centre.state = .denied
        bench.poll()
        bench.parts.fill(menu)
        same(permission.isHidden, false, "and comes back")
        press(permission)
        same([bench.centre.asked, bench.centre.settings], [1, 1], "refused: the settings of the system")

        // An open menu that another program reads is not changed under the pointer.
        bench.parts.fill(menu)
        bench.parts.waiting.opened()
        bench.centre.state = .allowed
        bench.poll()
        let lines = chooser.submenu!.items
        bench.parts.fill(menu)
        same([permission.isHidden, zip(lines, chooser.submenu!.items).allSatisfy { $0 === $1 }], [false, true], "an open menu stays as it is")
        bench.parts.waiting.closed()
        bench.parts.fill(menu)
        same(permission.isHidden, true, "the next one is right")
    }
    // The paces of the app itself. Every other test brings its own.
    @MainActor static func paces() {
        let mac = Mac(), service = Service(), parts = WaitingParts(system: mac, centre: Centre(), ask: { service.ask($0) }, set: { service.set($0) })
        same([parts.owner.every, parts.waiting.every], [lookPace, questionPace], "the app has these paces")
        same(lookPace, 1, "a look every second")
        // The timer may come a tenth late.
        check(3 * questionPace * 1.1 <= 90, "three questions in the 90 s after which the service counts the app as gone")
        func now() -> TimeInterval { ProcessInfo.processInfo.systemUptime }
        var started = 0.0
        parts.login.start = { started = now() }
        parts.start()
        wait("the first questions") { service.questions.count == 2 && !parts.waiting.asking }
        let began = now()
        mac.locked = true
        parts.login.began(.reopen)
        wait("the look at the lock") { service.questions.last?.owner.locked == true }
        check(now() - began < 4, "looked at by its own timer")
        wait("the login") { started > 0 }
        check(started - began >= 1.9, "an answer to a notification has two seconds to come")
    }
}

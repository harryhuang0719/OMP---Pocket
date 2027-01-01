import AppKit
import Foundation

// "Waiting for you": the sessions whose latest reply waits for the owner. The service
// decides who waits and what counts as seen. This file asks it and draws the answer.
struct WaitingItem: Decodable, Equatable, Sendable {
    let key: String
    let source: String
    let name: String
    let state: String
    let at: Double
    var line: String?
    var ask: String?
    let seen: Bool
}

struct WaitingNote: Decodable, Equatable, Sendable {
    let source: String
    let reason: String
}

struct WaitingAnswer: Decodable, Equatable, Sendable {
    let items: [WaitingItem]
    let count: Int
    let notes: [WaitingNote]
    // All rows, seen or not, with or without a place among the items. An older service does not say it.
    var total: Int?
    // After how many minutes the service reminds. Nil stands for off and for a service that does not say it.
    var minutes: Int?
    // The keys to remind of on this Mac now, the newest first.
    var remind: [String]?
    // 2.14 sends the two above as well and never reminds. Only this says that the service does.
    var reminds: Bool?
    var reminding: Bool { reminds == true }
    // What the section shows of it, and nothing else.
    func looks(like other: WaitingAnswer?) -> Bool {
        other.map { $0.items == items && $0.count == count && $0.notes == notes && $0.total == total } == true
    }
}

// What the app can tell about the owner. What it cannot tell is nil and is left out of the
// question: the service must not take a guess for an observation.
enum NotifyState: String, Encodable, Sendable { case allowed, denied, unknown }
struct OwnerReport: Equatable, Sendable {
    // Seconds since his last input.
    var idle: Double?
    var locked: Bool?
    var notify: NotifyState?
}
struct WaitingQuestion: Encodable, Equatable, Sendable {
    var owner = OwnerReport()
    // Keys of rows that were on the screen, and of reminders that were displayed.
    var drawn: [String] = []
    var shown: [String] = []

    private enum Name: CodingKey { case idle, locked, notify, drawn, shown }
    func encode(to encoder: Encoder) throws {
        var out = encoder.container(keyedBy: Name.self)
        // JSON has no word for infinity, and the service refuses a negative one with all the rest.
        if let idle = owner.idle, idle.isFinite, idle >= 0 { try out.encode(idle, forKey: .idle) }
        try out.encodeIfPresent(owner.locked, forKey: .locked)
        try out.encodeIfPresent(owner.notify, forKey: .notify)
        if !drawn.isEmpty { try out.encode(drawn, forKey: .drawn) }
        if !shown.isEmpty { try out.encode(shown, forKey: .shown) }
    }
    var body: Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(self)) ?? Data("{}".utf8)
    }
}

enum WaitingPoll: Equatable, Sendable {
    case answer(WaitingAnswer)
    // The service does not know this question: it is from before this feature.
    case older
    // Not there, on its way out, or too slow. The same question can be asked again.
    case later
    // Something that this app does not understand. Asking the same again would not help.
    case strange

    static func read(status: Int, body: Data) -> Self {
        if status == 200, let answer = try? JSONDecoder().decode(WaitingAnswer.self, from: body) { return .answer(answer) }
        guard status == 409, let reason = try? JSONDecoder().decode([String: String].self, from: body)["error"] else { return .strange }
        return reason == "closed" ? .older : reason == "busy" ? .later : .strange
    }
}

// The answer to a new number of minutes.
enum MinutesReply: Equatable, Sendable {
    // What holds now. Nil: reminders are off.
    case holds(Int?)
    // Nothing was changed, or nobody was there to say so.
    case refused

    static func body(_ minutes: Int?) -> Data { Data("{\"minutes\":\(minutes.map(String.init) ?? "null")}".utf8) }
    private struct Answer: Decodable {
        let minutes: Int?
        private enum Name: CodingKey { case minutes }
        // Off is said with null. A missing field is no answer.
        init(from decoder: Decoder) throws { minutes = try decoder.container(keyedBy: Name.self).decode(Int?.self, forKey: .minutes) }
    }
    static func read(status: Int, body: Data) -> Self {
        guard status == 200, let answer = try? JSONDecoder().decode(Answer.self, from: body) else { return .refused }
        return .holds(answer.minutes)
    }
}

// The number beside the icon.
func numberLabel(_ count: Int) -> String { count > 0 ? String(count) : "" }

// Without a number the icon is all there is, as before. A letter stands in when it is missing.
@MainActor
func showNumber(_ number: String, on button: NSButton, _ language: PocketLanguage = .active) {
    let icon = button.image != nil
    button.title = icon ? number : number.isEmpty ? "π" : "π " + number
    // After the title: setting that moves the picture.
    button.imagePosition = icon && number.isEmpty ? .imageOnly : .imageLeft
    // For who listens. A number alone does not say what it counts.
    button.setAccessibilityLabel("OMP Pocket" + (number.isEmpty ? "" : language == .en ? ", \(number) not seen yet" : "，\(number) 个还没看过"))
}

// `at` in milliseconds, as the service counts.
func waitedLabel(_ at: Double, now: Date, _ language: PocketLanguage) -> String {
    // Within bounds before it becomes a whole number: outside them that would end the app.
    let minutes = Int(min(max(0, now.timeIntervalSince1970 - at / 1000) / 60, 9999 * 24 * 60))
    func label(_ n: Int, _ zh: String, _ en: String) -> String {
        language == .en ? "\(n) \(en)\(n == 1 ? "" : "s")" : "\(n) \(zh)"
    }
    if minutes < 1 { return language == .en ? "just now" : "刚刚" }
    if minutes < 60 { return label(minutes, "分钟", "minute") }
    if minutes < 24 * 60 { return label(minutes / 60, "小时", "hour") }
    return label(minutes / (24 * 60), "天", "day")
}

func waitingSource(_ name: String) -> String { ["omp": "OMP", "codex": "Codex"][name] ?? name }

extension WaitingItem {
    var title: String {
        let source = waitingSource(source)
        return name.isEmpty ? source : source + " · " + name
    }
    // The second line. Never empty: without words of its own it says how it stands.
    func words(_ language: PocketLanguage) -> String {
        let question = ask == "…" ? nil : ask
        func say(_ zh: String, _ en: String) -> String { language == .en ? en : zh }
        switch state {
        case "queued": return say("已排队", "Queued")
        case "failed": return line.map { say("失败：", "Failed: ") + $0 } ?? say("失败", "Failed")
        case "question": return question ?? line ?? say("有问题要问你", "Has a question for you")
        default: return line ?? question ?? say("写完了", "Finished")
        }
    }
}

// Asks on the control socket itself. A command every 20 seconds would start a shell and Python
// each time.
struct WaitingClient: Sendable {
    let folder: URL
    var limit: TimeInterval = 3

    // Nil until the whole answer is there.
    static func split(_ data: Data) -> (status: Int, body: Data)? {
        guard let gap = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let head = String(decoding: data[..<gap.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let first = head[0].split(separator: " ")
        let length = head.first { $0.lowercased().hasPrefix("content-length:") }
            .flatMap { Int($0.dropFirst(15).trimmingCharacters(in: .whitespaces)) }
        guard first.count > 1, let status = Int(first[1]), let length, length >= 0 else { return nil }
        let body = data[gap.upperBound...]
        return body.count < length ? nil : (status, Data(body.prefix(length)))
    }
    // Both wait for the service. Never on the main thread.
    func ask(_ question: WaitingQuestion) -> WaitingPoll {
        post("/waiting", question.body).map { .read(status: $0.status, body: $0.body) } ?? .later
    }
    func set(_ minutes: Int?) -> MinutesReply {
        post("/remind", MinutesReply.body(minutes)).map { .read(status: $0.status, body: $0.body) } ?? .refused
    }
    // Nil: nobody there, or no whole answer in time.
    private func post(_ path: String, _ body: Data) -> (status: Int, body: Data)? {
        guard let fd = connection() else { return nil }
        defer { close(fd) }
        let end = ProcessInfo.processInfo.systemUptime + limit
        // True when the socket is ready for it before the time is up.
        func ready(_ event: Int32) -> Bool {
            let left = end - ProcessInfo.processInfo.systemUptime
            var wait = pollfd(fd: fd, events: Int16(event), revents: 0)
            return left > 0 && poll(&wait, 1, Int32(left * 1000) + 1) > 0
        }
        var question = Data("POST \(path) HTTP/1.1\r\nHost: pocket.local\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: \(body.count)\r\n\r\n".utf8) + body
        while !question.isEmpty {
            guard ready(POLLOUT) else { return nil }
            let sent = question.withUnsafeBytes { send(fd, $0.baseAddress, $0.count, 0) }
            guard sent > 0 else { return nil }
            question = Data(question.dropFirst(sent))
        }
        var answer = Data(), part = [UInt8](repeating: 0, count: 65_536)
        while answer.count < 1_000_000, ready(POLLIN) {
            let got = recv(fd, &part, part.count, 0)
            guard got > 0 else { break }
            answer.append(contentsOf: part[..<got])
            if let whole = Self.split(answer) { return whole }
        }
        return nil
    }
    // The same as private() and Local in scripts/pocket.py: this user's own, closed to everyone
    // else, and no link anywhere on the way.
    static func own(_ path: String, _ kind: mode_t, _ user: uid_t = getuid()) -> Bool {
        var info = stat()
        return lstat(path, &info) == 0 && info.st_mode & S_IFMT == kind && info.st_uid == user && info.st_mode & 0o077 == 0
    }
    private func direct(_ path: String) -> Bool {
        var info = stat()
        return path == "/" || (lstat(path, &info) == 0 && info.st_mode & S_IFMT == S_IFDIR && direct((path as NSString).deletingLastPathComponent))
    }
    private func connection() -> Int32? {
        let path = folder.appendingPathComponent("control.sock").path
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let room = MemoryLayout.size(ofValue: address.sun_path)
        guard path.utf8.count < room, Self.own(folder.path, S_IFDIR), direct(folder.path), Self.own(path, S_IFSOCK) else { return nil }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        // A service that ends in the middle must not take the app with it.
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        let linked = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard linked == 0, fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else { close(fd); return nil }
        return fd
    }
}

// What the app knows between two questions, and what it still has to say.
struct WaitingState {
    private(set) var answer: WaitingAnswer?
    private(set) var drawn: [String] = []
    private(set) var shown: [String] = []

    var number: String { numberLabel(answer?.count ?? 0) }
    // One question may fail by chance. After two in a row it is worth a line.
    private var failures = 0
    var silent: Bool { failures > 1 }
    // An older service answers the same way until somebody updates it.
    private var quiet: Date?
    func due(_ now: Date) -> Bool {
        guard let quiet else { return true }
        return now < quiet || now.timeIntervalSince(quiet) >= 600
    }
    // The service takes at most 32 at once.
    mutating func drew(_ keys: [String]) {
        drawn = (drawn + keys.filter { !drawn.contains($0) }).suffix(32)
    }
    // Reminders that were displayed. The service has to hear of each, or it would be due again.
    mutating func showed(_ keys: [String]) { shown += keys.filter { !shown.contains($0) } }
    // What the next question carries of both.
    var question: WaitingQuestion { WaitingQuestion(drawn: drawn, shown: Array(shown.prefix(32))) }
    // `excused`: the app itself shows that the service is stopped. What fails then says nothing
    // about a service that is started later.
    mutating func took(_ poll: WaitingPoll, sent: [String], shown told: [String] = [], now: Date, excused: Bool = false) {
        if case .answer(let new) = poll { answer = new } else { answer = nil }
        quiet = poll == .older ? now : nil
        failures = !excused && (poll == .later || poll == .strange) ? failures + 1 : 0
        if poll != .later { drawn.removeAll { poll == .older || sent.contains($0) } }
        if case .answer = poll { shown.removeAll(where: told.contains) }
    }
}

// Where the titles of a menu start, and what stays free behind the longest one.
struct TitleEdges: Equatable { let left: CGFloat, right: CGFloat }

// No interface of the system tells it. It follows from three widths: a title, a menu with nothing
// else, and the same menu with a check mark. A menu leaves the same room on both sides of its
// titles, and one check mark moves all of them to the right.
func titleEdges(_ title: CGFloat, plain: CGFloat, marked: CGFloat) -> (plain: TitleEdges, marked: TitleEdges) {
    // The limits only keep the texts in the row if a system ever measures nonsense.
    let side = min(max((plain - title.rounded(.up)) / 2, 8), 40), mark = min(max(marked - plain, 0), 40)
    return (TitleEdges(left: side, right: side), TitleEdges(left: side + mark, right: side))
}
// Measured on a menu that is never shown. Its title is long, in case menus have a smallest width.
@MainActor
func nativeEdges() -> (plain: TitleEdges, marked: TitleEdges) {
    let menu = NSMenu(), title = String(repeating: "Pocket ", count: 8) + "."
    let entry = menu.addItem(withTitle: title, action: nil, keyEquivalent: "")
    let plain = menu.size.width
    entry.state = .on
    let width = NSAttributedString(string: title, attributes: [.font: NSFont.menuFont(ofSize: 0)]).size().width
    return titleEdges(width, plain: plain, marked: menu.size.width)
}

// One entry of the section, without a menu around it. It draws its own text, so that a picture
// of it can be checked and so that it knows whether it really was on the screen.
final class WaitingRow: NSView {
    let key: String?
    let first: NSAttributedString
    let time: NSAttributedString
    let second: NSAttributedString
    private(set) var drawn = false
    var appeared: () -> Void = {}
    private let edges: TitleEdges

    init(_ first: String, time: String = "", second: String = "", key: String? = nil, faded: Bool = true, small: Bool = false, spoken: String = "", _ edges: TitleEdges) {
        func text(_ words: String, _ size: CGFloat, _ color: NSColor, heavy: Bool = false) -> NSAttributedString {
            let style = NSMutableParagraphStyle()
            style.lineBreakMode = .byTruncatingTail
            let font = heavy ? NSFont.systemFont(ofSize: size, weight: .medium) : NSFont.menuFont(ofSize: size)
            return NSAttributedString(string: words, attributes: [.font: font, .foregroundColor: color, .paragraphStyle: style])
        }
        // Heavier as well, as on the phone: not everybody can tell the two greys apart.
        self.first = text(first, small ? 11 : 13, faded ? .secondaryLabelColor : .labelColor, heavy: !faded)
        self.time = text(time, 13, faded ? .secondaryLabelColor : .labelColor)
        self.second = text(second, 11, .secondaryLabelColor)
        self.key = key
        self.edges = edges
        // The name decides how wide the menu gets. A long conclusion is cut instead.
        let wide = edges.left + ceil(self.first.size().width) + 16 + ceil(self.time.size().width) + edges.right
        super.init(frame: NSRect(x: 0, y: 0, width: min(max(wide, 300), 500), height: second.isEmpty ? 22 : 40))
        autoresizingMask = .width
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
        // `spoken` is only for who listens: what the colour and the weight say to the eye.
        setAccessibilityLabel([first, time, second, spoken].filter { !$0.isEmpty }.joined(separator: ", "))
    }
    required init?(coder: NSCoder) { nil }
    override var isFlipped: Bool { true }

    // The time is never cut: the name makes room for it.
    func places() -> (first: NSRect, time: NSRect, second: NSRect) {
        let left = edges.left, end = bounds.width - edges.right, wide = ceil(time.size().width)
        return (NSRect(x: left, y: 3, width: end - wide - 16 - left, height: 18),
                NSRect(x: end - wide, y: 3, width: wide, height: 18),
                NSRect(x: left, y: 21, width: end - left, height: 16))
    }
    override func draw(_ dirtyRect: NSRect) {
        if !drawn { drawn = true; appeared() }
        let (first, time, second) = places()
        self.first.draw(in: first)
        self.time.draw(in: time)
        self.second.draw(in: second)
    }
}

@MainActor
func waitingRow(_ item: WaitingItem, now: Date, _ language: PocketLanguage, _ edges: TitleEdges) -> WaitingRow {
    let seen = language == .en ? "Seen" : "已看"
    return WaitingRow(item.title, time: waitedLabel(item.at, now: now, language), second: item.words(language), key: item.key, faded: item.seen, spoken: item.seen ? seen : "", edges)
}

// Why a source cannot be read, and what to do about it. {x} is what follows the colon of a code. The
// words are those of REASONS in scripts/selfhost.py, which has more room: what one line of a menu
// cannot hold with the longest name is shorter here. tests/linux_cli.py compares both.
let waitingReasons: [String: [String: (zh: String, en: String)]] = [
    "codex": [
        "off": ("没有打开", "switched off"),
        "marker": ("开关文件不对，请重新执行 ./omp-pocket codex on", "the switch file is not valid, run ./omp-pocket codex on again"),
        "missing": ("找不到 {x}，打开一次 Codex，还没有就更新它", "{x} is missing, open or update Codex"),
        "kind": ("{x} 不是普通文件", "{x} is not a plain file"),
        "link": ("{x} 是链接，Pocket 不跟着链接走", "{x} is a link, Pocket follows none"),
        "owner": ("{x} 是别的用户的", "{x} belongs to another user"),
        "mode": ("{x} 别人也能改，在终端用 chmod go-w 去掉", "use chmod go-w to protect {x}"),
        "newer": ("Codex 已换用新的记录文件 {x}，要更新 Pocket", "it has moved to {x}, update Pocket"),
        "table": ("请更新 Pocket 和 Codex（{x}）", "update Pocket and Codex ({x})"),
        "column": ("请更新 Pocket 和 Codex（{x}）", "update Pocket ({x})"),
        "side": ("打开或重开一次 Codex 通常就好（{x}）", "open Codex, or reopen it ({x})"),
        "failed": ("{x} 打不开，重开 Codex 试试", "{x} will not open, try to reopen Codex"),
        "slow": ("上次读太久没读完，Pocket 十分钟内会自己再试", "it took too long, Pocket tries again within ten minutes"),
    ],
    "omp": [
        "lsof": ("没查出哪些窗口连着 Pocket，稍后会自己再试", "its windows were not found, Pocket tries again by itself"),
        "registry": ("OMP 没有回答，稍后会自己再试", "OMP did not answer, Pocket tries again by itself"),
        "version": ("这个版本还不认识，请更新 Pocket", "this version is not known yet, update Pocket"),
        "folder": ("打开的窗口都没有可以读的对话文件，请核对 ~/.omp/agent 的权限", "no access to its conversations, check ~/.omp/agent"),
        "failed": ("读窗口时出了错，稍后会自己再试", "reading its windows failed, Pocket tries again by itself"),
    ],
]
// The whole codes that are about the folder of Codex itself, as CODEX_FOLDER in scripts/selfhost.py.
let codexFolder: [String: (zh: String, en: String)] = [
    "missing:folder": ("找不到它的文件夹，重新执行 ./omp-pocket codex on", "its folder is missing, run ./omp-pocket codex on again"),
    "kind:folder": ("它的文件夹变成了一个文件，重新执行 ./omp-pocket codex on", "its folder is now a file, run ./omp-pocket codex on again"),
    "link:folder": ("Codex 的文件夹是链接，重新执行 ./omp-pocket codex on", "its folder is a link, run ./omp-pocket codex on again"),
    "owner:folder": ("它的文件夹是别的用户的，重新执行 ./omp-pocket codex on", "its folder is not yours, run ./omp-pocket codex on again"),
    "failed": ("它的文件夹打不开，重新执行 ./omp-pocket codex on", "its folder will not open, run ./omp-pocket codex on again"),
]

// A code that is not known here is shown as it is. That still says more than nothing.
func waitingReason(_ note: WaitingNote, _ language: PocketLanguage) -> String {
    func say(_ zh: String, _ en: String) -> String { language == .en ? en : zh }
    let parts = note.reason.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
    guard let (zh, en) = (note.source == "codex" ? codexFolder[note.reason] : nil) ?? waitingReasons[note.source]?[parts[0]] else { return note.reason }
    let text = say(zh, en), what = parts.count > 1 ? parts[1] : ""
    let name = ["folder": say("Codex 的文件夹", "the Codex folder"), "": say("Codex 的记录", "a record of Codex")][what]
    // Chinese words stand together. The space is for the name of a file.
    let room = name != nil && language != .en ? "{x}" : "{x} "
    return text.replacingOccurrences(of: "{x} ", with: room).replacingOccurrences(of: "{x}", with: name ?? what)
}

// Everything above the entries that were there before. Empty when there is nothing to say.
// Without an answer there is: a service that hangs must not look as if nobody waited.
@MainActor
func waitingSection(_ answer: WaitingAnswer?, now: Date, _ language: PocketLanguage, _ edges: TitleEdges) -> [WaitingRow] {
    func say(_ zh: String, _ en: String) -> String { language == .en ? en : zh }
    let heading = WaitingRow(say("在等你", "Waiting for you"), small: true, edges)
    guard let answer else { return [heading, WaitingRow(say("暂时读不到", "Cannot be read right now"), small: true, edges)] }
    guard !answer.items.isEmpty || !answer.notes.isEmpty else { return [] }
    let shown = answer.items.prefix(8)
    // The service lists twelve at most, those that nobody looked at first. Its two numbers have no limit.
    let more = max(answer.total ?? 0, answer.items.count, answer.count) - shown.count
    return [heading]
        + shown.map { waitingRow($0, now: now, language, edges) }
        + (more > 0 ? [WaitingRow(say("还有 \(more) 个", "\(more) more"), small: true, edges)] : [])
        + answer.notes.map { note in
            let source = waitingSource(note.source)
            let why = waitingReason(note, language)
            return WaitingRow(say("\(source) 读不了：\(why)", "\(source) cannot be read: \(why)"), small: true, edges)
        }
}

// On the main thread, a moment later, whatever it is doing then. A dialog or a menu that was opened from
// the main queue keeps everything else of that queue waiting until it is closed. The run loop goes on.
func soon(_ work: @escaping @MainActor @Sendable () -> Void) {
    CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.commonModes.rawValue) { MainActor.assumeIsolated(work) }
    CFRunLoopWakeUp(CFRunLoopGetMain())
}
// The same after some time, and for work that opens a menu or a dialog itself: what soon() was given in
// the same moment would wait for the end of that, and other timers do not.
func later(_ seconds: TimeInterval = 0, _ work: @escaping @MainActor @Sendable () -> Void) {
    let timer = Timer(timeInterval: seconds, repeats: false) { _ in MainActor.assumeIsolated(work) }
    CFRunLoopAddTimer(CFRunLoopGetMain(), timer, .commonModes)
}

// How often the service is asked, and told of the owner. After 90 seconds without a question it counts the
// app as gone, and everything that waits for him to leave rings on his phone. So one may fail or come late.
let questionPace: TimeInterval = 20
// Asks the service, keeps the number and fills the section.
@MainActor
final class WaitingMenu: NSObject {
    var changed: () -> Void = {}
    // The menu says already that the service is stopped. Then it is no news that it is silent.
    var stopped: () -> Bool = { false }
    var number: String { state.number }
    var answer: WaitingAnswer? { state.answer }
    // What is known of the owner. Looked up for each question, just before it leaves.
    var owner: () -> OwnerReport = { OwnerReport() }
    var asked: () -> Void = {}
    // Each answer, and the keys that are in front of the owner, or were and the service does not know it yet.
    var answered: (WaitingAnswer, Set<String>) -> Void = { _, _ in }
    let every: TimeInterval
    private let now: () -> Date
    private let language: () -> PocketLanguage
    private let ask: @Sendable (WaitingQuestion) -> WaitingPoll
    private let set: @Sendable (Int?) -> MinutesReply
    private let queue = DispatchQueue(label: "waiting", qos: .utility)
    private var state = WaitingState()
    private(set) var asking = false
    private var again = false
    private var activity: NSObjectProtocol?
    private lazy var edges = nativeEdges()
    private weak var menu: NSMenu?
    private var placed: [NSMenuItem] = []
    private var shown: WaitingAnswer?
    private var open = false, fresh = false, pretended = false
    private(set) var openings = 0
    // No answer for some time, and nothing else in the menu says why. `blank`: the section says so.
    private var lost: Bool { state.silent && !stopped() }
    private var blank = false
    private var told: Set<String> = []

    init(every: TimeInterval = questionPace, now: @escaping () -> Date = Date.init, language: @escaping () -> PocketLanguage = { .active }, ask: @escaping @Sendable (WaitingQuestion) -> WaitingPoll, set: @escaping @Sendable (Int?) -> MinutesReply = { _ in .refused }) {
        self.every = every
        self.now = now
        self.language = language
        self.ask = ask
        self.set = set
    }
    func start() {
        // Now, and not while another menu is about to open.
        _ = edges
        // Without it App Nap slows the timer of an app that shows no window. The Mac may still sleep.
        activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Shows which sessions wait for you")
        let timer = Timer(timeInterval: every, target: self, selector: #selector(poll), userInfo: nil, repeats: true)
        timer.tolerance = every / 10
        // Also while a menu is open.
        RunLoop.main.add(timer, forMode: .common)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(askNow), name: NSWorkspace.didWakeNotification, object: nil)
        poll()
    }
    @objc func poll() { question(state.due(now())) }
    private func question(_ due: Bool) {
        guard !asking, due else { return }
        asking = true
        again = false
        var question = state.question
        question.owner = owner()
        queue.async { [ask, question] in
            let answer = ask(question)
            soon { [weak self] in self?.took(answer, question) }
        }
        asked()
    }
    // After a wake, for a menu that opens, and with something that the service should hear now. A question
    // that is on its way already is from before that, and it may fail: one more follows it. An older service
    // is asked as well, without the ten minutes of the timer: it may have been updated by now, and its
    // owner looks.
    @objc func askNow() {
        again = asking
        question(true)
    }
    private func took(_ poll: WaitingPoll, _ question: WaitingQuestion) {
        asking = false
        defer { if again { self.question(true) } }
        state.took(poll, sent: question.drawn, shown: question.shown, now: now(), excused: stopped())
        changed()
        guard let answer = state.answer else {
            // An open menu keeps its rows. One without any must not look as if nobody waited, and
            // the next answer is the first one again.
            if open, let menu, placed.isEmpty || blank, blank != lost {
                fresh = false
                put(menu)
            }
            return
        }
        // Only the first answer changes an open menu. Rows that are being read must not move or
        // turn grey under the pointer.
        if open, !fresh, let menu {
            fresh = true
            if !answer.looks(like: shown) { put(menu) }
            report()
        }
        let rows = open ? placed.compactMap { ($0.view as? WaitingRow)?.key } : []
        answered(answer, Set(rows + state.drawn))
        // Rows that were drawn while this answer was on its way.
        if !state.drawn.isEmpty { self.poll() }
    }
    // These reminders are on the screen. `now`: nobody has told the service yet.
    func showed(_ keys: [String], now: Bool) {
        state.showed(keys)
        if now { askNow() }
    }
    // Another number of minutes, nil for never. False: nothing was changed.
    func choose(_ minutes: Int?, _ done: @escaping @MainActor @Sendable (Bool) -> Void) {
        queue.async { [set] in
            let reply = set(minutes)
            soon { [weak self] in
                // The menu shows what the service says, not what was asked for.
                self?.askNow()
                done(reply != .refused)
            }
        }
    }
    // The owner has dismissed a reminder by hand that was about this reply.
    func dismissed(_ key: String) {
        state.drew([key])
        poll()
    }
    // The menu is about to be drawn, was put on the screen, and has left it.
    func fill(_ menu: NSMenu) { if !isOpen(menu) { put(menu) } }
    // What is in an open menu stays the same while a program such as VoiceOver reads it.
    func isOpen(_ menu: NSMenu) -> Bool { open && menu === self.menu }
    private func put(_ menu: NSMenu) {
        self.menu = menu
        shown = state.answer
        for entry in placed { entry.menu?.removeItem(entry) }
        let edges = menu.items.contains { $0.state != .off } ? edges.marked : edges.plain
        blank = lost
        placed = (state.answer == nil && !blank ? [] : waitingSection(state.answer, now: now(), language(), edges)).map { row in
            let entry = NSMenuItem()
            entry.isEnabled = false
            entry.view = row
            // A program that reads the menu calls it "NSMenuItem" otherwise. As a title the words
            // would make the menu wider.
            entry.setAccessibilityLabel(row.accessibilityLabel())
            row.appeared = { soon { [weak self] in self?.report() } }
            return entry
        }
        if !placed.isEmpty { placed.append(.separator()) }
        for (n, entry) in placed.enumerated() { menu.insertItem(entry, at: n) }
    }
    func opened() {
        // For a program that reads the menu, AppKit pretends to open it and closes it at once. That
        // says nothing about a menu that is open already.
        guard !open else {
            pretended = true
            soon { [weak self] in self?.pretended = false }
            return
        }
        open = true
        openings += 1
        fresh = false
        told = []
        askNow()
    }
    func closed() {
        guard !pretended else { return pretended = false }
        open = false
        report()
    }
    // Tells the service which rows were in front of the owner. The first answer may still push
    // some of them out, so an open menu waits for it.
    private func report() {
        guard fresh || !open else { return }
        let keys = placed.compactMap { $0.view as? WaitingRow }.filter(\.drawn).compactMap(\.key).filter { !told.contains($0) }
        guard !keys.isEmpty else { return }
        told.formUnion(keys)
        state.drew(keys)
        poll()
    }
}

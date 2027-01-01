import AppKit
import Foundation
import UserNotifications

// Reminders on this Mac. The service says which replies are due. This file decides what one notification
// says, sees to it that no reply is shown twice, and takes away what nobody has to see any more.

// `allowed` only when something really appears: a reminder that the system swallows counts as given.
func notifyState(_ status: UNAuthorizationStatus, alert: UNNotificationSetting, style: UNAlertStyle) -> NotifyState {
    if status == .notDetermined { return .unknown }
    return status == .authorized && alert == .enabled && style != .none ? .allowed : .denied
}

// One notification for everything that is due at the same moment.
struct Reminder: Equatable, Sendable {
    let keys: [String]
    // The reply that it names, when it is about that one alone.
    let about: String?
    let title: String
    let body: String
    // What the system knows it by: its newest key.
    var id: String { keys[0] }

    // `keys`: the newest first. The list ends at twelve rows, so one that is due may have no words.
    init(_ keys: [String], _ answer: WaitingAnswer, _ language: PocketLanguage) {
        self.keys = keys
        let rows = answer.items.filter { keys.contains($0.key) }
        if keys.count == 1, let row = rows.first {
            (about, title, body) = (row.key, row.title, row.words(language))
        } else {
            let n = keys.count
            about = nil
            title = language == .en ? "\(n) session\(n == 1 ? " is" : "s are") waiting for you" : "有 \(n) 个会话在等你"
            body = rows.max { $0.at < $1.at }?.title ?? ""
        }
    }

    static let category = UNNotificationCategory(identifier: "waiting", actions: [], intentIdentifiers: [], options: .customDismissAction)
    var request: UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.categoryIdentifier = Self.category.identifier
        content.threadIdentifier = Self.category.identifier
        content.userInfo = about.map { ["keys": keys, "about": $0] } ?? ["keys": keys]
        return UNNotificationRequest(identifier: id, content: content, trigger: nil)
    }
    // The same two from a notification that is there already, for an app that was started anew. One key
    // that the service does not take would cost the whole question.
    static func keys(_ info: [AnyHashable: Any]) -> (keys: [String], about: String?) {
        func valid(_ key: String) -> Bool { key.range(of: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\z", options: .regularExpression) != nil }
        return ((info["keys"] as? [String] ?? []).filter(valid), (info["about"] as? String).flatMap { valid($0) ? $0 : nil })
    }
}

// Whether every one of these replies was seen or waits no longer. The service lists twelve at most: one
// that is missing is only gone when the list has all there are.
func nothingLeft(of keys: [String], in answer: WaitingAnswer) -> Bool {
    // A source that cannot be read lists nothing, and that says nothing about its replies.
    let complete = answer.notes.isEmpty && answer.total.map { $0 <= answer.items.count } ?? false
    return keys.allSatisfy { key in answer.items.first { $0.key == key }?.seen ?? complete }
}

// What the owner did with a notification. `about`: the reply that it named.
struct ReminderAnswer: Equatable, Sendable {
    enum Act: Sendable { case click, dismissal, other }
    let act: Act
    var about: String?
}
extension ReminderAnswer {
    init(action: String, _ info: [AnyHashable: Any]) {
        act = action == UNNotificationDefaultActionIdentifier ? .click : action == UNNotificationDismissActionIdentifier ? .dismissal : .other
        about = Reminder.keys(info).about
    }
}
// The notification centre. The real one is in System.swift. A program without a bundle that asks for it
// is ended by the system, so the test brings its own. Each answer comes later, on the main thread.
@MainActor protocol ReminderCentre: AnyObject {
    // Before the app has finished launching, or the answer that started it gets lost.
    func start(_ answered: @escaping @MainActor (ReminderAnswer) -> Void)
    func state(_ done: @escaping @MainActor (NotifyState) -> Void)
    // Those that are in the notification centre of the Mac now.
    func delivered(_ done: @escaping @MainActor ([(id: String, keys: [String])]) -> Void)
    // False: the system did not take it.
    func add(_ reminder: Reminder, _ done: @escaping @MainActor (Bool) -> Void)
    func remove(_ ids: [String])
    func removeAll()
    // The question of the system whether this app may notify, and its settings, where a refusal can be undone.
    func ask(_ done: @escaping @MainActor () -> Void)
    func openSettings()
}

@MainActor final class Reminders {
    // Keys that are on the screen. `now`: the service should hear of them at once.
    var showed: ([String], Bool) -> Void = { _, _ in }
    // The state of the permission is another one than before.
    var changed: () -> Void = {}
    // The system asks the app whether to display a notification while one of our dialogs is in front, and that
    // question may wait as long as the dialog. Then nothing appears, and it would count as displayed.
    var dialog: () -> Bool = { NSApp.modalWindow != nil }
    // Nil until the system has said it once.
    private(set) var notify: NotifyState?
    private let centre: ReminderCentre
    private let language: () -> PocketLanguage
    // The notifications on this Mac. Unknown until the system has listed those from before.
    private var posted: [String: [String]] = [:]
    private var known = false, early = false
    // Keys that were displayed once, and those that the system has not taken yet.
    private var displayed: Set<String> = [], sending: Set<String> = []
    // Since when nothing is left of a notification that is still there.
    private var over: [String: TimeInterval] = [:]
    // When the service was heard last.
    private var heard: TimeInterval?
    private let clock: () -> TimeInterval

    init(centre: ReminderCentre, clock: @escaping () -> TimeInterval, language: @escaping () -> PocketLanguage) {
        self.centre = centre
        self.clock = clock
        self.language = language
    }
    func start() {
        centre.delivered { [weak self] old in
            guard let self else { return }
            for (id, keys) in old { self.posted[id] = keys }
            self.displayed.formUnion(old.flatMap(\.keys))
            self.known = true
            if self.early { self.changed() }
        }
    }
    func refresh() { centre.state { [weak self] in self?.learned($0) } }
    private func learned(_ state: NotifyState) {
        guard notify != state else { return }
        notify = state
        changed()
    }
    // The system asks once. After a refusal only its settings help.
    func permit() {
        if notify == .denied { centre.openSettings() } else { centre.ask { [weak self] in self?.refresh() } }
    }
    // `front`: what the owner has in front of him does not have to be brought to him.
    func took(_ answer: WaitingAnswer, front: Set<String>) {
        // Seen: taken away at once. Missing: after two minutes. A service that has just started lists nothing
        // until it has looked, and a reminder that was taken away is never displayed again.
        // The two minutes are minutes with answers: a sleep or a silence in between begins them anew.
        let now = clock(), since = heard.map { now - $0 < 60 } == true ? over : [:]
        heard = now
        over = [:]
        for (id, keys) in posted where nothingLeft(of: keys, in: answer) {
            let listed = keys.allSatisfy { key in answer.items.contains { $0.key == key } }
            over[id] = listed ? -.infinity : since[id] ?? now
        }
        let done = over.filter { now - $0.value >= 120 }.map(\.key)
        if !done.isEmpty { forget(done) }
        guard answer.reminding, let due = answer.remind, !due.isEmpty, notify == .allowed else { return }
        guard known else { return early = true }
        // The service has not heard of these, or has forgotten it. At the next turn of the timer: at once
        // would be a circle without a pause, should it never take them.
        let again = due.filter { displayed.contains($0) && !sending.contains($0) }
        if !again.isEmpty { showed(again, false) }
        let new = due.filter { !displayed.contains($0) && !front.contains($0) }
        guard !new.isEmpty, !dialog() else { return }
        let reminder = Reminder(new, answer, language())
        displayed.formUnion(new)
        sending.formUnion(new)
        posted[reminder.id] = new
        // What is known of the permission is from the last question. Switched off since then, the system may
        // take a reminder all the same, and nothing appears.
        centre.state { [weak self] state in
            guard let self else { return }
            // It may have been taken away in the meantime.
            if state == .allowed, self.posted[reminder.id] != nil { self.display(reminder) } else { self.dropped(reminder) }
            self.learned(state)
        }
    }
    private func display(_ reminder: Reminder) {
        centre.add(reminder) { [weak self] taken in
            guard let self else { return }
            guard taken else {
                self.dropped(reminder)
                return self.refresh()
            }
            self.sending.subtract(reminder.keys)
            // Everything was taken away in the meantime.
            if self.posted[reminder.id] == nil { self.centre.remove([reminder.id]) }
            self.showed(reminder.keys, true)
        }
    }
    // Nothing of it appeared. It is tried again while it is due.
    private func dropped(_ reminder: Reminder) {
        sending.subtract(reminder.keys)
        displayed.subtract(reminder.keys)
        posted[reminder.id] = nil
    }
    private func forget(_ ids: [String]) {
        for id in ids { posted[id] = nil }
        centre.remove(ids)
    }
    // Pocket was stopped or the app ends: nobody takes them away later.
    func clear() {
        posted = [:]
        centre.removeAll()
    }
}

// Why the app may start the service.
enum StartCause: Equatable, Sendable {
    // `byNotification`: the system says so itself.
    case launch(byNotification: Bool)
    case reopen
}
// An answer to a notification starts the app too, or brings it to the front, and the service may have been
// stopped on purpose. `answer`: when the last one came. Which of the two comes first is in no header.
func startsService(_ cause: StartCause, at: TimeInterval, answer: TimeInterval?) -> Bool {
    cause != .launch(byNotification: true) && answer.map { abs($0 - at) > 2 } ?? true
}
@MainActor final class LoginGate {
    var start: () -> Void = {}
    // A launch that starts nothing. How it stands with the service is not known then.
    var skipped: () -> Void = {}
    private let clock: () -> TimeInterval
    private let grace: TimeInterval
    private var answer: TimeInterval?

    init(grace: TimeInterval, clock: @escaping () -> TimeInterval) {
        self.grace = grace
        self.clock = clock
    }
    func answered() { answer = clock() }
    func began(_ cause: StartCause) {
        let at = clock()
        func decide() {
            if startsService(cause, at: at, answer: answer) { start() } else if cause != .reopen { skipped() }
        }
        if cause == .launch(byNotification: true) { decide() } else { later(grace) { decide() } }
    }
}

// Opens the menu of the icon as a click would. No header promises that it works, and the icon may be hidden:
// then the same menu opens at the pointer. `openings`: how often the menu was opened so far.
@MainActor
func openMenu(_ openings: @escaping @MainActor () -> Int, click: () -> Void, popUp: @escaping @MainActor () -> Void) {
    let before = openings()
    // Comes back when the menu is closed again.
    click()
    if openings() == before { later(0.3) { if openings() == before { popUp() } } }
}

// Off, and the usual ones. One that was set in the terminal has a line of its own.
func minutesChoices(_ minutes: Int?) -> [Int?] {
    let usual = [5, 15, 30, 60]
    return [nil] + Set(usual + (minutes.map { [$0] } ?? [])).sorted()
}
// The two entries about reminders. They are only there with a service that reminds.
@MainActor final class ReminderEntries: NSObject {
    var choose: (Int?) -> Void = { _ in }
    var permit: () -> Void = {}
    private var chooser = NSMenuItem(), permission = NSMenuItem()

    // A menu of its own for every language, as the other entries.
    func add(to menu: NSMenu) {
        chooser = NSMenuItem()
        chooser.submenu = NSMenu()
        permission = NSMenuItem(title: "", action: #selector(ask), keyEquivalent: "")
        permission.target = self
        for entry in [chooser, permission] {
            entry.isHidden = true
            menu.addItem(entry)
        }
    }
    func fill(_ answer: WaitingAnswer?, _ notify: NotifyState?, _ language: PocketLanguage) {
        func say(_ zh: String, _ en: String) -> String { language == .en ? en : zh }
        let reminding = answer?.reminding == true, minutes = answer?.minutes
        chooser.title = say("提醒", "Reminders")
        chooser.isHidden = !reminding
        chooser.submenu!.items = minutesChoices(minutes).map { value in
            let option = NSMenuItem(title: value.map { say("\($0) 分钟", "\($0) minutes") } ?? say("关闭", "Off"), action: #selector(pick), keyEquivalent: "")
            option.target = self
            option.representedObject = value
            option.state = value == minutes ? .on : .off
            return option
        }
        permission.title = say("开启系统通知…", "Turn on notifications…")
        permission.isHidden = !reminding || minutes == nil || notify == nil || notify == .allowed
    }
    @objc private func pick(_ option: NSMenuItem) { choose(option.representedObject as? Int) }
    @objc private func ask() { permit() }
}

// Puts the parts together, for the app and for its test.
@MainActor final class WaitingParts {
    let waiting: WaitingMenu
    let reminders: Reminders
    let entries = ReminderEntries()
    let login: LoginGate
    // Opens the menu, and says that the minutes were not changed. Each may keep a menu or a dialog open.
    var open: () -> Void = {}
    var refused: () -> Void = {}
    let owner: OwnerWatch
    private let centre: ReminderCentre
    private let language: () -> PocketLanguage

    init(system: OwnerSystem, centre: ReminderCentre, every: TimeInterval = questionPace, grace: TimeInterval = 2, language: @escaping () -> PocketLanguage = { .active },
         ask: @escaping @Sendable (WaitingQuestion) -> WaitingPoll, set: @escaping @Sendable (Int?) -> MinutesReply) {
        self.centre = centre
        self.language = language
        waiting = WaitingMenu(every: every, language: language, ask: ask, set: set)
        owner = OwnerWatch(system: system)
        reminders = Reminders(centre: centre, clock: { system.steady }, language: language)
        login = LoginGate(grace: grace) { system.steady }
        waiting.owner = { [owner, reminders] in
            var report = owner.report()
            report.notify = reminders.notify
            return report
        }
        waiting.asked = { [reminders] in reminders.refresh() }
        waiting.answered = { [reminders] in reminders.took($0, front: $1) }
        owner.changed = { [weak waiting] in waiting?.askNow() }
        reminders.changed = { [weak waiting] in waiting?.askNow() }
        reminders.showed = { [weak waiting] in waiting?.showed($0, now: $1) }
        entries.permit = { [reminders] in reminders.permit() }
        entries.choose = { [weak self] minutes in
            self?.waiting.choose(minutes) { changed in
                if !changed { later { self?.refused() } }
            }
        }
    }
    // Before the app has finished launching.
    func prepare() {
        centre.start { [weak self] answer in
            guard let self else { return }
            self.login.answered()
            switch answer.act {
            case .click: later { self.open() }
            // Of several replies he cannot have meant each.
            case .dismissal: if let key = answer.about { self.waiting.dismissed(key) }
            case .other: break
            }
        }
    }
    func start() {
        reminders.start()
        owner.start()
        waiting.start()
    }
    // The menu is about to be drawn. The section comes last, see menuNeedsUpdate in Pocket.swift.
    func fill(_ menu: NSMenu) {
        if !waiting.isOpen(menu) { entries.fill(waiting.answer, reminders.notify, language()) }
        waiting.fill(menu)
    }
}

import AppKit
import IOKit.pwr_mgt
import UserNotifications

// Everything that is asked of macOS for reminders. Nothing is decided here: that is in Owner.swift and
// Reminders.swift, where a test can reach it.

@MainActor final class MacSystem: NSObject, OwnerSystem {
    // Both are in no header. OwnerWatch does not depend on them alone.
    nonisolated static let lock: [String: OwnerEvent] = ["com.apple.screenIsLocked": .locked, "com.apple.screenIsUnlocked": .unlocked]
    private static let screen: [Notification.Name: OwnerEvent] = [
        NSWorkspace.screensDidSleepNotification: .slept, NSWorkspace.screensDidWakeNotification: .woke,
        NSWorkspace.sessionDidResignActiveNotification: .left, NSWorkspace.sessionDidBecomeActiveNotification: .returned,
    ]
    private let lock: [String: OwnerEvent]
    private var heard: (OwnerEvent) -> Void = { _ in }
    init(lock: [String: OwnerEvent] = MacSystem.lock) { self.lock = lock }

    // Unlike the uptime it goes on while the Mac sleeps.
    var steady: TimeInterval { TimeInterval(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) / 1e9 }
    var wall: Date { Date() }
    // ~0 stands for any input, see kCGAnyInputEventType.
    var counter: Double? { CGEventType(rawValue: ~0).map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) } }
    // Every assertion of every process. Which of them are about input is for inputSlots() to say.
    var entries: [[String: Any]] {
        var given: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsByProcess(&given) == kIOReturnSuccess, let all = given?.takeRetainedValue() as? [NSNumber: [[String: Any]]] else { return [] }
        return all.values.flatMap { $0 }
    }
    var slots: [InputSlot] { inputSlots(entries) }
    var locked: Bool { screenLocked(session: CGSessionCopyCurrentDictionary() as? [String: Any], asleep: CGDisplayIsAsleep(CGMainDisplayID()) != 0) }

    func listen(_ heard: @escaping @MainActor (OwnerEvent) -> Void) {
        self.heard = heard
        for name in lock.keys {
            // Without this it is kept back while the app is not the active one, and ours never is.
            DistributedNotificationCenter.default().addObserver(self, selector: #selector(event), name: Notification.Name(name), object: nil, suspensionBehavior: .deliverImmediately)
        }
        for name in Self.screen.keys { NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(event), name: name, object: nil) }
    }
    @objc private func event(_ notification: Notification) {
        if let event = lock[notification.name.rawValue] ?? Self.screen[notification.name] { heard(event) }
    }
}

// The system calls it on a thread that no header names. So it belongs to no thread and passes on only
// what it has read.
final class CentreEar: NSObject, UNUserNotificationCenterDelegate {
    static let presented: UNNotificationPresentationOptions = [.banner, .list]
    private let answered: @MainActor (ReminderAnswer) -> Void
    init(_ answered: @escaping @MainActor (ReminderAnswer) -> Void) { self.answered = answered }

    // Asked while the app is in front. Without an answer nothing is displayed.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done(Self.presented)
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let answer = ReminderAnswer(action: response.actionIdentifier, response.notification.request.content.userInfo), answered = self.answered
        // First: what follows may open a menu and come back only when that is closed.
        done()
        soon { answered(answer) }
    }
}

@MainActor final class MacCentre: ReminderCentre {
    // Only asked for when it is needed: a program without a bundle does not survive it.
    private var centre: UNUserNotificationCenter { .current() }
    // The system does not hold on to it.
    private var ear: CentreEar?

    func start(_ answered: @escaping @MainActor (ReminderAnswer) -> Void) {
        ear = CentreEar(answered)
        centre.delegate = ear
        centre.setNotificationCategories([Reminder.category])
    }
    func state(_ done: @escaping @MainActor (NotifyState) -> Void) {
        centre.getNotificationSettings { settings in
            let state = notifyState(settings.authorizationStatus, alert: settings.alertSetting, style: settings.alertStyle)
            soon { done(state) }
        }
    }
    func delivered(_ done: @escaping @MainActor ([(id: String, keys: [String])]) -> Void) {
        centre.getDeliveredNotifications { list in
            let old = list.map { (id: $0.request.identifier, keys: Reminder.keys($0.request.content.userInfo).keys) }
            soon { done(old) }
        }
    }
    func add(_ reminder: Reminder, _ done: @escaping @MainActor (Bool) -> Void) {
        centre.add(reminder.request) { error in
            let taken = error == nil
            soon { done(taken) }
        }
    }
    func remove(_ ids: [String]) { centre.removeDeliveredNotifications(withIdentifiers: ids) }
    func removeAll() { centre.removeAllDeliveredNotifications() }
    func ask(_ done: @escaping @MainActor () -> Void) {
        centre.requestAuthorization(options: .alert) { _, _ in soon { done() } }
    }
    func openSettings() {
        // The page of this app among the notifications. No header has the address.
        let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        if let url = URL(string: page + "?id=" + (Bundle.main.bundleIdentifier ?? "")) { NSWorkspace.shared.open(url) }
    }
}

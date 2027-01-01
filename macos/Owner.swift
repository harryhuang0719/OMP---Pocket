import Foundation

// What the app can observe of the owner: how long ago he touched this Mac, and whether the screen is
// his. Whether that makes him present is for the service to decide.

// The window server keeps one entry with the power management for the newest input, and renames it with
// each: the product for a device, the process for input that a program posted. Its start is the time
// of that input, about 0.3 s late. No counter of the system tells the two apart.
struct InputSlot: Equatable, Sendable {
    let name: String
    let start: Date
}
private let slotName = "com.apple.iohideventsystem.queue.tickle"
// Input of these programs is the owner's own hand: a remote desktop, and the helper of his mouse.
let ownHands: Set<String> = ["UURemoteServer", "logioptionsplus_agent"]

// `all`: every assertion of every process, as IOPMCopyAssertionsByProcess has them.
func inputSlots(_ all: [[String: Any]]) -> [InputSlot] {
    all.compactMap { entry in
        guard entry["AssertType"] as? String == "UserIsActive", let name = entry["AssertName"] as? String, name.hasPrefix(slotName),
              let start = entry["AssertStartWhen"] as? Date else { return nil }
        return InputSlot(name: name, start: start)
    }
}
extension InputSlot {
    var isOwner: Bool {
        guard name.hasPrefix(slotName + ".nxevent") else { return true }
        return name.range(of: "process:").map { ownHands.contains(String(name[$0.upperBound...])) } ?? false
    }
}

// How often that is. Any slower, and a program that types all the time hides what he does between two looks.
let lookPace: TimeInterval = 1
// Seconds since the owner's own last input, from one look every second. All moments are on a clock that
// nobody sets and that goes on while the Mac sleeps.
struct OwnerInput {
    private var his: TimeInterval
    // The newest input that was put down to somebody, him or a program.
    private var settled = -TimeInterval.infinity
    private var slots: [InputSlot] = []
    // Input that had no entry yet when it was seen.
    private var bare: TimeInterval?
    private var blind = false

    // Nothing of his is known yet. Who starts the app is there.
    init(start: TimeInterval) { his = start }

    // Nil: the system tells nothing at all.
    func idle(_ now: TimeInterval) -> Double? { blind ? nil : max(0, now - his) }

    // `counter`: seconds since any input. True when he is back after half a minute without him: what he does on
    // a phone in such a time makes him count as away, and the service should hear at once that he is here.
    mutating func look(counter: Double?, now: TimeInterval, wall: Date, slots read: () -> [InputSlot]) -> Bool {
        let before = his
        let counter = counter.flatMap { $0.isFinite && $0 >= 0 ? $0 : nil }, newest = counter.map { now - $0 }
        // The two clocks are not read in the same instant.
        if let newest, newest <= settled + 0.05 {
            bare = nil
            return false
        }
        let found = read()
        blind = found.isEmpty && newest == nil
        if found.isEmpty {
            guard let newest else { return false }
            // The entry of this input may still be on its way. Without one after a second there is none
            // on this system, or it was released, and the counter has to do.
            var known: TimeInterval?
            if now - newest >= 1 {
                known = newest
                bare = nil
            } else if let earlier = bare, now - earlier >= 1 {
                known = earlier
                bare = newest
            } else {
                bare = bare ?? newest
            }
            if let known {
                his = max(his, known)
                settled = known
            }
        } else {
            bare = nil
            var covered = -TimeInterval.infinity
            for slot in found {
                // Never newer than the newest input, also after the clock of the Mac was set back.
                let at = now - max(wall.timeIntervalSince(slot.start), counter ?? 0, 0)
                covered = max(covered, at)
                // An entry from before says nothing new, whatever the clock says now.
                if slot.isOwner, !slots.contains(slot) { his = max(his, at) }
            }
            slots = found
            // An older entry: the one of the newest input is still on its way. Asked again next time.
            if let newest, covered >= newest - 0.05 { settled = newest }
        }
        return his - before >= 30
    }
}

// Whether the screen is away from this user: his session is not on it, or nobody could look at it.
// `session`: what CGSessionCopyCurrentDictionary answers. The key for the lock is in no header. While the
// screen is not locked it is missing.
func screenLocked(session: [String: Any]?, asleep: Bool) -> Bool {
    func flag(_ key: String) -> Bool { (session?[key] as? NSNumber)?.boolValue == true }
    return asleep || flag("CGSSessionScreenIsLocked") || !flag("kCGSSessionOnConsoleKey")
}

enum OwnerEvent: Sendable {
    case locked, unlocked, slept, woke, left, returned
    // The screen is not his from now on.
    var gone: Bool { self == .locked || self == .slept || self == .left }
}
// What the system tells. The real one is in System.swift, a test says it itself.
@MainActor protocol OwnerSystem: AnyObject {
    // Seconds on a clock that nobody sets and that goes on while the Mac sleeps.
    var steady: TimeInterval { get }
    var wall: Date { get }
    // Seconds since any input.
    var counter: Double? { get }
    var slots: [InputSlot] { get }
    var locked: Bool { get }
    func listen(_ heard: @escaping @MainActor (OwnerEvent) -> Void)
}

@MainActor final class OwnerWatch: NSObject {
    // The service should hear now what report() says, and not at the next question of the timer.
    var changed: () -> Void = {}
    private let system: OwnerSystem
    let every: TimeInterval
    private var input: OwnerInput
    // When an event said that the screen is gone, and what the service was told last.
    private var gone: TimeInterval?
    private var told: Bool?

    init(system: OwnerSystem, every: TimeInterval = lookPace) {
        self.system = system
        self.every = every
        input = OwnerInput(start: system.steady)
    }
    func start() {
        system.listen { [weak self] event in
            guard let self else { return }
            self.gone = event.gone ? self.system.steady : nil
            self.changed()
        }
        let timer = Timer(timeInterval: every, target: self, selector: #selector(look), userInfo: nil, repeats: true)
        timer.tolerance = every / 10
        RunLoop.main.add(timer, forMode: .common)
    }
    private func back() -> Bool {
        input.look(counter: system.counter, now: system.steady, wall: system.wall) { system.slots }
    }
    // When the event comes, the system may still say what was true a moment ago.
    private var locked: Bool { gone.map { system.steady - $0 < 10 } == true || system.locked }

    @objc func look() {
        // The events are in no header. What they should have said is seen here a second later.
        if back() || told.map({ $0 != locked }) == true { changed() }
    }
    func report() -> OwnerReport {
        _ = back()
        let locked = self.locked
        told = locked
        return OwnerReport(idle: input.idle(system.steady), locked: locked)
    }
}

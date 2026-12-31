import AppKit
import Foundation

// Pictures of the section "Waiting for you", to look at by eye. Not part of the app and not run
// by a test. Nothing appears on the screen: no window, no menu and no Dock icon.
// "usual" is drawn as in a menu without a check mark, "all" as in one where "Open at Login" has it.
// "notes" has the longest lines that say why a source cannot be read, with that check mark too.
//   swiftc -parse-as-library macos/Language.swift macos/Waiting.swift tests/menu-preview.swift -o /tmp/menu-preview
//   /tmp/menu-preview FOLDER
@main struct MenuPreview {
    @MainActor static func main() throws {
        guard CommandLine.arguments.count == 2 else { print("menu-preview FOLDER"); exit(2) }
        NSApplication.shared.setActivationPolicy(.prohibited)
        let folder = URL(fileURLWithPath: CommandLine.arguments[1])
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let now = Date(timeIntervalSince1970: 1_800_000_000), edges = nativeEdges()
        print("titles of a menu here start at \(edges.plain.left), with a check mark at \(edges.marked.left), and end \(edges.plain.right) before its edge")
        for language in [PocketLanguage.zh, .en] {
            let all = example(language), usual = WaitingAnswer(items: Array(all.items.prefix(2)), count: 2, notes: [])
            for (name, appearance) in [("light", NSAppearance.Name.aqua), ("dark", .darkAqua)] {
                for (kind, answer, edge) in [("all", all, edges.marked), ("usual", usual, edges.plain), ("notes", notes, edges.marked)] {
                    let file = folder.appendingPathComponent("waiting-\(kind)-\(language.rawValue)-\(name).png")
                    try picture(waitingSection(answer, now: now, language, edge), NSAppearance(named: appearance)!).write(to: file)
                    print(file.path)
                }
            }
        }
    }

    static let notes = WaitingAnswer(items: [], count: 0, notes: [
        "marker", "kind:folder", "missing:thread_history_1.sqlite", "link:thread_history_1.sqlite-shm", "mode:thread_history_1.sqlite-shm",
        "newer:thread_history_12.sqlite", "column:thread_read_receipts.last_published_turn", "failed:thread_history_1.sqlite", "slow",
    ].map { WaitingNote(source: "codex", reason: $0) } + ["lsof", "folder", "failed"].map { WaitingNote(source: "omp", reason: $0) })

    // Every state, a row that was seen, no name, long texts, more rows than fit, a source that cannot be read.
    static func example(_ language: PocketLanguage) -> WaitingAnswer {
        func say(_ zh: String, _ en: String) -> String { language == .en ? en : zh }
        func item(_ source: String, _ name: String, _ state: String, _ minutes: Double, line: String? = nil, ask: String? = nil, seen: Bool = false) -> WaitingItem {
            WaitingItem(key: name, source: source, name: name, state: state, at: 1_800_000_000_000 - minutes * 60_000, line: line, ask: ask, seen: seen)
        }
        let items = [
            item("codex", say("账本对账", "Ledger check"), "finished", 42, line: say("三处差异已定位，需要你定取舍", "Three differences located, your call on two")),
            item("omp", "Pocket", "question", 6, line: "x", ask: say("测试全过，要发布吗？", "All tests pass. Release it?")),
            item("codex", say("行情接口", "Quotes API"), "failed", 190, line: say("额度用完，停在第三步", "out of quota at step 3")),
            item("codex", "季度报告数据核对与图表更新以及附录里的全部说明文字", "finished", 0.4, line: "The importer now handles all four formats, and the two failing cases were caused by a wrong time zone in the fixtures"),
            item("omp", "WWWWWWWWWWWWWWWWWWWWWWWW", "question", 7 * 1440, ask: "…"),
            item("codex", say("回归测试", "Regression run"), "queued", 75, line: "x", seen: true),
            item("codex", "", "finished", 26 * 60, seen: true),
            item("omp", "gypq Ågypq 账本", "finished", 61, line: "gypq Ågypq 账本（括号）", seen: true),
        ]
        let rest = (0..<3).map { item("codex", "rest \($0)", "finished", 5) }
        return WaitingAnswer(items: items + rest, count: 5, notes: [WaitingNote(source: "codex", reason: "side:state_5.sqlite")], total: 17)
    }

    // All entries as wide as the widest, one below the other, as a menu lays them out.
    @MainActor static func picture(_ rows: [WaitingRow], _ appearance: NSAppearance) throws -> Data {
        let width = rows.map(\.frame.width).max()!, height = rows.map(\.frame.height).reduce(0, +)
        let page = Page(frame: NSRect(x: 0, y: 0, width: width, height: height + 12))
        page.appearance = appearance
        var top: CGFloat = 6
        for row in rows {
            row.frame = NSRect(x: 0, y: top, width: width, height: row.frame.height)
            top += row.frame.height
            page.addSubview(row)
        }
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(width) * 2, pixelsHigh: Int(page.frame.height) * 2, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        bitmap.size = page.frame.size
        page.cacheDisplay(in: page.bounds, to: bitmap)
        return bitmap.representation(using: .png, properties: [:])!
    }
    final class Page: NSView {
        override var isFlipped: Bool { true }
        override func draw(_ dirtyRect: NSRect) {
            NSColor.windowBackgroundColor.setFill()
            bounds.fill()
        }
    }
}

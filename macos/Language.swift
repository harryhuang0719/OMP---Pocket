import Foundation

// Local to the menu bar app. The phone and each browser choose independently.
enum PocketLanguage: String, CaseIterable {
    case system, zh, en

    static let key = "PocketLanguage"

    static var selection: Self {
        Self(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .system
    }

    static var active: Self {
        resolve(selection, preferred: Locale.preferredLanguages.first ?? "zh")
    }

    static func resolve(_ choice: Self, preferred: String) -> Self {
        guard choice == .system else { return choice }
        let tag = preferred.lowercased().prefix { $0 != "-" && $0 != "_" }
        return ["zh", "cmn", "yue"].contains(String(tag)) ? .zh : .en
    }

    var title: String {
        switch self {
        case .system: return localized("跟随系统", "System")
        case .zh: return "中文"
        case .en: return "English"
        }
    }
}

func localized(_ zh: String, _ en: String) -> String {
    PocketLanguage.active == .en ? en : zh
}

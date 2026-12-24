import Foundation

// Only explicit setup choices persist. Live trust and device checks never do.
struct SetupState {
    enum Step: Int, CaseIterable {
        case welcome, apps, permissions, profile, dictation, practice, ready
        var title: String {
            ["Welcome", "Your apps", "Permissions", "Your device", "Dictation", "Try it", "Ready"][rawValue]
        }
    }

    var step: Step = .welcome
    var appsReady = false
    var accessibility = false
    var inputMonitoring = false
    var connected = false
    var profileMatches = false
    var busy = false
    var dictationConfirmed = false
    var wiredConfirmed = false
    var bluetoothConfirmed = false
    var controlsConfirmed = false

    static func isInstalled(at url: URL, home: URL) -> Bool {
        let location = url.resolvingSymlinksInPath().standardizedFileURL
        return [URL(fileURLWithPath: "/Applications/Creator Micro AI.app"),
                home.appendingPathComponent("Applications/Creator Micro AI.app")]
            .contains { $0.resolvingSymlinksInPath().standardizedFileURL == location }
    }

    // Bundle keeps the first Info.plist it reads for a path until this process ends.
    // Read the file each time, so an app updated while Setup is open is noticed.
    static func appInfo(at url: URL) -> [String: Any]? {
        CFBundleCopyInfoDictionaryInDirectory(url as CFURL) as? [String: Any]
    }

    static func isSupportedInputVersion(_ version: String?) -> Bool {
        guard let version, !version.isEmpty else { return false }
        let base = version.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)[0]
        let segments = base.split(separator: ".", omittingEmptySubsequences: false)
        guard (2...3).contains(segments.count) else { return false }
        var numbers: [Int] = []
        for segment in segments {
            guard !segment.isEmpty, segment.allSatisfy(\.isASCII), segment.allSatisfy(\.isNumber),
                  let parsed = Int(segment) else { return false }
            numbers.append(parsed)
        }
        let patch = numbers.count > 2 ? numbers[2] : 0
        return (numbers[0], numbers[1], patch) >= (0, 18, 4)
    }

    static func areAppsReady(installed: Bool, inputVersion: String?, hasKit: Bool, desktopAppsReady: [Bool]) -> Bool {
        installed && isSupportedInputVersion(inputVersion) && hasKit && desktopAppsReady.contains(true)
    }

    static func installedLayerLabels(chatReady: Bool, claudeReady: Bool, antigravityReady: Bool) -> [String] {
        var labels: [String] = []
        if chatReady { labels.append(contentsOf: ["1 Codex", "2 ChatGPT"]) }
        if claudeReady { labels.append(contentsOf: ["3 Claude Code", "4 Claude Chat"]) }
        if antigravityReady { labels.append("5 Antigravity") }
        return labels
    }

    var permissionsReady: Bool { accessibility && inputMonitoring }
    var machineReady: Bool { appsReady && permissionsReady && connected && profileMatches && !busy }
    var canFinish: Bool { machineReady && dictationConfirmed && wiredConfirmed && controlsConfirmed }
    var canContinue: Bool {
        guard !busy else { return false }
        switch step {
        case .welcome: return true
        case .apps: return appsReady
        case .permissions: return appsReady && permissionsReady
        case .profile: return machineReady
        case .dictation: return machineReady && dictationConfirmed
        case .practice, .ready: return canFinish
        }
    }

    mutating func restore(_ values: [String: Any], build: String) {
        self = SetupState()
        step = Step(rawValue: values["step"] as? Int ?? 0) ?? .welcome
        // Physical confirmations belong to a build, never to a future update.
        guard values["build"] as? String == build else { step = .welcome; return }
        dictationConfirmed = values["dictation"] as? Bool ?? false
        wiredConfirmed = values["wired"] as? Bool ?? false
        bluetoothConfirmed = values["bluetooth"] as? Bool ?? false
        controlsConfirmed = values["controls"] as? Bool ?? false
    }

    func saved(build: String) -> [String: Any] {
        ["step": step.rawValue, "build": build, "dictation": dictationConfirmed,
         "wired": wiredConfirmed, "bluetooth": bluetoothConfirmed, "controls": controlsConfirmed]
    }

    mutating func invalidatePhysicalChecks() {
        dictationConfirmed = false
        wiredConfirmed = false
        bluetoothConfirmed = false
        controlsConfirmed = false
    }
}

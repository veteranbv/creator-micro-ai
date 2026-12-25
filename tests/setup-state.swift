import Foundation

@main
enum SetupTests {
    // Runs the operation with a shell script in place of the vendor process.
    static func run(_ script: String, within limit: TimeInterval = 6) -> (result: SetupDeviceOperation.Result, child: Process) {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sh")
        child.arguments = ["-c", script]
        child.environment = [:]
        var result: SetupDeviceOperation.Result?
        let start = SetupDeviceOperation(makeProcess: { _, _ in child }).run
        start("--apply", nil) { result = $0 }
        let deadline = Date().addingTimeInterval(limit)
        while result == nil, Date() < deadline { CFRunLoopRunInMode(.defaultMode, 0.01, true) }
        if child.isRunning { kill(child.processIdentifier, SIGKILL) }
        guard let result else { preconditionFailure("No result in time: \(script)") }
        return (result, child)
    }

    static func operationTests() {
        let complete = "printf '%s\\n' '{\"type\":\"complete\",\"matches\":true}'"
        let failed = "printf '%s\\n' '{\"type\":\"failed\"}'"
        let stuck = "trap '' TERM; while :; do /bin/sleep 0.2; done"
        let ended = run(complete)
        precondition(ended.result.succeeded && ended.result.matches)
        let open = run("\(complete); \(stuck)")
        precondition(open.result.succeeded && open.result.matches, "A process that cannot end does not change a verified result")
        precondition(!open.child.isRunning, "The stuck process must not keep the device")
        precondition(run("\(complete); exit 1").result.succeeded, "A crash after the result does not change it")
        precondition(!run("\(failed); \(stuck)").result.succeeded)
        precondition(!run("exit 0").result.succeeded, "No result is a failure")
        // One message can arrive in pieces, and a cut one is not a result.
        precondition(run("printf '{\"type\":\"comp'; /bin/sleep 0.2; printf '%s\\n' 'lete\",\"matches\":true}'; \(stuck)").result.succeeded)
        precondition(!run("printf '{\"type\":\"complete\"'").result.succeeded)
        precondition(!run("/usr/bin/yes x").result.succeeded, "Endless output is stopped")
    }

    static func main() {
        operationTests()
        let home = URL(fileURLWithPath: "/tmp/setup-fixture-home")
        precondition(SetupState.isInstalled(at: home.appendingPathComponent("Applications/Creator Micro AI.app"), home: home))
        precondition(SetupState.isInstalled(at: URL(fileURLWithPath: "/Applications/Creator Micro AI.app"), home: home))
        for path in ["Downloads/Creator Micro AI.app", "Applications/Claude.app", "Applications/Creator Micro AI.app/Contents"] {
            precondition(!SetupState.isInstalled(at: home.appendingPathComponent(path), home: home))
        }
        for supported in ["0.18.4", "0.18.5", "0.19.0", "1.0.0", "1.1.0", "1.1", "1.2.0-beta.1"] {
            precondition(SetupState.isSupportedInputVersion(supported), "Expected Input \(supported) supported")
        }
        for unsupported in [nil, "", "0.18.3", "0.17.9", "0.9.9", "abc", "1..0", "1.2.3.4", "-1.0.0", "1.2.beta"] {
            precondition(!SetupState.isSupportedInputVersion(unsupported), "Expected Input \(unsupported ?? "nil") rejected")
        }
        precondition(SetupState.areAppsReady(installed: true, inputVersion: "1.1.0", hasKit: true, desktopAppsReady: [false, false, true]),
                     "One supported desktop app satisfies setup compatibility")
        precondition(!SetupState.areAppsReady(installed: true, inputVersion: "1.1.0", hasKit: true, desktopAppsReady: [false, false, false]),
                     "Zero supported desktop apps cannot satisfy setup compatibility")
        precondition(!SetupState.areAppsReady(installed: true, inputVersion: "1.1.0", hasKit: false, desktopAppsReady: [true, true, true]),
                     "Missing Input app.asar cannot satisfy setup compatibility")
        precondition(!SetupState.areAppsReady(installed: false, inputVersion: "1.1.0", hasKit: true, desktopAppsReady: [true, true, true]),
                     "Uninstalled helper cannot satisfy setup compatibility")
        precondition(SetupState.installedLayerLabels(chatReady: true, claudeReady: true, antigravityReady: true)
                     == ["1 Codex", "2 ChatGPT", "3 Claude Code", "4 Claude Chat", "5 Antigravity"])
        precondition(SetupState.installedLayerLabels(chatReady: true, claudeReady: false, antigravityReady: false)
                     == ["1 Codex", "2 ChatGPT"])
        precondition(SetupState.installedLayerLabels(chatReady: false, claudeReady: false, antigravityReady: true)
                     == ["5 Antigravity"])
        precondition(SetupState.installedLayerLabels(chatReady: false, claudeReady: false, antigravityReady: false).isEmpty)
        var state = SetupState()
        precondition(state.canContinue && !state.canFinish)
        for step in SetupState.Step.allCases where step != .welcome {
            state.step = step
            precondition(!state.canContinue)
        }
        state.appsReady = true
        state.step = .permissions
        state.accessibility = true
        precondition(!state.canContinue, "Both permissions are required")
        state.inputMonitoring = true
        precondition(state.canContinue)
        state.step = .profile
        state.connected = true
        precondition(!state.canContinue, "Connection does not prove the profile matches")
        state.profileMatches = true
        precondition(state.canContinue && !state.canFinish)
        state.dictationConfirmed = true
        state.wiredConfirmed = true
        state.controlsConfirmed = true
        state.step = .ready
        precondition(state.canFinish, "Bluetooth is optional, not silently passed")
        state.busy = true
        precondition(!state.canFinish && !state.canContinue)
        state.busy = false
        let saved = state.saved(build: "test-build")
        precondition(Set(saved.keys) == ["step", "build", "dictation", "wired", "bluetooth", "controls"])
        state.restore(saved, build: "test-build")
        precondition(state.step == .ready && state.controlsConfirmed && state.wiredConfirmed)
        precondition(!state.accessibility && !state.inputMonitoring && !state.connected && !state.profileMatches)
        precondition(!state.canFinish, "Restoring progress cannot restore live checks")
        state.restore(saved, build: "different-build")
        precondition(state.step == .welcome && !state.controlsConfirmed && !state.wiredConfirmed)
        state.restore(["build": "test-build", "step": 999], build: "test-build")
        precondition(state.step == .welcome)
        state.dictationConfirmed = true; state.wiredConfirmed = true; state.bluetoothConfirmed = true; state.controlsConfirmed = true
        state.invalidatePhysicalChecks()
        precondition(!state.dictationConfirmed && !state.wiredConfirmed && !state.bluetoothConfirmed && !state.controlsConfirmed)

        func decode(_ value: String, success: Bool = true) -> SetupDeviceOperation.Result {
            SetupDeviceOperation.decode(Data(value.utf8), success: success)
        }
        let completed = "{\"type\":\"complete\",\"matches\":true}\n"
        precondition(decode(completed).matches && decode(completed).succeeded)
        precondition(!decode(completed, success: false).succeeded)
        let different = decode("{\"type\":\"complete\",\"matches\":false}\n")
        precondition(different.succeeded && !different.matches)
        for invalid in ["", "{}", "garbage\n" + completed, completed + completed,
                        "{\"type\":\"failed\"}\n" + completed,
                        "{\"type\":\"complete\",\"matches\":1}\n",
                        "{\"type\":\"complete\",\"matches\":true,\"extra\":1}\n"] {
            precondition(!decode(invalid).succeeded)
        }
        for (output, finished) in [(completed, true), ("{\"type\":\"failed\"}\n", true), ("", false), ("\n", false),
                                   (String(completed.dropLast()), false), ("{\"type\":\"backup\"}\n", false), (completed + "{", false)] {
            precondition(SetupDeviceOperation.isFinished(Data(output.utf8)) == finished, output)
        }
        let backup = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Creator Micro AI/backups/device-fixture/keymap.before.json").path
        func event(_ path: String) -> String {
            let data = try! JSONSerialization.data(withJSONObject: ["type": "backup", "file": path])
            return String(decoding: data, as: UTF8.self) + "\n"
        }
        let recovered = decode(event(backup) + "{\"type\":\"failed\"}\n", success: false)
        precondition(!recovered.succeeded && recovered.backup?.path == backup,
                     "A failed write must preserve the safe recovery location")
        precondition(decode(event(backup) + completed).succeeded)
        for invalid in ["relative/keymap.before.json", "/tmp/keymap.before.json", backup + "/../../../../keymap.before.json"] {
            let result = decode(event(invalid) + completed)
            precondition(!result.succeeded && result.backup == nil)
        }
        precondition(!decode(event(backup) + event(backup) + completed).succeeded)
        precondition(!decode(completed + event(backup)).succeeded)
        print("PASS: setup gates, build-scoped progress, independent permissions, protocol failures and private recovery paths. No device access.")
    }
}

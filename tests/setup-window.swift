import AppKit
import CryptoKit

private final class SetupLifecycleDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        DispatchQueue.main.async {
            SetupWindowPreview.checkLaunchedLifecycle()
            NSApp.terminate(nil)
        }
    }
}

// Optional visual fixture. No bridge, hotkeys or device operation can start.
// Compile with SetupWindow, SetupState, SetupDeviceOperation and HelperHealth.
@main
enum SetupWindowPreview {
    static func require(_ condition: Bool, _ message: String) {
        guard condition else { print("FAIL: \(message)"); exit(1) }
    }

    static func preferences(_ suite: String) -> UserDefaults {
        guard let defaults = UserDefaults(suiteName: suite) else {
            print("FAIL: isolated fixture preferences could not be created"); exit(1)
        }
        return defaults
    }

    static func executableFingerprint() -> String {
        guard let url = Bundle.main.executableURL, let bytes = try? Data(contentsOf: url) else {
            print("FAIL: fixture executable could not be read"); exit(1)
        }
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }

    static func main() {
        if CommandLine.arguments.dropFirst().first == "--lifecycle" { checkLifecycle(); return }
        let render = CommandLine.arguments.dropFirst().first == "--render"
        if render { checkInstalledApps(); checkRecovery(); renderScreens(); return }
        guard let step = Int(CommandLine.arguments.dropFirst().first ?? "0"), (0...6).contains(step) else { return }
        let suite = "community.creatormicroai.setup-fixture-preferences"
        let defaults = preferences(suite)
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        let build = executableFingerprint()
        defaults.set(["step": step, "build": build], forKey: "setupProgress")
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let controller = SetupWindow(health: { HelperHealth() },
                                     pauseBridge: { $0(false) }, resumeBridge: {}, defaults: defaults)
        controller.window?.title = "Setup visual fixture · no device access"
        controller.present()
        // Bound an unattended visual session. This is not a hardware test.
        Timer.scheduledTimer(withTimeInterval: 180, repeats: false) { _ in app.stop(nil) }
        app.run()
        controller.close()
    }

    static func checkLifecycle() {
        let app = NSApplication.shared
        require(app.setActivationPolicy(.accessory), "Fixture must start as an accessory app")
        let delegate = SetupLifecycleDelegate()
        app.delegate = delegate
        // Bound a missing launch callback without delaying successful checks.
        Timer.scheduledTimer(withTimeInterval: 10, repeats: false) { _ in
            require(false, "Lifecycle fixture did not finish within its ten-second limit")
        }
        withExtendedLifetime(delegate) { app.run() }
        require(false, "Lifecycle event loop ended before fixture completion")
    }

    static func checkLaunchedLifecycle() {
        let app = NSApplication.shared
        require(app.isRunning && NSRunningApplication.current.isFinishedLaunching,
                "Lifecycle checks require a running, fully launched app")
        let suite = "community.creatormicroai.setup-fixture-preferences"
        let defaults = preferences(suite)
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        let controller = SetupWindow(health: { HelperHealth() },
                                     pauseBridge: { $0(false) }, resumeBridge: {}, defaults: defaults)
        controller.window?.title = "Setup lifecycle fixture · no device access"
        for _ in 0..<2 {
            controller.present()
            require(app.activationPolicy() == .accessory, "Opening setup must preserve accessory activation policy")
            require(controller.window?.isVisible == true, "Accessory setup window must be visible")
            controller.present()
            require(app.activationPolicy() == .accessory, "Presenting open setup must preserve accessory activation policy")
            controller.close()
            require(controller.window?.isVisible == false, "Setup window must close")
            require(app.activationPolicy() == .accessory, "Closing setup must preserve accessory activation policy")
        }
        print("Setup open, close and reopen preserve accessory activation policy. No device access.")
    }

    // Apps are updated, replaced and removed while Setup stays open.
    static func checkInstalledApps() {
        _ = NSApplication.shared
        let files = FileManager.default
        let applications = files.temporaryDirectory.appendingPathComponent("setup-apps-\(UUID().uuidString)")
        defer { try? files.removeItem(at: applications) }
        func install(_ app: String, identifier: String, version: String) {
            let contents = applications.appendingPathComponent("\(app)/Contents")
            do {
                try files.createDirectory(at: contents.appendingPathComponent("Resources"), withIntermediateDirectories: true)
                let info: NSDictionary = ["CFBundleIdentifier": identifier, "CFBundleShortVersionString": version]
                try info.write(to: contents.appendingPathComponent("Info.plist"))
                try Data().write(to: contents.appendingPathComponent("Resources/app.asar"))
            } catch { require(false, "Fixture app could not be written") }
        }
        func remove(_ app: String) {
            do { try files.removeItem(at: applications.appendingPathComponent(app)) }
            catch { require(false, "Fixture app could not be removed") }
        }
        let suite = "community.creatormicroai.setup-fixture-preferences"
        let defaults = preferences(suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(["step": SetupState.Step.apps.rawValue, "build": executableFingerprint()], forKey: "setupProgress")
        install("input.app", identifier: "example.input", version: "0.18.3")
        install("Claude.app", identifier: "example.other", version: "1.0")
        let controller = SetupWindow(health: { HelperHealth() }, pauseBridge: { $0(false) }, resumeBridge: {},
                                     defaults: defaults, applications: applications)
        func shows(_ text: String) -> Bool {
            func contains(_ node: NSView) -> Bool {
                (node as? NSTextField)?.stringValue.hasPrefix(text) == true || node.subviews.contains(where: contains)
            }
            controller.refresh()
            guard let view = controller.window?.contentView else { return false }
            return contains(view)
        }
        let inputNeeded = "Needs attention: install Work Louder Input"
        require(shows(inputNeeded) && !shows("✓ Claude detected"), "Unsupported apps must need attention")
        install("input.app", identifier: "example.input", version: "0.18.4")
        install("Claude.app", identifier: "com.anthropic.claudefordesktop", version: "1.0")
        require(shows("✓ Input 0.18.4 detected"), "An Input update must be noticed while Setup is open")
        require(shows("✓ Claude detected"), "A replaced desktop app must be noticed while Setup is open")
        remove("input.app")
        remove("Claude.app")
        require(shows(inputNeeded) && !shows("✓ Claude detected"), "Removed apps must need attention again")
        print("Setup notices updated, replaced and removed apps. Synthetic app folders only.")
    }

    // After a failed attempt the device holds something else than its owner's profile.
    static func checkRecovery() {
        let suite = "community.creatormicroai.setup-fixture-preferences"
        let defaults = preferences(suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        let controller = SetupWindow(health: { HelperHealth() }, pauseBridge: { $0(false) }, resumeBridge: {}, defaults: defaults)
        let backups = SetupDeviceOperation.backups
        let own = backups.appendingPathComponent("device-own/keymap.before.json")
        let left = backups.appendingPathComponent("device-left/keymap.before.json")
        func finish(_ succeeded: Bool, saved: URL?, restoring chosen: URL? = nil) {
            controller.noteRecovery(.init(matches: false, backup: saved, succeeded: succeeded), restoring: chosen)
        }
        func starts(at folder: URL, _ message: String) {
            require(controller.restorePanel().directoryURL?.standardizedFileURL.path == folder.standardizedFileURL.path, message)
        }
        starts(at: backups, "Restoring starts where the recovery copies are")
        finish(false, saved: own)
        starts(at: own.deletingLastPathComponent(), "A failed apply leads to the copy it made")
        finish(false, saved: left, restoring: own)
        starts(at: own.deletingLastPathComponent(), "A failed restore leads to the copy it was restoring")
        finish(false, saved: nil, restoring: left)
        starts(at: own.deletingLastPathComponent(), "Without a new copy, the last one stays")
        finish(true, saved: left, restoring: own)
        starts(at: left.deletingLastPathComponent(), "A finished restore leads to the copy that undoes it")
        print("Restoring starts at the recovery copy that leads back. No dialog or device access.")
    }

    // Render only this fixture's view, not the screen or other apps.
    static func renderScreens() {
        _ = NSApplication.shared
        NSApp.appearance = NSAppearance(named: .aqua)
        let suite = "community.creatormicroai.setup-fixture-preferences"
        let defaults = preferences(suite)
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }
        let build = executableFingerprint()
        let directory = URL(fileURLWithPath: "build/setup-preview/renders", isDirectory: true)
        do { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
        catch { print("FAIL: fixture output directory could not be created"); exit(1) }
        for step in 0...6 {
            defaults.set(["step": step, "build": build], forKey: "setupProgress")
            var fixtureHealth = HelperHealth()
            fixtureHealth.claudeCopyFailure = .assistantEvidence
            let controller = SetupWindow(health: { fixtureHealth },
                                         pauseBridge: { $0(false) }, resumeBridge: {}, defaults: defaults)
            guard let view = controller.window?.contentView else {
                print("FAIL: setup content view is missing"); exit(1)
            }
            // The cached content view excludes the window's normal background.
            view.wantsLayer = true
            view.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
            view.layoutSubtreeIfNeeded()
            func containsFailure(_ node: NSView) -> Bool {
                if let label = node as? NSTextField, label.stringValue.contains("Claude Copy: C6:") { return true }
                return node.subviews.contains(where: containsFailure)
            }
            require(containsFailure(view), "Copy failure must be visible on every setup step")
            func checkLayout(_ node: NSView) {
                require(!node.hasAmbiguousLayout, "Ambiguous setup layout: \(type(of: node))")
                if let scroll = node as? NSScrollView {
                    require(scroll.frame.width > 600, "The content column must fill the available window")
                    require(scroll.contentView.bounds.origin.y == 0, "Each step starts at the top")
                    if let document = scroll.documentView, document.frame.height > scroll.contentView.bounds.height + 20 {
                        scroll.contentView.scroll(to: NSPoint(x: 0, y: 20))
                        scroll.layoutSubtreeIfNeeded()
                        require(scroll.contentView.bounds.origin.y == 20, "Long steps remain scrollable")
                        scroll.contentView.scroll(to: .zero)
                    }
                }
                node.subviews.forEach(checkLayout)
            }
            checkLayout(view)
            guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else {
                print("FAIL: setup render buffer could not be created"); exit(1)
            }
            view.cacheDisplay(in: view.bounds, to: bitmap)
            guard let png = bitmap.representation(using: .png, properties: [:]) else {
                print("FAIL: setup render could not be encoded"); exit(1)
            }
            do { try png.write(to: directory.appendingPathComponent("step-\(step).png")) }
            catch { print("FAIL: setup render could not be saved"); exit(1) }
            require(view.bounds.width >= 880 && view.bounds.height >= 600, "Setup window must fit its minimum layout")
            print("Rendered setup screen \(step). No bridge, hotkeys or device access.")
            controller.close()
        }
    }
}

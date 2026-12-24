import AppKit
import Foundation

enum WorkspaceMode: String, CaseIterable {
    case codex
    case chatgpt
    case claudeCode = "claude-code"
    case claude
    case antigravity

    var processToken: String {
        switch self {
        case .codex: return "cc.worklouder.ai.codex"
        case .claudeCode: return "cc.worklouder.ai.claude-code"
        case .claude: return "cc.worklouder.ai.claude"
        case .chatgpt: return "cc.worklouder.ai.chatgpt"
        case .antigravity: return "cc.worklouder.ai.antigravity"
        }
    }

    var layer: Int {
        switch self {
        case .codex: return 1
        case .chatgpt: return 2
        case .claudeCode: return 3
        case .claude: return 4
        case .antigravity: return 5
        }
    }

    var appURL: URL {
        switch self {
        case .codex, .chatgpt: return URL(fileURLWithPath: "/Applications/ChatGPT.app")
        case .claudeCode, .claude: return URL(fileURLWithPath: "/Applications/Claude.app")
        case .antigravity: return URL(fileURLWithPath: "/Applications/Antigravity.app")
        }
    }

    var bundleIdentifier: String {
        switch self {
        case .codex, .chatgpt: return "com.openai.codex"
        case .claudeCode, .claude: return "com.anthropic.claudefordesktop"
        case .antigravity: return "com.google.antigravity"
        }
    }

    static func from(layer: Int) -> WorkspaceMode? {
        allCases.first(where: { $0.layer == layer })
    }
}

struct BridgeMessage: Decodable {
    let type: String
    let layer: Int?
    let requestId: Int?
}

// Private inherited pipes, not a socket accessible to unrelated local processes.
final class DeviceBridge {
    var onMessage: ((BridgeMessage) -> Void)?
    var onFailure: ((HelperHealth.BridgeFailure) -> Void)?
    private var process: Process?
    private var input: FileHandle?
    private var output: FileHandle?
    private var buffer = Data()
    private var requestID = 0
    private var permanentlyStopped = false
    private var pausedForSetup = false
    private var pausedForSleep = false
    private var allowAutoStart = true
    private var nextStart: TimeInterval = 0
    private var failures = 0
    private var readyAt: TimeInterval?
    private var retryWork: DispatchWorkItem?
    private var expectedExits: Set<ObjectIdentifier> = []
    // The child gives its own cleanup two seconds after SIGTERM. A vendor call that
    // blocks its event loop never sees the signal, so force the exit after that.
    private static let killDelay: TimeInterval = 3
    // The child's own five-second deadline cannot run while a vendor call blocks its
    // event loop, so also watch from here. A child owes a message after launch, after
    // an error and after each request. A ready child with no request may stay quiet.
    // Twelve seconds covers one status poll plus the request behind it.
    private var overdueWork: DispatchWorkItem?
    private let replyTimeout: TimeInterval
    private let launchTimeout: TimeInterval
    private let makeProcess: () -> Process?
    private let uptime: () -> TimeInterval
    private var shouldStop: Bool { permanentlyStopped || pausedForSetup || pausedForSleep }

    init(makeProcess: @escaping () -> Process? = DeviceBridge.makeVendorProcess,
         now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         replyTimeout: TimeInterval = 12, launchTimeout: TimeInterval = 30) {
        self.makeProcess = makeProcess
        self.uptime = now
        self.replyTimeout = replyTimeout
        self.launchTimeout = launchTimeout
    }

    static func makeVendorProcess() -> Process? {
        guard let script = Bundle.main.path(forResource: "worklouder_device_bridge", ofType: "js") else { return nil }
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/Applications/input.app/Contents/MacOS/input")
        task.arguments = [script]
        task.environment = VendorChild.environment()
        return task
    }

    func start() {
        allowAutoStart = true
        guard !shouldStop, process == nil, uptime() >= nextStart else { return }
        cancelRetry()
        guard let task = makeProcess() else {
            failed(.launchFailed)
            return
        }
        let incoming = Pipe(), outgoing = Pipe()
        task.standardInput = incoming
        task.standardOutput = outgoing
        task.standardError = FileHandle.nullDevice
        process = task
        input = incoming.fileHandleForWriting
        output = outgoing.fileHandleForReading
        buffer.removeAll()
        outgoing.fileHandleForReading.readabilityHandler = { [weak self, weak task] handle in
            let data = BridgePipe.readAvailable(from: handle)
            if data.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async {
                guard let self, let task, self.process === task else { return }
                if !data.isEmpty { self.consume(data) }
            }
        }
        task.terminationHandler = { [weak self, weak task] _ in
            DispatchQueue.main.async {
                guard let self, let task else { return }
                let expected = self.expectedExits.remove(ObjectIdentifier(task)) != nil
                guard self.process === task else { return }
                self.closeHandles()
                self.process = nil
                if expected {
                    if !self.shouldStop && self.allowAutoStart { self.start() }
                    return
                }
                if !self.shouldStop {
                    let reason: HelperHealth.BridgeFailure
                    if task.terminationReason == .uncaughtSignal {
                        reason = .crashed
                    } else if task.terminationStatus == 2 {
                        reason = .kitUnavailable
                    } else {
                        reason = .exited
                    }
                    self.failed(reason)
                }
            }
        }
        do {
            try BridgePipe.prepareWriter(incoming.fileHandleForWriting.fileDescriptor)
            try task.run()
            // Only the child may hold these ends; otherwise EOF/EPIPE is hidden.
            // Foundation may already have closed them while launching the child.
            try? incoming.fileHandleForReading.close()
            try? outgoing.fileHandleForWriting.close()
            expectMessage(within: launchTimeout)
        }
        catch {
            if task.isRunning { task.terminate() }
            closeHandles()
            process = nil
            failed(.launchFailed)
        }
    }

    private func expectMessage(within timeout: TimeInterval) {
        messageReceived()
        let work = DispatchWorkItem { [weak self] in self?.terminateCurrent() }
        overdueWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: work)
    }

    private func messageReceived() {
        overdueWork?.cancel()
        overdueWork = nil
    }

    private func cancelRetry() {
        retryWork?.cancel()
        retryWork = nil
    }

    private func failed(_ reason: HelperHealth.BridgeFailure) {
        // A ready message alone must not reset a rapidly crashing child.
        // Thirty healthy seconds resets the 3, 6, 12, 24, 30-second retry sequence.
        if let readyAt, uptime() - readyAt >= 30 { failures = 0 }
        readyAt = nil
        let delay = min(30.0, 3.0 * pow(2.0, Double(failures)))
        failures = min(failures + 1, 4)
        nextStart = uptime() + delay
        onMessage?(BridgeMessage(type: "error", layer: nil, requestId: nil))
        onFailure?(reason)
        cancelRetry()
        let work = DispatchWorkItem { [weak self] in
            self?.retryWork = nil
            self?.start()
        }
        retryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    func focus(_ mode: WorkspaceMode) -> Int? {
        guard process?.isRunning == true, let input else { return nil }
        requestID += 1
        let payload: [String: Any] = ["type": "focus", "token": mode.processToken, "requestId": requestID]
        guard var data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
        data.append(0x0A)
        do { try input.write(contentsOf: data) }
        catch { terminateCurrent(); return nil }
        // A later request must not give a silent child more time.
        if overdueWork == nil { expectMessage(within: replyTimeout) }
        return requestID
    }

    private func consume(_ data: Data) {
        buffer.append(data)
        while let newline = buffer.firstIndex(of: 0x0A) {
            let line = buffer.prefix(upTo: newline)
            guard line.count <= 4096 else { terminateCurrent(); return }
            buffer.removeSubrange(...newline)
            guard let message = try? JSONDecoder().decode(BridgeMessage.self, from: line),
                  ["ready", "layer", "applied", "error"].contains(message.type),
                  message.layer == nil || WorkspaceLayers.validRange.contains(message.layer!) else { continue }
            if message.type == "ready", message.layer != nil, readyAt == nil { readyAt = uptime() }
            switch message.type {
            case "ready": messageReceived()
            case "applied" where message.requestId == requestID: messageReceived()
            case "applied", "error": expectMessage(within: replyTimeout)
            default: break
            }
            onMessage?(message)
        }
        if buffer.count > 4096 { buffer.removeAll(); terminateCurrent() }
    }

    private func closeHandles() {
        output?.readabilityHandler = nil
        try? output?.close()
        try? input?.close()
        output = nil
        input = nil
        buffer.removeAll()
    }

    private func suspendChild() {
        cancelRetry()
        if let readyAt, uptime() - readyAt >= 30 { failures = 0 }
        readyAt = nil
        closeHandles()
        if let task = process {
            expectedExits.insert(ObjectIdentifier(task))
            terminateCurrent()
        }
    }

    private func terminateCurrent() {
        guard let task = process else { return }
        task.terminate()
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.killDelay) { Self.forceExit(task) }
    }

    private static func forceExit(_ task: Process) {
        if task.isRunning { kill(task.processIdentifier, SIGKILL) }
    }

    func stop() {
        permanentlyStopped = true
        suspendChild()
    }

    // The app exits as soon as applicationWillTerminate returns, so no later
    // main-queue work can run. Wait here, for a bounded time, instead.
    func stopAndWait() {
        let task = process
        stop()
        guard let task else { return }
        let deadline = Date().addingTimeInterval(Self.killDelay)
        while task.isRunning, Date() < deadline { usleep(20_000) }
        Self.forceExit(task)
    }

    func pauseForSetup(completion: @escaping (Bool) -> Void) {
        pausedForSetup = true
        suspendChild()
        onMessage?(BridgeMessage(type: "error", layer: nil, requestId: nil))
        let deadline = Date().addingTimeInterval(4)
        func check() {
            if process?.isRunning != true {
                if let task = process { expectedExits.remove(ObjectIdentifier(task)) }
                closeHandles()
                process = nil
                completion(true)
            } else if Date() >= deadline {
                completion(false)
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: check)
            }
        }
        check()
    }

    func resumeAfterSetup() {
        pausedForSetup = false
        allowAutoStart = true
        start()
    }

    func pauseForSleep() {
        guard !permanentlyStopped else { return }
        let wasActive = process != nil || retryWork != nil
        pausedForSleep = true
        suspendChild()
        if !pausedForSetup && wasActive {
            onMessage?(BridgeMessage(type: "error", layer: nil, requestId: nil))
        }
    }

    func resumeAfterWake(shouldRestart: Bool = true) {
        guard pausedForSleep else { return }
        pausedForSleep = false
        allowAutoStart = shouldRestart
        failures = 0
        nextStart = 0
        if !shouldStop {
            if process?.isRunning != true {
                if let task = process { expectedExits.remove(ObjectIdentifier(task)) }
                process = nil
            }
            if shouldRestart { start() }
        }
    }
}

final class HelperLifecycle: NSObject, NSApplicationDelegate {
    private let bridge: DeviceBridge
    private let healthSnapshot: () -> HelperHealth
    private var statusItem: NSStatusItem?
    private lazy var setup = SetupWindow(health: healthSnapshot,
        pauseBridge: { [weak self] completion in
            guard let self else { completion(false); return }
            self.bridge.pauseForSetup(completion: completion)
        }, resumeBridge: { [weak self] in self?.bridge.resumeAfterSetup() })
    private let connectionInfo = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let accessibilityInfo = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let inputMonitoringInfo = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let switchingInfo = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let copyInfo = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let recoveryInfo = NSMenuItem(title: "Check device connection, Input installation and Input Monitoring.", action: nil, keyEquivalent: "")
    private let permissionInfo = NSMenuItem(title: "After updating, re-add this app in both permission lists, then quit and reopen.", action: nil, keyEquivalent: "")
    init(bridge: DeviceBridge, health: @escaping () -> HelperHealth) {
        self.bridge = bridge
        self.healthSnapshot = health
    }
    func configureMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        item.button?.image = NSImage(systemSymbolName: "keyboard", accessibilityDescription: "Creator Micro AI")
        let menu = NSMenu()
        let info = NSMenuItem(title: "Creator Micro AI · local helper", action: nil, keyEquivalent: "")
        info.isEnabled = false
        menu.addItem(info)
        let setupItem = NSMenuItem(title: "Setup & Status…", action: #selector(openSetup), keyEquivalent: "")
        setupItem.target = self
        menu.addItem(setupItem)
        menu.addItem(.separator())
        for row in [connectionInfo, accessibilityInfo, inputMonitoringInfo, switchingInfo, copyInfo, recoveryInfo, permissionInfo] {
            row.isEnabled = false
            menu.addItem(row)
        }
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "Quit Creator Micro AI", action: #selector(quitHelper), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        item.menu = menu
        statusItem = item
        updateStatus()
    }
    func updateStatus() {
        setup.refresh()
        let current = healthSnapshot()
        connectionInfo.title = current.connectionTitle
        accessibilityInfo.title = current.accessibilityTitle
        inputMonitoringInfo.title = current.inputMonitoringTitle
        switchingInfo.title = current.switchingTitle
        copyInfo.title = current.claudeCopyFailure?.title ?? ""
        copyInfo.isHidden = current.claudeCopyFailure == nil
        recoveryInfo.isHidden = current.connection != .unavailable
        permissionInfo.isHidden = current.accessibilityTrusted && current.inputMonitoringTrusted
        let description = "Creator Micro AI. \(current.connectionTitle). \(current.accessibilityTitle). \(current.inputMonitoringTitle). \(current.switchingTitle)."
        statusItem?.button?.image = NSImage(systemSymbolName: current.needsAttention ? "exclamationmark.triangle" : "keyboard",
                                          accessibilityDescription: description)
        statusItem?.button?.toolTip = description
    }
    @objc private func openSetup() { setup.present() }
    @objc private func handleWillSleep(_ notification: Notification) {
        bridge.pauseForSleep()
        updateStatus()
    }
    @objc private func handleDidWake(_ notification: Notification) {
        let current = healthSnapshot()
        bridge.resumeAfterWake(shouldRestart: current.accessibilityTrusted && current.inputMonitoringTrusted)
        updateStatus()
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let workspaceCenter = NSWorkspace.shared.notificationCenter
        workspaceCenter.addObserver(self, selector: #selector(handleWillSleep(_:)),
                                    name: NSWorkspace.willSleepNotification, object: nil)
        workspaceCenter.addObserver(self, selector: #selector(handleDidWake(_:)),
                                    name: NSWorkspace.didWakeNotification, object: nil)
        if setup.needsFirstRun || CommandLine.arguments.contains("--setup") { setup.present() }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        setup.present()
        return false
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if setup.isBusy { NSSound.beep(); setup.present(); return .terminateCancel }
        return .terminateNow
    }
    @objc private func quitHelper() { NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        bridge.stopAndWait()
    }
}

import AppKit
import Darwin
import Foundation

@main
enum DeviceBridgeTests {
    static func until(_ description: String, timeout: TimeInterval = 8, _ done: () -> Bool) {
        let deadline = Date().addingTimeInterval(timeout)
        while !done(), Date() < deadline {
            CFRunLoopRunInMode(.defaultMode, 0.01, true)
        }
        precondition(done(), description)
    }

    static func fixture() -> Process {
        let child = Process()
        child.executableURL = URL(fileURLWithPath: "/bin/sh")
        child.arguments = ["-c", "printf '%s\\n' '{\"type\":\"ready\",\"layer\":1}'; while IFS= read -r line; do :; done"]
        child.environment = [:]
        return child
    }

    // Ignores SIGTERM and closed input, like a vendor call that blocks the event loop.
    static func blockedFixture() -> Process {
        let child = fixture()
        child.arguments = ["-c", "trap '' TERM; printf '%s\\n' '{\"type\":\"ready\",\"layer\":1}'; while :; do /bin/sleep 0.2; done"]
        return child
    }

    static func killed(_ child: Process) -> Bool {
        !child.isRunning && child.terminationReason == .uncaughtSignal && child.terminationStatus == SIGKILL
    }

    static func blockedChildTests() {
        var children: [Process] = [], ready = 0, failures = 0
        let bridge = DeviceBridge(makeProcess: {
            let child = blockedFixture()
            children.append(child)
            return child
        })
        bridge.onMessage = { if $0.type == "ready" { ready += 1 } }
        bridge.onFailure = { _ in failures += 1 }
        bridge.start()
        until("Blocked child is ready") { ready == 1 }
        var paused: Bool?
        bridge.pauseForSetup { paused = $0 }
        until("Setup pause outlasts a blocked child") { paused != nil }
        precondition(paused == true && killed(children[0]), "A blocked child must be killed before setup gives up")
        bridge.resumeAfterSetup()
        until("Restart after killing a blocked child") { ready == 2 }

        // Wake while the old child is still blocked. Its forced exit starts the new one.
        bridge.pauseForSleep()
        bridge.resumeAfterWake()
        precondition(children.count == 2 && children[1].isRunning, "Never run two children at once")
        until("Replace a blocked child after wake") { ready == 3 }
        precondition(killed(children[1]) && failures == 0, "An intentional kill is not a crash")

        // Quit cannot rely on later main-queue work.
        var began = Date()
        bridge.stopAndWait()
        precondition(-began.timeIntervalSinceNow < 4)
        until("Quit kills a blocked child", timeout: 1) { killed(children[2]) }

        let healthy = fixture()
        let healthyBridge = DeviceBridge(makeProcess: { healthy })
        var healthyReady = false
        healthyBridge.onMessage = { if $0.type == "ready" { healthyReady = true } }
        healthyBridge.start()
        until("Healthy child is ready") { healthyReady }
        began = Date()
        healthyBridge.stopAndWait()
        precondition(!healthy.isRunning && -began.timeIntervalSinceNow < 2, "A healthy child must not delay quit")
    }

    static func main() {
        blockedChildTests()
        // The production class talks to a real child over pipes. No vendor code,
        // permission requests, keyboard events or device connections are used.
        var children: [Process] = [], failures: [HelperHealth.BridgeFailure] = []
        var readyCount = 0
        var health = HelperHealth()
        let bridge = DeviceBridge(makeProcess: {
            let child = fixture()
            children.append(child)
            return child
        })
        bridge.onFailure = { failures.append($0); health.bridgeFailed($0) }
        bridge.onMessage = {
            health.receive(type: $0.type, layer: $0.layer)
            if $0.type == "ready" { readyCount += 1 }
        }
        bridge.start()
        until("Initial ready handshake") { readyCount == 1 }
        precondition(bridge.focus(.codex) != nil)
        // SIGKILL exercises signal termination without generating a crash report.
        precondition(kill(children[0].processIdentifier, SIGKILL) == 0)
        until("Detect terminated child") { failures.count == 1 }
        precondition(failures[0] == .crashed)
        precondition(health.bridgeFailure == .crashed, "Synthetic error must not erase the process failure reason")
        for _ in 0..<100 { bridge.start() }
        precondition(children.count == 1, "Status refresh must not bypass backoff")
        until("Automatic restart without Reopen") { readyCount == 2 }
        precondition(children.count == 2 && children[1].isRunning)
        precondition(bridge.focus(.claude) != nil)
        precondition(bridge.focus(.antigravity) != nil)
        var paused: Bool?
        bridge.pauseForSetup { paused = $0 }
        until("Setup pauses and reaps its child") { paused != nil }
        precondition(paused == true && !children[1].isRunning)
        precondition(failures.count == 1, "Intentional stop is not a crash")
        bridge.start()
        precondition(children.count == 2)
        bridge.resumeAfterSetup()
        until("Resume after setup") { readyCount == 3 }
        bridge.stop()
        until("Quit closes the child") { !children[2].isRunning }

        // A monotonic fake clock makes all backoff boundaries deterministic.
        var clock: TimeInterval = 100, launches = 0
        let missing = DeviceBridge(makeProcess: {
            launches += 1
            let child = Process()
            child.executableURL = URL(fileURLWithPath: "/nonexistent-bridge-fixture")
            return child
        }, now: { clock })
        var launchFailure: HelperHealth.BridgeFailure?
        missing.onFailure = { launchFailure = $0 }
        for (index, delay) in [3.0, 6, 12, 24, 30, 30].enumerated() {
            missing.start()
            precondition(launches == index + 1 && launchFailure == .launchFailed)
            clock += delay - 0.01
            for _ in 0..<20 { missing.start() }
            precondition(launches == index + 1)
            clock += 0.01
        }
        missing.stop()
        clock += 100
        missing.start()
        precondition(launches == 6, "Stopped bridge cannot restart")

        var stableChildren: [Process] = [], stableReady = 0, stableFailures = 0
        clock = 100
        let stable = DeviceBridge(makeProcess: {
            let child = fixture()
            stableChildren.append(child)
            return child
        }, now: { clock })
        stable.onMessage = { if $0.type == "ready" { stableReady += 1 } }
        stable.onFailure = { _ in stableFailures += 1 }
        for cycle in 0..<3 {
            stable.start()
            until("Ready for recovery cycle") { stableReady == cycle + 1 }
            if cycle == 2 { clock += 30 }
            precondition(kill(stableChildren[cycle].processIdentifier, SIGKILL) == 0)
            until("Observe cycle failure") { stableFailures == cycle + 1 }
            let delay = cycle == 1 ? 6.0 : 3.0
            clock += delay - 0.01
            stable.start()
            precondition(stableChildren.count == cycle + 1)
            clock += 0.01
        }
        stable.start()
        until("Healthy interval resets backoff") { stableReady == 4 }
        precondition(kill(stableChildren[3].processIdentifier, SIGKILL) == 0)
        until("Raise backoff before a healthy setup pause") { stableFailures == 4 }
        clock += 6
        stable.start()
        until("Ready before setup pause") { stableReady == 5 }
        clock += 30
        paused = nil
        stable.pauseForSetup { paused = $0 }
        until("Pause preserves the completed healthy interval") { paused != nil }
        precondition(paused == true && stableFailures == 4)
        stable.resumeAfterSetup()
        until("Ready after healthy pause") { stableReady == 6 }
        precondition(kill(stableChildren[5].processIdentifier, SIGKILL) == 0)
        until("Observe immediate failure after resume") { stableFailures == 5 }
        clock += 2.99
        stable.start()
        precondition(stableChildren.count == 6)
        clock += 0.01
        stable.start()
        until("Healthy pause resets recovery to three seconds") { stableReady == 7 }
        stable.stop()
        until("Final child stopped") { !stableChildren[6].isRunning }

        // Exit code 2 identifies missing or incompatible Input device kit separately from USB exits.
        var kitFailures: [HelperHealth.BridgeFailure] = []
        let kitBridge = DeviceBridge(makeProcess: {
            let child = Process()
            child.executableURL = URL(fileURLWithPath: "/bin/sh")
            child.arguments = ["-c", "exit 2"]
            child.environment = [:]
            return child
        })
        kitBridge.onFailure = { kitFailures.append($0) }
        kitBridge.start()
        until("Detect exit code 2 kit failure") { kitFailures.count == 1 }
        precondition(kitFailures[0] == .kitUnavailable)
        kitBridge.stop()

        // Sleep pauses the bridge cleanly and wake resets accumulated retry backoff.
        var sleepChildren: [Process] = [], sleepReady = 0, sleepFailures = 0
        clock = 500
        let sleepBridge = DeviceBridge(makeProcess: {
            let child = fixture()
            sleepChildren.append(child)
            return child
        }, now: { clock })
        sleepBridge.onMessage = { if $0.type == "ready" { sleepReady += 1 } }
        sleepBridge.onFailure = { _ in sleepFailures += 1 }
        sleepBridge.start()
        until("Ready before sleep backoff") { sleepReady == 1 }
        precondition(kill(sleepChildren[0].processIdentifier, SIGKILL) == 0)
        until("Accumulate failure before sleep") { sleepFailures == 1 }
        sleepBridge.pauseForSleep()
        sleepBridge.resumeAfterWake()
        // Wake clears backoff immediately without advancing the fake clock.
        until("Immediate restart on wake") { sleepReady == 2 }
        precondition(sleepFailures == 1, "Sleep/wake must not record spurious failures")
        // Wake must not restart while Setup holds the device pause.
        paused = nil
        sleepBridge.pauseForSetup { paused = $0 }
        until("Pause for setup before sleep") { paused == true }
        sleepBridge.pauseForSleep()
        sleepBridge.resumeAfterWake()
        precondition(sleepChildren.count == 2, "Wake must not bypass an active setup pause")
        sleepBridge.resumeAfterSetup()
        until("Resume after setup clears pause") { sleepReady == 3 }
        // Wake without permissions must not launch a child automatically.
        sleepBridge.pauseForSleep()
        until("Sleep stops active child") { !sleepChildren[2].isRunning }
        sleepBridge.resumeAfterWake(shouldRestart: false)
        precondition(sleepChildren.count == 3, "Wake with shouldRestart=false must not launch without permissions")
        sleepBridge.stop()
        print("PASS: real child signal/restart, blocked child kill, kit exit, sleep/wake, pipe delivery, bounded retry, healthy reset, setup pause/resume and quit. No device access.")
    }
}

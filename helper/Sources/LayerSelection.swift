// Single source of truth for supported profile layers.
enum WorkspaceLayers {
    static let validRange = 1...5
}

// Track device state without activating a workspace on the first connection.
struct LayerSelection {
    private var lastLayer: Int?
    private var interrupted = false

    mutating func interruptActivation() {
        interrupted = true
    }

    mutating func ready(_ layer: Int?) -> Int? {
        guard let layer, WorkspaceLayers.validRange.contains(layer) else { return nil }
        let changed = lastLayer != nil && (lastLayer != layer || interrupted)
        lastLayer = layer
        interrupted = false
        return changed ? layer : nil
    }

    mutating func observe(_ layer: Int?) {
        guard let layer, WorkspaceLayers.validRange.contains(layer) else { return }
        lastLayer = layer
    }
}

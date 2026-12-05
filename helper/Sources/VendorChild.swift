import Foundation

enum VendorChild {
    static func environment() -> [String: String] {
        [
            "ELECTRON_RUN_AS_NODE": "1",
            "HOME": NSHomeDirectory(),
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": NSTemporaryDirectory()
        ]
    }
}

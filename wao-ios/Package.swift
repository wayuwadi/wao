// swift-tools-version: 5.10
import PackageDescription

// Run the same model, HTTP and draft tests with macOS Command Line Tools.
let package = Package(
    name: "WAO",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "WAO", path: "Sources", exclude: ["WAOApp.swift", "Views", "Assets.xcassets", "WebRTC-License.txt"]),
        .testTarget(name: "WorkspaceTests", dependencies: ["WAO"], path: "Tests", exclude: ["APIClientTests.swift"])
    ]
)

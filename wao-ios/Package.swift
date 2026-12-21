// swift-tools-version: 5.10
import PackageDescription

// Run the same model, HTTP and draft tests with macOS Command Line Tools.
let package = Package(
    name: "WAO",
    platforms: [.macOS(.v14)],
    targets: [
        .target(
            name: "WAO",
            path: "Sources",
            exclude: ["WAOApp.swift", "Views", "Assets.xcassets"],
            resources: [.copy("Resources/chat-emoji-index.json")]
        ),
        .testTarget(name: "WorkspaceTests", dependencies: ["WAO"], path: "Tests", exclude: ["APIClientTests.swift"])
    ]
)

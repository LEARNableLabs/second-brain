// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SecondBrainCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "SecondBrainCore", targets: ["SecondBrainCore"])],
    targets: [
        .target(name: "SecondBrainCore"),
        .testTarget(name: "SecondBrainCoreTests", dependencies: ["SecondBrainCore"]),
    ]
)

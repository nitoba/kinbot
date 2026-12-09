// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "KinbotMac",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "KinbotMac", targets: ["KinbotMac"])],
    targets: [.executableTarget(name: "KinbotMac")]
)

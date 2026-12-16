import Foundation

enum ReplayVideoStaging {
    private static let prefix = ".import-"

    static func destination(in directory: URL) -> URL {
        directory.appendingPathComponent("\(prefix)\(UUID().uuidString).mp4")
    }

    static func isStagedMovie(_ entry: URL) -> Bool {
        let name = entry.deletingPathExtension().lastPathComponent
        return entry.pathExtension == "mp4" && name.hasPrefix(prefix)
            && UUID(uuidString: String(name.dropFirst(prefix.count))) != nil
    }

    static func discardInterruptedImports(in directory: URL) {
        let files = FileManager.default
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey]
        guard let entries = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)) else {
            return
        }
        for entry in entries {
            guard isStagedMovie(entry),
                  let type = try? entry.resourceValues(forKeys: keys),
                  type.isRegularFile == true, type.isSymbolicLink == false else { continue }
            try? files.removeItem(at: entry)
        }
    }
}

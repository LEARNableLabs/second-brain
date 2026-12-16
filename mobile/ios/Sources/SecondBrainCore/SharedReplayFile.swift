import Foundation

public enum SharedReplayFile: String, Sendable {
    case json, mp4
    private static let providerPrefix = "second-brain-share-"

    /// Preserve the provider's temporary file before its completion handler returns.
    public func takeCopy(of source: URL, in directory: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let destination = directory.appendingPathComponent("\(Self.providerPrefix)\(UUID().uuidString).\(rawValue)")
        try copy(source, to: destination)
        return destination
    }

    /// Recover files left in the share extension's own temporary directory after an interruption.
    public static func discardStaleCopies(in directory: URL = FileManager.default.temporaryDirectory) {
        discardCopies(in: directory, modifiedBefore: Date().addingTimeInterval(-24 * 60 * 60))
    }

    static func discardCopies(in directory: URL, modifiedBefore cutoff: Date) {
        let files = FileManager.default
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey, .contentModificationDateKey]
        guard let entries = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)) else { return }
        for entry in entries {
            let name = entry.deletingPathExtension().lastPathComponent
            let isProviderCopy = name.hasPrefix(providerPrefix)
                && UUID(uuidString: String(name.dropFirst(providerPrefix.count))) != nil
                && SharedReplayFile(rawValue: entry.pathExtension) != nil
            guard isProviderCopy || ReplayVideoStaging.isStagedMovie(entry),
                  let info = try? entry.resourceValues(forKeys: keys),
                  info.isRegularFile == true, info.isSymbolicLink == false,
                  let updated = info.contentModificationDate, updated < cutoff else { continue }
            try? files.removeItem(at: entry)
        }
    }

    func copy(_ source: URL, to destination: URL) throws {
        guard source.isFileURL else { throw LibraryError.invalidReplay }
        let limit = self == .mp4 ? 64 * 1024 * 1024 : Replay.maxSize
        let oversized: LibraryError = self == .mp4 ? .videoTooLarge : .fileTooLarge
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values.isRegularFile == true else { throw LibraryError.invalidReplay }
        if let size = values.fileSize, size > limit { throw oversized }
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() }
        var header = Data()
        if self == .mp4 {
            guard let prefix = try input.read(upToCount: 8), prefix.count == 8,
                  prefix.suffix(4) == Data("ftyp".utf8) else { throw LibraryError.invalidVideo }
            header = prefix
        }
        var complete = false
        defer { if !complete { try? FileManager.default.removeItem(at: destination) } }
        #if os(iOS)
        try header.write(to: destination, options: [.atomic, .completeFileProtection])
        #else
        try header.write(to: destination, options: [.atomic])
        #endif
        let output = try FileHandle(forWritingTo: destination)
        defer { try? output.close() }
        _ = try output.seekToEnd()
        var bytes = header.count
        while let chunk = try input.read(upToCount: 64 * 1024), !chunk.isEmpty {
            bytes += chunk.count
            guard bytes <= limit else { throw oversized }
            try output.write(contentsOf: chunk)
        }
        try output.synchronize()
        complete = true
    }
}

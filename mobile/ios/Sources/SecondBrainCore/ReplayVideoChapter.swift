import Foundation

public struct ReplayVideoChapter: Sendable {
    public let start: Double
    public let title: String
}

/// Reads the bounded Nero chapter box written by the local MP4 renderer.
/// Some Apple media loaders do not expose this chapter format as metadata groups.
enum MP4ChapterReader {
    static func read(_ movie: URL) throws -> [ReplayVideoChapter] {
        guard movie.isFileURL else { return [] }
        let file = try FileHandle(forReadingFrom: movie)
        defer { try? file.close() }
        let length = try file.seekToEnd()
        guard let movieBox = try findBox(in: file, parent: 0..<length, type: "moov"),
              let metadata = try findBox(in: file, parent: movieBox, type: "udta"),
              let chapters = try findBox(in: file, parent: metadata, type: "chpl"),
              chapters.count <= 8457,
              let bytes = try read(in: file, offset: chapters.lowerBound, count: chapters.count),
              bytes.count >= 9, integer(bytes.prefix(4)) == 0x01000000 else { return [] }
        let count = Int(bytes[8])
        guard (2...32).contains(count) else { return [] }
        var result: [ReplayVideoChapter] = []
        var offset = 9
        for index in 0..<count {
            guard bytes.count - offset >= 9 else { return [] }
            let ticks = integer(bytes[offset..<(offset + 8)])
            let titleSize = Int(bytes[offset + 8])
            offset += 9
            guard ticks < 6_000_000_000, titleSize <= bytes.count - offset,
                  let name = String(data: bytes[offset..<(offset + titleSize)], encoding: .utf8) else { return [] }
            offset += titleSize
            let start = Double(ticks) / 10_000_000
            let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (index != 0 || start == 0), start > (result.last?.start ?? -1), !title.isEmpty else { return [] }
            result.append(ReplayVideoChapter(start: start, title: title))
        }
        return result
    }

    private static func findBox(in file: FileHandle, parent: Range<UInt64>, type: String) throws -> Range<UInt64>? {
        var offset = parent.lowerBound
        let wanted = Data(type.utf8)
        for _ in 0..<256 {
            guard parent.upperBound - offset >= 8,
                  let header = try read(in: file, offset: offset, count: 8) else { return nil }
            var size = integer(header.prefix(4))
            var headerSize: UInt64 = 8
            if size == 1 {
                guard parent.upperBound - offset >= 16,
                      let extended = try read(in: file, offset: offset + 8, count: 8) else { return nil }
                size = integer(extended)
                headerSize = 16
            } else if size == 0 {
                size = parent.upperBound - offset
            }
            guard size >= headerSize, size <= parent.upperBound - offset else { return nil }
            if header.suffix(4) == wanted { return (offset + headerSize)..<(offset + size) }
            offset += size
        }
        return nil
    }

    private static func read(in file: FileHandle, offset: UInt64, count: Int) throws -> Data? {
        try file.seek(toOffset: offset)
        guard let data = try file.read(upToCount: count), data.count == count else { return nil }
        return data
    }

    private static func integer(_ bytes: Data) -> UInt64 {
        bytes.reduce(0) { ($0 << 8) | UInt64($1) }
    }
}

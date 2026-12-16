import Foundation

public enum ReplayTranscript {
    public struct Section: Decodable, Equatable, Sendable {
        public let title: String
        public let speech: [String]
    }

    private static let marker = Data("SBTXTV01".utf8)
    private static let boxType = Data([
        0xc6, 0xa2, 0x05, 0xa9, 0xb6, 0x3e, 0x4a, 0xac,
        0xbe, 0xda, 0xb6, 0x8d, 0x08, 0xb4, 0xac, 0xbb,
    ])

    public static func read(from movie: URL) throws -> [Section]? {
        let handle = try FileHandle(forReadingFrom: movie)
        defer { try? handle.close() }
        let size = try handle.seekToEnd()
        guard size >= 44, size <= 64 * 1024 * 1024 else { return nil }
        try handle.seek(toOffset: size - 12)
        guard let footer = try handle.read(upToCount: 12), footer.count == 12,
              footer.suffix(8) == marker else { return nil }
        let bytes = integer(footer.prefix(4))
        let boxSize = 36 + bytes
        guard bytes > 0, bytes <= 128 * 1024, boxSize + 8 <= size else { return nil }
        try handle.seek(toOffset: size - boxSize)
        guard let header = try handle.read(upToCount: 24), header.count == 24,
              integer(header.prefix(4)) == boxSize,
              header[4..<8] == Data("uuid".utf8), header.suffix(16) == boxType,
              let json = try handle.read(upToCount: Int(bytes)), json.count == Int(bytes),
              let sections = try? JSONDecoder().decode([Section].self, from: json),
              !sections.isEmpty, sections.count <= 32,
              sections.allSatisfy({ !$0.speech.isEmpty }) else { return nil }
        return sections
    }

    private static func integer(_ bytes: Data) -> UInt64 {
        bytes.reduce(0) { ($0 << 8) | UInt64($1) }
    }
}

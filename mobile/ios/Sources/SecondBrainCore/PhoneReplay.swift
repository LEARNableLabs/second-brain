import Foundation

enum PhoneReplay {
    private static let maximumVideoSize = 64 * 1024 * 1024
    private static let uuid = Data([
        0x8d, 0x6e, 0xe8, 0x7d, 0xd4, 0x36, 0x45, 0xb1,
        0xac, 0xa8, 0x13, 0x8a, 0x04, 0xe6, 0x99, 0x2d,
    ])
    private static let marker = Data("SBMP4V01".utf8)

    static func compose(video: URL, replay: Replay) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let json = try encoder.encode(replay)
        guard json.count <= Replay.maxSize else { throw LibraryError.fileTooLarge }
        let boxSize = json.count + 36
        var output = try readLibraryFile(video, limit: maximumVideoSize - boxSize, oversized: .videoTooLarge)
        guard output.count >= 8, output[4..<8] == Data("ftyp".utf8) else { throw LibraryError.invalidVideo }
        output.append(contentsOf: bigEndian(boxSize))
        output.append(Data("uuid".utf8))
        output.append(uuid)
        output.append(json)
        output.append(contentsOf: bigEndian(json.count))
        output.append(marker)
        return output
    }

    static func extract(from staging: URL) throws -> Replay? {
        let file = try FileHandle(forUpdating: staging)
        defer { try? file.close() }
        let size = try file.seekToEnd()
        guard size >= 44 else { return nil }
        try file.seek(toOffset: size - 12)
        guard let footer = try file.read(upToCount: 12), footer.count == 12 else {
            throw LibraryError.invalidPhoneReplay
        }
        guard footer.suffix(8) == marker else { return nil }

        let replaySize = integer(footer.prefix(4))
        let boxSize = 36 + replaySize
        guard replaySize > 0, replaySize <= UInt64(Replay.maxSize), size >= boxSize + 8
        else { throw LibraryError.invalidPhoneReplay }

        let offset = size - boxSize
        try file.seek(toOffset: offset)
        guard let header = try file.read(upToCount: 24), header.count == 24,
              integer(header.prefix(4)) == boxSize,
              header[4..<8] == Data("uuid".utf8), header.suffix(16) == uuid,
              let json = try file.read(upToCount: Int(replaySize)), json.count == Int(replaySize)
        else { throw LibraryError.invalidPhoneReplay }

        let replay = try Replay.decode(json)
        // Video-only exports should not contain the replay's titles or source addresses.
        try file.truncate(atOffset: offset)
        try file.synchronize()
        return replay
    }

    private static func bigEndian(_ value: Int) -> [UInt8] {
        withUnsafeBytes(of: UInt32(value).bigEndian) { Array($0) }
    }

    private static func integer(_ bytes: Data) -> UInt64 {
        bytes.reduce(0) { ($0 << 8) | UInt64($1) }
    }
}

import Foundation

public enum LibraryError: LocalizedError {
    case unavailable, invalidLink, invalidReplay, fileTooLarge, invalidVideo, videoTooLarge
    case invalidReflection, reflectionChanged, invalidPhoneReplay, replayVideoNotSaved, replayVideoMismatch
    case invalidLinkBackup, linkBackupTooLarge, invalidBackupRange, backupRangeTooLarge, invalidPassage, passageChanged

    case sharedPassageConflict

    public var errorDescription: String? {
        switch self {
        case .unavailable: return "The app’s local library is unavailable."
        case .invalidLink: return "Choose an HTTP or HTTPS link."
        case .invalidReplay: return "Choose a valid Second Brain replay file."
        case .fileTooLarge: return "Replay files must be 2 MB or smaller."
        case .invalidVideo: return "Choose a playable Daily Replay MP4 with narration."
        case .videoTooLarge: return "Replay videos must be 64 MB or smaller."
        case .invalidReflection: return "Enter a reflection up to 4,000 characters for a valid date."
        case .reflectionChanged: return "The reflection changed. Reopen the date to see the latest version."
        case .invalidPhoneReplay: return "Choose an MP4 exported as a Second Brain phone replay."
        case .replayVideoNotSaved: return "The lesson was saved. Reimport the MP4 to retry video attachment."
        case .replayVideoMismatch: return "This MP4 contains a different replay. Open Import replay to save it with its own lesson."
        case .invalidPassage: return "Enter a passage up to 1,500 characters."
        case .sharedPassageConflict:
            return "This link already has a saved passage. Clear this field to save the link, or edit the passage in Second Brain."
        case .passageChanged: return "The source or passage changed. Reopen the source."
        case .invalidLinkBackup: return "Choose a valid Second Brain library backup."
        case .linkBackupTooLarge: return "Library backups must be 16 MB or smaller."
        case .invalidBackupRange: return "Choose a start date on or before the end date."
        case .backupRangeTooLarge: return "This backup exceeds 16 MB. Choose a shorter date range."
        }
    }
}

public func webLink(_ address: String) -> URL? {
    guard address.utf8.count <= 16_384,
          let parts = URLComponents(string: address),
          let scheme = parts.scheme?.lowercased(),
          ["http", "https"].contains(scheme),
          let host = parts.host, !host.isEmpty,
          parts.user == nil, parts.password == nil else { return nil }
    return parts.url
}

func backupAddress(_ address: String) -> String? {
    if let link = webLink(address) { return link.absoluteString }
    guard address.utf8.count <= 16_384,
          address.rangeOfCharacter(from: .whitespacesAndNewlines.union(.controlCharacters)) == nil,
          let parts = URLComponents(string: address),
          parts.scheme?.lowercased() == "claude-code", parts.host?.lowercased() == "conversation",
          parts.user == nil, parts.password == nil, parts.port == nil, parts.url != nil else { return nil }
    return address
}

public func firstSharedLink(in text: String) -> URL? {
    guard text.utf8.count <= 65_536 else { return nil }
    let closingWrapper: [Character: Character] = ["(": ")", "<": ">", "[": "]", "{": "}", "\"": "\"", "“": "”"]
    for word in text.split(whereSeparator: { $0.isWhitespace }) {
        let address: Substring
        if let first = word.first, let closing = closingWrapper[first], word.last == closing {
            address = word.dropFirst().dropLast()
        } else {
            address = word
        }
        if let link = webLink(String(address)) { return link }
    }
    return nil
}

func readLibraryFile(_ file: URL, limit: Int, oversized: LibraryError) throws -> Data {
    let handle = try FileHandle(forReadingFrom: file)
    defer { try? handle.close() }
    var data = Data()
    while let chunk = try handle.read(upToCount: 64 * 1024), !chunk.isEmpty {
        guard data.count + chunk.count <= limit else { throw oversized }
        data.append(chunk)
    }
    return data
}

public struct ReplayCapture: Codable, Equatable, Sendable {
    public enum Source: String, Codable, Equatable, Sendable {
        case manual, live, backfill
    }

    public let url: String
    public let title: String
    public let domain: String
    public let source: Source

    public var label: String { title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? domain : title }
}

public struct ReplayLesson: Codable, Equatable, Sendable {
    public let topic: String
    public let sourceUrl: String
    public let why: String
    public let idea: String
    public let example: String?
    public let exercise: String
    public let question: String
    public let answer: String
}

public struct Replay: Codable, Equatable, Sendable {
    public static let maxSize = 2 * 1024 * 1024
    public let format: String
    public let version: Int
    public let date: String
    public let captures: [ReplayCapture]
    public let lesson: ReplayLesson?
    public let focusUrl: String?

    public static func read(from file: URL) throws -> Replay {
        try decode(readLibraryFile(file, limit: maxSize, oversized: .fileTooLarge))
    }

    public static func decode(_ data: Data) throws -> Replay {
        try decode(data, dateIsValid: validReplayDate)
    }

    static func readStored(from file: URL) throws -> Replay {
        try decode(readLibraryFile(file, limit: maxSize, oversized: .fileTooLarge), dateIsValid: validDate)
    }

    private static func decode(_ data: Data, dateIsValid: (String) -> Bool) throws -> Replay {
        guard data.count <= maxSize else { throw LibraryError.fileTooLarge }
        guard let replay = try? JSONDecoder().decode(Replay.self, from: data),
              replay.format == "second-brain-replay", replay.version == 1,
              dateIsValid(replay.date), !replay.captures.isEmpty,
              replay.captures.allSatisfy({ URLComponents(string: $0.url)?.scheme != nil })
        else { throw LibraryError.invalidReplay }

        if let lesson = replay.lesson {
            let fields = [lesson.topic, lesson.why, lesson.idea, lesson.exercise, lesson.question, lesson.answer]
                + (lesson.example.map { [$0] } ?? [])
            guard fields.allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
                  replay.captures.contains(where: { $0.url == lesson.sourceUrl })
            else { throw LibraryError.invalidReplay }
        }
        if let focus = replay.focusUrl {
            guard replay.lesson == nil, replay.captures.contains(where: { $0.url == focus }) else {
                throw LibraryError.invalidReplay
            }
        }
        return replay
    }

    public var reviewSource: ReplayCapture? {
        if let source = lesson?.sourceUrl ?? focusUrl {
            return captures.first { $0.url == source }
        }
        return captures.last { $0.source == .manual }
            ?? captures.last { $0.source == .live }
            ?? captures.last
    }

    static func validDate(_ date: String) -> Bool {
        if validReplayDate(date) { return true }
        // Earlier local records can contain dates interpreted by Foundation's historical calendar.
        guard date.utf8.count == 10, date < "1582-10-15" else { return false }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.isLenient = false
        guard let parsed = formatter.date(from: date) else { return false }
        return formatter.string(from: parsed) == date
    }

    private static func validReplayDate(_ date: String) -> Bool {
        let parts = date.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].utf8.count == 4, parts[1].utf8.count == 2, parts[2].utf8.count == 2,
              parts.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }),
              let year = Int(parts[0]), year > 0,
              let month = Int(parts[1]), (1...12).contains(month),
              let day = Int(parts[2]), day > 0 else { return false }
        // Replay dates use Gregorian leap rules throughout, including before the calendar reform.
        let leap = year.isMultiple(of: 4) && (!year.isMultiple(of: 100) || year.isMultiple(of: 400))
        let daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        return day <= daysInMonth[month - 1]
    }
}

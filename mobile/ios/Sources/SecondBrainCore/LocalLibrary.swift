import CryptoKit
import AVFoundation
import Foundation

public struct SavedLink: Codable, Identifiable, Sendable {
    public let id: String
    public let url: String
    public let title: String
    public let savedAt: Date
    public let day: String
    public let passage: SavedPassage?
    fileprivate let captureSource: ReplayCapture.Source?

    public var label: String { title.isEmpty ? webLink(url)?.host ?? url : title }

    fileprivate var reviewSourcePriority: Int {
        switch captureSource ?? .manual {
        case .manual: return 0
        case .live: return 1
        case .backfill: return 2
        }
    }
}

public struct SavedPassage: Codable, Equatable, Sendable {
    public static let characterLimit = 1500
    public let text: String
    public let savedAt: Int64
}

public struct SavedReplay: Identifiable, Sendable {
    public let id: String
    public let replay: Replay

    public var libraryTitle: String { replay.lesson?.topic ?? "Source review" }

    // Library order puts the latest import first within each date.
    public static func libraryCopyDetails(_ replays: [Self]) -> [String: String] {
        let groups = Dictionary(grouping: replays) { "\($0.replay.date) · \($0.libraryTitle)" }
        var details: [String: String] = [:]
        for group in groups.values where group.count > 1 {
            for (offset, saved) in group.enumerated() {
                let copy = group.count - offset
                let preview = saved.replay.lesson?.question ?? saved.replay.reviewSource?.label ?? ""
                details[saved.id] = "Copy \(copy) of \(group.count) · \(preview)"
            }
        }
        return details
    }
}

public struct SavedReflection: Codable, Sendable {
    public static let characterLimit = 4000
    public let prompt: String
    public let text: String
    public let revision: UUID
}

public struct ReflectionSearchEntry: Identifiable, Sendable {
    public let day: String
    public let prompt: String
    public var id: String { day }
    private let searchable: String

    init(day: String, prompt: String, text: String) {
        self.day = day
        self.prompt = prompt
        searchable = Self.searchText("\(day)\n\(prompt)\n\(text)")
    }

    public static func matching(_ entries: [Self], query: String) -> [Self] {
        let terms = searchText(query).split(whereSeparator: \.isWhitespace)
        return entries.filter { entry in terms.allSatisfy { entry.searchable.contains($0) } }
    }

    private static func searchText(_ value: String) -> String {
        value.decomposedStringWithCompatibilityMapping
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US_POSIX"))
    }
}

public struct LocalLibrary: Sendable {
    public static let appGroup = "group.org.learnablelabs.secondbrain"
    private static let lastBackupTimestamp: Int64 = 253_402_300_799_999
    private static let linkBackupLimit = 16 * 1024 * 1024
    private let linksDirectory: URL
    private let replaysDirectory: URL
    private let videosDirectory: URL
    private let reflectionsDirectory: URL
    private let removedBackupDaysFile: URL

    public static func onDevice() throws -> LocalLibrary {
        guard let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            throw LibraryError.unavailable
        }
        return try LocalLibrary(directory: group.appendingPathComponent("LibraryData", isDirectory: true))
    }

    public init(directory: URL) throws {
        var directory = directory
        let files = FileManager.default
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        linksDirectory = directory.appendingPathComponent("Links", isDirectory: true)
        replaysDirectory = directory.appendingPathComponent("Replays", isDirectory: true)
        videosDirectory = directory.appendingPathComponent("Videos", isDirectory: true)
        reflectionsDirectory = directory.appendingPathComponent("Reflections", isDirectory: true)
        removedBackupDaysFile = directory.appendingPathComponent("RemovedBackupDays.json")
        try files.createDirectory(at: linksDirectory, withIntermediateDirectories: true)
        try files.createDirectory(at: replaysDirectory, withIntermediateDirectories: true)
        try files.createDirectory(at: videosDirectory, withIntermediateDirectories: true)
        try files.createDirectory(at: reflectionsDirectory, withIntermediateDirectories: true)
    }

    public func saveLink(_ address: String, title: String, savedAt: Date = Date(), passage text: String? = nil) throws {
        guard let link = webLink(address) else { throw LibraryError.invalidLink }
        let title = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(512))
        let cleaned = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard cleaned.utf16.count <= SavedPassage.characterLimit else { throw LibraryError.invalidPassage }
        let passage = cleaned.isEmpty ? nil : SavedPassage(text: cleaned, savedAt: Int64(savedAt.timeIntervalSince1970 * 1000))
        _ = try writeLink(address: link.absoluteString, title: title, savedAt: savedAt,
                          day: Self.dayKey(savedAt), updatingExisting: true, passage: passage, captureSource: .manual)
    }

    private func writeLink(address: String, title: String, savedAt: Date, day: String,
                           updatingExisting: Bool, passage: SavedPassage? = nil,
                           captureSource: ReplayCapture.Source? = nil) throws -> Bool {
        let id = digest(Data("\(day)\n\(address)".utf8))
        let destination = record(id, in: linksDirectory)
        var inserted = false
        try coordinate(destination, options: .forReplacing) { file in
            let prior = try readIfPresent { try JSONDecoder().decode(SavedLink.self, from: Data(contentsOf: file)) }
            if prior != nil && !updatingExisting { return }
            if let stored = prior?.passage, let passage, stored.text != passage.text {
                throw LibraryError.sharedPassageConflict
            }
            let saved = SavedLink(
                id: id, url: address,
                title: title.isEmpty ? prior?.title ?? "" : title,
                savedAt: prior?.savedAt ?? savedAt, day: day, passage: prior?.passage ?? passage,
                captureSource: captureSource ?? prior?.captureSource
            )
            try protectedWrite(try JSONEncoder().encode(saved), to: file)
            inserted = prior == nil
        }
        return inserted
    }

    @discardableResult
    public func writePassage(for link: SavedLink, text: String?, replacing expected: SavedPassage?) throws -> SavedPassage? {
        try replacePassage(id: link.id, text: text, replacing: expected)
    }

    public func replayPassage(for source: ReplayCapture, day: String) throws -> SavedPassage? {
        let link = try replaySourceLink(source, day: day)
        let file = record(link.id, in: linksDirectory)
        return try readIfPresent {
            try coordinatedRead(file) { try JSONDecoder().decode(SavedLink.self, from: Data(contentsOf: $0)) }
        }?.passage
    }

    public func writeReplayPassage(for source: ReplayCapture, day: String, text: String?,
                                   replacing expected: SavedPassage?) throws -> SavedPassage? {
        let link = try replaySourceLink(source, day: day)
        return try replacePassage(id: link.id, text: text, replacing: expected, createLink: link)
    }

    private func replaySourceLink(_ source: ReplayCapture, day: String) throws -> SavedLink {
        guard Replay.validDate(day), let url = webLink(source.url) else { throw LibraryError.invalidLink }
        let address = url.absoluteString
        let id = digest(Data("\(day)\n\(address)".utf8))
        let title = String(source.label.trimmingCharacters(in: .whitespacesAndNewlines).prefix(512))
        return SavedLink(id: id, url: address, title: title, savedAt: Date(), day: day, passage: nil, captureSource: nil)
    }

    private func replacePassage(id: String, text: String?, replacing expected: SavedPassage?,
                                createLink: SavedLink? = nil) throws -> SavedPassage? {
        let passage: SavedPassage?
        if let text {
            let cleaned = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleaned.isEmpty, cleaned.utf16.count <= SavedPassage.characterLimit else { throw LibraryError.invalidPassage }
            passage = SavedPassage(text: cleaned, savedAt: Int64(Date().timeIntervalSince1970 * 1000))
        } else {
            passage = nil
        }
        try coordinate(record(id, in: linksDirectory), options: .forReplacing) { file in
            let stored = try readIfPresent { try JSONDecoder().decode(SavedLink.self, from: Data(contentsOf: file)) }
            guard let current = stored ?? (passage == nil ? nil : createLink),
                  current.passage == expected else { throw LibraryError.passageChanged }
            let saved = SavedLink(id: current.id, url: current.url, title: current.title,
                                  savedAt: current.savedAt, day: current.day, passage: passage,
                                  captureSource: passage == nil ? current.captureSource : .manual)
            try protectedWrite(try JSONEncoder().encode(saved), to: file)
        }
        return passage
    }

    public func importReplay(_ file: URL) throws {
        let secured = file.startAccessingSecurityScopedResource()
        defer { if secured { file.stopAccessingSecurityScopedResource() } }
        let replay = try coordinatedRead(file) { try Replay.read(from: $0) }
        _ = try saveReplay(replay)
    }

    private func saveReplay(_ replay: Replay) throws -> SavedReplay {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(replay)
        guard data.count <= Replay.maxSize else { throw LibraryError.fileTooLarge }
        let id = digest(data)
        let destination = record(id, in: replaysDirectory)
        try coordinate(destination, options: .forReplacing) { url in
            if (try? Data(contentsOf: url)) == data { return }
            try protectedWrite(data, to: url)
        }
        return SavedReplay(id: id, replay: replay)
    }

    public func links() throws -> [SavedLink] {
        try records(in: linksDirectory).compactMap { file in
            try readIfPresent {
                try coordinatedRead(file) { try JSONDecoder().decode(SavedLink.self, from: Data(contentsOf: $0)) }
            }
        }.sorted { $0.savedAt > $1.savedAt }
    }

    public static func linksInReviewOrder(_ links: [SavedLink]) -> [SavedLink] {
        links.sorted { left, right in
            let leftPassage = left.passage?.savedAt ?? -1
            let rightPassage = right.passage?.savedAt ?? -1
            if leftPassage != rightPassage { return leftPassage > rightPassage }
            if left.reviewSourcePriority != right.reviewSourcePriority {
                return left.reviewSourcePriority < right.reviewSourcePriority
            }
            if left.savedAt != right.savedAt { return left.savedAt > right.savedAt }
            return left.url < right.url
        }
    }

    public func replays() throws -> [SavedReplay] {
        let entries: [(item: SavedReplay, importedAt: Date)] = try records(in: replaysDirectory).compactMap { file in
            try readIfPresent {
                try coordinatedRead(file) { url in
                    let item = try SavedReplay(id: file.deletingPathExtension().lastPathComponent, replay: Replay.readStored(from: url))
                    let dates = try? url.resourceValues(forKeys: [.contentModificationDateKey])
                    return (item, dates?.contentModificationDate ?? .distantPast)
                }
            }
        }
        return entries.sorted {
            ($0.item.replay.date, $0.importedAt, $0.item.id) > ($1.item.replay.date, $1.importedAt, $1.item.id)
        }.map(\.item)
    }

    public static func recentReview(
        linkDays: Set<String>, replays: [SavedReplay], now: Date = Date(), timeZone: TimeZone = .current
    ) -> (day: String, isYesterday: Bool, replay: SavedReplay?)? {
        recentReviews(linkDays: linkDays, replays: replays, now: now, timeZone: timeZone).first
    }

    public static func recentReviews(
        linkDays: Set<String>, replays: [SavedReplay], reflectionDays: Set<String> = [],
        now: Date = Date(), timeZone: TimeZone = .current
    ) -> [(day: String, isYesterday: Bool, replay: SavedReplay?)] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let yesterday = calendar.date(byAdding: .day, value: -1, to: now).map { [($0, true)] } ?? []
        return (yesterday + [(now, false)]).compactMap { date, isYesterday in
            let day = dayKey(date, timeZone: timeZone)
            if let replay = replays.first(where: { $0.replay.date == day }) {
                return (day, isYesterday, replay)
            }
            if linkDays.contains(day) || reflectionDays.contains(day) { return (day, isYesterday, nil) }
            return nil
        }
    }

    public func remove(_ link: SavedLink) throws { try delete(record(link.id, in: linksDirectory)) }
    public func remove(_ replay: SavedReplay) throws {
        try coordinate(record(replay.id, in: replaysDirectory), options: .forDeleting) { file in
            try removeIfPresent(videoPath(replay))
            ReplayPlaybackBookmark.clear(for: videoPath(replay))
            try removeIfPresent(file.appendingPathExtension("draft"))
            try removeIfPresent(file)
        }
    }

    public func recallDraft(for replay: SavedReplay) throws -> String {
        try coordinatedRead(record(replay.id, in: replaysDirectory)) { file in
            try readIfPresent { try String(contentsOf: file.appendingPathExtension("draft"), encoding: .utf8) } ?? ""
        }
    }

    public func writeRecallDraft(_ draft: String, for replay: SavedReplay) throws {
        guard draft.utf16.count <= SavedReflection.characterLimit else { throw LibraryError.invalidReflection }
        try coordinate(record(replay.id, in: replaysDirectory), options: []) { file in
            guard FileManager.default.fileExists(atPath: file.path) else { return }
            let destination = file.appendingPathExtension("draft")
            if draft.isEmpty { try removeIfPresent(destination) }
            else { try protectedWrite(Data(draft.utf8), to: destination) }
        }
    }

    public func reflectionDates() throws -> [String] {
        try records(in: reflectionsDirectory)
            .map { $0.deletingPathExtension().lastPathComponent }
            .filter(Replay.validDate)
            .sorted(by: >)
    }

    public func reflectionsForSearch() throws -> [ReflectionSearchEntry] {
        try reflectionDates().map { day in
            let saved = try? reflection(for: day)
            return ReflectionSearchEntry(day: day, prompt: saved?.prompt ?? "", text: saved?.text ?? "")
        }
    }

    public func reflection(for day: String) throws -> SavedReflection? {
        guard Replay.validDate(day) else { throw LibraryError.invalidReflection }
        let file = record(day, in: reflectionsDirectory)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return try readIfPresent {
            try coordinatedRead(file) { try JSONDecoder().decode(SavedReflection.self, from: Data(contentsOf: $0)) }
        }
    }

    @discardableResult
    public func writeReflection(for day: String, prompt: String, text: String?, replacing revision: UUID?) throws -> SavedReflection? {
        guard Replay.validDate(day) else { throw LibraryError.invalidReflection }
        let content = text?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let content, content.isEmpty || content.utf16.count > SavedReflection.characterLimit {
            throw LibraryError.invalidReflection
        }

        let destination = record(day, in: reflectionsDirectory)
        var written: SavedReflection?
        try coordinate(destination, options: content == nil ? .forDeleting : .forReplacing) { file in
            let current = try readIfPresent { try JSONDecoder().decode(SavedReflection.self, from: Data(contentsOf: file)) }
            guard current?.revision == revision else { throw LibraryError.reflectionChanged }
            if let content {
                let question: String
                if let current {
                    question = current.prompt
                } else {
                    var characters = prompt.utf16.prefix(SavedReflection.characterLimit)
                    if let last = characters.last, (0xD800...0xDBFF).contains(last) {
                        characters = characters.dropLast()
                    }
                    question = String(decoding: characters, as: UTF16.self)
                }
                let note = SavedReflection(
                    prompt: question, text: content, revision: UUID()
                )
                try protectedWrite(try JSONEncoder().encode(note), to: file)
                written = note
            } else {
                try removeIfPresent(file)
            }
        }
        return written
    }

    public func videoURL(for replay: SavedReplay) -> URL? {
        let file = videoPath(replay)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    public func exportPhoneReplay(_ replay: SavedReplay) throws -> Data {
        try coordinatedRead(record(replay.id, in: replaysDirectory)) { file in
            let current = try Replay.readStored(from: file)
            return try PhoneReplay.compose(video: videoPath(replay), replay: current)
        }
    }

    public func removeVideo(for replay: SavedReplay) throws {
        try coordinate(record(replay.id, in: replaysDirectory), options: []) { _ in
            try removeIfPresent(videoPath(replay))
            ReplayPlaybackBookmark.clear(for: videoPath(replay))
        }
    }

    public static func offlineAsset(_ file: URL) throws -> AVURLAsset {
        guard file.isFileURL else { throw LibraryError.invalidVideo }
        return AVURLAsset(url: file, options: [
            AVURLAssetReferenceRestrictionsKey: NSNumber(value: AVAssetReferenceRestrictions.forbidAll.rawValue),
        ])
    }

    public static func videoChapters(in asset: AVAsset) async throws -> [ReplayVideoChapter] {
        if let local = asset as? AVURLAsset, local.url.isFileURL,
           let chapters = try? MP4ChapterReader.read(local.url), !chapters.isEmpty {
            return chapters
        }
        let groups = try await asset.loadChapterMetadataGroups(bestMatchingPreferredLanguages: Locale.preferredLanguages + ["en"])
        var chapters: [ReplayVideoChapter] = []
        for group in groups.prefix(32) {
            let start = group.timeRange.start.seconds
            guard start.isFinite, start >= 0, (start < 600), start > (chapters.last?.start ?? -1),
                  let item = AVMetadataItem.metadataItems(from: group.items, filteredByIdentifier: .commonIdentifierTitle).first,
                  let title = try? await item.load(.stringValue)
            else { continue }
            let label = title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !label.isEmpty {
                chapters.append(ReplayVideoChapter(start: start, title: String(label.prefix(280))))
            }
        }
        return chapters
    }

    public func attachVideo(_ file: URL, to replay: SavedReplay) async throws {
        let staging = try stageVideo(file)
        defer { try? removeIfPresent(staging) }
        if let embedded = try PhoneReplay.extract(from: staging), embedded != replay.replay {
            throw LibraryError.replayVideoMismatch
        }
        try await validateVideo(staging)
        try saveVideo(staging, for: replay)
    }

    public func importReplayVideo(_ file: URL, stagingDirectory: URL? = nil) async throws {
        let staging = try stageVideo(file, directory: stagingDirectory)
        defer { try? removeIfPresent(staging) }
        guard let replay = try PhoneReplay.extract(from: staging) else { throw LibraryError.invalidPhoneReplay }
        try await validateVideo(staging)
        let saved = try saveReplay(replay)
        do {
            try saveVideo(staging, for: saved)
        } catch {
            throw LibraryError.replayVideoNotSaved
        }
    }

    /// Run at app startup before accepting video imports.
    public func discardInterruptedVideoImports() {
        ReplayVideoStaging.discardInterruptedImports(in: videosDirectory)
    }

    private func stageVideo(_ file: URL, directory: URL? = nil) throws -> URL {
        let secured = file.startAccessingSecurityScopedResource()
        defer { if secured { file.stopAccessingSecurityScopedResource() } }
        let staging = ReplayVideoStaging.destination(in: directory ?? videosDirectory)
        do {
            try coordinatedRead(file) { url in
                try SharedReplayFile.mp4.copy(url, to: staging)
            }
            return staging
        } catch {
            try? removeIfPresent(staging)
            throw error
        }
    }

    private func validateVideo(_ staging: URL) async throws {
        let asset = try Self.offlineAsset(staging)
        let video = try await asset.loadTracks(withMediaType: .video)
        let audio = try await asset.loadTracks(withMediaType: .audio)
        guard !video.isEmpty, !audio.isEmpty, try await asset.load(.isPlayable) else { throw LibraryError.invalidVideo }
    }

    private func saveVideo(_ staging: URL, for replay: SavedReplay) throws {
        try coordinate(record(replay.id, in: replaysDirectory), options: []) { file in
            let files = FileManager.default
            guard files.fileExists(atPath: file.path) else { throw LibraryError.invalidReplay }
            let destination = videoPath(replay)
            if files.fileExists(atPath: destination.path) {
                if files.contentsEqual(atPath: staging.path, andPath: destination.path) { return }
                _ = try files.replaceItemAt(destination, withItemAt: staging)
            } else {
                try files.moveItem(at: staging, to: destination)
            }
            ReplayPlaybackBookmark.clear(for: destination)
        }
    }

    private struct BackupCapture: Codable {
        let url: String
        let title: String
        let timestamp: Int64
        let domain: String?
        let source: String?
        let passage: SavedPassage?
    }

    private struct BackupReflection: Codable {
        let prompt: String
        let text: String
    }

    private struct BackupArchive: Codable {
        let captures: [String: [BackupCapture]]
        let exportedAt: Int64?
        let format: String?
        let version: Int?
        let reflections: [String: BackupReflection]?
        let removedDates: [String]?
    }

    public func exportLinks() throws -> Data {
        try exportBackup(reflections: nil)
    }

    public struct BackupRange: Sendable {
        public let start: String
        public let end: String

        public init(from start: Date, through end: Date, timeZone: TimeZone = .current) throws {
            self.start = LocalLibrary.dayKey(start, timeZone: timeZone)
            self.end = LocalLibrary.dayKey(end, timeZone: timeZone)
            guard Replay.validDate(self.start), Replay.validDate(self.end), self.start <= self.end else {
                throw LibraryError.invalidBackupRange
            }
        }

        fileprivate func contains(_ day: String) -> Bool { day >= start && day <= end }
    }

    public func exportLibraryBackup(in range: BackupRange? = nil) throws -> Data {
        var archived: [String: BackupReflection] = [:]
        for day in try reflectionDates() where range?.contains(day) != false {
            if let note = try reflection(for: day) {
                archived[day] = BackupReflection(prompt: note.prompt, text: note.text)
            }
        }
        return try exportBackup(reflections: archived, range: range)
    }

    private func exportBackup(reflections: [String: BackupReflection]?, range: BackupRange? = nil) throws -> Data {
        let grouped = Dictionary(grouping: try links().filter { range?.contains($0.day) != false }, by: \.day)
        let captures = grouped.mapValues { links in
            links.reversed().map { link in
                let address = URLComponents(string: link.url)
                return BackupCapture(url: link.url, title: link.title,
                              timestamp: Int64((link.savedAt.timeIntervalSince1970 * 1000).rounded()),
                              domain: address?.host ?? address?.scheme ?? "", source: (link.captureSource ?? .manual).rawValue,
                              passage: reflections == nil ? nil : link.passage)
            }
        }
        let removedDates = try reflections.map { notes -> [String] in
            let removed = try readIfPresent {
                try coordinatedRead(removedBackupDaysFile) { try removedBackupDays(at: $0) }
            } ?? []
            return removed.filter { range?.contains($0) != false && grouped[$0] == nil && notes[$0] == nil }.sorted()
        }
        let archive = BackupArchive(captures: captures, exportedAt: Int64(Date().timeIntervalSince1970 * 1000),
                                    format: reflections.map { _ in "second-brain-library-backup" },
                                    version: reflections.map { _ in 1 }, reflections: reflections,
                                    removedDates: removedDates)
        let encoder = JSONEncoder()
        encoder.outputFormatting = range == nil ? [.prettyPrinted, .sortedKeys] : [.sortedKeys]
        let data = try encoder.encode(archive)
        if range != nil, data.count > Self.linkBackupLimit { throw LibraryError.backupRangeTooLarge }
        return data
    }

    public func importLinks(_ file: URL) throws -> Int {
        try restoreBackup(file, includingLibraryData: false).links
    }

    public func importLibraryBackup(_ file: URL) throws -> (links: Int, reflections: Int) {
        try restoreBackup(file, includingLibraryData: true)
    }

    private func restoreBackup(_ file: URL, includingLibraryData: Bool) throws -> (links: Int, reflections: Int) {
        let secured = file.startAccessingSecurityScopedResource()
        defer { if secured { file.stopAccessingSecurityScopedResource() } }
        let data = try coordinatedRead(file) { try readLibraryFile($0, limit: Self.linkBackupLimit, oversized: .linkBackupTooLarge) }
        guard let archive = try? JSONDecoder().decode(BackupArchive.self, from: data) else { throw LibraryError.invalidLinkBackup }

        var excluded = Set<String>()
        var archived: [String: BackupReflection] = [:]
        if let format = archive.format {
            guard ["second-brain-library-backup", "second-brain-browser-backup"].contains(format),
                  archive.version == 1, let dates = archive.removedDates, dates.allSatisfy(Replay.validDate),
                  let reflections = archive.reflections else { throw LibraryError.invalidLinkBackup }
            excluded = Set(dates)
            if includingLibraryData { archived = reflections }
        }

        // Validate the archive before writing any records.
        let links = try archive.captures.flatMap { day, captures -> [(String, String, Date, String, SavedPassage?, ReplayCapture.Source?)] in
            guard Replay.validDate(day) else { throw LibraryError.invalidLinkBackup }
            if excluded.contains(day) { return [] }
            return try captures.map { capture in
                guard let url = backupAddress(capture.url), (0...Self.lastBackupTimestamp).contains(capture.timestamp) else {
                    throw LibraryError.invalidLinkBackup
                }
                var passage: SavedPassage? = nil
                if includingLibraryData, let excerpt = capture.passage {
                    let text = excerpt.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty, text.utf16.count <= SavedPassage.characterLimit,
                          (0...Self.lastBackupTimestamp).contains(excerpt.savedAt) else { throw LibraryError.invalidLinkBackup }
                    passage = SavedPassage(text: text, savedAt: excerpt.savedAt)
                }
                let source: ReplayCapture.Source? = passage == nil ? capture.source.flatMap(ReplayCapture.Source.init(rawValue:)) : .manual
                return (url, capture.title, Date(timeIntervalSince1970: Double(capture.timestamp) / 1000), day, passage, source)
            }
        }
        var reflections: [String: BackupReflection] = [:]
        for (day, note) in archived {
            guard Replay.validDate(day) else { throw LibraryError.invalidLinkBackup }
            if excluded.contains(day) { continue }
            let text = note.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, text.utf16.count <= SavedReflection.characterLimit,
                  note.prompt.utf16.count <= SavedReflection.characterLimit else { throw LibraryError.invalidLinkBackup }
            reflections[day] = BackupReflection(prompt: note.prompt, text: text)
        }

        var restoredLinks = 0
        var restoredReflections = 0
        try coordinate(removedBackupDaysFile, options: .forReplacing) { markerFile in
            let previous = try removedBackupDays(at: markerFile)
            var removed = previous
            if includingLibraryData && !excluded.isEmpty {
                // A backup's removal records can suppress older imports without erasing existing phone entries.
                let linkDays = Set(try self.links().map(\.day))
                let reflectionDays = try reflectionDates()
                removed.formUnion(excluded.subtracting(linkDays).subtracting(reflectionDays))
            }

            if removed != previous {
                try protectedWrite(try JSONEncoder().encode(removed.sorted()), to: markerFile)
            }
            for (address, title, savedAt, day, passage, source) in links where !removed.contains(day) {
                if try writeLink(address: address, title: title, savedAt: savedAt, day: day,
                                 updatingExisting: false, passage: passage, captureSource: source) {
                    restoredLinks += 1
                }
            }
            for (day, note) in reflections where !removed.contains(day) {
                do {
                    try writeReflection(for: day, prompt: note.prompt, text: note.text, replacing: nil)
                    restoredReflections += 1
                } catch LibraryError.reflectionChanged {
                    continue
                }
            }
        }
        return (restoredLinks, restoredReflections)
    }

    private func removedBackupDays(at file: URL) throws -> Set<String> {
        let days = try readIfPresent { try JSONDecoder().decode([String].self, from: Data(contentsOf: file)) } ?? []
        guard days.allSatisfy(Replay.validDate) else { throw LibraryError.invalidLinkBackup }
        return Set(days)
    }

    private func records(in directory: URL) throws -> [URL] {
        try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
            .filter { $0.pathExtension == "json" }
    }

    private func record(_ id: String, in directory: URL) -> URL {
        directory.appendingPathComponent(id, isDirectory: false).appendingPathExtension("json")
    }

    private func delete(_ file: URL) throws {
        try coordinate(file, options: .forDeleting) { url in
            try removeIfPresent(url)
        }
    }

    private func videoPath(_ replay: SavedReplay) -> URL {
        videosDirectory.appendingPathComponent(replay.id, isDirectory: false).appendingPathExtension("mp4")
    }

    private func removeIfPresent(_ file: URL) throws {
        do { try FileManager.default.removeItem(at: file) }
        catch let error as CocoaError where error.code == .fileNoSuchFile { }
    }

    private func readIfPresent<T>(_ operation: () throws -> T) throws -> T? {
        do { return try operation() }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return nil
        }
    }

    private func protectedWrite(_ data: Data, to file: URL) throws {
        #if os(iOS)
        try data.write(to: file, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: file, options: [.atomic])
        #endif
    }

    private func coordinate(_ file: URL, options: NSFileCoordinator.WritingOptions, operation: (URL) throws -> Void) throws {
        var coordinationError: NSError?
        var operationError: Error?
        NSFileCoordinator().coordinate(writingItemAt: file, options: options, error: &coordinationError) { url in
            do { try operation(url) }
            catch { operationError = error }
        }
        if let coordinationError { throw coordinationError }
        if let operationError { throw operationError }
    }

    private func coordinatedRead<T>(_ file: URL, operation: (URL) throws -> T) throws -> T {
        var coordinationError: NSError?
        var result: Result<T, Error>?
        NSFileCoordinator().coordinate(readingItemAt: file, options: [], error: &coordinationError) { url in
            result = Result { try operation(url) }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw LibraryError.unavailable }
        return try result.get()
    }

    private func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func dayKey(_ date: Date, timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = timeZone
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
}

import Foundation
@testable import SecondBrainCore
import XCTest

final class LibraryTests: XCTestCase {
    func testImportedReplaysWithTheSameTitleHaveDistinctCopyDetails() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root)
        let file = root.appendingPathComponent("incoming.json")
        let original = try fixture()
        try original.write(to: file)
        try library.importReplay(file)
        let earlier = try XCTUnwrap(library.replays().first)
        let earlierQuestion = try XCTUnwrap(earlier.replay.lesson?.question)
        let earlierFile = root.appendingPathComponent("Replays/\(earlier.id).json")
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 100)],
                                              ofItemAtPath: earlierFile.path)

        var edited = try XCTUnwrap(JSONSerialization.jsonObject(with: original) as? [String: Any])
        var lesson = try XCTUnwrap(edited["lesson"] as? [String: Any])
        let revisedQuestion = "How would you compare temperatures on two streets?"
        lesson["question"] = revisedQuestion
        edited["lesson"] = lesson
        try JSONSerialization.data(withJSONObject: edited).write(to: file)
        try library.importReplay(file)
        let stored = try library.replays()
        let later = try XCTUnwrap(stored.first { $0.id != earlier.id })

        XCTAssertEqual(later.libraryTitle, earlier.libraryTitle)
        XCTAssertEqual(stored.map(\.id), [later.id, earlier.id])
        XCTAssertEqual(SavedReplay.libraryCopyDetails(stored), [
            later.id: "Copy 2 of 2 · \(revisedQuestion)",
            earlier.id: "Copy 1 of 2 · \(earlierQuestion)",
        ])

        try library.remove(earlier)
        XCTAssertTrue(SavedReplay.libraryCopyDetails(try library.replays()).isEmpty)
    }

    func testRecallDraftStaysWithItsReplayAndIsRemovedWithIt() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? files.removeItem(at: root) }
        let library = try LocalLibrary(directory: root)
        let file = root.appendingPathComponent("incoming.json")
        let original = try fixture()
        try original.write(to: file)
        try library.importReplay(file)
        let replay = try XCTUnwrap(library.replays().first)
        var changed = try XCTUnwrap(JSONSerialization.jsonObject(with: original) as? [String: Any])
        var lesson = try XCTUnwrap(changed["lesson"] as? [String: Any])
        lesson["topic"] = "Another lesson for the same day"
        changed["lesson"] = lesson
        try JSONSerialization.data(withJSONObject: changed).write(to: file)
        try library.importReplay(file)
        let other = try XCTUnwrap(library.replays().first { $0.id != replay.id })

        XCTAssertEqual(try library.recallDraft(for: replay), "")
        try library.writeRecallDraft("Check the air temperature.", for: replay)
        let reopened = try LocalLibrary(directory: root)
        XCTAssertEqual(try reopened.recallDraft(for: replay), "Check the air temperature.")
        XCTAssertEqual(try reopened.recallDraft(for: other), "")
        XCTAssertNil(try reopened.reflection(for: replay.replay.date))
        try reopened.remove(replay)
        try reopened.writeRecallDraft("A stale draft", for: replay)
        try original.write(to: file)
        try reopened.importReplay(file)
        XCTAssertEqual(try reopened.recallDraft(for: replay), "")
    }

    func testSearchesSavedReflectionsByOriginalQuestionAndResponseWithoutSavedLinks() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LocalLibrary(directory: directory)
        let older = "2026-10-14"
        let newer = "2026-10-15"
        let question = "Where was the café terrace?"
        let saved = try XCTUnwrap(library.writeReflection(for: older, prompt: question,
                                                          text: "Compare the evening shade.", replacing: nil))
        try library.writeReflection(for: newer, prompt: "When does the gallery close?",
                                    text: "Check its weekend hours.", replacing: nil)
        let reflections = try library.reflectionsForSearch()
        XCTAssertEqual(reflections.map(\.day), [newer, older])
        let match = ReflectionSearchEntry.matching(reflections, query: "CAFE shade")
        XCTAssertEqual(match.map(\.day), [older])
        XCTAssertEqual(match.first?.prompt, question)
        XCTAssertEqual(ReflectionSearchEntry.matching(reflections, query: "10-15 weekend").map(\.day), [newer])
        try library.writeReflection(for: older, prompt: question, text: nil, replacing: saved.revision)
        XCTAssertTrue(ReflectionSearchEntry.matching(try library.reflectionsForSearch(), query: "CAFE shade").isEmpty)
    }

    private let source = "https://example.org/heat"

    func testStartupCleanupRetainsCompletedVideosAndUnrelatedEntries() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? files.removeItem(at: root) }
        let library = try LocalLibrary(directory: root)
        let videos = root.appendingPathComponent("Videos", isDirectory: true)
        let complete = videos.appendingPathComponent("saved.mp4")
        let partial = videos.appendingPathComponent(".import-\(UUID().uuidString).mp4")
        let unrelated = videos.appendingPathComponent(".import-manual.mp4")
        let folder = videos.appendingPathComponent(".import-\(UUID().uuidString).mp4", isDirectory: true)
        let alias = videos.appendingPathComponent(".import-\(UUID().uuidString).mp4")
        try Data([1]).write(to: complete)
        try Data([2]).write(to: partial)
        try Data([3]).write(to: unrelated)
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        try files.createSymbolicLink(at: alias, withDestinationURL: complete)

        library.discardInterruptedVideoImports()

        XCTAssertFalse(files.fileExists(atPath: partial.path))
        XCTAssertEqual(try Data(contentsOf: complete), Data([1]))
        XCTAssertEqual(try Data(contentsOf: unrelated), Data([3]))
        XCTAssertTrue(files.fileExists(atPath: folder.path))
        XCTAssertEqual(try files.destinationOfSymbolicLink(atPath: alias.path), complete.path)
    }

    private func fixture(date: String = "2026-12-13", lessonSource: String? = nil) throws -> Data {
        try JSONSerialization.data(withJSONObject: [
            "format": "second-brain-replay",
            "version": 1,
            "date": date,
            "captures": [
                ["url": source, "title": "Heat readings", "domain": "example.org", "source": "manual"],
                ["url": "claude-code://conversation/measurements", "title": "Sketch",
                 "domain": "claude-code", "source": "manual"],
            ],
            "lesson": [
                "topic": "Two temperatures", "sourceUrl": lessonSource ?? source,
                "why": "You sketched a walk home.", "idea": "A satellite reads the surface.",
                "example": "A park and a sidewalk can have different surface readings.",
                "exercise": "Mark two routes.", "question": "Can you compare the air?",
                "answer": "Measure the air at both locations.",
            ],
        ])
    }

    func testAcceptsPortableReplayAndKeepsConversationAsText() throws {
        let replay = try Replay.decode(fixture())
        XCTAssertEqual(replay.reviewSource?.url, source)
        XCTAssertEqual(replay.lesson?.example, "A park and a sidewalk can have different surface readings.")
        XCTAssertEqual(replay.lesson?.answer, "Measure the air at both locations.")
        XCTAssertNil(webLink(replay.captures[1].url))
    }

    func testRejectsInvalidCalendarDatesAndUncapturedLessonSources() throws {
        XCTAssertThrowsError(try Replay.decode(fixture(date: "2026-02-30")))
        XCTAssertThrowsError(try Replay.decode(fixture(lessonSource: "https://example.org/other")))
        XCTAssertThrowsError(try Replay.decode(Data(repeating: 1, count: Replay.maxSize + 1)))
    }

    func testReplayDatesUseGregorianRulesAcrossTheCalendarReform() throws {
        for date in ["0001-01-01", "1582-10-10", "2000-02-29", "9999-12-31"] {
            XCTAssertEqual(try Replay.decode(fixture(date: date)).date, date)
        }
        for date in ["0000-02-29", "1500-02-29", "1900-02-29", "+10000-01-01", "2026-4-09"] {
            XCTAssertThrowsError(try Replay.decode(fixture(date: date)), date)
        }
    }

    func testReadsHistoricallyInterpretedDatesFromTheExistingLibrary() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? files.removeItem(at: root) }
        let library = try LocalLibrary(directory: root)
        let stored = root.appendingPathComponent("Replays/legacy.json")
        try fixture(date: "1500-02-29").write(to: stored)
        XCTAssertEqual(try library.replays().first?.replay.date, "1500-02-29")
        XCTAssertThrowsError(try Replay.read(from: stored))
    }

    func testNullOptionalFieldsBecomeAbsentWhenExported() throws {
        var bundle = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture()) as? [String: Any])
        var lesson = try XCTUnwrap(bundle["lesson"] as? [String: Any])
        lesson["example"] = NSNull()
        bundle["lesson"] = lesson
        bundle["focusUrl"] = NSNull()
        let replay = try Replay.decode(JSONSerialization.data(withJSONObject: bundle))
        XCTAssertNil(replay.lesson?.example)
        XCTAssertNil(replay.focusUrl)

        let exported = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(replay)) as? [String: Any])
        XCTAssertNil((exported["lesson"] as? [String: Any])?["example"])
        XCTAssertNil(exported["focusUrl"])
    }

    func testPortableSourceReviewKeepsItsChosenCaptureAfterEncoding() throws {
        var bundle = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture()) as? [String: Any])
        bundle.removeValue(forKey: "lesson")
        bundle["focusUrl"] = source
        let replay = try Replay.decode(JSONSerialization.data(withJSONObject: bundle))
        XCTAssertEqual(replay.reviewSource?.url, source)
        XCTAssertNil(replay.lesson)
        let encoded = try JSONEncoder().encode(replay)
        XCTAssertEqual(try Replay.decode(encoded).reviewSource?.url, source)
        bundle["focusUrl"] = "https://example.org/unseen"
        XCTAssertThrowsError(try Replay.decode(JSONSerialization.data(withJSONObject: bundle)))
    }

    func testOnlyHTTPLinksWithoutCredentialsCanBeOpened() {
        XCTAssertEqual(firstSharedLink(in: "Title\nhttps://example.org/page")?.host, "example.org")
        XCTAssertNil(webLink("file:///private/example"))
        XCTAssertNil(webLink("https://somebody:secret@example.org"))
        XCTAssertNil(webLink("https:notes"))
    }

    func testWrappedSharedLinksKeepCharactersThatBelongToTheAddress() {
        let address = "https://example.org/wiki/Shade_(temperature)"
        XCTAssertEqual(firstSharedLink(in: "Field note\u{00a0}(\(address))")?.absoluteString, address)
        XCTAssertEqual(firstSharedLink(in: "See <\(address)>")?.absoluteString, address)
        XCTAssertEqual(firstSharedLink(in: "“\(address)”")?.absoluteString, address)
        XCTAssertNil(firstSharedLink(in: "<file:///private/example> <https://person:secret@example.org>"))
    }

    func testRecentReviewUsesLocalYesterdayAndTheNewestDistinctReplay() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-15T07:30:00Z"))
        let westCoast = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let yesterday = "2026-12-13"
        let today = "2026-12-14"
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root)
        let transfer = root.appendingPathComponent("incoming.json")
        try fixture(date: yesterday).write(to: transfer)
        try library.importReplay(transfer)

        let imported = try XCTUnwrap(LocalLibrary.recentReview(
            linkDays: [yesterday, today], replays: library.replays(), now: now, timeZone: westCoast
        ))
        XCTAssertEqual(imported.day, yesterday)
        XCTAssertTrue(imported.isYesterday)
        XCTAssertEqual(imported.replay?.replay.lesson?.topic, "Two temperatures")
        let original = try XCTUnwrap(imported.replay)
        let stored = root.appendingPathComponent("Replays", isDirectory: true)
        func setImportDate(_ item: SavedReplay, _ seconds: TimeInterval) throws {
            let file = stored.appendingPathComponent(item.id + ".json")
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: seconds)], ofItemAtPath: file.path)
        }
        try setImportDate(original, 100)
        var updated = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture(date: yesterday)) as? [String: Any])
        updated.removeValue(forKey: "lesson")
        try JSONSerialization.data(withJSONObject: updated).write(to: transfer)
        try library.importReplay(transfer)
        let review = try XCTUnwrap(library.replays().first { $0.id != original.id })
        try setImportDate(review, 200)

        try fixture(date: yesterday).write(to: transfer)
        try library.importReplay(transfer)
        let reopened = try LocalLibrary(directory: root).replays()
        XCTAssertEqual(reopened.map(\.id), [review.id, original.id])
        let latest = LocalLibrary.recentReview(linkDays: [yesterday], replays: reopened, now: now, timeZone: westCoast)
        XCTAssertEqual(latest?.replay?.id, review.id)
        XCTAssertNil(latest?.replay?.replay.lesson)

        let links = try XCTUnwrap(LocalLibrary.recentReview(linkDays: [today], replays: [], now: now, timeZone: westCoast))
        XCTAssertEqual(links.day, today)
        XCTAssertFalse(links.isYesterday)
        XCTAssertNil(links.replay)
        XCTAssertNil(LocalLibrary.recentReview(linkDays: ["2026-12-12"], replays: [], now: now, timeZone: westCoast))

        let both = LocalLibrary.recentReviews(linkDays: [yesterday, today], replays: reopened,
                                              reflectionDays: [today], now: now, timeZone: westCoast)
        XCTAssertEqual(both.map(\.day), [yesterday, today])
        XCTAssertEqual(both.map(\.isYesterday), [true, false])
        XCTAssertEqual(both.first?.replay?.id, latest?.replay?.id)
        XCTAssertNil(both.last?.replay)

        let reflected = LocalLibrary.recentReviews(linkDays: [], replays: [], reflectionDays: [today, "2026-12-12"],
                                                   now: now, timeZone: westCoast)
        XCTAssertEqual(reflected.map(\.day), [today])
        XCTAssertNil(reflected.first?.replay)
    }

    func testDailyLinkReviewStartsWithTheMostRecentPassage() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root)
        let backup = root.appendingPathComponent("links.json")
        let data = Data("""
        {"captures":{"2026-12-13":[
          {"url":"https://example.org/history","title":"History visit","timestamp":900,"source":"backfill"},
          {"url":"https://example.org/visit","title":"Recent visit","timestamp":800,"source":"live"},
          {"url":"https://example.org/new","title":"Newest save","timestamp":300,"source":"manual"},
          {"url":"https://example.org/shade","title":"Newest passage","timestamp":100,"passage":{"text":"Shade notes","savedAt":500}},
          {"url":"https://example.org/light","title":"Older passage","timestamp":200,"passage":{"text":"Light notes","savedAt":400}},
          {"url":"https://example.org/old","title":"Legacy save","timestamp":50}
        ]}}
        """.utf8)
        try data.write(to: backup)
        _ = try library.importLibraryBackup(backup)

        let review = LocalLibrary.linksInReviewOrder(try library.links())
        XCTAssertEqual(review.map(\.title), ["Newest passage", "Older passage", "Newest save", "Legacy save",
                                              "Recent visit", "History visit"])
        let selected = try XCTUnwrap(review.first)
        try library.writePassage(for: selected, text: nil, replacing: selected.passage)
        let afterRemoval = LocalLibrary.linksInReviewOrder(try library.links())
        XCTAssertEqual(afterRemoval.map(\.title), ["Older passage", "Newest save", "Newest passage", "Legacy save",
                                                    "Recent visit", "History visit"])
    }

    func testLocalReplayImportIsIdempotentAndDeletionSurvivesReopen() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = root.appendingPathComponent("library")
        let library = try LocalLibrary(directory: directory)
        let transfer = root.appendingPathComponent("incoming.json")
        try fixture().write(to: transfer)
        try library.importReplay(transfer)
        try library.importReplay(transfer)
        let stored = try library.replays()
        XCTAssertEqual(stored.count, 1)
        try library.remove(try XCTUnwrap(stored.first))
        XCTAssertTrue(try LocalLibrary(directory: directory).replays().isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: transfer.path))
    }

    func testPassageAddedFromAnImportStaysWithItsLocalSourceAndReplayDate() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = root.appendingPathComponent("library")
        let library = try LocalLibrary(directory: directory)
        let transfer = root.appendingPathComponent("incoming.json")
        var guided = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture()) as? [String: Any])
        guided.removeValue(forKey: "lesson")
        guided["focusUrl"] = source
        try JSONSerialization.data(withJSONObject: guided).write(to: transfer)
        try library.importReplay(transfer)
        let record = try XCTUnwrap(library.replays().first)
        let replay = record.replay
        let source = try XCTUnwrap(replay.reviewSource)
        XCTAssertNil(try library.replayPassage(for: source, day: replay.date))
        XCTAssertTrue(try library.links().isEmpty)
        XCTAssertThrowsError(try library.writeReplayPassage(for: source, day: replay.date, text: " ", replacing: nil))
        XCTAssertTrue(try library.links().isEmpty)

        let saved = try library.writeReplayPassage(for: source, day: replay.date, text: "Compare the two readings.", replacing: nil)
        XCTAssertThrowsError(try library.writeReplayPassage(for: source, day: replay.date, text: "An outdated edit.", replacing: nil))
        let reopened = try LocalLibrary(directory: directory)
        XCTAssertEqual(try reopened.replayPassage(for: source, day: replay.date), saved)
        XCTAssertEqual(try reopened.links().map(\.day), [replay.date])
        XCTAssertEqual(try reopened.replays().map(\.id), [record.id])
        XCTAssertEqual(try reopened.replays().map(\.replay), [replay])
    }

    func testPlaybackBookmarkResumesTheSameMovieAndClearsFinishedProgress() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let movie = root.appendingPathComponent("replay.mp4")
        try Data([1, 2]).write(to: movie)
        let bookmark = try XCTUnwrap(ReplayPlaybackBookmark(movie))
        XCTAssertNil(bookmark.position)
        bookmark.remember(seconds: 140, duration: 300)
        XCTAssertEqual(ReplayPlaybackBookmark(movie)?.position, 140)
        bookmark.remember(seconds: 298, duration: 300)
        XCTAssertNil(ReplayPlaybackBookmark(movie)?.position)

        bookmark.remember(seconds: 140, duration: 300)
        try Data([1, 2, 3]).write(to: movie)
        bookmark.remember(seconds: 180, duration: 300)
        XCTAssertNil(ReplayPlaybackBookmark(movie)?.position)
    }

    func testSharedWritersKeepIndependentLinksAndAnExistingTitle() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let app = try LocalLibrary(directory: directory)
        let share = try LocalLibrary(directory: directory)
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { try app.saveLink("https://example.org/one", title: "One", savedAt: now) }
            group.addTask { try share.saveLink("https://example.org/two", title: "Two", savedAt: now) }
            try await group.waitForAll()
        }
        try share.saveLink("https://example.org/one", title: "", savedAt: now)
        let links = try app.links()
        XCTAssertEqual(Set(links.map(\.title)), Set(["One", "Two"]))
        let archive = try XCTUnwrap(JSONSerialization.jsonObject(with: app.exportLinks()) as? [String: Any])
        let captures = try XCTUnwrap(archive["captures"] as? [String: [[String: Any]]])
        XCTAssertEqual(captures.values.flatMap { $0 }.compactMap { $0["source"] as? String }, ["manual", "manual"])
    }

    func testSharedLinkAndPassageAreStoredTogetherAndConflictsPreserveTheOriginal() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LocalLibrary(directory: directory)
        let firstSave = Date(timeIntervalSince1970: 1_800_000_000)
        let laterSave = firstSave.addingTimeInterval(1)
        let passage = "Compare both measurements at the same height."
        XCTAssertThrowsError(try library.saveLink(source, title: "Too long", savedAt: firstSave,
                                                  passage: String(repeating: "x", count: 1501)))
        XCTAssertTrue(try library.links().isEmpty)

        try library.saveLink(source, title: "Field notes", savedAt: firstSave, passage: "  " + passage)
        let original = try XCTUnwrap(library.links().first)
        XCTAssertEqual(original.passage?.text, passage)
        try library.saveLink(source, title: "", savedAt: laterSave, passage: passage)
        XCTAssertThrowsError(try library.saveLink(source, title: "Changed", savedAt: laterSave, passage: "A different note")) {
            XCTAssertEqual($0 as? LibraryError, .sharedPassageConflict)
        }
        XCTAssertEqual(try library.links().first?.title, "Field notes")
        try library.saveLink(source, title: "New title", savedAt: laterSave)
        let reopened = try LocalLibrary(directory: directory)
        let saved = try XCTUnwrap(reopened.links().first)
        XCTAssertEqual(try reopened.links().count, 1)
        XCTAssertEqual(saved.title, "New title")
        XCTAssertEqual(saved.passage, original.passage)
        XCTAssertEqual(saved.savedAt, firstSave)
        XCTAssertTrue(String(decoding: try reopened.exportLibraryBackup(), as: UTF8.self).contains(passage))
    }

    func testSameLinkAppearsInBothDaysAndDeletingOneKeepsTheOther() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LocalLibrary(directory: directory)
        let firstSave = Date(timeIntervalSince1970: 1_800_000_000)
        let laterSave = firstSave.addingTimeInterval(2 * 24 * 60 * 60)
        try library.saveLink(source, title: "Original", savedAt: firstSave)
        try library.saveLink(source, title: "", savedAt: firstSave)
        try library.saveLink(source, title: "Revisited", savedAt: laterSave)

        let links = try library.links()
        XCTAssertEqual(links.map(\.title), ["Revisited", "Original"])
        XCTAssertEqual(Set(links.map(\.day)).count, 2)
        try library.remove(try XCTUnwrap(links.first))
        let remaining = try LocalLibrary(directory: directory).links()
        XCTAssertEqual(remaining.map(\.title), ["Original"])
    }

    func testLinkBackupKeepsArchiveDaysAndRetriesWithoutReplacingExistingLinks() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LocalLibrary(directory: directory)
        let file = directory.appendingPathComponent("links-backup.json")
        let timestamp: Int64 = 1_800_000_000_127
        let original: [String: Any] = ["url": source, "title": "Original", "timestamp": timestamp,
                                       "domain": "example.org", "source": "manual"]
        let revisit: [String: Any] = ["url": source, "title": "Revisit", "timestamp": timestamp + 1,
                                      "domain": "example.org", "source": "manual"]
        let first = "2026-12-13"
        let second = "2026-12-14"
        try JSONSerialization.data(withJSONObject: ["captures": [first: [original], second: [revisit]]]).write(to: file)
        XCTAssertEqual(try library.importLinks(file), 2)
        XCTAssertEqual(try library.links().map(\.day), [second, first])

        var replacement = original
        replacement["title"] = "Backup title"
        try JSONSerialization.data(withJSONObject: ["captures": [first: [replacement]]]).write(to: file)
        XCTAssertEqual(try library.importLinks(file), 0)
        XCTAssertEqual(try library.links().map(\.title), ["Revisit", "Original"])

        try library.exportLinks().write(to: file)
        let restored = try LocalLibrary(directory: directory.appendingPathComponent("restored"))
        XCTAssertEqual(try restored.importLinks(file), 2)
        XCTAssertEqual(try restored.links().map(\.day), [second, first])
        let archive = try XCTUnwrap(JSONSerialization.jsonObject(with: restored.exportLinks()) as? [String: Any])
        let captures = try XCTUnwrap(archive["captures"] as? [String: [[String: Any]]])
        XCTAssertEqual((captures[first]?.first?["timestamp"] as? NSNumber)?.int64Value, timestamp)

        var invalid = original
        invalid["url"] = "file:///private/example"
        let newDay = "2026-12-15"
        try JSONSerialization.data(withJSONObject: ["captures": [newDay: [original, invalid]]]).write(to: file)
        XCTAssertThrowsError(try restored.importLinks(file))
        XCTAssertEqual(try restored.links().map(\.day), [second, first])
    }

    func testBrowserBackupKeepsConversationReferencesAlongsideWebPassagesAndReflections() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root.appendingPathComponent("first"))
        let file = root.appendingPathComponent("backup.json")
        let day = "2026-12-13"
        let address = "claude-code://conversation/compare%20measurements"
        let passage = "Compare air readings at the same height."
        let question = "How would you compare the air?"
        let web: [String: Any] = [
            "url": source, "title": "Shade notes", "domain": "example.org", "source": "live", "timestamp": 1,
            "passage": ["text": passage, "savedAt": 2],
        ]
        let conversation: [String: Any] = [
            "url": address, "title": "Compare measurements", "domain": "claude-code", "source": "manual", "timestamp": 2,
        ]
        let earlier: [String: Any] = [
            "url": "https://example.org/archived", "title": "Earlier visit", "source": "backfill", "timestamp": 3,
        ]
        let automaticAddress = "https://example.org/automatic"
        let automatic: [String: Any] = [
            "url": automaticAddress, "title": "Automatic visit", "source": "live", "timestamp": 4,
        ]
        let browser: [String: Any] = [
            "format": "second-brain-browser-backup", "version": 1, "exportedAt": 3,
            "captures": [day: [web, conversation, earlier, automatic]], "reflections": [day: ["prompt": question, "text": "Use the same height."]],
            "removedDates": [String](),
        ]
        try JSONSerialization.data(withJSONObject: browser).write(to: file)
        let result = try library.importLibraryBackup(file)
        XCTAssertEqual(result.links, 4)
        XCTAssertEqual(result.reflections, 1)
        let webLinkRecord = try XCTUnwrap(library.links().first(where: { $0.url == source }))
        XCTAssertEqual(webLinkRecord.passage?.text, passage)
        _ = try library.writePassage(for: webLinkRecord, text: "Use air sensors at the same height.", replacing: webLinkRecord.passage)
        XCTAssertNil(webLink(address))

        try library.exportLibraryBackup().write(to: file)
        let recipient = try LocalLibrary(directory: root.appendingPathComponent("recipient"))
        XCTAssertEqual(try recipient.importLibraryBackup(file).links, 4)
        XCTAssertEqual(try recipient.links().first(where: { $0.url == address })?.title, "Compare measurements")
        XCTAssertEqual(try recipient.links().first(where: { $0.url == source })?.passage?.text, "Use air sensors at the same height.")
        XCTAssertEqual(try recipient.reflection(for: day)?.prompt, question)
        XCTAssertEqual(try recipient.importLibraryBackup(file).links, 0)
        let backup = try XCTUnwrap(JSONSerialization.jsonObject(with: recipient.exportLibraryBackup()) as? [String: Any])
        let captures = try XCTUnwrap(backup["captures"] as? [String: [[String: Any]]])
        XCTAssertEqual(captures[day]?.compactMap { $0["source"] as? String }, ["manual", "manual", "backfill", "live"])
        let automaticLink = try XCTUnwrap(recipient.links().first(where: { $0.url == automaticAddress }))
        _ = try recipient.writePassage(for: automaticLink, text: passage, replacing: nil)
        let editedBackup = try XCTUnwrap(JSONSerialization.jsonObject(with: recipient.exportLibraryBackup()) as? [String: Any])
        let editedCaptures = try XCTUnwrap(editedBackup["captures"] as? [String: [[String: Any]]])
        XCTAssertEqual(editedCaptures[day]?.last?["source"] as? String, "manual")
        XCTAssertEqual((editedCaptures[day]?.last?["passage"] as? [String: Any])?["text"] as? String, passage)
    }

    func testSavedPassageSurvivesSharingAndLibraryBackup() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root.appendingPathComponent("library"))
        let when = Date()
        try library.saveLink(source, title: "First title", savedAt: when)
        let link = try XCTUnwrap(library.links().first)
        let note = try XCTUnwrap(library.writePassage(
            for: link, text: "  Compare both readings at the same height.  ", replacing: nil
        ))
        XCTAssertEqual(note.text, "Compare both readings at the same height.")
        XCTAssertThrowsError(try library.writePassage(for: link, text: "Another edit", replacing: nil))
        XCTAssertThrowsError(try library.writePassage(for: link, text: String(repeating: "x", count: 1501), replacing: note))

        try library.saveLink(source, title: "New title", savedAt: when)
        let reopened = try LocalLibrary(directory: root.appendingPathComponent("library"))
        XCTAssertEqual(try reopened.links().first?.title, "New title")
        XCTAssertEqual(try reopened.links().first?.passage, note)

        let file = root.appendingPathComponent("backup.json")
        let restored = try LocalLibrary(directory: root.appendingPathComponent("restored"))
        XCTAssertFalse(String(decoding: try reopened.exportLinks(), as: UTF8.self).contains(note.text))
        try reopened.exportLibraryBackup().write(to: file)
        XCTAssertEqual(try restored.importLibraryBackup(file).links, 1)
        let imported = try XCTUnwrap(restored.links().first)
        XCTAssertEqual(imported.passage, note)
        try restored.writePassage(for: imported, text: nil, replacing: note)
        XCTAssertEqual(try restored.importLibraryBackup(file).links, 0)
        XCTAssertNil(try restored.links().first?.passage)
        try restored.remove(imported)
        XCTAssertThrowsError(try restored.writePassage(for: imported, text: "After deletion", replacing: nil))
        XCTAssertTrue(try restored.links().isEmpty)
    }

    func testRangeBackupKeepsBoundaryDaysAndCanBeRestored() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root.appendingPathComponent("source"))
        let recipient = try LocalLibrary(directory: root.appendingPathComponent("recipient"))
        let archiveFile = root.appendingPathComponent("library-backup.json")
        let removed = "2026-12-12"
        let kept = "2026-12-13"
        let outside = "2026-12-14"
        let capture = ["url": source, "title": "Shade notes", "domain": "example.org", "source": "manual",
                       "timestamp": 1, "passage": ["text": "Measure at the same height.", "savedAt": 2]] as [String: Any]
        let note = ["prompt": "What would you measure?", "text": "Use the same height."]
        var backup: [String: Any] = ["format": "second-brain-library-backup", "version": 1,
            "captures": [removed: [capture], kept: [capture], outside: [capture]],
            "reflections": [removed: note, kept: note, outside: note], "removedDates": [removed]]
        try JSONSerialization.data(withJSONObject: backup).write(to: archiveFile)
        _ = try library.importLibraryBackup(archiveFile)

        let calendar = Calendar(identifier: .gregorian)
        let timeZone = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        let start = try XCTUnwrap(calendar.date(from: DateComponents(timeZone: timeZone, year: 2026, month: 12, day: 12)))
        let end = try XCTUnwrap(calendar.date(from: DateComponents(timeZone: timeZone, year: 2026, month: 12, day: 13)))
        let range = try LocalLibrary.BackupRange(from: start, through: end, timeZone: timeZone)
        XCTAssertThrowsError(try LocalLibrary.BackupRange(from: end, through: start, timeZone: timeZone))
        try library.exportLibraryBackup(in: range).write(to: archiveFile)
        XCTAssertEqual(try recipient.importLibraryBackup(archiveFile).links, 1)
        XCTAssertEqual(try recipient.links().first?.passage?.text, "Measure at the same height.")
        XCTAssertEqual(try recipient.reflection(for: kept)?.prompt, note["prompt"])
        XCTAssertNil(try recipient.reflection(for: outside))
        XCTAssertEqual(try library.links().count, 2)

        backup["removedDates"] = []
        try JSONSerialization.data(withJSONObject: backup).write(to: archiveFile)
        XCTAssertEqual(try recipient.importLibraryBackup(archiveFile).links, 1)
        XCTAssertNil(try recipient.reflection(for: removed))
    }

    func testLibraryBackupRestoresQuestionsAndKeepsLocalReflections() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root.appendingPathComponent("original"))
        let restored = try LocalLibrary(directory: root.appendingPathComponent("restored"))
        let day = "2026-12-13"
        let conflict = "2026-12-14"
        let removed = "2026-12-15"
        let file = root.appendingPathComponent("library-backup.json")
        let original = try XCTUnwrap(library.writeReflection(
            for: day, prompt: "How would you compare the air?", text: "Use the same height.", replacing: nil
        ))
        try library.writeReflection(for: conflict, prompt: "Archive question", text: "Archive note", replacing: nil)
        try library.writeReflection(for: removed, prompt: "Old question", text: "Old note", replacing: nil)
        try library.saveLink(source, title: "Microclimates")
        try restored.writeReflection(for: conflict, prompt: "Local question", text: "Local note", replacing: nil)

        let backup = try library.exportLibraryBackup()
        XCTAssertFalse(String(decoding: backup, as: UTF8.self).contains("revision"))
        try backup.write(to: file)
        let phone = try restored.importLibraryBackup(file)
        XCTAssertEqual(phone.links, 1)
        XCTAssertEqual(phone.reflections, 2)
        let note = try XCTUnwrap(restored.reflection(for: day))
        XCTAssertEqual(note.prompt, original.prompt)
        XCTAssertEqual(note.text, original.text)
        XCTAssertNotEqual(note.revision, original.revision)
        XCTAssertEqual(try restored.reflection(for: conflict)?.text, "Local note")
        XCTAssertEqual(try restored.importLibraryBackup(file).reflections, 0)

        var archive = try XCTUnwrap(JSONSerialization.jsonObject(with: backup) as? [String: Any])
        archive["format"] = "second-brain-browser-backup"
        archive["removedDates"] = [removed]
        try JSONSerialization.data(withJSONObject: archive).write(to: file)
        let fresh = try LocalLibrary(directory: root.appendingPathComponent("fresh"))
        XCTAssertEqual(try fresh.importLibraryBackup(file).reflections, 2)
        XCTAssertNil(try fresh.reflection(for: removed))
        _ = try restored.importLibraryBackup(file)
        XCTAssertEqual(try restored.reflection(for: removed)?.text, "Old note")
        let localBackup = try XCTUnwrap(JSONSerialization.jsonObject(with: restored.exportLibraryBackup()) as? [String: Any])
        XCTAssertEqual(localBackup["removedDates"] as? [String], [])

        archive["reflections"] = [day: ["prompt": "Question", "text": " "]]
        try JSONSerialization.data(withJSONObject: archive).write(to: file)
        let empty = try LocalLibrary(directory: root.appendingPathComponent("empty"))
        XCTAssertThrowsError(try empty.importLibraryBackup(file))
        XCTAssertTrue(try empty.links().isEmpty)
        XCTAssertTrue(try empty.reflectionDates().isEmpty)
        let emptyBackup = try XCTUnwrap(JSONSerialization.jsonObject(with: empty.exportLibraryBackup()) as? [String: Any])
        XCTAssertEqual(emptyBackup["removedDates"] as? [String], [])
    }

    func testRemovedBackupDateSurvivesReopenAndTransfer() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let firstDirectory = root.appendingPathComponent("first")
        let first = try LocalLibrary(directory: firstDirectory)
        let removed = "2026-12-12"
        let kept = "2026-12-13"
        let passage = "Compare air readings at the same height."
        let question = "How would you compare the air?"
        let capture: [String: Any] = [
            "url": source, "title": "Shade notes", "domain": "example.org", "source": "manual", "timestamp": 1,
            "passage": ["text": passage, "savedAt": 2],
        ]
        let notes = ["prompt": question, "text": "Use the same height."]
        let archive: [String: Any] = [
            "format": "second-brain-browser-backup", "version": 1, "exportedAt": 3,
            "captures": [removed: [capture], kept: [capture]], "reflections": [removed: notes, kept: notes],
            "removedDates": [removed],
        ]
        let newer = root.appendingPathComponent("newer.json")
        try JSONSerialization.data(withJSONObject: archive).write(to: newer)
        let old = root.appendingPathComponent("old.json")
        try JSONSerialization.data(withJSONObject: archive.merging(["removedDates": [String]()]) { _, newer in newer })
            .write(to: old)

        XCTAssertEqual(try first.importLibraryBackup(newer).links, 1)
        let reopened = try LocalLibrary(directory: firstDirectory)
        let reimport = try reopened.importLibraryBackup(old)
        XCTAssertEqual(reimport.links, 0)
        XCTAssertEqual(reimport.reflections, 0)
        XCTAssertNil(try reopened.reflection(for: removed))
        XCTAssertEqual(try reopened.reflection(for: kept)?.prompt, question)
        XCTAssertEqual(try reopened.links().first?.passage?.text, passage)

        let transfer = try reopened.exportLibraryBackup()
        let decoded = try XCTUnwrap(JSONSerialization.jsonObject(with: transfer) as? [String: Any])
        XCTAssertEqual(decoded["removedDates"] as? [String], [removed])
        let portable = root.appendingPathComponent("portable.json")
        try transfer.write(to: portable)
        let recipient = try LocalLibrary(directory: root.appendingPathComponent("recipient"))
        XCTAssertEqual(try recipient.importLibraryBackup(portable).links, 1)
        XCTAssertEqual(try recipient.importLinks(old), 0)
        XCTAssertEqual(try recipient.importLibraryBackup(old).reflections, 0)
        XCTAssertNil(try recipient.reflection(for: removed))
    }

    func testBackupWithOnlyRemovedDatesCanBeExportedAndBlocksOlderRestores() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let first = try LocalLibrary(directory: root.appendingPathComponent("first"))
        let day = "2026-12-12"
        let archive: [String: Any] = [
            "format": "second-brain-browser-backup", "version": 1, "exportedAt": 3,
            "captures": [String: [[String: Any]]](), "reflections": [String: [String: String]](),
            "removedDates": [day],
        ]
        let file = root.appendingPathComponent("browser.json")
        try JSONSerialization.data(withJSONObject: archive).write(to: file)
        let restored = try first.importLibraryBackup(file)
        XCTAssertEqual(restored.links, 0)
        XCTAssertEqual(restored.reflections, 0)
        XCTAssertTrue(try first.links().isEmpty)
        XCTAssertTrue(try first.reflectionDates().isEmpty)

        let exported = try first.exportLibraryBackup()
        let decoded = try XCTUnwrap(JSONSerialization.jsonObject(with: exported) as? [String: Any])
        XCTAssertEqual(decoded["removedDates"] as? [String], [day])
        let recipientDirectory = root.appendingPathComponent("recipient")
        let recipient = try LocalLibrary(directory: recipientDirectory)
        try exported.write(to: file)
        _ = try recipient.importLibraryBackup(file)

        let older: [String: Any] = [
            "format": "second-brain-browser-backup", "version": 1, "exportedAt": 2,
            "captures": [day: [["url": source, "title": "Shade notes", "timestamp": 1,
                                "domain": "example.org", "source": "manual"]]],
            "reflections": [day: ["prompt": "What would you check?", "text": "Measure both locations."]],
            "removedDates": [String](),
        ]
        try JSONSerialization.data(withJSONObject: older).write(to: file)
        let reopened = try LocalLibrary(directory: recipientDirectory)
        let retry = try reopened.importLibraryBackup(file)
        XCTAssertEqual(retry.links, 0)
        XCTAssertEqual(retry.reflections, 0)
    }

    func testReflectionReopensWithItsQuestionAndRejectsStaleWriters() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LocalLibrary(directory: directory)
        let day = "2026-12-13"
        let question = "How could you compare the air?"
        XCTAssertNil(try library.reflection(for: day))
        let first = try XCTUnwrap(library.writeReflection(
            for: day, prompt: question, text: "Check the same height.", replacing: nil
        ))

        let reopened = try LocalLibrary(directory: directory)
        XCTAssertEqual(try reopened.reflectionDates(), [day])
        XCTAssertEqual(try reopened.reflection(for: day)?.prompt, question)
        let second = try XCTUnwrap(reopened.writeReflection(
            for: day, prompt: "A different question", text: "Also check at the same time.", replacing: first.revision
        ))
        XCTAssertEqual(second.prompt, question)
        XCTAssertThrowsError(try library.writeReflection(for: day, prompt: question, text: "Stale", replacing: first.revision)) {
            guard let error = $0 as? LibraryError, case .reflectionChanged = error else {
                return XCTFail("Expected a reflection revision conflict, got \($0)")
            }
        }
        XCTAssertThrowsError(try library.writeReflection(for: "../Links", prompt: question, text: "Invalid", replacing: nil))
        XCTAssertFalse(String(decoding: try reopened.exportLinks(), as: UTF8.self).contains(second.text))
        try reopened.writeReflection(for: day, prompt: question, text: nil, replacing: second.revision)
        XCTAssertNil(try library.reflection(for: day))
        XCTAssertTrue(try library.reflectionDates().isEmpty)
    }

    func testReflectionBackupKeepsWholeEmojiAtThePromptLimit() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let library = try LocalLibrary(directory: directory.appendingPathComponent("Library"))
        let prefix = String(repeating: "a", count: SavedReflection.characterLimit - 1)
        let fits = String(prefix.dropLast()) + "🌳"
        try library.writeReflection(for: "2026-12-13", prompt: prefix + "🌳", text: "Saved note", replacing: nil)
        try library.writeReflection(for: "2026-12-14", prompt: fits, text: "Saved note", replacing: nil)

        let archive = directory.appendingPathComponent("backup.json")
        try library.exportLibraryBackup().write(to: archive)
        let restored = try LocalLibrary(directory: directory.appendingPathComponent("Recipient"))
        XCTAssertEqual(try restored.importLibraryBackup(archive).reflections, 2)
        XCTAssertEqual(try restored.reflection(for: "2026-12-13")?.prompt, prefix)
        XCTAssertEqual(try restored.reflection(for: "2026-12-14")?.prompt, fits)
    }

    func testShareRecoveryRemovesOnlyStaleTemporaryFiles() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try files.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: root) }

        let cutoff = Date()
        let old = cutoff.addingTimeInterval(-3600)
        let recent = cutoff.addingTimeInterval(60)
        let source = root.appendingPathComponent("provider.json")
        try Data("{}".utf8).write(to: source)
        let oldJSON = try SharedReplayFile.json.takeCopy(of: source, in: root)
        let newJSON = try SharedReplayFile.json.takeCopy(of: source, in: root)
        let oldMovie = ReplayVideoStaging.destination(in: root)
        let unrelated = root.appendingPathComponent("second-brain-share-manual.json")
        let similarFolder = ReplayVideoStaging.destination(in: root)
        let alias = ReplayVideoStaging.destination(in: root)

        try Data([0]).write(to: oldMovie)
        try Data([1]).write(to: unrelated)
        try files.createDirectory(at: similarFolder, withIntermediateDirectories: false)
        try files.createSymbolicLink(at: alias, withDestinationURL: source)
        for entry in [oldJSON, oldMovie, unrelated, similarFolder] {
            try files.setAttributes([.modificationDate: old], ofItemAtPath: entry.path)
        }
        try files.setAttributes([.modificationDate: recent], ofItemAtPath: newJSON.path)

        SharedReplayFile.discardCopies(in: root, modifiedBefore: cutoff)

        for stale in [oldJSON, oldMovie] {
            XCTAssertFalse(files.fileExists(atPath: stale.path), stale.lastPathComponent)
        }
        for retained in [source, newJSON, unrelated, similarFolder, alias] {
            XCTAssertTrue(files.fileExists(atPath: retained.path), retained.lastPathComponent)
        }
    }

    func testOversizedAndMalformedSharesLeaveNoLocalCopy() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? files.removeItem(at: root) }
        let destination = root.appendingPathComponent("copies", isDirectory: true)
        try files.createDirectory(at: destination, withIntermediateDirectories: true)
        let source = root.appendingPathComponent("incoming")
        try Data("This is not an MP4.".utf8).write(to: source)
        XCTAssertThrowsError(try SharedReplayFile.mp4.takeCopy(of: source, in: destination)) {
            guard let error = $0 as? LibraryError, case .invalidVideo = error else {
                return XCTFail("Expected an invalid video")
            }
        }
        let limits: [(SharedReplayFile, Int, LibraryError)] = [(.json, Replay.maxSize, .fileTooLarge), (.mp4, 64 * 1024 * 1024, .videoTooLarge)]
        for (format, limit, expected) in limits {
            try Data([0, 0, 0, 8, 102, 116, 121, 112]).write(to: source)
            let handle = try FileHandle(forWritingTo: source)
            try handle.truncate(atOffset: UInt64(limit + 1))
            try handle.close()
            XCTAssertThrowsError(try format.takeCopy(of: source, in: destination)) {
                XCTAssertEqual($0.localizedDescription, expected.localizedDescription)
            }
        }
        XCTAssertTrue(try files.contentsOfDirectory(atPath: destination.path).isEmpty)
    }

    func testPhoneReplayImportsVideoAndLessonInOneFile() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root.appendingPathComponent("library"))
        let mediaPath = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../demo/res/raw/sample_replay_video.mp4").standardizedFileURL
        let original = try Data(contentsOf: mediaPath)
        do {
            try await library.importReplayVideo(mediaPath)
            XCTFail("A video without replay metadata should not be imported as a lesson")
        } catch LibraryError.invalidPhoneReplay {}
        XCTAssertTrue(try library.replays().isEmpty)

        let replay = try fixture()
        func bigEndian(_ size: Int) -> Data {
            var size = UInt32(size).bigEndian
            return withUnsafeBytes(of: &size) { Data($0) }
        }
        let uuid = Data([0x8d, 0x6e, 0xe8, 0x7d, 0xd4, 0x36, 0x45, 0xb1,
                         0xac, 0xa8, 0x13, 0x8a, 0x04, 0xe6, 0x99, 0x2d])
        let marker = Data("SBMP4V01".utf8)
        var transferred = original
        transferred.append(bigEndian(replay.count + 36))
        transferred.append(Data("uuid".utf8))
        transferred.append(uuid)
        transferred.append(replay)
        transferred.append(bigEndian(replay.count))
        transferred.append(marker)

        let file = root.appendingPathComponent("date.second-brain.mp4")
        try transferred.write(to: file)
        try await library.importReplayVideo(file)
        try await library.importReplayVideo(file)
        let saved = try library.replays()
        XCTAssertEqual(saved.count, 1)
        let item = try XCTUnwrap(saved.first)
        XCTAssertEqual(item.replay.lesson?.sourceUrl, source)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(library.videoURL(for: item))), original)
        XCTAssertEqual(try Data(contentsOf: file), transferred)
    }

    func testInvalidVideoDoesNotChangeTheReplayLibrary() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let library = try LocalLibrary(directory: root.appendingPathComponent("library"))
        let transfer = root.appendingPathComponent("incoming.json")
        try fixture().write(to: transfer)
        try library.importReplay(transfer)
        let saved = try XCTUnwrap(library.replays().first)
        let movie = root.appendingPathComponent("invalid.mp4")
        try Data("not a video".utf8).write(to: movie)
        do {
            try await library.attachVideo(movie, to: saved)
            XCTFail("The invalid file should not be accepted")
        } catch LibraryError.invalidVideo {}
        XCTAssertNil(library.videoURL(for: saved))
        XCTAssertEqual(try library.replays().count, 1)
        XCTAssertThrowsError(try LocalLibrary.offlineAsset(URL(string: "https://example.org/movie.mp4")!))
    }
}

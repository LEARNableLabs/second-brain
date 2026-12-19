import AVFoundation
import Foundation
import SecondBrainCore
import XCTest

final class PhoneReplayImportTests: XCTestCase {
    @MainActor func testDesktopPhoneReplayPlaysAfterOriginalIsRemoved() async throws {
        try await verifyDesktopPhoneReplay(
            resource: "second-brain-sample.second-brain", chapterCount: 8,
            firstTitle: "Nine captures. One question.", firstNarrationPrefix: "Today's browsing went",
            recallTitle: "Can you explain the gap?", recallRange: 229.625...229.875
        )
    }

    @MainActor func testGeneratedPhoneReplayPlaysAfterOriginalIsRemoved() async throws {
        try await verifyDesktopPhoneReplay(
            resource: "second-brain-five-minute-recap", chapterCount: 7,
            firstTitle: "What a heat map can’t tell you",
            recallTitle: "Check your understanding", recallRange: 150...220
        )
    }

    @MainActor func testOccupancyReplayPlaysAndExportsAfterOriginalIsRemoved() async throws {
        try await verifyDesktopPhoneReplay(
            resource: "second-brain-occupancy-replay", chapterCount: 7,
            firstTitle: "Calculate the seat occupancy rate",
            recallTitle: "Check your understanding", recallRange: 150...220,
            expected: (topic: "Calculate the seat occupancy rate", captures: 5,
                       answerPhrases: ["seats closed for repair", "only seats in the main hall", "75 percent"])
        )
    }

    @MainActor private func verifyDesktopPhoneReplay(
        resource: String, chapterCount: Int, firstTitle: String, firstNarrationPrefix: String? = nil,
        recallTitle: String, recallRange: ClosedRange<Double>,
        expected: (topic: String, captures: Int, answerPhrases: [String]) = ("What a heat map can’t tell you", 9, ["The map compares surfaces"])
    ) async throws {
        let fixture = try XCTUnwrap(Bundle(for: PhoneReplayImportTests.self).url(
            forResource: resource, withExtension: "mp4"
        ))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let directory = root.appendingPathComponent("Library")
        let library = try LocalLibrary(directory: directory)
        defer { try? FileManager.default.removeItem(at: root) }

        let incoming = root.appendingPathComponent(fixture.lastPathComponent)
        try FileManager.default.copyItem(at: fixture, to: incoming)
        let shareStaging = root.appendingPathComponent("ShareStaging", isDirectory: true)
        try FileManager.default.createDirectory(at: shareStaging, withIntermediateDirectories: true)
        let ownedCopy = try SharedReplayFile.mp4.takeCopy(of: incoming, in: shareStaging)
        try FileManager.default.removeItem(at: incoming)
        try await library.importReplayVideo(ownedCopy, stagingDirectory: shareStaging)
        let savedReplay = try XCTUnwrap(library.replays().first)
        let savedMovie = try XCTUnwrap(library.videoURL(for: savedReplay))
        let bookmark = try XCTUnwrap(ReplayPlaybackBookmark(savedMovie))
        bookmark.remember(seconds: 140, duration: 300)
        try await library.importReplayVideo(ownedCopy, stagingDirectory: shareStaging)
        XCTAssertEqual(ReplayPlaybackBookmark(savedMovie)?.position, 140)
        try FileManager.default.removeItem(at: ownedCopy)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: shareStaging.path).isEmpty)

        let reopened = try LocalLibrary(directory: directory)
        let items = try reopened.replays()
        XCTAssertEqual(items.count, 1)
        let replay = try XCTUnwrap(items.first)
        let lesson = try XCTUnwrap(replay.replay.lesson)
        XCTAssertEqual(lesson.topic, expected.topic)
        for phrase in expected.answerPhrases {
            XCTAssertTrue(lesson.answer.contains(phrase), "Missing recall answer phrase: \(phrase)")
        }
        XCTAssertEqual(replay.replay.captures.count, expected.captures)

        let file = try XCTUnwrap(reopened.videoURL(for: replay))
        let transcript = try XCTUnwrap(ReplayTranscript.read(from: file))
        XCTAssertEqual(transcript.count, chapterCount)
        XCTAssertEqual(transcript.first?.title, firstTitle)
        let opening = try XCTUnwrap(transcript.first?.speech.joined(separator: " "))
        let expectedOpening = firstNarrationPrefix ?? lesson.why.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        XCTAssertTrue(opening.hasPrefix(expectedOpening), "Unexpected opening narration: \(opening)")
        try await reopened.attachVideo(fixture, to: replay)
        XCTAssertEqual(ReplayPlaybackBookmark(file)?.position, 140)
        let existing = try Data(contentsOf: file)
        let mismatched = try differentReplay(at: fixture, in: root)
        do {
            try await reopened.attachVideo(mismatched, to: replay)
            XCTFail("Replaced a working video with a movie for another lesson")
        } catch LibraryError.replayVideoMismatch {
            XCTAssertEqual(try Data(contentsOf: file), existing)
        }

        let portable = root.appendingPathComponent("phone-export.second-brain.mp4")
        try reopened.exportPhoneReplay(replay).write(to: portable)
        let transferred = try LocalLibrary(directory: root.appendingPathComponent("Other phone"))
        try await transferred.importReplayVideo(portable)
        let imported = try XCTUnwrap(transferred.replays().first)
        XCTAssertEqual(imported.replay, replay.replay)
        let importedVideo = try XCTUnwrap(transferred.videoURL(for: imported))
        XCTAssertEqual(try Data(contentsOf: importedVideo), existing)
        XCTAssertEqual(try ReplayTranscript.read(from: importedVideo), transcript)

        let replacement = root.appendingPathComponent("replacement.mp4")
        // A valid trailing MP4 free box changes the file while leaving the video tracks intact.
        let replacementBytes = existing + Data([0, 0, 0, 8, 102, 114, 101, 101])
        try replacementBytes.write(to: replacement)
        try await reopened.attachVideo(replacement, to: replay)
        XCTAssertEqual(try Data(contentsOf: file), replacementBytes)
        XCTAssertNil(ReplayPlaybackBookmark(file)?.position)
        try await reopened.attachVideo(fixture, to: replay)

        let asset = try LocalLibrary.offlineAsset(file)
        let chapters = try await LocalLibrary.videoChapters(in: asset)
        XCTAssertEqual(chapters.count, chapterCount)
        let recall = try XCTUnwrap(chapters.first { $0.title == recallTitle })
        XCTAssertTrue(recallRange.contains(recall.start), "Unexpected recall time: \(recall.start)")
        let duration = try await asset.load(.duration)
        XCTAssertEqual(duration.seconds, 300, accuracy: 1)
        let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
        player.isMuted = true
        player.play()
        defer { player.pause() }
        for _ in 0..<100 {
            if player.currentTime().seconds > 0.25 || player.currentItem?.status == .failed { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertGreaterThan(player.currentTime().seconds, 0.25, "Imported video did not play")
        player.pause()
        var chapterSeek = ReplayChapterSeek()
        let request = chapterSeek.begin(at: recall.start)
        let playbackBookmark = try XCTUnwrap(ReplayPlaybackBookmark(file))
        playbackBookmark.remember(seconds: chapterSeek.position(current: player.currentTime().seconds),
                                  duration: duration.seconds)
        let restored = try XCTUnwrap(ReplayPlaybackBookmark(file)?.position)
        let sought = await player.seek(to: CMTime(seconds: restored, preferredTimescale: 1000),
                                       toleranceBefore: .zero, toleranceAfter: .zero)
        chapterSeek.finish(request)
        XCTAssertTrue(sought)
        XCTAssertEqual(player.currentTime().seconds, recall.start, accuracy: 0.25)

        try await reopened.importReplayVideo(mismatched)
        let revised = try XCTUnwrap(reopened.replays().first { $0.id != replay.id })
        let revisedVideo = try XCTUnwrap(reopened.videoURL(for: revised))
        try reopened.removeVideo(for: revised)
        XCTAssertFalse(FileManager.default.fileExists(atPath: revisedVideo.path))
        XCTAssertEqual(try reopened.replays().count, 2)
        XCTAssertEqual(try Data(contentsOf: file), existing)
        try await reopened.attachVideo(mismatched, to: revised)
        try reopened.remove(revised)
        XCTAssertFalse(FileManager.default.fileExists(atPath: revisedVideo.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: mismatched.path))
        XCTAssertEqual(try reopened.replays().map(\.id), [replay.id])
        XCTAssertEqual(try Data(contentsOf: file), existing)

        try reopened.remove(replay)
        XCTAssertTrue(try reopened.replays().isEmpty)
        XCTAssertNil(reopened.videoURL(for: replay))
    }

    @MainActor func testGuidedPhoneReplayKeepsItsSavedPassageOnTheOriginalPhone() async throws {
        let fixture = try XCTUnwrap(Bundle(for: PhoneReplayImportTests.self).url(
            forResource: "second-brain-guided-recap", withExtension: "mp4"
        ))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let directory = root.appendingPathComponent("Library")
        let library = try LocalLibrary(directory: directory)
        defer { try? FileManager.default.removeItem(at: root) }
        try await library.importReplayVideo(fixture)
        let record = try XCTUnwrap(library.replays().first)
        let day = record.replay.date
        let source = try XCTUnwrap(record.replay.reviewSource)
        XCTAssertNil(record.replay.lesson)
        XCTAssertEqual(source.label, "Europa Clipper")
        let movie = try XCTUnwrap(library.videoURL(for: record))
        let chapters = try await LocalLibrary.videoChapters(in: LocalLibrary.offlineAsset(movie))
        XCTAssertTrue(chapters.contains { $0.title == "Check your reasoning" })
        XCTAssertNil(try library.replayPassage(for: source, day: day))
        let before = try library.exportPhoneReplay(record)
        let saved = try library.writeReplayPassage(for: source, day: day, text: "Compare the same two locations.", replacing: nil)
        let reopened = try LocalLibrary(directory: directory)
        XCTAssertEqual(try reopened.replayPassage(for: source, day: day), saved)
        XCTAssertEqual(try reopened.exportPhoneReplay(record), before)
    }

    private func differentReplay(at source: URL, in directory: URL) throws -> URL {
        try rewritePhoneReplay(at: source, to: directory.appendingPathComponent("different.second-brain.mp4")) { replay in
            var lesson = try XCTUnwrap(replay["lesson"] as? [String: Any])
            lesson["topic"] = "Another replay from the same day"
            replay["lesson"] = lesson
        }
    }

    private func rewritePhoneReplay(at source: URL, to target: URL, edit: (inout [String: Any]) throws -> Void) throws -> URL {
        let data = try Data(contentsOf: source)
        let size = data.dropLast(8).suffix(4).reduce(0) { ($0 << 8) | Int($1) }
        let offset = data.count - size - 36
        guard size > 0, offset >= 8 else { throw LibraryError.invalidPhoneReplay }
        let embedded = data.subdata(in: (offset + 24)..<(data.count - 12))
        var replay = try XCTUnwrap(JSONSerialization.jsonObject(with: embedded) as? [String: Any])
        try edit(&replay)
        let json = try JSONSerialization.data(withJSONObject: replay)
        var altered = Data(data.prefix(offset))
        altered.append(contentsOf: [0, 0, 0, 8])
        altered.append(contentsOf: "free".utf8)
        altered.append(contentsOf: withUnsafeBytes(of: UInt32(json.count + 36).bigEndian) { Array($0) })
        altered.append(data.subdata(in: (offset + 4)..<(offset + 24)))
        altered.append(json)
        altered.append(contentsOf: withUnsafeBytes(of: UInt32(json.count).bigEndian) { Array($0) })
        altered.append(contentsOf: "SBMP4V01".utf8)
        try altered.write(to: target)
        return target
    }
}

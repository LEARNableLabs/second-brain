import Foundation
import SecondBrainCore
import XCTest

final class ReplayChapterSeekTests: XCTestCase {
    func testLeavingDuringAChapterSeekKeepsTheMostRecentSelection() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let movie = root.appendingPathComponent("replay.mp4")
        try Data([1, 2]).write(to: movie)
        let bookmark = try XCTUnwrap(ReplayPlaybackBookmark(movie))

        var seek = ReplayChapterSeek()
        let example = seek.begin(at: 47.875)
        bookmark.remember(seconds: seek.position(current: 10), duration: 300)
        XCTAssertEqual(ReplayPlaybackBookmark(movie)?.position, 47.875)

        let recall = seek.begin(at: 184.25)
        seek.finish(example)
        bookmark.remember(seconds: seek.position(current: 48), duration: 300)
        XCTAssertEqual(ReplayPlaybackBookmark(movie)?.position, 184.25)

        seek.finish(recall)
        bookmark.remember(seconds: seek.position(current: 190), duration: 300)
        XCTAssertEqual(ReplayPlaybackBookmark(movie)?.position, 190)
    }
}

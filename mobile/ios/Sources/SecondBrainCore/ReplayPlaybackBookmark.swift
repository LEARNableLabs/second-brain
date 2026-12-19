import Foundation

public struct ReplayChapterSeek {
    public struct Request: Sendable {
        fileprivate let id = UUID()
        public let seconds: Double
    }

    private var pending: Request?

    public init() {}

    public mutating func begin(at seconds: Double) -> Request {
        let request = Request(seconds: seconds)
        pending = request
        return request
    }

    public mutating func finish(_ request: Request) {
        if pending?.id == request.id { pending = nil }
    }

    public func position(current: Double) -> Double {
        pending?.seconds ?? current
    }
}

/// Playback progress stays in the private library beside the imported movie.
public struct ReplayPlaybackBookmark: Sendable {
    private struct MovieIdentity: Codable, Equatable, Sendable {
        let size: Int
        let modified: Date

        init?(_ movie: URL) {
            // URL resource values can be cached across writes to the same path.
            guard movie.isFileURL,
                  let values = try? FileManager.default.attributesOfItem(atPath: movie.path),
                  let size = values[.size] as? NSNumber,
                  let modified = values[.modificationDate] as? Date else { return nil }
            self.size = size.intValue
            self.modified = modified
        }
    }

    private struct Progress: Codable {
        let movie: MovieIdentity
        let seconds: Double
    }

    private let movie: URL
    private let identity: MovieIdentity

    public init?(_ movie: URL) {
        guard let identity = MovieIdentity(movie) else { return nil }
        self.movie = movie
        self.identity = identity
    }

    public var position: Double? {
        guard MovieIdentity(movie) == identity,
              let data = try? Data(contentsOf: Self.file(for: movie)),
              let progress = try? JSONDecoder().decode(Progress.self, from: data), progress.movie == identity,
              progress.seconds.isFinite, progress.seconds >= 5 else { return nil }
        return progress.seconds
    }

    public func remember(seconds: Double, duration: Double) {
        guard MovieIdentity(movie) == identity, seconds.isFinite, duration.isFinite, duration > 0 else { return }
        guard seconds >= 5, duration - seconds >= 5 else {
            Self.clear(for: movie)
            return
        }
        guard let data = try? JSONEncoder().encode(Progress(movie: identity, seconds: seconds)) else { return }
        #if os(iOS)
        try? data.write(to: Self.file(for: movie), options: [.atomic, .completeFileProtection])
        #else
        try? data.write(to: Self.file(for: movie), options: .atomic)
        #endif
    }

    static func clear(for movie: URL) {
        try? FileManager.default.removeItem(at: file(for: movie))
    }

    private static func file(for movie: URL) -> URL {
        movie.appendingPathExtension("position")
    }
}

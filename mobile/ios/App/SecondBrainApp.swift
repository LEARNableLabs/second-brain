import SecondBrainCore
import AVKit
import Combine
import SwiftUI
import UniformTypeIdentifiers
import UIKit
import WebKit

private func appLibrary() throws -> LocalLibrary {
    #if DEBUG && targetEnvironment(simulator)
    if let library = SimulatorLibrary.forUITest { return try library.get() }
    #endif
    return try LocalLibrary.onDevice()
}

#if DEBUG && targetEnvironment(simulator)
private enum SimulatorLibrary {
    static let forUITest: Result<LocalLibrary, Error>? = {
        let environment = ProcessInfo.processInfo.environment
        guard let value = environment["SECOND_BRAIN_UI_TEST_LIBRARY"],
              let id = UUID(uuidString: value) else { return nil }
        return Result {
            let files = FileManager.default
            let support = try files.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                        appropriateFor: nil, create: true)
            let directory = support.appendingPathComponent("UITests", isDirectory: true)
                .appendingPathComponent(id.uuidString, isDirectory: true)
            let isFirstLaunch = !files.fileExists(atPath: directory.path)
            let library = try LocalLibrary(directory: directory)
            if isFirstLaunch {
                guard let sample = Bundle.main.url(forResource: "sample-replay", withExtension: "json") else {
                    throw LibraryError.invalidReplay
                }
                let guided = environment["SECOND_BRAIN_UI_TEST_GUIDED_REPLAY"] == "1"
                let revisedQuestion = environment["SECOND_BRAIN_UI_TEST_REVISED_QUESTION"]
                if !guided { try library.importReplay(sample) }
                if guided || revisedQuestion != nil {
                    guard var replay = try JSONSerialization.jsonObject(with: Data(contentsOf: sample)) as? [String: Any],
                          var lesson = replay["lesson"] as? [String: Any] else { throw LibraryError.invalidReplay }
                    if guided {
                        guard let source = lesson["sourceUrl"] as? String else { throw LibraryError.invalidReplay }
                        replay.removeValue(forKey: "lesson")
                        replay["focusUrl"] = source
                    } else if let revisedQuestion {
                        guard let earlier = try library.replays().first else { throw LibraryError.invalidReplay }
                        let earlierFile = directory.appendingPathComponent("Replays/\(earlier.id).json")
                        try files.setAttributes([.modificationDate: Date(timeIntervalSince1970: 100)],
                                                ofItemAtPath: earlierFile.path)
                        lesson["question"] = revisedQuestion
                        replay["lesson"] = lesson
                    }
                    let fixture = directory.appendingPathComponent("additional-ui-test.json")
                    defer { try? files.removeItem(at: fixture) }
                    let data = try JSONSerialization.data(withJSONObject: replay)
                    try data.write(to: fixture, options: .atomic)
                    try library.importReplay(fixture)
                    if guided {
                        let review = try Replay.decode(data)
                        guard let source = review.reviewSource else { throw LibraryError.invalidReplay }
                        _ = try library.writeReplayPassage(for: source, day: review.date,
                            text: "A heat island can be warmer than nearby areas.", replacing: nil)
                    }
                }
            }
            return library
        }
    }()
}
#endif

@main
struct SecondBrainApp: App {
    private static let recoverVideoImports: Void = {
        _ = try? appLibrary().discardInterruptedVideoImports()
    }()

    init() {
        _ = Self.recoverVideoImports
    }

    var body: some Scene { WindowGroup { LibraryView() } }
}

private struct LibraryDocument: FileDocument {
    static let readableContentTypes: [UTType] = [.json, .mpeg4Movie]
    let name: String
    let data: Data

    init(name: String, data: Data) {
        self.name = name
        self.data = data
    }

    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw LibraryError.invalidReplay }
        self.init(name: "second-brain", data: data)
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

private struct LibraryView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var links: [SavedLink] = []
    @State private var replays: [SavedReplay] = []
    @State private var reflections: [ReflectionSearchEntry] = []
    @State private var reflectionSearch = ""
    @State private var loading = true
    @State private var pickerOpen = false
    @State private var importingBackup = false
    @State private var privacyOpen = false
    @State private var exporterOpen = false
    @State private var exportDocument: LibraryDocument?
    @State private var preparingBackup = false
    @State private var choosingBackupRange = false
    @State private var backupStart = Calendar.current.date(byAdding: .day, value: -29, to: Date()) ?? Date()
    @State private var backupEnd = Date()
    @State private var selectedBackupRange: LocalLibrary.BackupRange?
    @State private var deleting: Deletion?
    @State private var libraryMessage: String?
    @State private var reloadID = 0

    private enum Deletion: Sendable {
        case replay(SavedReplay)
        case link(SavedLink)
    }

    private var linksByDay: [String: [SavedLink]] {
        Dictionary(grouping: links, by: \.day)
            .mapValues(LocalLibrary.linksInReviewOrder)
    }

    var body: some View {
        NavigationStack {
            List {
                if loading { ProgressView("Opening local library…") }
                let days = linksByDay
                recentReviewSection(days)
                Section {
                    NavigationLink("Try the five-minute sample") {
                        if let file = Bundle.main.url(forResource: "sample-replay", withExtension: "json"),
                           let replay = try? Replay.read(from: file) {
                            ReplayView(replay: replay, saved: nil, export: nil, onReflectionChanged: {})
                        } else {
                            Text("Could not open the sample replay.")
                        }
                    }
                    .accessibilityIdentifier("sample-replay")
                }
                if !days.isEmpty {
                    Section("Review a day") {
                        ForEach(days.keys.sorted(by: >), id: \.self) { day in
                            if let savedLinks = days[day] {
                                NavigationLink {
                                    SavedLinkReviewView(day: day, links: savedLinks, onReflectionChanged: refreshLibrary)
                                } label: {
                                    VStack(alignment: .leading) {
                                        Text(verbatim: day).font(.headline)
                                        Text(savedLinks.count == 1 ? "1 saved link" : "\(savedLinks.count) saved links")
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                }
                if !reflections.isEmpty {
                    Section("Saved reflections") {
                        TextField("Search saved reflections", text: $reflectionSearch)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        let searching = !reflectionSearch.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        let matches = ReflectionSearchEntry.matching(reflections, query: reflectionSearch)
                        if matches.isEmpty { Text("No matching reflections.").foregroundStyle(.secondary) }
                        ForEach(matches) { entry in
                            NavigationLink {
                                ReflectionView(day: entry.day, prompt: "", onChanged: refreshLibrary)
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(verbatim: entry.day)
                                    if searching && !entry.prompt.isEmpty {
                                        Text(verbatim: entry.prompt).foregroundStyle(.secondary).lineLimit(2)
                                    }
                                }
                            }
                        }
                    }
                }
                Section("Imported replays") {
                    let copyDetails = SavedReplay.libraryCopyDetails(replays)
                    if replays.isEmpty && !loading {
                        Text("Import a replay from your desktop to study it offline.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(replays) { saved in
                        NavigationLink {
                            ReplayView(replay: saved.replay, saved: saved, export: { export(saved) },
                                       onReflectionChanged: refreshLibrary)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(verbatim: saved.libraryTitle).font(.headline)
                                Text(verbatim: saved.replay.date).foregroundStyle(.secondary)
                                if let detail = copyDetails[saved.id] {
                                    Text(verbatim: detail).foregroundStyle(.secondary).lineLimit(2)
                                }
                            }
                        }
                        .swipeActions(allowsFullSwipe: false) {
                            Button("Remove", role: .destructive) { deleting = .replay(saved) }
                        }
                    }
                }
                Section("Saved links") {
                    if links.isEmpty && !loading {
                        Text("Share a web page to Second Brain to save it here.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(links) { saved in
                        if let url = webLink(saved.url) {
                            Link(destination: url) {
                                VStack(alignment: .leading) {
                                    Text(verbatim: saved.label)
                                    Text(verbatim: [url.host, saved.day].compactMap { $0 }.joined(separator: " · "))
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .swipeActions(allowsFullSwipe: false) {
                                Button("Remove", role: .destructive) { deleting = .link(saved) }
                            }
                        } else {
                            NavigationLink {
                                SavedLinkReviewView(day: saved.day, links: [saved], onReflectionChanged: refreshLibrary)
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(verbatim: saved.label)
                                    Text(verbatim: saved.day).foregroundStyle(.secondary)
                                }
                            }
                            .swipeActions(allowsFullSwipe: false) {
                                Button("Remove", role: .destructive) { deleting = .link(saved) }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Second Brain")
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    Button {
                        importingBackup = false
                        pickerOpen = true
                    } label: {
                        Label("Import replay", systemImage: "square.and.arrow.down")
                    }
                    Menu {
                        Button("Restore library backup") {
                            importingBackup = true
                            pickerOpen = true
                        }
                        Button("Export saved links") { exportBackup(includeReflections: false) }
                            .disabled(preparingBackup || links.isEmpty)
                        Button("Export library backup") { exportBackup(includeReflections: true) }
                            .disabled(preparingBackup || loading)
                        Button("Export a date range") { choosingBackupRange = true }
                            .disabled(preparingBackup || loading)
                        Button("Privacy policy") { privacyOpen = true }
                    } label: {
                        Label("Library actions", systemImage: "ellipsis.circle")
                    }
                }
            }
            .refreshable { await reload() }
        }
        .task { await reload() }
        .onChange(of: scenePhase) { phase in
            if phase == .active { Task { await reload() } }
        }
        .sheet(isPresented: $privacyOpen) {
            NavigationStack {
                VStack(spacing: 0) {
                    if let url = Bundle.main.url(forResource: "privacy", withExtension: "html") {
                        PrivacyPolicyView(url: url)
                    } else {
                        Text("The privacy policy is unavailable.")
                    }
                    if let address = Bundle.main.object(forInfoDictionaryKey: "SecondBrainPrivacyPolicyURL") as? String,
                       let url = webLink(address), url.scheme?.lowercased() == "https" {
                        Link("Open privacy policy website", destination: url)
                            .padding()
                    }
                }
                .navigationTitle("Privacy policy")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { privacyOpen = false }
                    }
                }
            }
        }
        .sheet(isPresented: $choosingBackupRange, onDismiss: {
            if let range = selectedBackupRange {
                selectedBackupRange = nil
                exportBackup(includeReflections: true, range: range)
            }
        }) {
            NavigationStack {
                Form {
                    DatePicker("From", selection: $backupStart, displayedComponents: .date)
                    DatePicker("Through", selection: $backupEnd, displayedComponents: .date)
                }
                .navigationTitle("Export a date range")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { choosingBackupRange = false }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Export") {
                            do {
                                selectedBackupRange = try LocalLibrary.BackupRange(from: backupStart, through: backupEnd)
                                choosingBackupRange = false
                            } catch { libraryMessage = error.localizedDescription }
                        }
                        .disabled(Calendar.current.compare(backupStart, to: backupEnd, toGranularity: .day) == .orderedDescending)
                    }
                }
            }
        }
        .fileImporter(isPresented: $pickerOpen, allowedContentTypes: importingBackup ? [.json] : [.json, .mpeg4Movie]) { result in
            let backup = importingBackup
            Task { await importFile(result, savedBackup: backup) }
        }
        .fileExporter(
            isPresented: $exporterOpen, document: exportDocument,
            contentType: .json, defaultFilename: exportDocument?.name
        ) { result in
            exportDocument = nil
            if case let .failure(error) = result { libraryMessage = error.localizedDescription }
        }
        .confirmationDialog("Remove this item from this iPhone?", isPresented: Binding(
            get: { deleting != nil },
            set: { if !$0 { deleting = nil } }
        ), titleVisibility: .visible) {
            Button("Remove", role: .destructive) {
                guard let deletion = deleting else { return }
                deleting = nil
                Task { await perform {
                    let library = try appLibrary()
                    switch deletion {
                    case .replay(let item): try library.remove(item)
                    case .link(let item): try library.remove(item)
                    }
                } }
            }
        }
        .alert("Second Brain", isPresented: Binding(
            get: { libraryMessage != nil },
            set: { if !$0 { libraryMessage = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(verbatim: libraryMessage ?? "")
        }
    }

    @ViewBuilder private func recentReviewSection(_ days: [String: [SavedLink]]) -> some View {
        let reviews = LocalLibrary.recentReviews(linkDays: Set(days.keys), replays: replays,
                                                 reflectionDays: Set(reflections.map(\.day)))
        if !reviews.isEmpty {
            Section("Daily Replay") {
                ForEach(reviews, id: \.day) { review in
                    NavigationLink {
                        if let saved = review.replay {
                            ReplayView(replay: saved.replay, saved: saved, export: { export(saved) },
                                       onReflectionChanged: refreshLibrary)
                        } else if let savedLinks = days[review.day] {
                            SavedLinkReviewView(day: review.day, links: savedLinks, onReflectionChanged: refreshLibrary)
                        } else {
                            ReflectionView(day: review.day, prompt: "", onChanged: refreshLibrary)
                        }
                    } label: {
                        VStack(alignment: .leading) {
                            Text(review.isYesterday ? "Review yesterday" : "Review today").font(.headline)
                            if let detail = review.replay?.replay.lesson?.topic ?? review.replay?.replay.reviewSource?.label
                                ?? days[review.day]?.first?.label {
                                Text(verbatim: detail).foregroundStyle(.secondary)
                            } else {
                                Text("Saved reflection").foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        }
    }

    private func refreshLibrary() { Task { await reload() } }

    @MainActor private func reload() async {
        reloadID += 1
        let request = reloadID
        do {
            let snapshot = try await Task.detached(priority: .userInitiated) {
                let library = try appLibrary()
                return (try library.links(), try library.replays(), try library.reflectionsForSearch())
            }.value
            guard request == reloadID else { return }
            (links, replays, reflections) = snapshot
        } catch {
            guard request == reloadID else { return }
            libraryMessage = error.localizedDescription
        }
        loading = false
    }

    @MainActor private func perform(_ action: @escaping @Sendable () throws -> Void) async {
        do {
            try await Task.detached(priority: .userInitiated) { try action() }.value
            await reload()
        } catch {
            libraryMessage = error.localizedDescription
        }
    }

    @MainActor private func importFile(_ result: Result<URL, Error>, savedBackup: Bool) async {
        do {
            let file = try result.get()
            let imported = try await Task.detached(priority: .userInitiated) { () -> (links: Int, reflections: Int)? in
                let library = try appLibrary()
                if savedBackup { return try library.importLibraryBackup(file) }
                if file.pathExtension.lowercased() == "mp4" {
                    try await library.importReplayVideo(file)
                } else {
                    try library.importReplay(file)
                }
                return nil
            }.value
            if let imported {
                let links = imported.links == 1 ? "1 link" : "\(imported.links) links"
                let notes = imported.reflections == 1 ? "1 reflection" : "\(imported.reflections) reflections"
                libraryMessage = imported.links == 0 && imported.reflections == 0 ? "No new links or reflections to restore."
                    : "Restored \(links) and \(notes)."
            }
        } catch {
            libraryMessage = error.localizedDescription
        }
        await reload()
    }

    @MainActor private func exportBackup(includeReflections: Bool, range: LocalLibrary.BackupRange? = nil) {
        guard !preparingBackup else { return }
        preparingBackup = true
        Task {
            defer { preparingBackup = false }
            do {
                let data = try await Task.detached(priority: .userInitiated) {
                    let library = try appLibrary()
                    if includeReflections { return try library.exportLibraryBackup(in: range) }
                    return try library.exportLinks()
                }.value
                let name = if let range { "second-brain-library-backup-\(range.start)-to-\(range.end)" }
                    else { includeReflections ? "second-brain-library-backup" : "second-brain-links" }
                exportDocument = LibraryDocument(name: name, data: data)
                exporterOpen = true
            } catch {
                libraryMessage = error.localizedDescription
            }
        }
    }

    private func export(_ saved: SavedReplay) {
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            exportDocument = LibraryDocument(name: "\(saved.replay.date).second-brain", data: try encoder.encode(saved.replay))
            exporterOpen = true
        } catch {
            libraryMessage = error.localizedDescription
        }
    }
}

private struct PrivacyPolicyView: UIViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(url: url) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.loadFileURL(url, allowingReadAccessTo: url)
        return webView
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate {
        let url: URL

        init(url: URL) { self.url = url }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if action.request.url == url {
                decisionHandler(.allow)
            } else {
                decisionHandler(.cancel)
                if action.navigationType == .linkActivated,
                   let address = action.request.url?.absoluteString,
                   let link = webLink(address) {
                    UIApplication.shared.open(link)
                }
            }
        }
    }
}

private struct SavedLinkReviewView: View {
    let day: String
    let links: [SavedLink]
    let onReflectionChanged: () -> Void
    @State private var selectedID: String?

    var body: some View {
        List {
            if let source = links.first(where: { $0.id == selectedID }) ?? links.first {
                Section("Revisit one thing") {
                    Text(links.count == 1 ? "1 saved link" : "\(links.count) saved links")
                        .foregroundStyle(.secondary)
                    Text(verbatim: source.label).font(.title)
                    if links.count > 1 {
                        Picker("Choose a source", selection: Binding(
                            get: { source.id }, set: { selectedID = $0 }
                        )) {
                            ForEach(links) { link in
                                Text(verbatim: link.label).tag(link.id)
                            }
                        }
                        .pickerStyle(.menu)
                    }
                }
                Section("Recall") {
                    Text("In one sentence, say why you saved this source.")
                }
                Section("Check and apply") {
                    SourcePassageView(source: source, onChanged: onReflectionChanged).id(source.id)
                    if let url = webLink(source.url) {
                        Link("Open source", destination: url)
                    }
                    NavigationLink("Your reflection") {
                        ReflectionView(day: day, prompt: "What will you remember or try after revisiting “\(source.label)”?",
                                       onChanged: onReflectionChanged)
                    }
                }
            } else {
                Text("No links saved for this day.")
            }
        }
        .navigationTitle(day)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct SourcePassageView: View {
    let canOpenSource: Bool
    let onChanged: () -> Void
    let write: @Sendable (LocalLibrary, String?, SavedPassage?) throws -> SavedPassage?
    @State private var passage: SavedPassage?
    @State private var draft = ""
    @State private var editing = false
    @State private var saving = false
    @State private var confirmRemoval = false
    @State private var status = ""

    init(source: SavedLink, onChanged: @escaping () -> Void) {
        self.init(passage: source.passage, canOpenSource: webLink(source.url) != nil, onChanged: onChanged) { library, text, expected in
            try library.writePassage(for: source, text: text, replacing: expected)
        }
    }

    init(passage: SavedPassage?, canOpenSource: Bool = true, onChanged: @escaping () -> Void,
         write: @escaping @Sendable (LocalLibrary, String?, SavedPassage?) throws -> SavedPassage?) {
        self.canOpenSource = canOpenSource
        self.onChanged = onChanged
        self.write = write
        _passage = State(initialValue: passage)
    }

    var body: some View {
        if passage != nil {
            Text("Reveal your saved passage and find one detail that supports or changes what you remembered. Where could you use it this week?")
        } else if canOpenSource {
            Text("Open the source and find one detail that supports or changes what you remembered. Where could you use it this week?")
        } else {
            Text("Recall one detail you want to remember. Where could you use it this week?")
        }
        if editing {
            TextEditor(text: $draft)
                .frame(minHeight: 120)
                .accessibilityLabel("Saved passage")
                .disabled(saving)
            Button("Save passage") { Task { await persist(draft) } }
                .disabled(saving || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                          || draft.utf16.count > SavedPassage.characterLimit)
            Button("Cancel", role: .cancel) {
                editing = false
                status = ""
            }
            .disabled(saving)
            if passage != nil {
                Button("Remove passage", role: .destructive) { confirmRemoval = true }
                    .disabled(saving)
                    .confirmationDialog("Remove this passage?", isPresented: $confirmRemoval) {
                        Button("Remove passage", role: .destructive) { Task { await persist(nil) } }
                    }
            }
        } else {
            if let passage {
                DisclosureGroup("Saved passage") {
                    Text(verbatim: passage.text).textSelection(.enabled)
                }
            }
            Button(passage == nil ? "Add saved passage" : "Edit saved passage") {
                draft = passage?.text ?? ""
                status = ""
                editing = true
            }
        }
        if !status.isEmpty { Text(verbatim: status) }
        if editing { Text("Paste up to 1,500 characters from this source.").font(.footnote) }
    }

    @MainActor private func persist(_ text: String?) async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        let write = write
        let expected = passage
        do {
            passage = try await Task.detached(priority: .userInitiated) {
                try write(appLibrary(), text, expected)
            }.value
            editing = false
            status = passage == nil ? "Passage removed." : "Passage saved."
            onChanged()
        } catch {
            status = error.localizedDescription
        }
    }
}

private struct ReflectionView: View {
    let day: String
    let prompt: String
    let onChanged: () -> Void
    @State private var reflection: SavedReflection?
    @State private var answer = ""
    @State private var loading = true
    @State private var writing = false
    @State private var confirmRemoval = false
    @State private var status = ""

    private var question: String { reflection?.prompt ?? prompt }
    private var draft: String { answer.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Form {
            Section {
                if !question.isEmpty { Text(verbatim: question) }
                if loading {
                    ProgressView("Opening reflection…")
                } else {
                    TextEditor(text: $answer)
                        .frame(minHeight: 140)
                        .accessibilityLabel("Your reflection")
                        .disabled(writing)
                }
                if !status.isEmpty { Text(verbatim: status) }
            } header: {
                Text(verbatim: day)
            } footer: {
                Text("Reflections stay on this iPhone. You can save up to 4,000 characters.")
            }
            Section {
                Button("Save reflection") { Task { await persist(removing: false) } }
                    .disabled(loading || writing || draft.isEmpty || draft == reflection?.text
                              || draft.utf16.count > SavedReflection.characterLimit)
                if let reflection {
                    ShareLink(item: "Daily Replay · \(day)\n\n" + (question.isEmpty ? "" : question + "\n\n") + reflection.text) {
                        Label("Share saved reflection", systemImage: "square.and.arrow.up")
                    }
                    Button("Remove reflection", role: .destructive) { confirmRemoval = true }
                        .disabled(writing)
                }
            }
        }
        .navigationTitle("Your reflection")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .confirmationDialog("Remove this reflection?", isPresented: $confirmRemoval, titleVisibility: .visible) {
            Button("Remove reflection", role: .destructive) { Task { await persist(removing: true) } }
        }
    }

    @MainActor private func load() async {
        guard loading else { return }
        let date = day
        defer { loading = false }
        do {
            reflection = try await Task.detached(priority: .userInitiated) {
                try appLibrary().reflection(for: date)
            }.value
            answer = reflection?.text ?? ""
        } catch {
            status = error.localizedDescription
        }
    }

    @MainActor private func persist(removing: Bool) async {
        guard !writing else { return }
        let date = day
        let originalQuestion = question
        let text = removing ? nil : draft
        let revision = reflection?.revision
        writing = true
        defer { writing = false }
        do {
            reflection = try await Task.detached(priority: .userInitiated) {
                try appLibrary().writeReflection(for: date, prompt: originalQuestion,
                                                            text: text, replacing: revision)
            }.value
            answer = reflection?.text ?? ""
            status = removing ? "Reflection removed." : "Reflection saved."
            onChanged()
        } catch {
            status = error.localizedDescription
        }
    }
}

private struct ReplayView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    let replay: Replay
    let saved: SavedReplay?
    let export: (() -> Void)?
    let onReflectionChanged: () -> Void
    @State private var movie: URL?
    @State private var chooseVideo = false
    @State private var confirmRemoveVideo = false
    @State private var confirmRemoveReplay = false
    @State private var removingReplay = false
    @State private var player: AVPlayer?
    @State private var playbackBookmark: ReplayPlaybackBookmark?
    @State private var showingVideo = false
    @State private var recallAfterVideo = false
    @State private var importedTranscript: [ReplayTranscript.Section]?
    @State private var writingVideo = false
    @State private var exportingVideo = false
    @State private var offerPhoneReplay = false
    @State private var phoneReplay: LibraryDocument?
    @State private var replayError: String?
    @State private var savedPassage: SavedPassage?
    @State private var loadedSavedPassage = false
    @State private var recalling = false
    @State private var recallPassage: SavedPassage?
    @State private var recallResponse = ""
    @State private var savedRecallDraft: String?
    @State private var recallStatus = ""
    @State private var savingRecall = false

    private var recallPrompt: String {
        replay.lesson?.question ?? replay.reviewSource.map { "What did you learn from “\($0.label)”?" }
            ?? "What did you learn from the source you revisited?"
    }

    private var movieURL: URL? {
        if saved == nil {
            return Bundle.main.url(forResource: "sample_replay_video", withExtension: "mp4")
        }
        return movie
    }

    var body: some View {
        List {
            Section {
                Text(verbatim: replay.lesson?.topic ?? "Revisit one thing")
                    .font(.title)
                    .accessibilityAddTraits(.isHeader)
                if let lesson = replay.lesson { Text(verbatim: lesson.why) }
                if let source = replay.reviewSource { captureRow(source) }
            } header: {
                Text(verbatim: saved == nil ? "Sample day · Fictional activity" : replay.date)
            }
            Section("Video") {
                if let movieURL {
                    Button(saved == nil ? "Watch the five-minute sample" : "Watch replay video") {
                        do {
                            player = AVPlayer(playerItem: AVPlayerItem(asset: try LocalLibrary.offlineAsset(movieURL)))
                            playbackBookmark = saved == nil ? nil : ReplayPlaybackBookmark(movieURL)
                            showingVideo = true
                        } catch {
                            replayError = error.localizedDescription
                        }
                    }
                    .accessibilityIdentifier("watch-replay-video")
                    if let sections = saved == nil ? TranscriptView.sample : importedTranscript {
                        NavigationLink("Read the video transcript") { TranscriptView(sections: sections) }
                            .accessibilityIdentifier("video-transcript")
                    }
                    if saved != nil {
                        Button("Export lesson and video") { Task { await exportPhoneReplay() } }
                            .disabled(exportingVideo || writingVideo)
                        ShareLink(item: movieURL) { Label("Export video", systemImage: "square.and.arrow.up") }
                        Button("Remove video", role: .destructive) { confirmRemoveVideo = true }
                            .disabled(writingVideo)
                    }
                }
                if saved != nil {
                    Button(movie == nil ? "Attach replay video" : "Replace video") { chooseVideo = true }
                        .disabled(writingVideo)
                    if writingVideo { ProgressView("Copying video to this iPhone…") }
                } else if movieURL == nil {
                    Text("The sample video is unavailable.")
                }
            }
            .disabled(removingReplay)
            Section { capturedItemsLink }
                .disabled(removingReplay)
            if let lesson = replay.lesson {
                Section("Understand it") { Text(verbatim: lesson.idea) }
                if let example = lesson.example { Section("Worked example") { Text(verbatim: example) } }
                Section("Try it") {
                    Text(verbatim: lesson.exercise)
                    Button("Start recall", action: beginRecall)
                }
            } else {
                Section("Recall") {
                    Text("In one sentence, say what you wanted to learn from this source.")
                    Button("Start recall", action: beginRecall)
                }
                Section("Check and apply") {
                    if let source = replay.reviewSource, saved != nil, loadedSavedPassage {
                        let day = replay.date
                        SourcePassageView(passage: savedPassage, onChanged: onReflectionChanged) { library, text, expected in
                            try library.writeReplayPassage(for: source, day: day, text: text, replacing: expected)
                        }
                    }
                    Text("Write the main idea in one sentence, then give an example from your day.")
                }
            }
            if saved != nil {
                NavigationLink("Your reflection") {
                    ReflectionView(day: replay.date, prompt: recallPrompt, onChanged: onReflectionChanged)
                }
            }
            if let saved {
                Section {
                    Button("Remove replay", role: .destructive) { confirmRemoveReplay = true }
                        .disabled(writingVideo || exportingVideo || removingReplay)
                        .confirmationDialog("Remove this replay from this iPhone?", isPresented: $confirmRemoveReplay,
                                            titleVisibility: .visible) {
                            Button("Remove replay", role: .destructive) { Task { await removeReplay(saved) } }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text("This removes the saved lesson and any video attached to it from this iPhone.")
                        }
                }
            }
        }
        .accessibilityHidden(recalling)
        .navigationTitle("Daily Replay")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let export {
                Button(action: export) {
                    Label("Export replay", systemImage: "square.and.arrow.up")
                }
                .disabled(removingReplay)
            }
        }
        .task {
            if let saved, let file = try? appLibrary().videoURL(for: saved) {
                movie = file
                importedTranscript = try? ReplayTranscript.read(from: file)
            }
            if let source = replay.reviewSource, saved != nil, replay.lesson == nil, webLink(source.url) != nil {
                let day = replay.date
                do {
                    savedPassage = try await Task.detached(priority: .userInitiated) {
                        try appLibrary().replayPassage(for: source, day: day)
                    }.value
                    loadedSavedPassage = true
                } catch { replayError = error.localizedDescription }
            }
        }
        .fileImporter(isPresented: $chooseVideo, allowedContentTypes: [.mpeg4Movie]) { result in
            Task { await importVideo(result) }
        }
        .fileExporter(isPresented: $offerPhoneReplay, document: phoneReplay, contentType: .mpeg4Movie,
                      defaultFilename: phoneReplay?.name) { result in
            phoneReplay = nil
            if case .failure(let error) = result { replayError = error.localizedDescription }
        }
        .confirmationDialog("Remove this video?", isPresented: $confirmRemoveVideo, titleVisibility: .visible) {
            Button("Remove video", role: .destructive) {
                guard let saved else { return }
                do {
                    try appLibrary().removeVideo(for: saved)
                    movie = nil
                    importedTranscript = nil
                } catch { replayError = error.localizedDescription }
            }
        }
        .alert("Daily Replay", isPresented: Binding(
            get: { replayError != nil },
            set: { if !$0 { replayError = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(verbatim: replayError ?? "")
        }
        .fullScreenCover(isPresented: $recalling, onDismiss: rememberRecallDraft) {
            NavigationStack {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text("Check your understanding")
                            .font(.headline)
                            .accessibilityAddTraits(.isHeader)
                        Text(verbatim: recallPrompt)
                        RecallAnswerEditor(text: $recallResponse, prompt: recallPrompt, saving: savingRecall)
                            .onChange(of: recallResponse) { value in
                                if value.utf16.count > SavedReflection.characterLimit {
                                    var length = 0
                                    recallResponse = String(value.prefix { character in
                                        length += String(character).utf16.count
                                        return length <= SavedReflection.characterLimit
                                    })
                                }
                            }
                        if let lesson = replay.lesson {
                            DisclosureGroup("Reveal the answer") {
                                Text(verbatim: lesson.answer)
                                    .accessibilityIdentifier("replay-answer")
                            }
                        } else if let recallPassage {
                            DisclosureGroup("Show saved passage") {
                                Text(verbatim: recallPassage.text)
                                    .accessibilityIdentifier("recall-saved-passage")
                            }
                        }
                        if saved != nil {
                            Text("Your draft stays on this phone.").foregroundStyle(.secondary)
                            Button("Save answer to reflection") {
                                Task { await saveRecallResponse(prompt: recallPrompt) }
                            }
                            .buttonStyle(.borderedProminent)
                            .disabled(savingRecall || recallResponse.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            if !recallStatus.isEmpty { Text(verbatim: recallStatus) }
                            NavigationLink("Your reflection") {
                                ReflectionView(day: replay.date, prompt: recallPrompt, onChanged: onReflectionChanged)
                            }
                            .accessibilityIdentifier("recall-reflection")
                            .disabled(savingRecall)
                        }
                        if saved == nil && !recallStatus.isEmpty { Text(verbatim: recallStatus) }
                    }
                    .padding()
                    .frame(maxWidth: 650, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .accessibilityIdentifier("replay-recall-scroll")
                .scrollDismissesKeyboard(.interactively)
                .navigationTitle("Recall")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(replay.lesson == nil ? "Back to replay" : "Back to lesson") { recalling = false }
                            .disabled(savingRecall)
                    }
                }
            }
            .task {
                guard saved != nil, replay.lesson == nil, let source = replay.reviewSource,
                      webLink(source.url) != nil else { return }
                let day = replay.date
                do {
                    let passage = try await Task.detached(priority: .userInitiated) {
                        try appLibrary().replayPassage(for: source, day: day)
                    }.value
                    if !Task.isCancelled { recallPassage = passage }
                } catch {
                    if !Task.isCancelled && recallStatus.isEmpty { recallStatus = "Could not open the saved passage." }
                }
            }
        }
        .sheet(isPresented: $showingVideo, onDismiss: {
            player?.pause()
            player = nil
            playbackBookmark = nil
            if recallAfterVideo {
                recallAfterVideo = false
                beginRecall()
            }
        }) {
            if let player, let item = player.currentItem {
                ReplayVideoSheet(player: player, item: item, bookmark: playbackBookmark,
                                 onRecall: { recallAfterVideo = true })
            }
        }
        .onChange(of: scenePhase) { phase in
            if phase != .active { rememberRecallDraft() }
        }
    }

    private var capturedItemsLink: some View {
        NavigationLink {
            ReplayCapturedItemsView(replay: replay, isSample: saved == nil, onReflectionChanged: onReflectionChanged)
        } label: {
            Text(replay.captures.count == 1 ? "Browse 1 captured item" : "Browse \(replay.captures.count) captured items")
        }
        .accessibilityIdentifier("browse-replay-captures")
    }

    private func beginRecall() {
        recallStatus = ""
        recallPassage = nil
        if let saved, savedRecallDraft == nil, recallResponse.isEmpty {
            do {
                let draft = try appLibrary().recallDraft(for: saved)
                recallResponse = draft
                savedRecallDraft = draft
            } catch {
                recallStatus = "Could not open the recall draft."
            }
        }
        recalling = true
    }

    private func rememberRecallDraft() {
        guard let saved, recallResponse != (savedRecallDraft ?? "") else { return }
        do {
            try appLibrary().writeRecallDraft(recallResponse, for: saved)
            savedRecallDraft = recallResponse
        } catch {
            replayError = "Could not save the recall draft."
        }
    }

    @MainActor private func saveRecallResponse(prompt: String) async {
        let response = recallResponse.trimmingCharacters(in: .whitespacesAndNewlines)
        guard saved != nil, !savingRecall, !response.isEmpty else { return }
        let date = replay.date
        savingRecall = true
        defer { savingRecall = false }
        do {
            recallStatus = try await Task.detached(priority: .userInitiated) {
                try appendReflectionAnswer(day: date, prompt: prompt, response: response)
            }.value
            onReflectionChanged()
        } catch {
            recallStatus = error.localizedDescription
        }
    }

    @MainActor private func removeReplay(_ saved: SavedReplay) async {
        guard !removingReplay else { return }
        removingReplay = true
        defer { removingReplay = false }
        do {
            try await Task.detached(priority: .userInitiated) {
                try appLibrary().remove(saved)
            }.value
            dismiss()
            onReflectionChanged()
        } catch { replayError = error.localizedDescription }
    }

    @MainActor private func exportPhoneReplay() async {
        guard let saved, !exportingVideo else { return }
        exportingVideo = true
        defer { exportingVideo = false }
        do {
            let data = try await Task.detached(priority: .userInitiated) {
                try appLibrary().exportPhoneReplay(saved)
            }.value
            phoneReplay = LibraryDocument(name: "\(replay.date).second-brain", data: data)
            offerPhoneReplay = true
        } catch { replayError = error.localizedDescription }
    }

    @MainActor private func importVideo(_ result: Result<URL, Error>) async {
        guard let saved else { return }
        do {
            let source = try result.get()
            writingVideo = true
            defer { writingVideo = false }
            let target = saved
            let result = try await Task.detached(priority: .userInitiated) {
                let library = try appLibrary()
                try await library.attachVideo(source, to: target)
                let movie = library.videoURL(for: target)
                let transcript = movie.flatMap { try? ReplayTranscript.read(from: $0) }
                return (movie, transcript)
            }.value
            (movie, importedTranscript) = result
        } catch { replayError = error.localizedDescription }
    }

    @ViewBuilder private func captureRow(_ capture: ReplayCapture) -> some View {
        if let url = webLink(capture.url) {
            Link(destination: url) { Text(verbatim: capture.label) }
        } else {
            Text(verbatim: capture.label)
        }
    }
}

private func appendReflectionAnswer(day: String, prompt: String, response: String) throws -> String {
    let library = try appLibrary()
    let previous = try library.reflection(for: day)
    let addition = prompt + "\n\n" + response
    if let previous, (previous.prompt == prompt && previous.text == response)
        || ("\n\n" + previous.text + "\n\n").contains("\n\n" + addition + "\n\n") {
        return "This answer is already in your reflection."
    }
    let combined = previous.map { $0.text + "\n\n" + addition } ?? response
    guard combined.utf16.count <= SavedReflection.characterLimit else {
        return "Shorten your answer or reflection to keep both within 4,000 characters."
    }
    try library.writeReflection(for: day, prompt: prompt, text: combined, replacing: previous?.revision)
    return "Answer saved to your reflection."
}

// Focus lives in this view because state owned by the presenting screen does not reliably update a full-screen cover.
private struct RecallAnswerEditor: View {
    @Binding var text: String
    let prompt: String
    let saving: Bool
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Your answer (optional)")
                    .accessibilityHidden(true)
                Spacer()
                if focused {
                    Button("Done editing") { focused = false }
                }
            }
            TextEditor(text: $text)
                .frame(height: 140)
                .padding(4)
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.4)))
                .accessibilityLabel(Text("Your answer (optional). \(prompt)"))
                .accessibilityIdentifier("recall-response")
                .focused($focused)
                .disabled(saving)
        }
        .onChange(of: saving) { value in
            if value { focused = false }
        }
    }
}

private struct ReplayCapturedItemsView: View {
    @Environment(\.dismiss) private var dismiss
    let replay: Replay
    let isSample: Bool
    let onReflectionChanged: () -> Void
    @State private var search = ""

    var body: some View {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = replay.captures.indices.filter { index in
            let capture = replay.captures[index]
            return query.isEmpty || capture.label.localizedStandardContains(query)
                || capture.domain.localizedStandardContains(query)
        }
        List {
            Button("Back to replay") { dismiss() }
                .accessibilityIdentifier("back-from-captures")
            if matches.isEmpty { Text("No matching captures.") }
            ForEach(matches, id: \.self) { index in
                let capture = replay.captures[index]
                NavigationLink {
                    ReplayVisitReview(source: capture, day: replay.date, isSample: isSample,
                                      onReflectionChanged: onReflectionChanged)
                } label: {
                    VStack(alignment: .leading) {
                        Text(verbatim: capture.label)
                        if !capture.domain.isEmpty && capture.domain != capture.label {
                            Text(verbatim: capture.domain)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle(isSample ? "Example visits" : "Captured items")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search titles and sites")
    }
}

private struct ReplayVisitReview: View {
    let source: ReplayCapture
    let day: String
    let isSample: Bool
    let onReflectionChanged: () -> Void
    @State private var passage: SavedPassage?
    @State private var loadedPassage = false
    @State private var passageError: String?
    @State private var takeaway = ""
    @FocusState private var takeawayEditorFocused: Bool
    @State private var savingTakeaway = false
    @State private var takeawayStatus = ""

    var body: some View {
        List {
            Section {
                Text(verbatim: source.label).font(.title).accessibilityAddTraits(.isHeader)
            } header: {
                Text(verbatim: isSample ? "Sample day · Fictional activity" : day)
            }
            Section("Recall") {
                Text("In one sentence, say what you wanted to learn from this source.")
                if !isSample {
                    TextEditor(text: $takeaway)
                        .frame(minHeight: 88)
                        .accessibilityLabel("Your takeaway")
                        .focused($takeawayEditorFocused)
                        .disabled(savingTakeaway)
                    Button("Save takeaway to reflection") {
                        takeawayEditorFocused = false
                        Task { await saveTakeaway() }
                    }
                        .disabled(savingTakeaway || takeaway.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                  || takeaway.utf16.count > SavedReflection.characterLimit)
                    if !takeawayStatus.isEmpty { Text(verbatim: takeawayStatus) }
                }
            }
            Section("Check and apply") {
                if let url = webLink(source.url) {
                    Link("Open source", destination: url)
                    if loadedPassage {
                        SourcePassageView(passage: passage, onChanged: onReflectionChanged) { [source, day] library, text, expected in
                            try library.writeReplayPassage(for: source, day: day, text: text, replacing: expected)
                        }
                    }
                    if let passageError { Text(verbatim: passageError) }
                }
                Text("Write the main idea in one sentence, then give an example from your day.")
            }
        }
        .navigationTitle("Source review")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard !isSample, webLink(source.url) != nil else { return }
            do {
                passage = try await Task.detached(priority: .userInitiated) { [source, day] in
                    try appLibrary().replayPassage(for: source, day: day)
                }.value
                loadedPassage = true
            } catch { passageError = error.localizedDescription }
        }
    }

    @MainActor private func saveTakeaway() async {
        let answer = takeaway.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !isSample, !savingTakeaway, !answer.isEmpty else { return }
        let date = day
        let prompt = "What did you learn from “\(source.label)”?"
        savingTakeaway = true
        defer { savingTakeaway = false }
        do {
            takeawayStatus = try await Task.detached(priority: .userInitiated) {
                try appendReflectionAnswer(day: date, prompt: prompt, response: answer)
            }.value
            onReflectionChanged()
        } catch { takeawayStatus = error.localizedDescription }
    }
}

private struct TranscriptView: View {
    let sections: [ReplayTranscript.Section]

    private struct Storyboard: Decodable {
        let scenes: [ReplayTranscript.Section]
    }

    static let sample: [ReplayTranscript.Section]? = {
        guard let resource = Bundle.main.url(forResource: "sample-storyboard", withExtension: "json"),
              let data = try? Data(contentsOf: resource) else { return nil }
        return try? JSONDecoder().decode(Storyboard.self, from: data).scenes
    }()

    var body: some View {
        List {
            ForEach(sections.indices, id: \.self) { index in
                let scene = sections[index]
                Section {
                    ForEach(scene.speech.indices, id: \.self) { paragraph in
                        Text(verbatim: scene.speech[paragraph]).textSelection(.enabled)
                    }
                } header: {
                    Text(verbatim: scene.title).accessibilityAddTraits(.isHeader)
                }
            }
        }
        .navigationTitle("Video transcript")
    }
}

private struct ReplayVideoSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    let player: AVPlayer
    let item: AVPlayerItem
    let bookmark: ReplayPlaybackBookmark?
    let onRecall: () -> Void
    @State private var chapters: [ReplayVideoChapter] = []
    @State private var itemStatus: AVPlayerItem.Status = .unknown
    @State private var playback: AVPlayer.TimeControlStatus = .paused
    @State private var readyToRemember = false
    @State private var startedPlayback = false
    @State private var showingChapters = false
    @State private var resumeAfterChapters = false
    @State private var chapterSeek = ReplayChapterSeek()

    private var playbackDescription: String {
        if itemStatus == .failed { return "Video unavailable" }
        if itemStatus == .unknown || playback == .waitingToPlayAtSpecifiedRate { return "Opening video" }
        return playback == .playing ? "Playing" : "Paused"
    }

    var body: some View {
        NavigationStack {
            VideoPlayer(player: player)
                .overlay {
                    if itemStatus == .failed {
                        Text("Could not play this video.")
                            .padding()
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                    } else if itemStatus == .unknown || playback == .waitingToPlayAtSpecifiedRate {
                        ProgressView("Opening video…")
                            .padding()
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                            .allowsHitTesting(false)
                    }
                }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        Text("Daily Replay video")
                            .accessibilityAddTraits(.isHeader)
                            .accessibilityIdentifier("replay-video-status")
                            .accessibilityValue(Text(playbackDescription))
                    }
                    ToolbarItem(placement: .cancellationAction) {
                        if chapters.count > 1 {
                            Button("Chapters") {
                                resumeAfterChapters = player.timeControlStatus != .paused
                                player.pause()
                                showingChapters = true
                            }
                            .disabled(itemStatus != .readyToPlay)
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                    ToolbarItem(placement: .bottomBar) {
                        Button("Start recall") {
                            onRecall()
                            dismiss()
                        }
                        .accessibilityIdentifier("recall-from-video")
                    }
                }
        }
        .sheet(isPresented: $showingChapters, onDismiss: resumeAfterChapterPicker) {
            NavigationStack {
                List(chapters, id: \.start) { chapter in
                    Button {
                        let seek = chapterSeek.begin(at: chapter.start)
                        Task { @MainActor in
                            _ = await player.seek(to: CMTime(seconds: seek.seconds, preferredTimescale: 1000),
                                                  toleranceBefore: .zero, toleranceAfter: .zero)
                            chapterSeek.finish(seek)
                        }
                        showingChapters = false
                    } label: {
                        Text(verbatim: chapter.title)
                    }
                }
                .navigationTitle("Chapters")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { showingChapters = false }
                    }
                }
            }
        }
        .onReceive(item.publisher(for: \.status).receive(on: RunLoop.main)) { itemStatus = $0 }
        .onReceive(player.publisher(for: \.timeControlStatus).receive(on: RunLoop.main)) { playback = $0 }
        .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime, object: item)) { _ in
            bookmark?.remember(seconds: 0, duration: item.duration.seconds)
        }
        .task {
            if let position = bookmark?.position,
               let duration = try? await item.asset.load(.duration), duration.seconds.isFinite, duration.seconds - position >= 5 {
                _ = await player.seek(to: CMTime(seconds: position, preferredTimescale: 1000),
                                      toleranceBefore: .zero, toleranceAfter: .zero)
            }
            guard !Task.isCancelled else { return }
            readyToRemember = true
            startPlaybackWhenActive()
            let markers = (try? await LocalLibrary.videoChapters(in: item.asset)) ?? []
            if let duration = try? await item.asset.load(.duration), duration.seconds.isFinite {
                chapters = markers.filter { $0.start < duration.seconds }
            }
        }
        .onChange(of: scenePhase) { phase in
            if phase == .active {
                startPlaybackWhenActive()
            } else {
                resumeAfterChapters = false
                rememberPlayback()
            }
        }
        .onDisappear {
            resumeAfterChapters = false
            rememberPlayback()
            player.pause()
        }
    }

    private func resumeAfterChapterPicker() {
        let shouldResume = resumeAfterChapters
        resumeAfterChapters = false
        if shouldResume && scenePhase == .active && item.status == .readyToPlay {
            player.play()
        }
    }

    private func startPlaybackWhenActive() {
        guard scenePhase == .active, readyToRemember, !startedPlayback else { return }
        startedPlayback = true
        player.play()
    }

    private func rememberPlayback() {
        if readyToRemember {
            let position = chapterSeek.position(current: player.currentTime().seconds)
            bookmark?.remember(seconds: position, duration: item.duration.seconds)
        }
    }
}

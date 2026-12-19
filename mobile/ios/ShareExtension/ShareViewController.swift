import SecondBrainCore
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private let heading = UILabel()
    private let detail = UILabel()
    private let passageLabel = UILabel()
    private let passage = UITextView()
    private let errorMessage = UILabel()
    private let save = UIButton(type: .system)
    private let cancel = UIButton(type: .system)
    private var link: URL?
    private var pageTitle = ""
    private var replayFile: (provider: NSItemProvider, type: SharedReplayFile?)?

    override func viewDidLoad() {
        super.viewDidLoad()
        preferredContentSize = CGSize(width: 385, height: 235)
        view.backgroundColor = .systemBackground

        heading.text = "Save to Second Brain"
        heading.font = .preferredFont(forTextStyle: .headline, compatibleWith: traitCollection)
        heading.accessibilityTraits.insert(.header)
        detail.text = "Checking the shared item…"
        detail.font = .preferredFont(forTextStyle: .body, compatibleWith: traitCollection)
        detail.accessibilityIdentifier = "share-description"
        passageLabel.text = "Paste a passage (optional)"
        passageLabel.font = .preferredFont(forTextStyle: .subheadline)
        passageLabel.isAccessibilityElement = false
        passageLabel.isHidden = true
        passage.accessibilityLabel = passageLabel.text
        passage.accessibilityIdentifier = "share-passage"
        passage.font = .preferredFont(forTextStyle: .body)
        passage.adjustsFontForContentSizeCategory = true
        passage.backgroundColor = .secondarySystemBackground
        passage.layer.cornerRadius = 8
        passage.isHidden = true
        errorMessage.font = .preferredFont(forTextStyle: .footnote)
        errorMessage.isHidden = true
        for label in [heading, detail, passageLabel, errorMessage] {
            label.adjustsFontForContentSizeCategory = true
            label.numberOfLines = 0
        }

        save.configuration = .filled()
        save.setTitle("Save link", for: .normal)
        save.accessibilityIdentifier = "share-save"
        save.isEnabled = false
        save.addTarget(self, action: #selector(saveShare), for: .touchUpInside)

        cancel.setTitle("Cancel", for: .normal)
        cancel.accessibilityIdentifier = "share-cancel"
        cancel.addTarget(self, action: #selector(cancelShare), for: .touchUpInside)

        let message = UIStackView(arrangedSubviews: [heading, detail, passageLabel, passage, errorMessage])
        message.axis = .vertical
        message.spacing = 12
        message.translatesAutoresizingMaskIntoConstraints = false

        let scroll = UIScrollView()
        scroll.accessibilityIdentifier = "share-message"
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(message)
        view.addSubview(scroll)

        let actions = UIStackView(arrangedSubviews: [save, cancel])
        actions.axis = .vertical
        actions.spacing = 12
        actions.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(actions)

        let keyboardBottom = actions.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -12)
        keyboardBottom.priority = .defaultHigh
        let safeBottom = actions.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12)
        safeBottom.priority = UILayoutPriority(749)
        let passageHeight = passage.heightAnchor.constraint(equalToConstant: 96)
        passageHeight.priority = .defaultHigh
        NSLayoutConstraint.activate([
            keyboardBottom,
            safeBottom,
            passageHeight,
            scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 16),
            scroll.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: actions.topAnchor, constant: -12),
            message.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            message.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            message.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            message.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            message.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            actions.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            actions.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            actions.bottomAnchor.constraint(lessThanOrEqualTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12),
            save.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            cancel.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
        Task.detached(priority: .utility) { SharedReplayFile.discardStaleCopies() }
        Task { await readShareItems() }
    }

    private func readShareItems() async {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let attachments = items.flatMap { $0.attachments ?? [] }
        let typedReplays = attachments.compactMap { provider -> (NSItemProvider, SharedReplayFile)? in
            if provider.hasItemConformingToTypeIdentifier(UTType.json.identifier) {
                return (provider, .json)
            }
            if provider.hasItemConformingToTypeIdentifier(UTType.mpeg4Movie.identifier) {
                return (provider, .mp4)
            }
            return nil
        }
        if typedReplays.count > 1 {
            detail.text = "Share one Daily Replay file at a time."
            return
        }
        if let (provider, type) = typedReplays.first {
            showReplay(provider, type: type)
            return
        }
        for item in items {
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                if let raw = await read(provider, type: .url), let address = webLink(raw) {
                    showLink(address, title: item.attributedTitle?.string ?? "")
                    return
                }
            }
        }
        let sharedFiles = attachments.filter { $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) }
        if sharedFiles.count > 1 {
            detail.text = "Share one Daily Replay file at a time."
            return
        }
        if let provider = sharedFiles.first {
            showReplay(provider, type: nil)
            return
        }
        for item in items {
            if let text = item.attributedContentText?.string, let address = firstSharedLink(in: text) {
                showLink(address, title: item.attributedTitle?.string ?? "")
                return
            }
            for provider in item.attachments ?? [] where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                if let text = await read(provider, type: .plainText), let address = firstSharedLink(in: text) {
                    showLink(address, title: item.attributedTitle?.string ?? "")
                    return
                }
            }
        }
        detail.text = "Share a web link, a Second Brain replay JSON file, or a phone replay MP4."
    }

    private func read(_ provider: NSItemProvider, type: UTType) async -> String? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in
                if let url = item as? URL { continuation.resume(returning: url.absoluteString) }
                else { continuation.resume(returning: item as? String) }
            }
        }
    }

    func showLink(_ address: URL, title: String) {
        link = address
        pageTitle = title
        detail.lineBreakMode = .byCharWrapping
        detail.text = address.absoluteString
        passageLabel.isHidden = false
        passage.isHidden = false
        preferredContentSize.height = 420
        save.isEnabled = true
    }

    private func showReplay(_ provider: NSItemProvider, type: SharedReplayFile?) {
        replayFile = (provider, type)
        let name = provider.suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        detail.text = name.isEmpty ? "Import this Daily Replay to your local library?" : "Import \(name) to your local library?"
        save.setTitle("Import replay", for: .normal)
        save.isEnabled = true
    }

    private func copyReplay(_ provider: NSItemProvider, type: SharedReplayFile?) async throws -> (URL, SharedReplayFile) {
        if let type {
            let identifier = type == .json ? UTType.json.identifier : UTType.mpeg4Movie.identifier
            return try await withCheckedThrowingContinuation { continuation in
                provider.loadFileRepresentation(forTypeIdentifier: identifier) { file, error in
                    continuation.resume(with: Result {
                        guard let file else { throw error ?? LibraryError.invalidReplay }
                        return (try type.takeCopy(of: file), type)
                    })
                }
            }
        }
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, error in
                continuation.resume(with: Result {
                    let file = (item as? URL) ?? (item as? String).flatMap { URL(string: $0) }
                    guard let file, file.isFileURL, let type = SharedReplayFile(rawValue: file.pathExtension.lowercased()) else {
                        throw error ?? LibraryError.invalidReplay
                    }
                    let secured = file.startAccessingSecurityScopedResource()
                    defer { if secured { file.stopAccessingSecurityScopedResource() } }
                    return (try type.takeCopy(of: file), type)
                })
            }
        }
    }

    @objc private func saveShare() {
        let title = pageTitle
        let draft = passage.text ?? ""
        errorMessage.isHidden = true
        passage.resignFirstResponder()
        passage.isEditable = false
        save.isEnabled = false
        cancel.isEnabled = false
        Task {
            do {
                if let replayFile {
                    detail.text = "Importing replay…"
                    let (copy, format) = try await copyReplay(replayFile.provider, type: replayFile.type)
                    defer { try? FileManager.default.removeItem(at: copy) }
                    try await Task.detached(priority: .userInitiated) {
                        let library = try LocalLibrary.onDevice()
                        if format == .mp4 {
                            try await library.importReplayVideo(copy, stagingDirectory: FileManager.default.temporaryDirectory)
                        } else {
                            try library.importReplay(copy)
                        }
                    }.value
                } else if let link {
                    try await Task.detached(priority: .userInitiated) {
                        try LocalLibrary.onDevice().saveLink(link.absoluteString, title: title, passage: draft)
                    }.value
                } else {
                    throw LibraryError.invalidReplay
                }
                extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch {
                errorMessage.text = error.localizedDescription
                errorMessage.isHidden = false
                UIAccessibility.post(notification: .announcement, argument: error.localizedDescription)
                passage.isEditable = true
                save.isEnabled = true
                cancel.isEnabled = true
            }
        }
    }

    @objc private func cancelShare() {
        extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }
}

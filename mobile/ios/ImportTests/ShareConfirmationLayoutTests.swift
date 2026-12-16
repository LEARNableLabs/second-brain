import UIKit
import XCTest

final class ShareConfirmationLayoutTests: XCTestCase {
    @MainActor func testLongAddressScrollsWhileShareActionsStayVisibleAtAccessibilityTextSize() throws {
        let container = UIViewController()
        let share = ShareViewController()
        container.view.frame = CGRect(x: 0, y: 0, width: 320, height: 235)
        container.addChild(share)
        let largeText = UITraitCollection(preferredContentSizeCategory: .accessibilityExtraExtraExtraLarge)
        container.setOverrideTraitCollection(largeText, forChild: share)
        share.view.frame = container.view.bounds
        container.view.addSubview(share.view)
        share.didMove(toParent: container)

        let scroll = try XCTUnwrap(findView("share-message", in: share.view) as? UIScrollView)
        let detail = try XCTUnwrap(findView("share-description", in: scroll) as? UILabel)
        let save = try XCTUnwrap(findView("share-save", in: share.view) as? UIButton)
        let cancel = try XCTUnwrap(findView("share-cancel", in: share.view) as? UIButton)
        detail.text = "https://example.org/" + String(repeating: "capture-title/", count: 45)
        detail.lineBreakMode = .byCharWrapping
        container.view.layoutIfNeeded()

        XCTAssertEqual(share.traitCollection.preferredContentSizeCategory, .accessibilityExtraExtraExtraLarge)
        XCTAssertGreaterThan(scroll.bounds.height, 0)
        XCTAssertGreaterThan(scroll.contentSize.height, scroll.bounds.height)
        XCTAssertEqual(detail.numberOfLines, 0)
        let saveFrame = share.view.convert(save.bounds, from: save)
        let cancelFrame = share.view.convert(cancel.bounds, from: cancel)
        XCTAssertTrue(share.view.bounds.contains(saveFrame))
        XCTAssertTrue(share.view.bounds.contains(cancelFrame))
        XCTAssertGreaterThanOrEqual(saveFrame.height, 44)
        XCTAssertGreaterThanOrEqual(cancelFrame.height, 44)
        XCTAssertLessThanOrEqual(share.view.convert(scroll.bounds, from: scroll).maxY, saveFrame.minY)
        XCTAssertLessThanOrEqual(saveFrame.maxY, cancelFrame.minY)
    }

    @MainActor func testLinkShareOffersAnEmptyPassageFieldWithoutPushingSaveOutsideTheSheet() throws {
        let share = ShareViewController()
        share.loadViewIfNeeded()
        share.view.frame = CGRect(x: 0, y: 0, width: 320, height: 420)
        let longLink = try XCTUnwrap(URL(string: "https://example.org/" + String(repeating: "field-notes/", count: 45)))
        share.showLink(longLink, title: "Field notes")
        share.view.layoutIfNeeded()

        let scroll = try XCTUnwrap(findView("share-message", in: share.view) as? UIScrollView)
        let passage = try XCTUnwrap(findView("share-passage", in: scroll) as? UITextView)
        let save = try XCTUnwrap(findView("share-save", in: share.view) as? UIButton)
        XCTAssertFalse(passage.isHidden)
        XCTAssertTrue(passage.text.isEmpty)
        XCTAssertTrue(passage.isEditable)
        XCTAssertTrue(save.isEnabled)
        XCTAssertTrue(share.view.bounds.contains(share.view.convert(save.bounds, from: save)))
        XCTAssertLessThanOrEqual(scroll.convert(passage.bounds, from: passage).maxY, scroll.contentSize.height)
    }

    @MainActor private func findView(_ identifier: String, in root: UIView) -> UIView? {
        if root.accessibilityIdentifier == identifier { return root }
        for child in root.subviews {
            if let match = findView(identifier, in: child) { return match }
        }
        return nil
    }
}

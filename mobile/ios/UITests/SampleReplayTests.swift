import XCTest
import UIKit

final class SampleReplayTests: XCTestCase {
    @MainActor func testBundledPrivacyPolicyOpensFromTheLibrary() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()

        let unavailable = app.alerts.containing(.staticText, identifier: "The app’s local library is unavailable.").firstMatch
        if unavailable.waitForExistence(timeout: 3) {
            unavailable.buttons["OK"].tap()
        }

        let menu = app.buttons["Library actions"]
        XCTAssertTrue(menu.waitForExistence(timeout: 10))
        menu.tap()
        app.buttons["Privacy policy"].tap()
        let policy = app.navigationBars["Privacy policy"]
        XCTAssertTrue(policy.waitForExistence(timeout: 5))
        XCTAssertTrue(app.webViews.firstMatch.staticTexts["Second Brain Privacy Policy"].waitForExistence(timeout: 10))
        policy.buttons["Done"].tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
    }

    @MainActor func testBundledSamplePlaysAndRevealsTheAnswer() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launch()

        // The bundled sample is available even when a simulator has no provisioned App Group.
        let unavailable = app.alerts.containing(.staticText, identifier: "The app’s local library is unavailable.").firstMatch
        if unavailable.waitForExistence(timeout: 3) {
            unavailable.buttons["OK"].tap()
        }

        let sample = app.descendants(matching: .any)["sample-replay"].firstMatch
        XCTAssertTrue(sample.waitForExistence(timeout: 10))
        sample.tap()
        XCTAssertTrue(app.staticTexts["What a heat map can’t tell you"].waitForExistence(timeout: 10))
        attachListingScreenshot("01-daily-replay")

        let transcript = app.descendants(matching: .any)["video-transcript"].firstMatch
        scrollTo(transcript, in: app)
        transcript.tap()
        XCTAssertTrue(app.navigationBars["Video transcript"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(
            format: "label BEGINSWITH %@", "Today's browsing went")).firstMatch.waitForExistence(timeout: 5))
        app.navigationBars["Video transcript"].buttons.element(boundBy: 0).tap()

        app.buttons["watch-replay-video"].tap()
        let status = app.descendants(matching: .any)["replay-video-status"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 10))
        let playing = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Playing"), object: status)
        wait(for: [playing], timeout: 20)
        let chapters = app.buttons["Chapters"]
        XCTAssertTrue(chapters.waitForExistence(timeout: 10))
        chapters.tap()
        let chapterPicker = app.navigationBars["Chapters"]
        XCTAssertTrue(chapterPicker.waitForExistence(timeout: 5))
        chapterPicker.buttons["Cancel"].tap()
        let resumed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Playing"), object: status)
        wait(for: [resumed], timeout: 10)

        chapters.tap()
        XCTAssertTrue(chapterPicker.waitForExistence(timeout: 5))
        let recall = app.buttons["Can you explain the gap?"]
        scrollTo(recall, in: app)
        recall.tap()
        let playingAfterSeek = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Playing"), object: status)
        wait(for: [playingAfterSeek], timeout: 10)
        let recallFromVideo = app.buttons["recall-from-video"]
        XCTAssertTrue(recallFromVideo.waitForExistence(timeout: 5))
        recallFromVideo.tap()
        let startRecall = app.buttons["Start recall"]
        XCTAssertTrue(app.navigationBars["Recall"].waitForExistence(timeout: 10))
        // The covered lesson stays in the element tree, so check that a reader cannot reach it.
        XCTAssertFalse(app.staticTexts["Understand it"].isHittable)
        XCTAssertFalse(app.staticTexts["Worked example"].isHittable)
        XCTAssertFalse(transcript.isHittable)
        let disclosure = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "Reveal the answer")).firstMatch
        let answer = app.staticTexts["replay-answer"]
        XCTAssertFalse(answer.exists)
        let response = app.textViews["recall-response"]
        scrollTo(response, in: app)
        XCTAssertTrue(response.label.contains("Can you conclude the air in the lot is 15°C warmer too?"))
        attachListingScreenshot("02-recall")
        response.tap()
        response.typeText("The map measures surfaces.")
        app.buttons["Done editing"].tap()
        scrollTo(disclosure, in: app)
        disclosure.tap()
        scrollTo(answer, in: app)
        XCTAssertTrue(answer.label.contains("The map compares surfaces"))
        scrollTo(disclosure, in: app)
        disclosure.tap()
        let hidden = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: answer)
        wait(for: [hidden], timeout: 5)
        scrollTo(response, in: app)
        XCTAssertEqual(response.value as? String, "The map measures surfaces.")
        let backToLesson = app.buttons["Back to lesson"]
        scrollTo(backToLesson, in: app)
        backToLesson.tap()
        XCTAssertTrue(app.navigationBars["Daily Replay"].waitForExistence(timeout: 5))
        XCTAssertFalse(answer.exists)
        scrollTo(startRecall, in: app)
        startRecall.tap()
        scrollTo(disclosure, in: app)
        XCTAssertFalse(answer.exists)
        XCTAssertEqual(response.value as? String, "The map measures surfaces.")
    }

    @MainActor func testGuidedReplaySavesAnAnswerToItsSourceQuestion() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["SECOND_BRAIN_UI_TEST_LIBRARY"] = UUID().uuidString
        app.launchEnvironment["SECOND_BRAIN_UI_TEST_GUIDED_REPLAY"] = "1"
        app.launch()

        let replay = app.staticTexts["Source review"]
        XCTAssertTrue(replay.waitForExistence(timeout: 10))
        replay.tap()
        let start = app.buttons["Start recall"]
        scrollTo(start, in: app)
        start.tap()
        let question = "What did you learn from “What Are Heat Islands?”?"
        let note = "Measure the air separately."
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["replay-answer"].exists)
        XCTAssertFalse(app.buttons["Reveal the answer"].exists)
        let response = app.textViews["recall-response"]
        scrollTo(response, in: app)
        XCTAssertEqual(response.label, "Your answer (optional). \(question)")
        response.tap()
        response.typeText(note)
        app.buttons["Done editing"].tap()
        let disclosure = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@", "Show saved passage")).firstMatch
        let passage = app.staticTexts["recall-saved-passage"]
        scrollTo(disclosure, in: app)
        XCTAssertFalse(passage.exists)
        disclosure.tap()
        scrollTo(passage, in: app)
        XCTAssertEqual(passage.label, "A heat island can be warmer than nearby areas.")
        XCTAssertEqual(response.value as? String, note)
        let save = app.buttons["Save answer to reflection"]
        scrollTo(save, in: app)
        save.tap()
        XCTAssertTrue(app.staticTexts["Answer saved to your reflection."].waitForExistence(timeout: 5))
        let reflection = app.descendants(matching: .any)["recall-reflection"].firstMatch
        scrollTo(reflection, in: app, towardStart: true)
        reflection.tap()
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5))
        let editor = app.textViews["Your reflection"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertEqual(editor.value as? String, note)
    }

    @MainActor func testSameTitleCopiesOpenTheirOwnRecallQuestions() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let earlier = "A satellite map shows a parking lot 15°C warmer than a nearby park. Can you conclude the air in the lot is 15°C warmer too?"
        let revised = "How would you check whether the air is warmer in the parking lot?"
        let app = XCUIApplication()
        app.launchEnvironment["SECOND_BRAIN_UI_TEST_LIBRARY"] = UUID().uuidString
        app.launchEnvironment["SECOND_BRAIN_UI_TEST_REVISED_QUESTION"] = revised
        app.launch()

        func verifyRecall(copy: Int, question: String) {
            let prefix = "Copy \(copy) of 2 · \(question.prefix(24))"
            let row = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
            scrollTo(row, in: app)
            row.tap()
            let startRecall = app.buttons["Start recall"]
            scrollTo(startRecall, in: app)
            startRecall.tap()
            XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5))
            XCTAssertFalse(app.staticTexts["replay-answer"].exists)
            let response = app.textViews["recall-response"]
            scrollTo(response, in: app)
            XCTAssertEqual(response.label, "Your answer (optional). \(question)")
        }

        verifyRecall(copy: 2, question: revised)
        let backToLesson = app.buttons["Back to lesson"]
        scrollTo(backToLesson, in: app)
        backToLesson.tap()
        let lesson = app.navigationBars["Daily Replay"]
        XCTAssertTrue(lesson.waitForExistence(timeout: 5))
        lesson.buttons.element(boundBy: 0).tap()
        verifyRecall(copy: 1, question: earlier)
    }

    @MainActor func testReopensSavedRecallAnswerFromSearchAfterRelaunch() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["SECOND_BRAIN_UI_TEST_LIBRARY"] = UUID().uuidString
        let question = "A satellite map shows a parking lot 15°C warmer than a nearby park. Can you conclude the air in the lot is 15°C warmer too?"
        let note = "I would measure the air on the terrace."

        app.launch()
        let importedLesson = app.staticTexts["What a heat map can’t tell you"]
        XCTAssertTrue(importedLesson.waitForExistence(timeout: 10))
        importedLesson.tap()
        let startRecall = app.buttons["Start recall"]
        scrollTo(startRecall, in: app)
        startRecall.tap()
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["replay-answer"].exists)
        let response = app.textViews["recall-response"]
        scrollTo(response, in: app)
        response.tap()
        response.typeText(note)
        app.buttons["Back to lesson"].tap()
        XCTAssertTrue(app.navigationBars["Daily Replay"].waitForExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(importedLesson.waitForExistence(timeout: 10))
        importedLesson.tap()
        scrollTo(startRecall, in: app)
        startRecall.tap()
        scrollTo(response, in: app)
        XCTAssertEqual(response.value as? String, note)
        XCTAssertFalse(app.staticTexts["replay-answer"].exists)
        let save = app.buttons["Save answer to reflection"]
        scrollTo(save, in: app)
        save.tap()
        let saved = app.staticTexts["Answer saved to your reflection."]
        scrollTo(saved, in: app)

        app.terminate()
        app.launch()
        let search = app.textFields["Search saved reflections"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText("TERRACE")
        let reflection = app.staticTexts[question]
        XCTAssertTrue(reflection.waitForExistence(timeout: 5))
        scrollTo(reflection, in: app)
        reflection.tap()
        XCTAssertTrue(app.navigationBars["Your reflection"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts[question].waitForExistence(timeout: 5))
        let editor = app.textViews["Your reflection"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertEqual(editor.value as? String, note)
    }

    @MainActor func testOpensAnotherVisitAndReturnsToTheImportedLesson() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["SECOND_BRAIN_UI_TEST_LIBRARY"] = UUID().uuidString
        app.launch()
        let lessonTitle = app.staticTexts["What a heat map can’t tell you"]
        XCTAssertTrue(lessonTitle.waitForExistence(timeout: 10))
        lessonTitle.tap()
        func saveTakeaway(from source: String, answer: String, searchSite: String? = nil, alreadySaved: Bool = false) {
            let browse = app.descendants(matching: .any)["browse-replay-captures"].firstMatch
            scrollTo(browse, in: app)
            browse.tap()
            let capturesNavigation = app.navigationBars["Captured items"]
            XCTAssertTrue(capturesNavigation.waitForExistence(timeout: 5))
            if let searchSite {
                let search = app.searchFields.firstMatch
                XCTAssertTrue(search.waitForExistence(timeout: 5))
                search.tap()
                search.typeText(searchSite)
            }
            let visit = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", source)).firstMatch
            scrollTo(visit, in: app)
            visit.tap()
            let visitNavigation = app.navigationBars["Source review"]
            XCTAssertTrue(visitNavigation.waitForExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts[source].exists)
            let takeaway = app.textViews["Your takeaway"]
            scrollTo(takeaway, in: app)
            takeaway.tap()
            takeaway.typeText(answer)
            let save = app.buttons["Save takeaway to reflection"]
            scrollTo(save, in: app)
            save.tap()
            let result = alreadySaved ? "This answer is already in your reflection." : "Answer saved to your reflection."
            XCTAssertTrue(app.staticTexts[result].waitForExistence(timeout: 5))
            visitNavigation.buttons.element(boundBy: 0).tap()
            XCTAssertTrue(capturesNavigation.waitForExistence(timeout: 5))
            let cancelSearch = app.buttons["Cancel"]
            if searchSite != nil && cancelSearch.isHittable { cancelSearch.tap() }
            let back = app.buttons["back-from-captures"]
            scrollTo(back, in: app, towardStart: true)
            back.tap()
            XCTAssertTrue(app.navigationBars["Daily Replay"].waitForExistence(timeout: 5))
        }

        let note = "A moon can have an ocean beneath its ice."
        let streamNote = "A stream can transform data in chunks."
        let followUp = "Check how instruments look beneath the ice."
        saveTakeaway(from: "Europa Clipper", answer: note, searchSite: "NASA.GOV")
        saveTakeaway(from: "Streams API concepts", answer: streamNote)
        app.terminate()
        app.launch()
        XCTAssertTrue(lessonTitle.waitForExistence(timeout: 10))
        lessonTitle.tap()
        saveTakeaway(from: "Europa Clipper", answer: followUp)
        saveTakeaway(from: "Streams API concepts", answer: streamNote, alreadySaved: true)
        scrollTo(app.buttons["Start recall"], in: app, towardStart: true)
        XCTAssertTrue(app.buttons["Start recall"].exists)
        let reflection = app.buttons["Your reflection"].firstMatch
        scrollTo(reflection, in: app)
        reflection.tap()
        let firstQuestion = "What did you learn from “Europa Clipper”?"
        XCTAssertTrue(app.staticTexts[firstQuestion].waitForExistence(timeout: 5))
        let editor = app.textViews["Your reflection"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertEqual(editor.value as? String, [
            note, "What did you learn from “Streams API concepts”?", streamNote, firstQuestion, followUp,
        ].joined(separator: "\n\n"))
    }

    @MainActor private func attachListingScreenshot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot().image
        let format = UIGraphicsImageRendererFormat()
        format.scale = screenshot.scale
        format.opaque = true
        format.preferredRange = .standard
        let renderer = UIGraphicsImageRenderer(size: screenshot.size, format: format)
        let png = renderer.pngData { _ in screenshot.draw(at: .zero) }
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = "second-brain-listing-" + name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    @MainActor private func scrollTo(_ element: XCUIElement, in app: XCUIApplication, towardStart: Bool = false) {
        for attempt in 0..<8 {
            if element.isHittable { return }
            let lists = app.collectionViews.allElementsBoundByIndex + app.tables.allElementsBoundByIndex
                + app.scrollViews.allElementsBoundByIndex
            let recall = app.descendants(matching: .any)["replay-recall-scroll"].firstMatch
            let list = recall.exists && recall.frame.height > 150 ? recall
                : lists.first { $0.isHittable && $0.frame.height > 150 } ?? app
            // Swipe inside the active list, away from text editors and the iPad keyboard.
            let lower = list.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.75))
            let upper = list.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.25))
            let goBack = element.exists && !element.frame.isEmpty
                ? element.frame.midY < list.frame.midY
                : (attempt < 4 ? towardStart : !towardStart)
            if goBack { upper.press(forDuration: 0.05, thenDragTo: lower) }
            else { lower.press(forDuration: 0.05, thenDragTo: upper) }
        }
        XCTAssertTrue(element.isHittable, "Could not reach the replay control.")
    }
}

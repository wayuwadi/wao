#if DEBUG && targetEnvironment(simulator)
import XCTest

@MainActor
final class WAOFlowTests: XCTestCase {
    private func launch(_ options: String...) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-fixture", "-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"] + options
        app.launch()
        return app
    }

    private func tap(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 8), file: file, line: line)
        element.tap()
    }

    private func snapshot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testMessageBannerOpensChat() {
        let app = launch("-newMessage")
        let banner = app.buttons["openMessageAlert"]
        XCTAssertTrue(app.buttons["room-chat"].waitForExistence(timeout: 8))
        XCTAssertFalse(banner.exists)
        tap(banner)
        XCTAssertTrue(app.staticTexts["明天见"].waitForExistence(timeout: 6))
        XCTAssertFalse(banner.exists)
    }

    func testMessageTapOnColdLaunch() {
        let app = launch("-pushTap")
        XCTAssertTrue(app.staticTexts["peerPresence"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["openMessageAlert"].exists)
    }

    func testMessageWhileEditingNotePreservesDraft() {
        let app = launch("-editingMessage")
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["newNote"])
        let body = app.textViews["noteBody"]
        tap(body)
        let text = "Draft-" + String(UUID().uuidString.prefix(6))
        body.typeText(text)
        let banner = app.buttons["openMessageAlert"]
        XCTAssertTrue(banner.waitForExistence(timeout: 16))
        banner.tap()
        XCTAssertTrue(app.staticTexts["明天见"].waitForExistence(timeout: 8))
        tap(app.navigationBars.buttons.element(boundBy: 0))
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["localDraft"].firstMatch)
        XCTAssertEqual(body.value as? String, text)
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.staticTexts["小记已保存"].waitForExistence(timeout: 6))
    }

    func testMessageSettings() {
        let app = launch()
        tap(app.buttons["account"])
        tap(app.buttons["messageSettings"])
        XCTAssertTrue(app.staticTexts["模拟器测试中"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["打开系统通知设置"].exists)
    }

    func testReadReceiptsAndPresence() {
        let app = launch("-peerReads")
        tap(app.buttons["room-chat"])
        XCTAssertTrue(app.staticTexts["peerPresence"].waitForExistence(timeout: 6))
        XCTAssertEqual(app.staticTexts["peerPresence"].label, "在线")
        XCTAssertTrue(app.staticTexts["receipt-2"].waitForExistence(timeout: 6))
        XCTAssertEqual(app.staticTexts["receipt-2"].label, "已读")
        XCTAssertFalse(app.staticTexts["receipt-3"].exists)
        let composer = app.descendants(matching: .any)["message"].firstMatch
        tap(composer)
        composer.typeText("Hello")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["receipt-4"].waitForExistence(timeout: 6))
        XCTAssertEqual(app.staticTexts["receipt-4"].label, "未读")
        snapshot("Receipts")
        let read = NSPredicate(format: "identifier == %@ AND label == %@", "receipt-4", "已读")
        XCTAssertTrue(app.staticTexts.matching(read).firstMatch.waitForExistence(timeout: 16))
    }

    func testOfflineAndLegacyPresence() {
        for (option, expected) in [("-peerOffline", "离线"), ("-legacyInbox", "状态未知")] {
            let app = launch(option)
            tap(app.buttons["room-chat"])
            XCTAssertTrue(app.staticTexts["peerPresence"].waitForExistence(timeout: 6))
            XCTAssertEqual(app.staticTexts["peerPresence"].label, expected)
            XCTAssertTrue(app.staticTexts["receipt-2"].waitForExistence(timeout: 6))
            app.terminate()
        }
    }

    func testReceivedAndSentPhotos() {
        let app = launch("-chatPhotos")
        tap(app.buttons["room-chat"])
        let incoming = app.buttons["查看 sample.png"]
        XCTAssertTrue(incoming.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["移除图片 1"].exists)
        tap(app.buttons["send"])
        XCTAssertTrue(app.buttons["查看 photo.jpg"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["照片测试"].waitForExistence(timeout: 5))
        XCTAssertEqual(incoming.value as? String ?? "", "")
        XCTAssertEqual(app.buttons["查看 photo.jpg"].value as? String ?? "", "")
        XCTAssertFalse(app.staticTexts["附件加载失败，点按重试"].exists)
        XCTAssertTrue(app.buttons["photos"].isEnabled)
        snapshot("ChatPhotos")
    }

    func testBuildNotice() {
        let app = launch("-nextBuild")
        tap(app.buttons["account"])
        tap(app.buttons["showUpdates"])
        XCTAssertTrue(app.staticTexts["可用版本"].waitForExistence(timeout: 6))
        tap(app.buttons["checkUpdate"])
        XCTAssertTrue(app.staticTexts["发现新版本"].exists)
        XCTAssertFalse(app.buttons["installUpdate"].exists)
        snapshot("Updates")
    }

    func testOnlineUpdate() {
        let app = launch("-onlineUpdate")
        tap(app.buttons["account"])
        tap(app.buttons["showUpdates"])
        XCTAssertTrue(app.buttons["installUpdate"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["优化聊天图片加载"].exists)
        XCTAssertEqual(app.descendants(matching: .any)["在线更新"].firstMatch.value as? String, "test.example")
        tap(app.buttons["checkUpdate"])
        XCTAssertTrue(app.buttons["installUpdate"].waitForExistence(timeout: 5))
        snapshot("OnlineUpdate")
    }

    func testCompactInboxAndCameraFallback() {
        let app = launch()
        let compose = app.buttons["startChat"]
        XCTAssertTrue(compose.waitForExistence(timeout: 8))
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertLessThan(search.frame.minY - compose.frame.maxY, 28)
        snapshot("CompactInbox")
        tap(app.buttons["room-chat"])
        XCTAssertTrue(app.buttons["photos"].isEnabled)
        snapshot("ChatTools")
        tap(app.buttons["camera"])
        XCTAssertTrue(app.alerts["相机不可用"].waitForExistence(timeout: 5))
        tap(app.buttons["知道了"])
        XCTAssertTrue(app.buttons["photos"].isEnabled)
    }

    func testNoteImageGallery() {
        let app = launch("-illustratedNotes")
        tap(app.tabBars.buttons["小记"])
        let first = app.buttons["noteImage-0"]
        XCTAssertTrue(first.waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'wao-image-size'")).firstMatch.exists)
        snapshot("ImageFeed")
        tap(app.buttons["noteImage-1"])
        let original = app.descendants(matching: .any)["originalImage"].firstMatch
        XCTAssertTrue(original.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["2 / 2"].exists)
        app.swipeRight()
        XCTAssertTrue(app.staticTexts["1 / 2"].waitForExistence(timeout: 5))
        XCTAssertTrue(original.waitForExistence(timeout: 5))
        snapshot("ImagePreview")
        original.doubleTap()
        tap(app.buttons["closePreview"])
        tap(app.buttons["note-illustrated"])
        XCTAssertTrue(app.buttons["editNote"].waitForExistence(timeout: 5))
        snapshot("ImageReader")
        tap(first)
        XCTAssertTrue(original.waitForExistence(timeout: 5))
        tap(app.buttons["closePreview"])
    }

    func testLoginStartChatAndSend() {
        let app = launch("-login")
        tap(app.textFields["email"])
        app.textFields["email"].typeText("test@example.com")
        tap(app.secureTextFields["password"])
        app.secureTextFields["password"].typeText("fictional")
        tap(app.buttons["login"])
        XCTAssertTrue(app.buttons["startChat"].waitForExistence(timeout: 8))
        // iOS may offer to save the fixture password after the login view closes.
        let later = app.buttons.matching(NSPredicate(format: "label IN %@", ["以后", "稍后", "Not Now"])).firstMatch
        if later.waitForExistence(timeout: 3) { later.tap() }
        snapshot("Inbox")
        tap(app.buttons["startChat"])
        tap(app.buttons["contact-peer"])
        tap(app.buttons["openChat"])
        let composer = app.descendants(matching: .any)["message"].firstMatch
        tap(composer)
        composer.typeText("See you tomorrow")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["See you tomorrow"].waitForExistence(timeout: 8))
        snapshot("Thread")
    }

    func testDraftRecoveryAndCreation() {
        let app = launch()
        tap(app.tabBars.buttons["小记"])
        XCTAssertTrue(app.buttons["note-sample"].waitForExistence(timeout: 5))
        snapshot("NoteFeed")
        tap(app.buttons["newNote"])
        let body = app.textViews["noteBody"]
        tap(body)
        let token = "Test-" + String(UUID().uuidString.prefix(6))
        body.typeText(token)
        tap(app.buttons["closeNote"])
        XCTAssertTrue(app.buttons["localDraft"].firstMatch.waitForExistence(timeout: 6))
        app.terminate()
        app.launch()
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["localDraft"].firstMatch)
        XCTAssertEqual(app.textViews["noteBody"].value as? String, token)
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.staticTexts["小记已保存"].waitForExistence(timeout: 6))
        snapshot("Notes")
    }

    func testReactionAndEmojiMessage() {
        let app = launch()
        tap(app.buttons["群聊"])
        XCTAssertFalse(app.buttons["room-chat"].exists)
        tap(app.buttons["私聊"])
        tap(app.buttons["room-chat"])
        tap(app.buttons["react-3"])
        tap(app.buttons["emoji-THUMBSUP"])
        let badge = app.buttons["reaction-3-fs|THUMBSUP|赞"]
        XCTAssertTrue(badge.waitForExistence(timeout: 6))
        tap(app.buttons["emojiPicker"])
        tap(app.buttons["emoji-OK"])
        snapshot("WAOEmoji")
        tap(app.buttons["emoji-THUMBSUP"])
        snapshot("EmojiPanel")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["[OK][赞]"].waitForExistence(timeout: 6))
        tap(badge)
        XCTAssertTrue(badge.waitForNonExistence(timeout: 6))
    }

    func testQuickNoteWithTagAndList() {
        let app = launch()
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["阅读"])
        tap(app.buttons["quickNote"])
        XCTAssertEqual(app.textFields["noteTags"].value as? String, "阅读")
        tap(app.buttons["appendTodo"])
        let body = app.textViews["noteBody"]
        XCTAssertTrue((body.value as? String)?.contains("☐") == true)
        body.typeText("Book")
        snapshot("QuickNote")
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.staticTexts["小记已保存"].waitForExistence(timeout: 6))
    }

    func testConcurrentEditSavesCopy() {
        let app = launch("-conflict")
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["note-sample"])
        tap(app.buttons["editNote"])
        let editor = app.textViews["noteBody"]
        tap(editor)
        editor.typeText(" revised")
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.buttons["saveCopy"].waitForExistence(timeout: 6))
        snapshot("Conflict")
        tap(app.buttons["saveCopy"])
        XCTAssertTrue(app.buttons["editNote"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["沿河走到老书店，顺路买一束花。"].exists)
    }

    func testEditSurvivesSaveFailure() {
        let app = launch("-failFirstSave")
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["note-t2"])
        tap(app.buttons["editNote"])
        let editor = app.textViews["noteBody"]
        tap(editor)
        editor.typeText(" added")
        let edited = editor.value as? String
        XCTAssertTrue(edited?.contains("added") == true)
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.staticTexts["操作失败"].waitForExistence(timeout: 6))
        XCTAssertEqual(editor.value as? String, edited)
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.buttons["editNote"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts[edited ?? ""].exists)
    }
}
#endif

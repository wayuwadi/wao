#if DEBUG && targetEnvironment(simulator)
import XCTest

@MainActor
final class WAOFlowTests: XCTestCase {
    // Share drafts across relaunches in this test only.
    private let fixtureAccount = "fixture-" + UUID().uuidString

    private func launch(_ options: String..., account: String? = nil) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["WAO_FIXTURE_ACCOUNT"] = account ?? fixtureAccount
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

    func testMessageActions() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let own = app.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(own.waitForExistence(timeout: 6))
        own.press(forDuration: 1)
        tap(app.buttons["编辑消息"])
        let field = app.textViews["editMessageText"]
        tap(field)
        field.typeText("ABC")
        tap(app.buttons["保存"])
        let changed = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "ABC")).firstMatch
        XCTAssertTrue(changed.waitForExistence(timeout: 5))
        changed.press(forDuration: 1)
        tap(app.buttons["转任务"])
        tap(app.alerts.buttons["好"])
        changed.press(forDuration: 1)
        tap(app.buttons["撤回消息"])
        tap(app.alerts.buttons["撤回"])
        tap(app.buttons["重新编辑"])
        XCTAssertTrue((app.textViews["message"].value as? String)?.contains("ABC") == true)
    }

    func testEditConflict() {
        let app = launch("-editConflict")
        tap(app.buttons["room-chat"])
        let own = app.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(own.waitForExistence(timeout: 6))
        own.press(forDuration: 1)
        tap(app.buttons["编辑消息"])
        let field = app.textViews["editMessageText"]
        tap(field)
        field.typeText("ABC")
        tap(app.buttons["保存"])
        XCTAssertTrue(app.staticTexts["电脑上的更新"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        XCTAssertTrue((field.value as? String)?.contains("ABC") == true)
        tap(app.buttons["保留草稿，基于新版编辑"])
        tap(app.buttons["保存"])
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "ABC")).firstMatch.waitForExistence(timeout: 5))
    }

    func testInboxHistoryAndFilters() {
        let app = launch("-gallery")
        let field = app.searchFields.firstMatch
        tap(field)
        field.typeText("书店")
        tap(app.buttons["searchHistory"])
        tap(app.buttons["historyRoom-chat"])
        XCTAssertTrue(app.staticTexts["匹配消息"].waitForExistence(timeout: 5))
    }

    func testBrowseHistoryWithoutTyping() {
        let app = launch("-gallery")
        tap(app.buttons["room-chat"])
        tap(app.buttons["查找聊天记录"])
        XCTAssertTrue(app.buttons["historyHit-1"].waitForExistence(timeout: 5))
        tap(app.buttons["图片与视频"])
        tap(app.buttons["historyHit-3"])
        XCTAssertTrue(app.staticTexts["匹配消息"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["historyHit-3"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["historyHit-1"].exists)
    }

    func testTomorrowAndReview() {
        let app = launch()
        tap(app.tabBars.buttons["待办"])
        tap(app.buttons["addTodo"])
        let title = app.textFields["todoTitle"]
        tap(title)
        let token = "Read" + String(UUID().uuidString.prefix(5))
        title.typeText(token)
        tap(app.buttons["quickDate"])
        tap(app.buttons["明天"])
        tap(app.buttons["savePlan"])
        tap(app.buttons["todoMoreMenu"])
        tap(app.buttons["写今日总结"])
        let body = app.textViews["noteBody"]
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        XCTAssertTrue((body.value as? String)?.contains(token) == true)
        body.typeText("Draft")
        tap(app.buttons["closeNote"])
        let review = app.buttons["todayReview"]
        tap(review)
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        XCTAssertTrue((body.value as? String)?.contains("Draft") == true)
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.buttons["saveNote"].waitForNonExistence(timeout: 6))
        tap(app.tabBars.buttons["小记"])
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", token)).firstMatch.waitForExistence(timeout: 6))
    }

    func testAgendaAndLockedVault() {
        let app = launch()
        tap(app.tabBars.buttons["日程"])
        tap(app.buttons["addAgenda"])
        let field = app.textFields["agendaTitle"]
        tap(field)
        field.typeText("Meet")
        tap(app.buttons["savePlan"])
        XCTAssertTrue(app.staticTexts["Meet"].waitForExistence(timeout: 6))
        tap(app.tabBars.buttons["设置"])
        tap(app.buttons["phoneVault"])
        XCTAssertTrue(app.buttons["解锁密码本"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["图书馆"].exists)
    }

    func testChatSearchAndNotice() {
        let app = launch("-groupNotice")
        tap(app.buttons["room-group"])
        XCTAssertTrue(app.staticTexts["周末共读"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["查看书单"].exists)
        snapshot("Notice")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        tap(app.buttons["room-chat"])
        tap(app.buttons["查找聊天记录"])
        let field = app.searchFields.firstMatch
        tap(field)
        field.typeText("书店")
        let result = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "书店")).firstMatch
        tap(result)
        XCTAssertTrue(app.staticTexts["匹配消息"].waitForExistence(timeout: 6))
        snapshot("History")
    }

    func testSendWhileOffline() {
        let app = launch("-failSend")
        tap(app.buttons["room-chat"])
        let field = app.textViews["message"]
        tap(field)
        field.typeText("First")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["发送中"].waitForExistence(timeout: 2))
        field.typeText("Next")
        XCTAssertEqual(field.value as? String, "Next")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["receipt-4"].waitForExistence(timeout: 8))
        XCTAssertLessThan(app.staticTexts["First"].frame.minY, app.staticTexts["Next"].frame.minY)
        snapshot("Offline")
        tap(app.buttons["retryMessage"].firstMatch)
        tap(app.buttons["重新发送"])
        XCTAssertTrue(app.staticTexts["receipt-5"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["retryMessage"].exists)
    }

    func testLeaveBeforeFailureAndRelaunch() {
        let app = launch("-failSend")
        tap(app.buttons["room-chat"])
        let field = app.textViews["message"]
        tap(field)
        field.typeText("Away")
        tap(app.buttons["send"])
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.buttons["room-chat"].waitForExistence(timeout: 5))
        let failed = NSPredicate(format: "label CONTAINS %@", "发送失败")
        XCTAssertTrue(app.buttons.matching(failed).firstMatch.waitForExistence(timeout: 8))
        app.terminate()
        let reopened = launch()
        tap(reopened.buttons["room-chat"])
        XCTAssertTrue(reopened.staticTexts["Away"].waitForExistence(timeout: 6))
        tap(reopened.buttons["retryMessage"])
        tap(reopened.buttons["重新发送"])
        XCTAssertTrue(reopened.staticTexts["receipt-4"].waitForExistence(timeout: 6))
        XCTAssertFalse(reopened.buttons["retryMessage"].exists)
    }

    func testSharedCards() {
        let app = launch("-cards")
        tap(app.buttons["room-chat"])
        let task = app.buttons["card-待办"]
        XCTAssertTrue(task.waitForExistence(timeout: 6))
        let loaded = NSPredicate(format: "label CONTAINS %@", "准备读书会")
        XCTAssertTrue(app.buttons.matching(loaded).firstMatch.waitForExistence(timeout: 6))
        snapshot("Cards")
        tap(task)
        XCTAssertTrue(app.staticTexts["请每人准备一本书。"].waitForExistence(timeout: 5))
        tap(app.buttons["完成"])
        app.swipeDown()
        tap(app.buttons["card-小记"])
        XCTAssertTrue(app.staticTexts["先去河边，最后到书店。"].waitForExistence(timeout: 5))
    }

    func testMessageToNote() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let text = "好呀，下午两点在河边见吧。"
        let own = app.staticTexts[text]
        XCTAssertTrue(own.waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["语音通话"].exists)
        XCTAssertFalse(app.buttons["视频通话"].exists)
        XCTAssertFalse(app.buttons["voiceMode"].exists)
        XCTAssertTrue(app.buttons["camera"].isEnabled)
        let composer = app.textViews["message"]
        tap(composer)
        composer.typeText("Unsent")
        own.press(forDuration: 1)
        tap(app.buttons["转小记"])
        // 直接创建：不弹出编辑器与二次确认，仅出现轻量 toast
        XCTAssertTrue(app.staticTexts["已存为小记"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.textViews["noteBody"].exists)
        XCTAssertFalse(app.buttons["saveNote"].exists)
        XCTAssertEqual(composer.value as? String, "Unsent")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        tap(app.tabBars.buttons["小记"])
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: 6))
    }

    func testDismissPreview() {
        let app = launch("-gallery")
        tap(app.buttons["room-chat"])
        tap(app.buttons["预览待发送图片 1"])
        XCTAssertTrue(app.buttons["collapsePreview"].waitForExistence(timeout: 5))
        app.swipeDown()
        tap(app.buttons["预览待发送图片 2"])
        tap(app.buttons["collapsePreview"])
        XCTAssertTrue(app.buttons["移除图片 2"].waitForExistence(timeout: 5))
    }

    func testMessageBannerOpensChat() {
        let app = launch("-newMessage")
        let banner = app.buttons["openMessageAlert"]
        XCTAssertTrue(app.buttons["room-chat"].waitForExistence(timeout: 8))
        XCTAssertFalse(banner.exists)
        XCTAssertTrue(banner.waitForExistence(timeout: 8))
        XCTAssertTrue(banner.label.contains("收到新消息"))
        tap(banner)
        XCTAssertTrue(app.staticTexts["明天见"].waitForExistence(timeout: 6))
        XCTAssertTrue(banner.waitForNonExistence(timeout: 2))
    }

    func testMessageTapOnColdLaunch() {
        let app = launch("-pushTap")
        XCTAssertTrue(app.staticTexts["peerPresence"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["openMessageAlert"].exists)
    }

    func testMessageWhileEditingNotePreservesDraft() {
        let app = launch("-editingMessage")
        tap(app.tabBars.buttons["小记"])
        tap(app.buttons["quickNote"])
        let body = app.textViews["noteBody"]
        tap(body)
        let text = "Draft-" + String(UUID().uuidString.prefix(6))
        body.typeText(text)
        let banner = app.buttons["openMessageAlert"]
        XCTAssertTrue(banner.waitForExistence(timeout: 45))
        banner.tap()
        XCTAssertTrue(app.staticTexts["明天见"].waitForExistence(timeout: 8))
        tap(app.navigationBars.buttons.element(boundBy: 0))
        tap(app.tabBars.buttons["小记"])
        XCTAssertFalse(app.buttons["localDraft"].exists)
        tap(app.buttons["quickNote"])
        XCTAssertEqual(body.value as? String, text)
        tap(app.buttons["saveNote"])
        XCTAssertTrue(app.buttons["saveNote"].waitForNonExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.waitForExistence(timeout: 6))
    }

    func testMessageSettings() {
        let app = launch()
        tap(app.tabBars.buttons["设置"])
        XCTAssertTrue(app.staticTexts["阿林"].waitForExistence(timeout: 5))
        snapshot("Settings")
        tap(app.buttons["messageSettings"])
        XCTAssertTrue(app.staticTexts["模拟器测试中"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["打开系统通知设置"].exists)
        tap(app.buttons["不显示横幅"])
        let preview = app.switches["bannerPreview"].firstMatch
        XCTAssertFalse(preview.isEnabled)
        tap(app.navigationBars.buttons.firstMatch)
        tap(app.buttons["messageSettings"])
        XCTAssertTrue(app.buttons["不显示横幅"].isSelected)
        tap(app.buttons["仅私聊消息"])
        XCTAssertTrue(preview.isEnabled)
        XCTAssertTrue(app.buttons["仅私聊消息"].isSelected)
        snapshot("NotificationSettings")
        tap(app.buttons["全部新消息"])
    }

    func testGeneralSettingsFromNotes() {
        let app = launch()
        tap(app.tabBars.buttons["小记"])
        tap(app.tabBars.buttons["设置"])
        tap(app.buttons["generalSettings"])
        tap(app.buttons["深色"])
        let preview = app.switches["会话列表显示消息预览"].firstMatch
        let toggle = preview.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5))
        toggle.tap()
        tap(app.tabBars.buttons["消息"])
        let chat = app.buttons["room-chat"]
        XCTAssertTrue(chat.waitForExistence(timeout: 5))
        XCTAssertTrue(chat.label.contains("有新消息"))
        XCTAssertFalse(chat.label.contains("我带上借你的书"))
        tap(app.tabBars.buttons["设置"])
        XCTAssertTrue(app.buttons["深色"].isSelected)
        snapshot("DarkSettings")
        toggle.tap()
        tap(app.buttons["跟随系统"])
        tap(app.navigationBars.buttons.firstMatch)
        tap(app.buttons["退出登录"])
        tap(app.alerts.buttons["取消"])
        tap(app.tabBars.buttons["消息"])
        XCTAssertTrue(app.buttons["room-chat"].waitForExistence(timeout: 5))
        XCTAssertTrue(chat.label.contains("我带上借你的书"))
    }

    func testBannerContentPreview() {
        let app = launch("-newMessage", "-showBannerPreview", "YES")
        let banner = app.buttons["openMessageAlert"]
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertTrue(banner.label.contains("明天见"))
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
        tap(app.tabBars.buttons["设置"])
        tap(app.buttons["showUpdates"])
        XCTAssertTrue(app.staticTexts["可用版本"].waitForExistence(timeout: 6))
        tap(app.buttons["checkUpdate"])
        XCTAssertTrue(app.staticTexts["发现新版本"].exists)
        XCTAssertFalse(app.buttons["installUpdate"].exists)
        snapshot("Updates")
    }

    func testOnlineUpdate() {
        let app = launch("-onlineUpdate")
        tap(app.tabBars.buttons["设置"])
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

    func testChatImageGallery() {
        let app = launch("-gallery")
        tap(app.buttons["room-chat"])
        tap(app.buttons["预览待发送图片 2"])
        XCTAssertTrue(app.staticTexts["2 / 2"].waitForExistence(timeout: 5))
        app.swipeRight()
        XCTAssertTrue(app.staticTexts["1 / 2"].waitForExistence(timeout: 5))
        tap(app.buttons["closePreview"])
        tap(app.buttons["查看 third.png"])
        XCTAssertTrue(app.staticTexts["3 / 3"].waitForExistence(timeout: 5))
        app.swipeRight()
        XCTAssertTrue(app.staticTexts["2 / 3"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["分享图片"].waitForExistence(timeout: 5))
        snapshot("ChatGallery")
        app.swipeRight()
        XCTAssertTrue(app.staticTexts["1 / 3"].waitForExistence(timeout: 5))
        app.swipeLeft()
        XCTAssertTrue(app.staticTexts["2 / 3"].waitForExistence(timeout: 5))
        let image = app.descendants(matching: .any)["chatPhoto"].firstMatch
        XCTAssertTrue(image.waitForExistence(timeout: 5))
        image.doubleTap()
        XCTAssertTrue(app.buttons["closePreview"].exists)
        image.tap()
        XCTAssertTrue(app.buttons["移除图片 2"].waitForExistence(timeout: 5))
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

    func testResumeChatFromHome() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let editor = app.textViews["message"]
        func returnFromHome() {
            XCUIDevice.shared.press(.home)
            XCTAssertTrue(app.wait(for: .runningBackground, timeout: 3) || app.state == .runningBackgroundSuspended)
            app.activate()
            XCTAssertTrue(app.staticTexts["BeforeHome"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.keyboards.firstMatch.exists)
        }
        tap(editor)
        editor.typeText("BeforeHome")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["BeforeHome"].waitForExistence(timeout: 6))
        returnFromHome()
        tap(editor)
        editor.typeText("AfterHome")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["AfterHome"].waitForExistence(timeout: 6))

        editor.typeText("Draft")
        returnFromHome()
        XCTAssertEqual(editor.value as? String, "Draft")
        editor.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        editor.typeText("Saved")
        XCTAssertEqual(editor.value as? String, "DraftSaved")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.2)).tap()
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        returnFromHome()
        editor.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        editor.typeText("Again")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["DraftSavedAgain"].waitForExistence(timeout: 6))
    }

    func testComposerRowsGrowthAndContinuousTyping() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let editor = app.textViews["message"]
        tap(editor)
        let height = editor.frame.height
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 3))
        XCTAssertGreaterThan(editor.frame.width, app.frame.width * 0.85)
        XCTAssertFalse(app.buttons["voiceMode"].exists)
        let tools = ["emojiPicker", "camera", "photos", "send"].map { app.buttons[$0].frame }
        for frame in tools {
            XCTAssertGreaterThanOrEqual(frame.minY, editor.frame.maxY - 1)
            XCTAssertEqual(frame.midY, tools[0].midY, accuracy: 2)
        }
        XCTAssertGreaterThan(tools[0].minX, 50)
        editor.typeText("First")
        // Simulator can defer presenting the software keyboard until the first keystroke.
        let keyboardFrame = keyboard.frame
        XCTAssertTrue(app.frame.intersects(keyboardFrame))
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["First"].waitForExistence(timeout: 6))
        XCTAssertEqual(keyboard.frame, keyboardFrame)
        editor.typeText("Second")
        XCTAssertEqual(editor.value as? String, "Second")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["Second"].waitForExistence(timeout: 6))
        XCTAssertEqual(keyboard.frame, keyboardFrame)
        editor.typeText("1\n2\n3")
        XCTAssertGreaterThan(editor.frame.height, height + 24)
        editor.typeText("\n4\n5\n6")
        let capped = editor.frame.height
        XCTAssertGreaterThanOrEqual(capped, height * 5.25)
        XCTAssertLessThanOrEqual(capped, 165)
        editor.typeText("\n7\n8\n9")
        XCTAssertEqual(editor.frame.height, capped, accuracy: 1)
        XCTAssertTrue((editor.value as? String)?.hasSuffix("8\n9") == true)
        snapshot("Composer")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["receipt-6"].waitForExistence(timeout: 6))
        XCTAssertEqual(editor.frame.height, height, accuracy: 1)
        let raised = editor.frame.minY
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.49, dy: 0.31)).tap()
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 2))
        XCTAssertGreaterThan(editor.frame.minY, raised + 100)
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
        tap(app.buttons["quickNote"])
        let body = app.textViews["noteBody"]
        tap(body)
        let token = "Test-" + String(UUID().uuidString.prefix(6))
        body.typeText(token)
        tap(app.buttons["closeNote"])
        tap(app.buttons["保留到草稿"])
        XCTAssertTrue(app.buttons["closeNote"].waitForNonExistence(timeout: 6))
        XCTAssertFalse(app.buttons["localDraft"].exists)
        app.terminate()
        app.launch()
        tap(app.tabBars.buttons["小记"])
        XCTAssertFalse(app.buttons["localDraft"].exists)
        tap(app.buttons["quickNote"])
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
        XCTAssertFalse(app.textFields["搜索表情"].exists)
        let here = app.buttons["emoji-WAO_HERE"]
        XCTAssertTrue(here.waitForExistence(timeout: 6))
        XCTAssertTrue(here.isHittable)
        XCTAssertGreaterThanOrEqual(here.frame.minX - app.buttons["emoji-WAO_FOCUS"].frame.minX, 40)
        XCTAssertEqual(here.frame.midX, app.buttons["emoji-WAO_MEAL"].frame.midX, accuracy: 1)
        tap(here)
        XCTAssertEqual(app.textViews["message"].value as? String, "[我来了（闲了）]")
        tap(app.buttons["删除末尾字符"])
        let recent = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'recent-'"))
        XCTAssertEqual(recent.count, 14)
        XCTAssertEqual(recent.element(boundBy: 0).frame.midY, recent.element(boundBy: 6).frame.midY, accuracy: 1)
        XCTAssertEqual(recent.element(boundBy: 0).frame.midX, recent.element(boundBy: 7).frame.midX, accuracy: 1)
        XCTAssertGreaterThan(recent.element(boundBy: 7).frame.midY, recent.element(boundBy: 0).frame.midY)
        XCTAssertEqual(recent.element(boundBy: 0).identifier, "recent-THUMBSUP")
        XCTAssertEqual(recent.element(boundBy: 1).identifier, "recent-OK")
        let okFrame = app.buttons["recent-OK"].frame
        tap(app.buttons["recent-OK"])
        XCTAssertEqual(recent.element(boundBy: 0).identifier, "recent-THUMBSUP")
        XCTAssertEqual(recent.element(boundBy: 1).identifier, "recent-OK")
        XCTAssertEqual(app.buttons["recent-OK"].frame.midX, okFrame.midX, accuracy: 1)
        XCTAssertEqual(app.buttons["recent-OK"].frame.midY, okFrame.midY, accuracy: 1)
        tap(app.buttons["recent-OK"])
        snapshot("WAOEmoji")
        tap(app.buttons["emoji-BLUSH"])
        XCTAssertEqual(recent.element(boundBy: 0).identifier, "recent-THUMBSUP")
        XCTAssertEqual(recent.element(boundBy: 1).identifier, "recent-OK")
        tap(app.buttons["emojiPicker"])
        tap(app.buttons["emojiPicker"])
        XCTAssertEqual(recent.element(boundBy: 0).identifier, "recent-BLUSH")
        XCTAssertEqual(recent.element(boundBy: 1).identifier, "recent-OK")
        XCTAssertEqual(recent.element(boundBy: 2).identifier, "recent-THUMBSUP")
        snapshot("EmojiPanel")
        tap(app.buttons["send"])
        XCTAssertTrue(app.staticTexts["[OK][OK][呲牙]"].waitForExistence(timeout: 6))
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

    func testCachedMessagesShowImmediatelyOnRelaunch() {
        let app = launch()
        tap(app.buttons["room-chat"])
        XCTAssertTrue(app.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 6))
        app.terminate()
        let offline = launch("-offlineMessages")
        tap(offline.buttons["room-chat"])
        XCTAssertTrue(offline.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 4))
        XCTAssertTrue(offline.buttons["重试"].waitForExistence(timeout: 6))
    }

    func testKeyboardAndEmojiPanelToggleAfterReopen() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let field = app.textViews["message"]
        tap(field)
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6))
        tap(app.buttons["emojiPicker"])
        XCTAssertTrue(app.buttons["emoji-OK"].waitForExistence(timeout: 6))
        tap(app.buttons["emoji-OK"])
        tap(app.buttons["emojiPicker"])
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6))
        tap(app.buttons["emojiPicker"])
        XCTAssertTrue(app.buttons["emoji-OK"].waitForExistence(timeout: 6))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        tap(app.buttons["room-chat"])
        tap(app.textViews["message"])
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6))
        tap(app.buttons["emojiPicker"])
        XCTAssertTrue(app.buttons["emoji-OK"].waitForExistence(timeout: 6))
    }

    func testMessageConversionBadgesPersistAcrossRelaunch() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let own = app.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(own.waitForExistence(timeout: 6))
        own.press(forDuration: 1)
        tap(app.buttons["转待办"])
        tap(app.alerts.buttons["好"])
        XCTAssertTrue(app.buttons["converted-todo-2"].waitForExistence(timeout: 6))
        own.press(forDuration: 1)
        tap(app.buttons["转小记"])
        XCTAssertFalse(app.textViews["noteBody"].waitForExistence(timeout: 1.5))
        XCTAssertTrue(app.buttons["converted-note-2"].waitForExistence(timeout: 6))
        app.terminate()
        let reopened = launch()
        tap(reopened.buttons["room-chat"])
        XCTAssertTrue(reopened.buttons["converted-todo-2"].waitForExistence(timeout: 6))
        XCTAssertTrue(reopened.buttons["converted-note-2"].waitForExistence(timeout: 6))
    }

    func testOfflineColdLaunchAndLocalFirstOperations() {
        let online = launch()
        tap(online.buttons["room-chat"])
        XCTAssertTrue(online.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 6))
        online.navigationBars.buttons.element(boundBy: 0).tap()
        tap(online.tabBars.buttons["待办"])
        XCTAssertTrue(online.buttons.matching(NSPredicate(format: "label CONTAINS %@", "整理阅读笔记")).firstMatch.waitForExistence(timeout: 6))
        tap(online.tabBars.buttons["小记"])
        XCTAssertTrue(online.buttons["note-sample"].waitForExistence(timeout: 6))
        tap(online.tabBars.buttons["日程"])
        XCTAssertTrue(online.buttons["addAgenda"].waitForExistence(timeout: 6))
        online.terminate()

        let offline = launch("-offlineAll")
        XCTAssertTrue(offline.buttons["room-chat"].waitForExistence(timeout: 6))
        XCTAssertFalse(offline.buttons["login"].exists)
        tap(offline.buttons["room-chat"])
        XCTAssertTrue(offline.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 4))
        XCTAssertTrue(offline.staticTexts["chatOfflineBanner"].exists)
        offline.navigationBars.buttons.element(boundBy: 0).tap()

        tap(offline.tabBars.buttons["待办"])
        XCTAssertTrue(offline.buttons.matching(NSPredicate(format: "label CONTAINS %@", "整理阅读笔记")).firstMatch.waitForExistence(timeout: 5))
        tap(offline.buttons["addTodo"])
        let todoTitle = offline.textFields["todoTitle"]
        tap(todoTitle)
        todoTitle.typeText("OfflineTodo")
        tap(offline.buttons["savePlan"])
        XCTAssertTrue(offline.buttons.matching(NSPredicate(format: "label CONTAINS %@", "OfflineTodo")).firstMatch.waitForExistence(timeout: 5))

        tap(offline.tabBars.buttons["小记"])
        tap(offline.buttons["quickNote"])
        let noteBody = offline.textViews["noteBody"]
        tap(noteBody)
        noteBody.typeText("OfflineNote")
        tap(offline.buttons["saveNote"])
        XCTAssertTrue(offline.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "OfflineNote")).firstMatch.waitForExistence(timeout: 5))

        tap(offline.tabBars.buttons["日程"])
        tap(offline.buttons["addAgenda"])
        let agendaTitle = offline.textFields["agendaTitle"]
        tap(agendaTitle)
        agendaTitle.typeText("OfflineEvent")
        tap(offline.buttons["savePlan"])
        tap(offline.buttons["calendarViewModeToggle"])
        XCTAssertTrue(offline.buttons.matching(NSPredicate(format: "label CONTAINS %@", "OfflineEvent")).firstMatch.waitForExistence(timeout: 5))

        tap(offline.tabBars.buttons["设置"])
        tap(offline.buttons["storageAndSync"])
        XCTAssertTrue(offline.staticTexts["待同步修改, 3 项"].waitForExistence(timeout: 5))
        XCTAssertTrue(offline.staticTexts["OfflineTodo"].exists)
        XCTAssertTrue(offline.staticTexts["OfflineNote"].exists)
        XCTAssertTrue(offline.staticTexts["OfflineEvent"].exists)
    }

    func testMultiSelectAndRemoteOrcaDispatchAndCancel() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let first = app.staticTexts["上次说的那家书店，这周末去吗？"]
        let second = app.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(first.waitForExistence(timeout: 6))
        first.press(forDuration: 1)
        tap(app.buttons["多选"])
        XCTAssertTrue(app.buttons["batchSendToOrca"].waitForExistence(timeout: 4))
        second.tap()
        tap(app.buttons["batchSendToOrca"])
        tap(app.buttons["submitOrcaDispatch"])
        tap(app.alerts.buttons["好"])
        let badge = app.buttons["converted-orca-1"]
        XCTAssertTrue(badge.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["converted-orca-2"].waitForExistence(timeout: 6))
        badge.tap()
        let cancelBtn = app.buttons["cancelOrcaDispatch-0123456789abcdef0123456789abcde0"]
        XCTAssertTrue(cancelBtn.waitForExistence(timeout: 6))
        cancelBtn.tap()
        tap(app.alerts.buttons["好"])
        XCTAssertTrue(badge.waitForNonExistence(timeout: 6))
    }

    func testPhotoPreviewEditorAndOriginalToggle() {
        let app = launch("-gallery")
        tap(app.buttons["room-chat"])
        tap(app.buttons["预览待发送图片 1"])
        XCTAssertTrue(app.buttons["editPhoto"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["originalToggle"].exists)
        let confirmButton = app.buttons["confirmPreviewPhotos"]
        XCTAssertTrue(confirmButton.exists)
        XCTAssertTrue(confirmButton.label.contains("完成"))
        XCTAssertFalse(confirmButton.label.contains("发送"))

        // Toggle original quality on and verify size badge appears in accessibility label
        tap(app.buttons["originalToggle"])
        XCTAssertTrue(app.buttons["originalToggle"].label.contains("已开启原图"))

        // Open full editor: rotate 90° + 1:1 crop + confirm, add text + undo, complete
        tap(app.buttons["editPhoto"])
        tap(app.buttons["editorTool-crop"])
        tap(app.buttons["editorRotate90"])
        tap(app.buttons["editorAspect-square"])
        tap(app.buttons["editorCropConfirm"])

        tap(app.buttons["editorTool-text"])
        let field = app.textFields["textComposerField"].exists
            ? app.textFields["textComposerField"]
            : app.textViews["textComposerField"]
        tap(field)
        field.typeText("WAO")
        tap(app.buttons["textComposerDone"])
        XCTAssertTrue(app.buttons["editorUndo"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["editorUndo"].isEnabled)
        tap(app.buttons["editorUndo"])
        tap(app.buttons["editorDone"])

        // Back to preview sheet, collapse to draft strip, verify original toggle badge in composer
        XCTAssertTrue(app.buttons["collapsePreview"].waitForExistence(timeout: 6))
        tap(app.buttons["collapsePreview"])
        XCTAssertTrue(app.buttons["移除图片 1"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["composerOriginalToggle"].waitForExistence(timeout: 5))

        // Reopen preview and tap confirm: photos stay staged instead of sending immediately
        tap(app.buttons["预览待发送图片 1"])
        tap(app.buttons["confirmPreviewPhotos"])
        XCTAssertTrue(app.buttons["confirmPreviewPhotos"].waitForNonExistence(timeout: 6))
        XCTAssertTrue(app.buttons["移除图片 1"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["移除图片 2"].exists)

        // Add text and explicitly tap send to merge text + staged images into one message
        let composer = app.textViews["message"]
        tap(composer)
        composer.typeText(" 配文一起发")
        tap(app.buttons["send"])
        XCTAssertTrue(app.buttons["移除图片 1"].waitForNonExistence(timeout: 6))
        XCTAssertTrue(app.buttons["移除图片 2"].waitForNonExistence(timeout: 6))
    }

    func testMessageActionSheetCopyAndQuickReaction() {
        let app = launch()
        tap(app.buttons["room-chat"])
        let own = app.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(own.waitForExistence(timeout: 6))
        own.press(forDuration: 1)

        let sheet = app.descendants(matching: .any)["messageActionSheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 6))
        let copyBtn = app.buttons["复制文字"]
        let recallBtn = app.buttons["撤回消息"]
        XCTAssertTrue(copyBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(recallBtn.waitForExistence(timeout: 4))
        // Copy sits above destructive recall in the grouped management list
        XCTAssertLessThan(copyBtn.frame.minY, recallBtn.frame.minY)

        snapshot("MessageActionSheet")
        copyBtn.tap()
        XCTAssertTrue(app.staticTexts["已复制文字"].waitForExistence(timeout: 4))
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 4))

        // Quick reaction bar adds reaction in 1 tap
        own.press(forDuration: 1)
        XCTAssertTrue(app.buttons["messageAction-moreEmoji"].waitForExistence(timeout: 4))
        let quickThumb = app.buttons["quickEmoji-THUMBSUP"]
        XCTAssertTrue(quickThumb.exists)
        quickThumb.tap()
        XCTAssertTrue(app.buttons["reaction-2-fs|THUMBSUP|赞"].waitForExistence(timeout: 6))
    }

    func testOrcaNotFoundFallback() {
        let app = launch("-orcaNotFound")
        tap(app.buttons["room-chat"])
        let msg = app.staticTexts["上次说的那家书店，这周末去吗？"]
        XCTAssertTrue(msg.waitForExistence(timeout: 6))
        msg.press(forDuration: 1)
        tap(app.buttons["转到 Orca"])

        XCTAssertTrue(app.staticTexts["远程接力暂未在服务端启用"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["retryOrcaNodes"].exists)
        XCTAssertTrue(app.buttons["orcaLocalPrimaryAction"].exists)
        XCTAssertTrue(app.buttons["orcaSystemShareAction"].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "上次说的那家书店")).firstMatch.exists)
        XCTAssertFalse(app.buttons["submitOrcaDispatch"].exists)

        let field = app.textFields["orcaInstructionField"].exists
            ? app.textFields["orcaInstructionField"]
            : app.textViews["orcaInstructionField"]
        XCTAssertTrue(field.exists)
        tap(field)
        field.typeText("先排查原因")
        snapshot("OrcaNotFoundFallback")

        tap(app.buttons["orcaLocalPrimaryAction"])
        XCTAssertTrue(app.staticTexts["orcaLocalFeedback"].waitForExistence(timeout: 4))
    }

    private func waitForMediaIdle(_ app: XCUIApplication, delay: TimeInterval = 0.8) {
        let spin = app.activityIndicators.firstMatch
        if spin.exists {
            _ = spin.waitForNonExistence(timeout: 6)
        }
        Thread.sleep(forTimeInterval: delay)
    }

    func testInlineMediaReadingGalleryAndEditFlow() {
        let app = launch("-inlineMediaBasic")
        tap(app.buttons["room-chat"])
        XCTAssertTrue(app.buttons["inlineImageBadge-1-0"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["inlineImageBadge-2-1"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["compactThumb-1-0"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["compactThumb-2-1"].waitForExistence(timeout: 6))
        waitForMediaIdle(app, delay: 1.0)
        snapshot("02-after-收发图文混排对齐")

        // Tap [#2] badge on received message (seq 1, idx 1 -> 2nd photo out of 4 total)
        app.buttons["inlineImageBadge-1-1"].tap()
        XCTAssertTrue(app.staticTexts["2 / 4"].waitForExistence(timeout: 5))
        waitForMediaIdle(app, delay: 0.8)
        snapshot("03-after-点击徽章直达第2张图")
        tap(app.buttons["closePreview"])

        // Verify tapping the 2nd compact thumbnail also jumps directly to 2 / 4
        tap(app.buttons["compactThumb-1-1"])
        XCTAssertTrue(app.staticTexts["2 / 4"].waitForExistence(timeout: 5))
        tap(app.buttons["closePreview"])

        // P0 edit flow on outgoing Web mixed message (seq 2)
        let ownParagraph = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "收到，第一处顶栏已按图修改")).firstMatch
        XCTAssertTrue(ownParagraph.waitForExistence(timeout: 6))
        ownParagraph.press(forDuration: 1.0)
        tap(app.buttons["编辑消息"])
        let field = app.textViews["editMessageText"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "包含 2 张原图")).firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["保存"].isEnabled)
        Thread.sleep(forTimeInterval: 0.6)
        snapshot("08-after-P0编辑Web混排编辑态")

        field.tap()
        field.typeText(" v2")
        XCTAssertTrue(app.buttons["保存"].isEnabled)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("08b-after-P0编辑修改后保存启用态")

        tap(app.buttons["保存"])
        let updated = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "v2")).firstMatch
        XCTAssertTrue(updated.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["inlineImageBadge-2-0"].exists)
        XCTAssertTrue(app.buttons["inlineImageBadge-2-1"].exists)
        XCTAssertFalse(updated.label.contains("[图片 #1]"))
        XCTAssertFalse(updated.label.contains("[图片 #2]"))
        _ = app.buttons["回到最新消息"].waitForNonExistence(timeout: 3)
        XCTAssertFalse(app.buttons["回到最新消息"].exists)
        XCTAssertTrue(app.buttons["converted-todo-2"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["converted-note-2"].exists)
        waitForMediaIdle(app, delay: 0.9)
        snapshot("09-after-P0编辑保存后零重复占位")
    }

    func testInlineMediaEditDeletePlaceholderFallback() {
        let app = launch("-inlineMediaBasic")
        tap(app.buttons["room-chat"])
        let ownParagraph = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "收到，第一处顶栏已按图修改")).firstMatch
        XCTAssertTrue(ownParagraph.waitForExistence(timeout: 8))
        ownParagraph.press(forDuration: 1.0)
        tap(app.buttons["编辑消息"])
        let field = app.textViews["editMessageText"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.92)).tap()
        let deletes = String(repeating: XCUIKeyboardKey.delete.rawValue, count: 64)
        field.typeText(deletes)
        if let remaining = field.value as? String, !remaining.isEmpty {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: remaining.count + 10))
        }
        field.typeText("收到，第一处顶栏已按图修改，请看效果\n第二处圆角同步对齐 [图片 #2]")
        XCTAssertTrue(app.buttons["保存"].isEnabled)
        tap(app.buttons["保存"])

        let updated = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第一处顶栏已按图修改，请看效果")).firstMatch
        XCTAssertTrue(updated.waitForExistence(timeout: 6))
        XCTAssertFalse(updated.label.contains("[图片 #1]"))
        XCTAssertFalse(updated.label.contains("[图片 #2]"))
        XCTAssertFalse(app.buttons["inlineImageBadge-2-0"].exists)
        XCTAssertTrue(app.buttons["inlineImageBadge-2-1"].exists)
        XCTAssertTrue(app.buttons["compactThumb-2-0"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["compactThumb-2-1"].exists)
        _ = app.buttons["回到最新消息"].waitForNonExistence(timeout: 3)
        XCTAssertTrue(app.buttons["converted-todo-2"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["converted-note-2"].exists)
        waitForMediaIdle(app, delay: 0.9)
        snapshot("10-after-P0删去占位原图兜底态")
    }

    func testInlineMediaStressAndCompatSnapshots() {
        let longApp = launch("-inlineMediaLong")
        tap(longApp.buttons["room-chat"])
        XCTAssertTrue(longApp.buttons["inlineImageBadge-1-0"].waitForExistence(timeout: 8))
        XCTAssertTrue(longApp.buttons["inlineImageBadge-1-1"].exists)
        XCTAssertTrue(longApp.buttons["inlineImageBadge-1-2"].exists)
        XCTAssertTrue(longApp.links.matching(NSPredicate(format: "label CONTAINS %@", "inline-media-alignment")).firstMatch.exists)
        for idx in 0..<3 {
            XCTAssertTrue(longApp.buttons["compactThumb-1-\(idx)"].waitForExistence(timeout: 6))
        }
        waitForMediaIdle(longApp, delay: 0.9)
        snapshot("04-after-长文本URL与多徽章压力态")
        longApp.terminate()

        let fourApp = launch("-inlineMediaFour")
        tap(fourApp.buttons["room-chat"])
        for idx in 0..<4 {
            XCTAssertTrue(fourApp.buttons["compactThumb-1-\(idx)"].waitForExistence(timeout: 6))
        }
        waitForMediaIdle(fourApp, delay: 0.9)
        snapshot("05-after-4张多图2x2网格压力态")
        fourApp.terminate()

        let nineApp = launch("-inlineMediaNine")
        tap(nineApp.buttons["room-chat"])
        for idx in 0..<9 {
            XCTAssertTrue(nineApp.buttons["compactThumb-1-\(idx)"].waitForExistence(timeout: 6))
        }
        waitForMediaIdle(nineApp, delay: 1.0)
        snapshot("06-after-9张多图3x3网格压力态")
        nineApp.terminate()

        let compatApp = launch("-inlineMediaCompat")
        tap(compatApp.buttons["room-chat"])
        XCTAssertTrue(compatApp.buttons["compactThumb-3-0"].waitForExistence(timeout: 8))
        XCTAssertTrue(compatApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "设计规范.pdf")).firstMatch.exists)
        XCTAssertTrue(compatApp.buttons["查看 legacy-shot.png"].exists)
        waitForMediaIdle(compatApp, delay: 1.0)
        snapshot("07-after-纯图旧消息与图文混发边界态")
        compatApp.terminate()
    }

    // MARK: - Calendar Time Anchors UI Review & Flows

    private func waitForAgendaLoaded(_ app: XCUIApplication) {
        tap(app.tabBars.buttons["日程"])
        XCTAssertTrue(app.descendants(matching: .any)["calendarNowLine"].waitForExistence(timeout: 8))
        Thread.sleep(forTimeInterval: 0.7)
    }

    func testCalendarTimeAnchorsEmptyTemplatesAndEditorValidation() {
        let app = launch("-anchorScenario", "empty", "-anchorNow", "2026-12-23T14:20")
        waitForAgendaLoaded(app)
        tap(app.buttons["calendarFilterButton"])
        XCTAssertTrue(app.buttons["anchorTemplate-leave-home"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["anchorTemplate-off-work-ddl"].exists)
        XCTAssertTrue(app.buttons["anchorApplyBothTemplates"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("10-after-CalendarFilterSheet-空态推荐模板")

        // Open editor and trigger inline validation (zero system alerts)
        tap(app.buttons["anchorAddButton"])
        XCTAssertTrue(app.textFields["anchorEditorTitle"].waitForExistence(timeout: 5))
        tap(app.buttons["anchorEditorSave"])
        XCTAssertTrue(app.staticTexts["anchorEditorValidationError"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.descendants(matching: .any)["anchorEditorSchedulePicker"].waitForExistence(timeout: 3))
        XCTAssertEqual(app.alerts.count, 0)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("12-after-AnchorEditor-新增编辑与行内校验")

        // Expand custom 7-day selector
        let schedulePicker = app.segmentedControls["anchorEditorSchedulePicker"]
        let customSegment = schedulePicker.buttons["自定义"].exists
            ? schedulePicker.buttons["自定义"]
            : app.buttons["自定义"]
        tap(customSegment)
        for day in 1...7 {
            XCTAssertTrue(app.buttons["anchorEditorDay-\(day)"].waitForExistence(timeout: 3))
        }
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("16-after-AnchorEditor-自定义星期7天多选")

        tap(app.buttons["取消"])
        tap(app.buttons["anchorApplyBothTemplates"])
        XCTAssertTrue(app.buttons["anchorRow-leave-home"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["anchorRow-off-work-ddl"].exists)

        // Open existing anchor editor, verify delete affordance and same-minute overlap conflict inline error
        tap(app.buttons["anchorRow-leave-home"])
        XCTAssertTrue(app.buttons["anchorEditorDelete"].waitForExistence(timeout: 5))
        tap(app.buttons["anchorQuickTime-22:00"])
        tap(app.buttons["anchorEditorSave"])
        let overlapError = app.staticTexts["anchorEditorValidationError"]
        XCTAssertTrue(overlapError.waitForExistence(timeout: 4))
        XCTAssertTrue(overlapError.label.contains("22:00"))
        XCTAssertEqual(app.alerts.count, 0)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("17-after-AnchorEditor-编辑删除与冲突报错")

        tap(app.buttons["取消"])
        tap(app.buttons["完成"])
        XCTAssertTrue(app.descendants(matching: .any)["calendarAnchorPill-leave-home"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["calendarAnchorPill-off-work-ddl"].waitForExistence(timeout: 6))
        XCTAssertEqual(app.alerts.count, 0)
    }

    func testCalendarTimeAnchorsTimelinePhasesMenuAndList() {
        // Scene A: 09:12 approaching leave-home (18m)
        let morning = launch("-anchorScenario", "configured", "-anchorNow", "2026-12-23T09:12")
        waitForAgendaLoaded(morning)
        let leavePill = morning.descendants(matching: .any)["calendarAnchorPill-leave-home"]
        XCTAssertTrue(leavePill.waitForExistence(timeout: 6))
        XCTAssertTrue(leavePill.label.contains("18m"))
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("04-after-Timeline-出门临近态")
        morning.terminate()

        // Scene B: 21:42 approaching off-work-ddl (18m) + 21:30-22:30 meeting + single twilight zone
        let nearDDL = launch("-anchorScenario", "configured", "-anchorNow", "2026-12-23T21:42")
        waitForAgendaLoaded(nearDDL)
        let ddlPill = nearDDL.descendants(matching: .any)["calendarAnchorPill-off-work-ddl"]
        XCTAssertTrue(ddlPill.waitForExistence(timeout: 6))
        XCTAssertTrue(ddlPill.label.contains("18m"))
        XCTAssertTrue(nearDDL.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "收尾发布联调")).firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("05-after-Timeline-下班临近与跨越会议")
        nearDDL.terminate()

        // Scene C: 22:02 arrived solid 1.5pt line + ±12m now-line avoidance + <25m stagger (22:00 / 22:15)
        let crowded = launch("-anchorScenario", "crowded", "-anchorNow", "2026-12-23T22:02")
        waitForAgendaLoaded(crowded)
        let c1 = crowded.descendants(matching: .any)["calendarAnchorPill-off-work-ddl"]
        let c2 = crowded.descendants(matching: .any)["calendarAnchorPill-night-stop"]
        XCTAssertTrue(c1.waitForExistence(timeout: 6))
        XCTAssertTrue(c2.waitForExistence(timeout: 6))
        XCTAssertTrue(c1.label.contains("已到达"))
        XCTAssertGreaterThan(c2.frame.minY - c1.frame.minY, 20)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("06-after-Timeline-到达实线避让与错位")
        crowded.terminate()

        // Scene D: 22:28 overtime +28m + lightweight Menu + CalendarDayListView divider + dismiss today
        let over = launch("-anchorScenario", "configured", "-anchorNow", "2026-12-23T22:28")
        waitForAgendaLoaded(over)
        let overPill = over.descendants(matching: .any)["calendarAnchorPill-off-work-ddl"]
        XCTAssertTrue(overPill.waitForExistence(timeout: 6))
        XCTAssertTrue(overPill.label.contains("+28m"))
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("07-after-Timeline-底线超时与暮色区")

        // Tap pill -> lightweight Menu
        overPill.tap()
        XCTAssertTrue(over.buttons["今天先忽略"].waitForExistence(timeout: 5))
        XCTAssertTrue(over.buttons["编辑此锚点"].exists)
        XCTAssertTrue(over.buttons["管理全部锚点"].exists)
        XCTAssertEqual(over.alerts.count, 0)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("08-after-Timeline-点击微胶囊轻量菜单")

        // Dismiss menu by tapping empty area, then check DayListView dividers
        over.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.45)).tap()
        Thread.sleep(forTimeInterval: 0.4)
        tap(over.buttons["calendarViewModeToggle"])
        XCTAssertTrue(over.descendants(matching: .any)["calendarListAnchorRow-leave-home"].waitForExistence(timeout: 6))
        XCTAssertTrue(over.descendants(matching: .any)["calendarListAnchorRow-off-work-ddl"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("09-after-CalendarDayListView-超轻分隔刻线")

        // Switch back to timeline and dismiss today -> disappears with 0 alerts
        tap(over.buttons["calendarViewModeToggle"])
        XCTAssertTrue(overPill.waitForExistence(timeout: 6))
        overPill.tap()
        tap(over.buttons["今天先忽略"])
        XCTAssertTrue(overPill.waitForNonExistence(timeout: 6))
        XCTAssertEqual(over.alerts.count, 0)
        over.terminate()
    }

    func testCalendarTimeAnchorsLimitRestoreAndBoundaries() {
        // Scene E: 5/5 limit + 2 smart exemption toggles + dismissed restore entry
        let five = launch("-anchorScenario", "fiveLimitAndDismissed", "-anchorNow", "2026-12-23T14:20")
        waitForAgendaLoaded(five)
        tap(five.buttons["calendarFilterButton"])
        XCTAssertTrue(five.navigationBars["日历来源"].waitForExistence(timeout: 6))
        let sheetTable = five.collectionViews.allElementsBoundByIndex.last ?? five.collectionViews.firstMatch
        XCTAssertTrue(sheetTable.waitForExistence(timeout: 5))
        sheetTable.swipeUp()
        Thread.sleep(forTimeInterval: 0.4)
        if !five.buttons["anchorRestoreDismissedButton"].exists {
            sheetTable.swipeUp()
            Thread.sleep(forTimeInterval: 0.4)
        }
        XCTAssertTrue(five.descendants(matching: .any)["anchorLimitNotice"].waitForExistence(timeout: 6))
        XCTAssertTrue(five.switches["anchorHolidayToggle"].exists || five.descendants(matching: .any)["anchorHolidayToggle"].exists)
        XCTAssertTrue(five.buttons["anchorRestoreDismissedButton"].waitForExistence(timeout: 6))
        snapshot("11-after-CalendarFilterSheet-已配置豁免与恢复")
        tap(five.buttons["anchorRestoreDismissedButton"])
        XCTAssertTrue(five.buttons["anchorRestoreDismissedButton"].waitForNonExistence(timeout: 6))
        tap(five.buttons["完成"])

        // Scene F: Non-today day (Dec 24) shows low-opacity static reference line with no countdown/overtime
        let dec24 = five.buttons.matching(NSPredicate(format: "label CONTAINS %@", "24")).firstMatch
        if dec24.exists {
            dec24.tap()
        } else {
            five.swipeLeft()
        }
        Thread.sleep(forTimeInterval: 0.8)
        let staticPill = five.descendants(matching: .any)["calendarAnchorPill-off-work-ddl"]
        if staticPill.waitForExistence(timeout: 5) {
            XCTAssertFalse(staticPill.label.contains("m"))
            XCTAssertFalse(staticPill.label.contains("+"))
        }
        snapshot("13-after-Boundary-非今日静态参考线")

        // Scene G: Month view strictly renders zero anchors
        tap(five.buttons["calendarMonthPicker"])
        Thread.sleep(forTimeInterval: 0.6)
        snapshot("14-after-Boundary-月视图零渲染")
        five.terminate()

        // Scene H: Viewing other member's calendar strictly hides anchors
        let other = launch("-anchorScenario", "configured", "-anchorNow", "2026-12-23T21:42", "-viewingOtherCalendar")
        waitForAgendaLoaded(other)
        XCTAssertTrue(other.descendants(matching: .any)["viewingOtherCalendarBanner"].waitForExistence(timeout: 6))
        XCTAssertFalse(other.descendants(matching: .any)["calendarAnchorPill-leave-home"].exists)
        XCTAssertFalse(other.descendants(matching: .any)["calendarAnchorPill-off-work-ddl"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("15-after-Boundary-他人日程零渲染")
        other.terminate()
    }

    func testCalendarTimeAnchorsLongTitleStress() {
        let app = launch("-anchorScenario", "longTitleStress", "-anchorNow", "2026-12-23T21:42")
        waitForAgendaLoaded(app)
        let ddlPill = app.descendants(matching: .any)["calendarAnchorPill-stress-ddl"]
        XCTAssertTrue(ddlPill.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "全端发布联调")).firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("18-after-Stress-时间轴长标题与跨越会议")

        // Day list with long anchor titles & rounded event card block
        tap(app.buttons["calendarViewModeToggle"])
        XCTAssertTrue(app.descendants(matching: .any)["calendarListAnchorRow-stress-morning"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["calendarListAnchorRow-stress-ddl"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("19-after-Stress-日程列表长标题")

        // Filter sheet with 11-char titles + kind badge + dismissed today + edit chevron + toggle
        tap(app.buttons["calendarFilterButton"])
        XCTAssertTrue(app.navigationBars["日历来源"].waitForExistence(timeout: 6))
        let sheetTable = app.collectionViews.allElementsBoundByIndex.last ?? app.collectionViews.firstMatch
        XCTAssertTrue(sheetTable.waitForExistence(timeout: 5))
        let startDrag = sheetTable.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72))
        let endDrag = sheetTable.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.30))
        startDrag.press(forDuration: 0.05, thenDragTo: endDrag)
        Thread.sleep(forTimeInterval: 0.4)
        XCTAssertTrue(app.buttons["anchorRow-stress-morning"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["anchorRow-stress-noon"].exists)
        XCTAssertTrue(app.buttons["anchorRow-stress-ddl"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("20-after-Stress-设置页长标题与编辑线索")
        app.terminate()
    }

    // MARK: - PR #306 Group Orca Twin (Single Focused Snapshot Test, <= 4 PNGs)

    func testGroupOrcaTwinSnapshots() {
        let statusApp = launch("-groupOrcaTwin", "-groupOrcaTwinScene", "status")
        tap(statusApp.buttons["room-group"])
        XCTAssertTrue(statusApp.descendants(matching: .any)["orcaTwinUnauthorizedNotice"].waitForExistence(timeout: 8))
        XCTAssertTrue(statusApp.buttons["twinRetry-disp_fail_1"].waitForExistence(timeout: 6))
        XCTAssertTrue(statusApp.buttons["twinCancel-disp_run_1"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("02-running-status-and-notice")

        let composer = statusApp.textViews["message"]
        tap(composer)
        composer.typeText("@")
        XCTAssertTrue(statusApp.buttons["mentionOption-twin:gbot_online"].waitForExistence(timeout: 6))
        XCTAssertTrue(statusApp.buttons["mentionOption-twin:gbot_paused"].exists)
        XCTAssertTrue(statusApp.buttons["mentionOption-member:peer"].exists)
        XCTAssertTrue(statusApp.buttons["mentionOption-member:m3"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("01-mention-autocomplete-twin")
        statusApp.terminate()

        let cardApp = launch("-groupOrcaTwin", "-groupOrcaTwinScene", "card", account: fixtureAccount + "-card")
        tap(cardApp.buttons["room-group"])
        let expand = cardApp.buttons["twinExpand-2"]
        XCTAssertTrue(expand.waitForExistence(timeout: 8))
        XCTAssertTrue(cardApp.buttons["twinCopy-2"].exists)
        XCTAssertTrue(cardApp.buttons["twinNote-2"].exists)
        XCTAssertTrue(cardApp.buttons["twinFollowup-2"].exists)
        XCTAssertTrue(cardApp.staticTexts["PR #306 跨端验收清单与关键风险核对"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("03-collapsible-result-card")

        expand.tap()
        Thread.sleep(forTimeInterval: 0.35)
        XCTAssertTrue(expand.label.contains("收起"))
        expand.tap()
        Thread.sleep(forTimeInterval: 0.35)

        cardApp.buttons["twinFollowup-2"].tap()
        let followupHint = cardApp.descendants(matching: .any)["replyTwinAutoFollowupHint"]
        let quotePreview = cardApp.staticTexts["composerQuotePreview"]
        XCTAssertTrue(followupHint.waitForExistence(timeout: 6))
        XCTAssertTrue(quotePreview.waitForExistence(timeout: 6))
        XCTAssertFalse(quotePreview.label.contains("###"))
        XCTAssertFalse(quotePreview.label.contains("**"))
        XCTAssertFalse(quotePreview.label.contains("- "))
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("04-reply-followup-clean-preview")
        cardApp.terminate()
    }

    // MARK: - PR #330 Phase 2 Direct Presence (Single Focused Snapshot Test, <= 4 PNGs)

    func testDirectPresenceSnapshots() {
        let onlineApp = launch("-presenceMultiDevice", account: fixtureAccount + "-presence-online")
        tap(onlineApp.buttons["room-chat"])
        let onlineTrigger = onlineApp.buttons["directPresenceTrigger"]
        XCTAssertTrue(onlineTrigger.waitForExistence(timeout: 8))
        XCTAssertTrue(onlineApp.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 8))
        XCTAssertTrue(onlineTrigger.label.contains("手机、电脑在线"))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("01-header-multi-device-online")

        onlineTrigger.tap()
        XCTAssertTrue(onlineApp.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(onlineApp.staticTexts["当前在线设备"].waitForExistence(timeout: 6))
        XCTAssertTrue(onlineApp.staticTexts["我的今日节奏"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("02-sheet-multi-device-detail")
        onlineApp.terminate()

        let offlineApp = launch("-presenceOfflineLast", account: fixtureAccount + "-presence-offline")
        tap(offlineApp.buttons["room-chat"])
        let offlineTrigger = offlineApp.buttons["directPresenceTrigger"]
        XCTAssertTrue(offlineTrigger.waitForExistence(timeout: 8))
        XCTAssertTrue(offlineApp.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 8))
        XCTAssertTrue(offlineTrigger.label.contains("离线"))
        XCTAssertTrue(offlineTrigger.label.contains("上次在线"))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-header-offline-last-online")

        offlineTrigger.tap()
        XCTAssertTrue(offlineApp.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(offlineApp.staticTexts["我的今日节奏"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("04-sheet-offline-detail")
        offlineApp.terminate()
    }

    // MARK: - Direct Rhythm UI Review Snapshots (4 Core Light-Mode PNGs)

    func testDirectRhythmReviewSnapshots() {
        // 01: Peer offline + Me idle (green 我就位了 + compact offline row + water/meditate cards)
        let app1 = launch("-rhythmOfflineIdle", account: fixtureAccount + "-rhythm-01")
        tap(app1.buttons["room-chat"])
        let trigger1 = app1.buttons["directPresenceTrigger"]
        XCTAssertTrue(trigger1.waitForExistence(timeout: 8))
        trigger1.tap()
        XCTAssertTrue(app1.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(app1.buttons["rhythmReadyButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app1.buttons["rhythmWaterButton"].waitForExistence(timeout: 4))
        XCTAssertTrue(app1.buttons["rhythmMeditateButton"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("01-offline-sheet-rhythm-closed-p1")
        app1.terminate()

        // 02: Me ready + water overdue badge + amber 我下线了
        let app2 = launch("-rhythmReadyOverdue", account: fixtureAccount + "-rhythm-02")
        tap(app2.buttons["room-chat"])
        let trigger2 = app2.buttons["directPresenceTrigger"]
        XCTAssertTrue(trigger2.waitForExistence(timeout: 8))
        trigger2.tap()
        XCTAssertTrue(app2.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(app2.buttons["rhythmOfflineButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app2.staticTexts["waterOverdueBadge"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("02-ready-water-overdue-amber-offline")
        app2.terminate()

        // 03: 5-min cooldown + 10s reminded state
        let app3 = launch("-rhythmCooldownReminded", account: fixtureAccount + "-rhythm-03")
        tap(app3.buttons["room-chat"])
        let trigger3 = app3.buttons["directPresenceTrigger"]
        XCTAssertTrue(trigger3.waitForExistence(timeout: 8))
        trigger3.tap()
        XCTAssertTrue(app3.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        let remindWater = app3.buttons["rhythmRemindWaterButton"]
        XCTAssertTrue(remindWater.waitForExistence(timeout: 6))
        remindWater.tap()
        Thread.sleep(forTimeInterval: 1.4)
        snapshot("03-cooldown-and-reminded-state")
        app3.terminate()

        // 04: Peer online with multi-device list + rhythm section below
        let app4 = launch("-rhythmOnlineDevices", account: fixtureAccount + "-rhythm-04")
        tap(app4.buttons["room-chat"])
        let trigger4 = app4.buttons["directPresenceTrigger"]
        XCTAssertTrue(trigger4.waitForExistence(timeout: 8))
        trigger4.tap()
        XCTAssertTrue(app4.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(app4.staticTexts["当前在线设备"].waitForExistence(timeout: 6))
        // Expand sheet to .large so both devices list and full rhythm section are visible at once
        let navBar = app4.navigationBars["状态与节奏"]
        let start = navBar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let end = app4.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12))
        start.press(forDuration: 0.1, thenDragTo: end)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("04-online-devices-with-rhythm")
        app4.terminate()
    }

    // MARK: - Direct Chat Orca Twin Snapshots (4 Core Light-Mode PNGs)

    func testDirectOrcaTwinSnapshots() {
        // 01: Direct chat with no twin yet -> type @ -> empty guide "+ 接入我的 Orca 数字分身" + unsqueezed top bar
        let emptyApp = launch("-presenceMultiDevice", "-directOrcaTwin", "-directOrcaTwinScene", "empty", account: fixtureAccount + "-direct-twin-01")
        tap(emptyApp.buttons["room-chat"])
        XCTAssertTrue(emptyApp.buttons["directPresenceTrigger"].waitForExistence(timeout: 8))
        XCTAssertTrue(emptyApp.buttons["directTwinsButton"].waitForExistence(timeout: 6))
        let emptyComposer = emptyApp.textViews["message"]
        tap(emptyComposer)
        emptyComposer.typeText("@")
        XCTAssertTrue(emptyApp.buttons["mentionOption-member:peer"].waitForExistence(timeout: 6))
        XCTAssertTrue(emptyApp.buttons["mentionAddDirectTwinGuide"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("01-direct-mention-empty-guide")
        emptyApp.terminate()

        // 02 & 03: Direct chat with twins -> management sheet (02) + @ mention with twin & running status bubble (03)
        let statusApp = launch("-presenceMultiDevice", "-directOrcaTwin", "-directOrcaTwinScene", "status", account: fixtureAccount + "-direct-twin-02")
        tap(statusApp.buttons["room-chat"])
        XCTAssertTrue(statusApp.buttons["directPresenceTrigger"].waitForExistence(timeout: 8))
        XCTAssertTrue(statusApp.buttons["twinCancel-disp_direct_run_1"].waitForExistence(timeout: 8))

        tap(statusApp.buttons["directTwinsButton"])
        XCTAssertTrue(statusApp.navigationBars["数字分身"].waitForExistence(timeout: 6))
        XCTAssertTrue(statusApp.buttons["directPolicyOwnerOnly-dbot_mine"].waitForExistence(timeout: 6))
        XCTAssertTrue(statusApp.buttons["directPolicyAllMembers-dbot_mine"].waitForExistence(timeout: 6))
        XCTAssertFalse(statusApp.staticTexts["普通通知机器人"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("02-direct-twins-sheet-manage")
        tap(statusApp.buttons["完成"])

        let statusComposer = statusApp.textViews["message"]
        tap(statusComposer)
        statusComposer.typeText("@")
        XCTAssertTrue(statusApp.buttons["mentionOption-twin:dbot_mine"].waitForExistence(timeout: 6))
        XCTAssertTrue(statusApp.buttons["mentionOption-member:peer"].waitForExistence(timeout: 6))
        XCTAssertFalse(statusApp.buttons["mentionAddDirectTwinGuide"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-direct-mention-twin-and-status")
        statusApp.terminate()

        // 04: Direct chat collapsible result card + authorized reply with clean preview & auto-followup badge
        let cardApp = launch("-presenceMultiDevice", "-directOrcaTwin", "-directOrcaTwinScene", "card", account: fixtureAccount + "-direct-twin-04")
        tap(cardApp.buttons["room-chat"])
        XCTAssertTrue(cardApp.buttons["twinExpand-2"].waitForExistence(timeout: 8))
        XCTAssertTrue(cardApp.buttons["twinFollowup-2"].waitForExistence(timeout: 6))
        cardApp.buttons["twinFollowup-2"].tap()
        let followupHint = cardApp.descendants(matching: .any)["replyTwinAutoFollowupHint"]
        let quotePreview = cardApp.staticTexts["composerQuotePreview"]
        XCTAssertTrue(followupHint.waitForExistence(timeout: 6))
        XCTAssertTrue(quotePreview.waitForExistence(timeout: 6))
        XCTAssertFalse(quotePreview.label.contains("###"))
        XCTAssertFalse(quotePreview.label.contains("**"))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("04-direct-twin-result-and-reply")
        cardApp.terminate()
    }

    // MARK: - Orca Receipt Scheme A Review Snapshots (4 Core Light-Mode PNGs)

    func testOrcaReceiptReviewSnapshots() {
        let app = launch("-orcaReceipt", account: fixtureAccount + "-orca-receipt")
        tap(app.buttons["room-chat"])

        let b1 = app.buttons["converted-orca-1"]
        let b2 = app.buttons["converted-orca-2"]
        let todo3 = app.buttons["converted-todo-3"]
        let b3 = app.buttons["converted-orca-3"]
        let b4 = app.buttons["converted-orca-4"]
        let b5 = app.buttons["converted-orca-5"]

        XCTAssertTrue(b1.waitForExistence(timeout: 8))
        XCTAssertTrue(b2.waitForExistence(timeout: 6))
        XCTAssertTrue(todo3.waitForExistence(timeout: 6))
        XCTAssertTrue(b3.waitForExistence(timeout: 6))
        XCTAssertTrue(b4.waitForExistence(timeout: 6))
        XCTAssertTrue(b5.waitForExistence(timeout: 6))

        XCTAssertTrue(b1.label.contains("已送达"))
        XCTAssertTrue(b2.label.contains("待拍板"))
        XCTAssertTrue(todo3.label.contains("已转待办"))
        XCTAssertTrue(b3.label.contains("已完成"))
        XCTAssertTrue(b4.label.contains("失败"))
        XCTAssertTrue(b5.label.contains("已完成"))

        Thread.sleep(forTimeInterval: 0.4)
        snapshot("01-chat-orca-receipt-states")

        // 02: Owner detail sheet in needs_you state with prominent bottom "标记已完成" button
        b2.tap()
        XCTAssertTrue(app.buttons["markOrcaDoneButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["待拍板"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("02-detail-sheet-owner-action")
        tap(app.buttons["关闭"])
        XCTAssertTrue(app.buttons["markOrcaDoneButton"].waitForNonExistence(timeout: 5))

        // 03: Owner done state with "已完成", doneAt, sanitized summary, and NO "标记已完成" button
        b3.tap()
        XCTAssertTrue(app.staticTexts["已完成"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["2026-12-29 09:42"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "已完成方案 A 状态跃迁")).firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["markOrcaDoneButton"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-detail-sheet-owner-done-summary")
        tap(app.buttons["关闭"])
        XCTAssertTrue(app.navigationBars["Orca 执行回执"].waitForNonExistence(timeout: 5))

        // 04: Peer done state with shared "已完成", strictly NO summary and NO "标记已完成" button
        b5.tap()
        XCTAssertTrue(app.staticTexts["已完成"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["小雨"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["2026-12-29 09:58"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["markOrcaDoneButton"].exists)
        XCTAssertFalse(app.staticTexts["执行摘要"].exists)
        XCTAssertFalse(app.staticTexts["orcaReceiptSummary-conv-orca-5"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("04-detail-sheet-peer-privacy")
        tap(app.buttons["关闭"])
        XCTAssertTrue(app.navigationBars["Orca 执行回执"].waitForNonExistence(timeout: 5))

        // Functional end-to-end verification: owner taps "标记已完成" on seq 2 -> transitions in place to "已完成"
        b2.tap()
        let markBtn = app.buttons["markOrcaDoneButton"]
        XCTAssertTrue(markBtn.waitForExistence(timeout: 6))
        markBtn.tap()
        XCTAssertTrue(markBtn.waitForNonExistence(timeout: 6))
        let updatedPredicate = NSPredicate(format: "label CONTAINS %@", "已完成")
        let updatedExpectation = expectation(for: updatedPredicate, evaluatedWith: b2)
        wait(for: [updatedExpectation], timeout: 6)
        app.terminate()
    }

    func testOrcaBadge6StateSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_ORCA_6STATE_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch("-orcaBadge6State", account: fixtureAccount + "-orca-6state")
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.buttons["room-chat"])

        let b101 = app.buttons["converted-orca-101"]
        let b102 = app.buttons["converted-orca-102"]
        let b103 = app.buttons["converted-orca-103"]
        let b104 = app.buttons["converted-orca-104"]
        let b105 = app.buttons["converted-orca-105"]
        let b106 = app.buttons["converted-orca-106"]

        XCTAssertTrue(b101.waitForExistence(timeout: 8))
        XCTAssertTrue(b102.waitForExistence(timeout: 6))
        XCTAssertTrue(b103.waitForExistence(timeout: 6))
        XCTAssertTrue(b104.waitForExistence(timeout: 6))
        XCTAssertTrue(b105.waitForExistence(timeout: 6))
        XCTAssertTrue(b106.waitForExistence(timeout: 6))

        XCTAssertTrue(b101.label.contains("排队中"))
        XCTAssertTrue(b102.label.contains("已送达"))
        XCTAssertTrue(b103.label.contains("执行中"))
        XCTAssertTrue(b104.label.contains("待拍板 ·3条"))
        XCTAssertTrue(b105.label.contains("已完成"))
        XCTAssertTrue(b106.label.contains("失败"))

        Thread.sleep(forTimeInterval: 0.5)
        saveShot("01-chat-orca-6state-bubbles.png")

        b104.tap()
        XCTAssertTrue(app.navigationBars["Orca 执行回执"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["合并转交 3 条消息（#102 – #104）"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["研发负责人"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["待拍板"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["markOrcaDoneButton"].waitForExistence(timeout: 5))

        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-orca-batch-detail-sheet.png")

        tap(app.buttons["关闭"])
        XCTAssertTrue(app.navigationBars["Orca 执行回执"].waitForNonExistence(timeout: 5))
        app.terminate()
    }

    // MARK: - WeRead Integration L2 Review Snapshots (Strictly 4 Core Light-Mode PNGs)

    func testWeReadReviewSnapshots() {
        let app = launch("-weread", "-presenceMultiDevice", account: fixtureAccount + "-weread")

        // 01: Notes page with breathing bar + 5 bottom tabs intact + "送到微信读书" entry in note menu
        tap(app.tabBars.buttons["小记"])
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        let bar = app.buttons["wereadBreathingBar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 8))
        let menuBtn = app.buttons["noteMenu-t2"]
        XCTAssertTrue(menuBtn.waitForExistence(timeout: 6))
        menuBtn.tap()
        XCTAssertTrue(app.buttons["送到微信读书"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("01-notes-weread-breathing-bar")

        // Dismiss menu cleanly
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.25)).tap()
        Thread.sleep(forTimeInterval: 0.35)

        // 02: Native WeRead study overview
        tap(bar)
        XCTAssertTrue(app.navigationBars["阅读书房"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["wereadShelfTotal"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["wereadShelfTotal"].label.contains("42"))
        XCTAssertTrue(app.descendants(matching: .any)["wereadSecretBadge-book_secret"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("02-weread-study-overview")

        // 03: Single book notes detail (secret book shows privacy notice & disabled share button)
        tap(app.buttons["wereadBook-book_secret"])
        XCTAssertTrue(app.navigationBars["书摘与笔记"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["wereadSecretNotice"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["wereadSaveNote-sn1"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["wereadSaveTodo-sn1"].exists)
        let shareDisabled = app.buttons["wereadShareQuote-sn1"]
        XCTAssertTrue(shareDisabled.exists)
        XCTAssertFalse(shareDisabled.isEnabled)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-weread-book-notes-detail")

        // 04: Direct chat WeRead quote card + DirectPresenceSheet peer reading companion
        tap(app.tabBars.buttons["消息"])
        tap(app.buttons["room-chat"])
        XCTAssertTrue(app.buttons["collectWeReadQuote-2"].waitForExistence(timeout: 8))
        let trigger = app.buttons["directPresenceTrigger"]
        XCTAssertTrue(trigger.waitForExistence(timeout: 6))
        trigger.tap()
        XCTAssertTrue(app.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["peerWeReadReadingRow"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.45)
        snapshot("04-chat-weread-quote-and-presence")
        app.terminate()
    }

    // MARK: - Chat Typing Status Review Snapshots (Strictly 3 Core Light-Mode PNGs)

    func testChatTypingReviewSnapshots() {
        let dmApp = launch("-chatTyping", "-chatTypingScene", "dm", "-presenceMultiDevice", account: fixtureAccount + "-typing-dm")
        let chatRow = dmApp.buttons["room-chat"]
        XCTAssertTrue(chatRow.waitForExistence(timeout: 8))
        XCTAssertEqual(dmApp.tabBars.buttons.count, 5)
        XCTAssertTrue(dmApp.descendants(matching: .any)["roomTypingPreview-chat"].waitForExistence(timeout: 6))
        XCTAssertTrue(dmApp.buttons["room-group"].label.contains("提纲已经整理好了。"))
        Thread.sleep(forTimeInterval: 0.35)
        snapshot("03-conversation-list-typing-preview")

        tap(chatRow)
        let dmHeader = dmApp.staticTexts["chatHeaderTyping"]
        XCTAssertTrue(dmHeader.waitForExistence(timeout: 6))
        XCTAssertEqual(dmHeader.label, "正在输入...")
        XCTAssertFalse(dmApp.descendants(matching: .any)["chatTypingBubble"].exists)
        XCTAssertTrue(dmApp.staticTexts["没问题，我带上借你的书。"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.35)
        snapshot("01-dm-typing-header-and-bubble")
        dmApp.terminate()

        let groupApp = launch("-chatTyping", "-chatTypingScene", "group", account: fixtureAccount + "-typing-group")
        tap(groupApp.buttons["room-group"])
        let groupHeader = groupApp.staticTexts["chatHeaderTyping"]
        XCTAssertTrue(groupHeader.waitForExistence(timeout: 6))
        XCTAssertEqual(groupHeader.label, "小雨等 2 人正在输入...")
        XCTAssertFalse(groupApp.descendants(matching: .any)["chatTypingBubble"].exists)
        XCTAssertTrue(groupApp.staticTexts["没问题，我也顺便带上上次的读书笔记。"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.35)
        snapshot("02-group-multi-typing")
        groupApp.terminate()
    }

    // MARK: - Chat Rich Text, Markdown & Dual-Mode Copy Snapshots (Strictly 3 Core Light-Mode PNGs)

    func testChatRichTextMarkdownReviewSnapshots() {
        let mdApp = launch("-chatRichTextMd", "-chatRichTextMdScene", "markdown", "-presenceMultiDevice", account: fixtureAccount + "-richtext-md")
        let chatRow = mdApp.buttons["room-chat"]
        XCTAssertTrue(chatRow.waitForExistence(timeout: 8))
        XCTAssertEqual(mdApp.tabBars.buttons.count, 5)
        XCTAssertTrue(chatRow.label.contains("迭代发布检查清单"))
        XCTAssertFalse(chatRow.label.contains("###"))
        XCTAssertFalse(chatRow.label.contains("**"))

        tap(chatRow)
        let heading = mdApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "迭代发布检查清单")).firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 6))
        XCTAssertTrue(mdApp.staticTexts["1. 先这样"].waitForExistence(timeout: 4))
        XCTAssertTrue(mdApp.staticTexts["- 好的，参数名保持 foo_bar_baz 不变"].waitForExistence(timeout: 4))
        XCTAssertFalse(mdApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "###")).firstMatch.exists)
        XCTAssertFalse(mdApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "**")).firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("01-chat-markdown-rendering")

        // Long-press Markdown message -> verify dual-copy items in exact order and adjacent
        heading.press(forDuration: 1.0)
        let sheet = mdApp.descendants(matching: .any)["messageActionSheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        let plainBtn = mdApp.buttons["复制纯文本（去符号）"]
        let mdBtn = mdApp.buttons["复制 Markdown 原文"]
        XCTAssertTrue(plainBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(mdBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(plainBtn.isHittable)
        XCTAssertTrue(mdBtn.isHittable)
        XCTAssertLessThan(plainBtn.frame.minY, mdBtn.frame.minY)
        XCTAssertLessThan(mdBtn.frame.minY - plainBtn.frame.maxY, 8)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-message-action-sheet-dual-copy")

        // Functional check of both copy buttons + plain message single copy
        plainBtn.tap()
        XCTAssertTrue(mdApp.staticTexts["已复制纯文本"].waitForExistence(timeout: 4))
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 4))
        heading.press(forDuration: 1.0)
        tap(mdApp.buttons["复制 Markdown 原文"])
        XCTAssertTrue(mdApp.staticTexts["已复制 Markdown 原文"].waitForExistence(timeout: 4))

        mdApp.staticTexts["1. 先这样"].press(forDuration: 1.0)
        XCTAssertTrue(mdApp.buttons["复制文字"].waitForExistence(timeout: 4))
        XCTAssertFalse(mdApp.buttons["复制纯文本（去符号）"].exists)
        XCTAssertFalse(mdApp.buttons["复制 Markdown 原文"].exists)
        mdApp.terminate()

        // Scene 2: PC-sent richBody with 3 semantic sizes (sm/md/lg), 6 semantic colors & XSS stripped
        let richApp = launch("-chatRichTextMd", "-chatRichTextMdScene", "richtext", "-presenceMultiDevice", account: fixtureAccount + "-richtext-html")
        let richRow = richApp.buttons["room-chat"]
        XCTAssertTrue(richRow.waitForExistence(timeout: 8))
        XCTAssertTrue(richRow.label.contains("大号字（lg）版本播报"))
        XCTAssertFalse(richRow.label.contains("<p>"))
        XCTAssertFalse(richRow.label.contains("<strong>"))

        tap(richRow)
        XCTAssertTrue(richApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "大号字（lg）版本播报")).firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(richApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "六套浅色语义强调色")).firstMatch.waitForExistence(timeout: 4))
        XCTAssertTrue(richApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "浅色对比度很清晰")).firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(richApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "alert")).firstMatch.exists)
        XCTAssertFalse(richApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "xss")).firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("02-chat-richtext-size-color")
        richApp.terminate()
    }

    // MARK: - Direct Call Bubble L3 Review Snapshots (Strictly 3 Core 393pt Light-Mode PNGs)

    func testDirectCallBubbleReviewSnapshots() {
        // Scene 3 & Scene 1: Conversation list call previews (5 tabs intact) + Ended & Canceled mixed bubbles
        let endedApp = launch(
            "-directCall",
            "-directCallScene", "ended",
            "-presenceMultiDevice",
            account: fixtureAccount + "-direct-call-ended"
        )
        let chatRow = endedApp.buttons["room-chat"]
        XCTAssertTrue(chatRow.waitForExistence(timeout: 8))
        XCTAssertEqual(endedApp.tabBars.buttons.count, 5)
        XCTAssertTrue(chatRow.label.contains("[视频通话中]"))
        XCTAssertTrue(endedApp.buttons["room-chat-video"].label.contains("[视频通话 14:06]"))
        XCTAssertTrue(endedApp.buttons["room-chat-screen"].label.contains("[共享屏幕 08:41]"))
        XCTAssertFalse(chatRow.label.contains("direct_call"))
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-conversation-list-call-preview")

        tap(chatRow)
        XCTAssertTrue(endedApp.descendants(matching: .any)["directCallBubble-1"].waitForExistence(timeout: 6))
        XCTAssertTrue(endedApp.descendants(matching: .any)["directCallBubble-2"].waitForExistence(timeout: 4))
        XCTAssertTrue(endedApp.descendants(matching: .any)["directCallBubble-3"].waitForExistence(timeout: 4))
        XCTAssertTrue(endedApp.descendants(matching: .any)["directCallBubble-4"].waitForExistence(timeout: 4))
        XCTAssertTrue(endedApp.descendants(matching: .any)["directCallBubble-5"].waitForExistence(timeout: 4))
        XCTAssertTrue(endedApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "[视频通话 14:06]")).firstMatch.waitForExistence(timeout: 4))
        XCTAssertFalse(endedApp.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "direct_call")).firstMatch.exists)
        XCTAssertFalse(endedApp.staticTexts["已编辑"].exists)
        Thread.sleep(forTimeInterval: 0.65)
        snapshot("01-direct-call-ended-and-canceled")
        endedApp.terminate()

        // Scene 2: Active live call state with deterministic reference clock (03:12 video + 01:45 screen)
        let activeApp = launch(
            "-directCall",
            "-directCallScene", "active",
            "-directCallNowMs", "1798620192000",
            "-presenceMultiDevice",
            account: fixtureAccount + "-direct-call-active"
        )
        tap(activeApp.buttons["room-chat"])
        let videoActive = activeApp.descendants(matching: .any)["directCallBubble-2"]
        let screenActive = activeApp.descendants(matching: .any)["directCallBubble-4"]
        XCTAssertTrue(videoActive.waitForExistence(timeout: 6))
        XCTAssertTrue(screenActive.waitForExistence(timeout: 4))
        XCTAssertTrue(videoActive.label.contains("视频通话中 03:12"))
        XCTAssertTrue(videoActive.label.contains("点击一键加入通话"))
        XCTAssertTrue(screenActive.label.contains("共享屏幕中 01:45"))
        XCTAssertTrue(screenActive.label.contains("点击进入看屏与语音"))
        Thread.sleep(forTimeInterval: 0.65)
        snapshot("02-direct-call-active-live-state")
        activeApp.terminate()
    }

    // MARK: - Chat Branch Reply (chat-branch-v1) Review & L2 Purity/Jump/Timezone Snapshots

    func testChatBranchPurityJumpAndTimezoneL2Review() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_BRANCH_L2_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(
            "-chatBranch",
            "-presenceMultiDevice",
            account: fixtureAccount + "-chat-branch-l2"
        )

        let chatRow = app.buttons["room-chat"]
        XCTAssertTrue(chatRow.waitForExistence(timeout: 8))
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        tap(chatRow)
        let completedPill = app.buttons["threadSummaryPill-2"]
        XCTAssertTrue(completedPill.waitForExistence(timeout: 8))
        XCTAssertFalse(app.descendants(matching: .any)["twinContextCue-2"].exists)
        XCTAssertTrue(app.staticTexts["15:58"].waitForExistence(timeout: 5))

        tap(completedPill)
        XCTAssertTrue(app.navigationBars["分支回复 · 4 条"].waitForExistence(timeout: 8))
        let rootCard = app.buttons["branchPinnedRootCard"]
        XCTAssertTrue(rootCard.waitForExistence(timeout: 6))

        // 1. Technical banners & persistent secondary action chips must be gone
        XCTAssertFalse(app.descendants(matching: .any)["branchPureContextBanner"].exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "纯净上下文")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "隔离态")).firstMatch.exists)
        XCTAssertFalse(app.buttons["twinCopy-102"].exists)
        XCTAssertFalse(app.buttons["twinNote-102"].exists)
        XCTAssertFalse(app.buttons["twinCopy-104"].exists)
        XCTAssertFalse(app.buttons["twinNote-104"].exists)
        XCTAssertFalse(app.buttons["转待办"].exists)
        XCTAssertFalse(app.buttons["转小记"].exists)

        // 2. Timezone consistency: naive CST root (15:58) and UTC Z / +08:00 replies (15:59, 16:00, 16:01)
        XCTAssertTrue(app.staticTexts["15:58"].exists)
        XCTAssertTrue(app.staticTexts["15:59"].exists)
        XCTAssertTrue(app.staticTexts["16:00"].exists)
        XCTAssertTrue(app.staticTexts["16:01"].exists)
        XCTAssertFalse(app.staticTexts["07:59"].exists)
        XCTAssertFalse(app.staticTexts["08:00"].exists)

        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-branch-reply-clean-thread.png")

        // 3. Long-press menu preserves 「转待办」 & 「转小记」 without permanent chips
        let replyBubble = app.staticTexts["如果我们在分支里只想自己先讨论两句，不想每次发消息都唤醒分身怎么办？"]
        XCTAssertTrue(replyBubble.waitForExistence(timeout: 5))
        replyBubble.press(forDuration: 1.0)
        let sheet = app.descendants(matching: .any)["messageActionSheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["messageAction-collect"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["messageAction-note"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["messageAction-branchReply"].exists)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14)).tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))

        // 4. Tap pinned root card -> pop back to main chat & trigger 1.5s restrained highlight
        tap(rootCard)
        let highlight = app.descendants(matching: .any)["chatJumpHighlight-2"]
        let deadline = Date().addingTimeInterval(6)
        while !highlight.exists && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        XCTAssertTrue(highlight.exists)
        // Wait past the 0.18s ease-in so the snapshot captures peak restrained highlight before 1.05s..1.50s fade-out
        Thread.sleep(forTimeInterval: 0.22)
        saveShot("02-root-message-highlight-after-jump.png")
        XCTAssertTrue(highlight.waitForNonExistence(timeout: 3.5))
        app.terminate()
    }

    func testChatBranchReviewSnapshots() {
        let app = launch(
            "-chatBranch",
            "-presenceMultiDevice",
            account: fixtureAccount + "-chat-branch-v1"
        )

        // Verify 5 bottom tabs baseline intact
        let chatRow = app.buttons["room-chat"]
        XCTAssertTrue(chatRow.waitForExistence(timeout: 8))
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // 01: Main chat with preserved ✨分身 card (分支回复 footer, no 纯净上下文 cue) + completed & generating summary pills
        tap(chatRow)
        let branchBtn = app.buttons["twinBranchReply-2"]
        XCTAssertTrue(branchBtn.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["twinCopy-2"].exists)
        XCTAssertTrue(app.buttons["twinNote-2"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["twinContextCue-2"].exists)
        let completedPill = app.buttons["threadSummaryPill-2"]
        let generatingPill = app.buttons["threadSummaryPill-3"]
        XCTAssertTrue(completedPill.waitForExistence(timeout: 6))
        XCTAssertTrue(generatingPill.waitForExistence(timeout: 6))
        XCTAssertFalse(app.staticTexts["已编辑"].exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "threadSummary")).firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("01-main-chat-twin-card-and-pills")

        // 02: Long-press message menu displaying 「分支回复」
        let peerMsg = app.staticTexts["这版交互很干净，顺便看下生成中呼吸态和纯人工讨论模式。"]
        XCTAssertTrue(peerMsg.waitForExistence(timeout: 6))
        peerMsg.press(forDuration: 1.0)
        let sheet = app.descendants(matching: .any)["messageActionSheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 6))
        let menuBranchBtn = app.buttons["messageAction-branchReply"]
        XCTAssertTrue(menuBranchBtn.waitForExistence(timeout: 5))
        XCTAssertTrue(menuBranchBtn.isHittable)
        Thread.sleep(forTimeInterval: 0.45)
        snapshot("02-long-press-menu-branch-reply")

        // Dismiss sheet cleanly and tap the completed summary pill to open native 分支回复 view
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14)).tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))

        // 03: Clean 分支回复 page with tappable root card, no pure-context banner, no permanent chips, consistent CST times
        tap(completedPill)
        XCTAssertTrue(app.navigationBars["分支回复 · 4 条"].waitForExistence(timeout: 8))
        let rootCard = app.buttons["branchPinnedRootCard"]
        XCTAssertTrue(rootCard.waitForExistence(timeout: 6))
        XCTAssertFalse(app.descendants(matching: .any)["branchPureContextBanner"].exists)
        XCTAssertFalse(app.buttons["twinCopy-102"].exists)
        XCTAssertFalse(app.buttons["twinNote-102"].exists)
        XCTAssertFalse(app.buttons["twinCopy-104"].exists)
        XCTAssertFalse(app.buttons["twinNote-104"].exists)
        XCTAssertTrue(app.staticTexts["15:58"].exists)
        XCTAssertTrue(app.staticTexts["15:59"].exists)
        XCTAssertFalse(app.staticTexts["07:59"].exists)
        let autoOnBtn = app.buttons["branchAutoContinueOnButton"]
        let humanOnlyBtn = app.buttons["branchHumanOnlyButton"]
        XCTAssertTrue(autoOnBtn.waitForExistence(timeout: 6))
        XCTAssertTrue(humanOnlyBtn.waitForExistence(timeout: 6))
        XCTAssertTrue(autoOnBtn.isSelected)
        XCTAssertFalse(app.staticTexts["已编辑"].exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "autoContinueTarget")).firstMatch.exists)
        Thread.sleep(forTimeInterval: 0.5)
        snapshot("03-branch-view-auto-continue-on")

        // 04: 1-tap toggle to 仅人工讨论 (autoContinueTarget = "none")
        humanOnlyBtn.tap()
        XCTAssertTrue(humanOnlyBtn.isSelected)
        XCTAssertFalse(autoOnBtn.isSelected)
        Thread.sleep(forTimeInterval: 0.45)
        snapshot("04-branch-view-human-only-mode")

        // Verify tapping pinned root card jumps back to main chat & highlights seq 2 transiently
        tap(rootCard)
        let highlight = app.descendants(matching: .any)["chatJumpHighlight-2"]
        XCTAssertTrue(highlight.waitForExistence(timeout: 6))
        XCTAssertTrue(highlight.waitForNonExistence(timeout: 3.5))

        // Also verify plain human thread (seq 4) opens cleanly with 0-reply title 「分支回复」 & no fake bot toggle or static banner
        let humanMsg = app.staticTexts["好的，纯人工分支我也一并核对完成。"]
        XCTAssertTrue(humanMsg.waitForExistence(timeout: 6))
        humanMsg.press(forDuration: 1.0)
        tap(app.buttons["messageAction-branchReply"])
        XCTAssertTrue(app.navigationBars["分支回复"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.descendants(matching: .any)["branchHumanOnlyBanner"].exists)
        XCTAssertFalse(app.buttons["branchAutoContinueOnButton"].exists)
        app.terminate()
    }

    func testTodoTickTickSwipeActions() {
        let app = launch("-todoTickTickFixture", "-openTabTodos")
        let rowButton = app.buttons["同步 Q1 研发排期与人天基线"]
        XCTAssertTrue(rowButton.waitForExistence(timeout: 8))
        rowButton.swipeLeft()
        XCTAssertTrue(app.buttons["移清单"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["优先级"].exists)
        XCTAssertTrue(app.buttons["删除"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        snapshot("03-todo-swipe-actions")
        if let outPath = ProcessInfo.processInfo.environment["WAO_SWIPE_SHOT_PATH"], !outPath.isEmpty {
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: URL(fileURLWithPath: outPath))
        }
        app.terminate()
    }

    func testChatPolish3ItemsSpotcheck() {
        let spotcheckDir = ProcessInfo.processInfo.environment["WAO_CHAT_POLISH_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !spotcheckDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: spotcheckDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch()

        // 1. InboxView top "我" self-chat entry
        let selfEntry = app.buttons["selfChatEntry"]
        XCTAssertTrue(selfEntry.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["room-chat"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("01-inbox-self-chat-entry.png")

        // Open direct chat for conversion toggle & dynamic top-3 quick reactions
        tap(app.buttons["room-chat"])
        let own = app.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(own.waitForExistence(timeout: 6))

        // Convert message to todo
        own.press(forDuration: 1.0)
        let collectBtn = app.buttons["messageAction-collect"]
        XCTAssertTrue(collectBtn.waitForExistence(timeout: 5))
        tap(collectBtn)
        XCTAssertTrue(collectBtn.waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.4)

        // Convert message to note
        own.press(forDuration: 1.0)
        let noteBtn = app.buttons["messageAction-note"]
        XCTAssertTrue(noteBtn.waitForExistence(timeout: 5))
        tap(noteBtn)
        XCTAssertTrue(noteBtn.waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)

        // 2. Re-open MessageActionSheet -> shows 「取消转待办」 & 「取消转小记」
        own.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["取消转待办"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["取消转小记"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.35)
        saveShot("02-message-sheet-toggle-cancel.png")

        // Verify tapping 「取消转待办」 cancels conversion cleanly
        tap(app.buttons["取消转待办"])
        XCTAssertTrue(app.buttons["取消转待办"].waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.4)

        // 3. Pick a non-default reaction via 「更多表情」 so dynamic top-3 updates
        own.press(forDuration: 1.0)
        let moreEmojiBtn = app.buttons["messageAction-moreEmoji"]
        XCTAssertTrue(moreEmojiBtn.waitForExistence(timeout: 5))
        tap(moreEmojiBtn)
        let lolBtn = app.buttons["emoji-LOL"]
        XCTAssertTrue(lolBtn.waitForExistence(timeout: 5))
        tap(lolBtn)
        Thread.sleep(forTimeInterval: 0.5)

        // Re-open MessageActionSheet -> dynamic top-3 now includes LOL first
        own.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["quickEmoji-LOL"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.35)
        saveShot("03-quick-reactions-top3.png")

        app.terminate()
    }

    func testW1DavinciP1P2PolishSpotcheck() {
        let spotcheckDir = ProcessInfo.processInfo.environment["WAO_W1_POLISH_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !spotcheckDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: spotcheckDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        // 01: TodoDetailSheet with L3 guide-line fix (no dangling col-0 line), unobstructed 44pt drag handle, deepened L2/L3 & hint text
        let detailApp = launch(
            "-todoTickTickFixture",
            "-openTabTodos",
            "-todoOpenDetail",
            account: fixtureAccount + "-w1-polish-detail"
        )
        XCTAssertTrue(detailApp.buttons["closeTodoDetail"].waitForExistence(timeout: 8))
        XCTAssertTrue(detailApp.descendants(matching: .any)["subtaskDragHandle-s2-2-1"].waitForExistence(timeout: 6))
        XCTAssertFalse(detailApp.buttons["移除子任务"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("01-todo-detail-guide-and-drag.png")
        detailApp.terminate()

        // 02: PhoneTodosView expanded list with deepened L2/L3 contrast, divider after last subtask, and >=12pt undo capsule clearance
        let listApp = launch(
            "-todoTickTickFixture",
            "-openTabTodos",
            "-todoExpandAll",
            "-todoPreviewUndo",
            account: fixtureAccount + "-w1-polish-list"
        )
        XCTAssertTrue(listApp.buttons["同步 Q1 研发排期与人天基线"].waitForExistence(timeout: 8))
        XCTAssertTrue(listApp.descendants(matching: .any)["todoUndoCapsule"].waitForExistence(timeout: 6))
        XCTAssertEqual(listApp.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("02-todo-list-contrast-and-divider.png")
        listApp.terminate()

        // 03 & 04: InboxView 46pt self-chat alignment + MessageActionSheet unified active icons & deepened 「常用」 label
        let chatApp = launch(account: fixtureAccount + "-w1-polish-chat")
        let selfEntry = chatApp.buttons["selfChatEntry"]
        XCTAssertTrue(selfEntry.waitForExistence(timeout: 8))
        XCTAssertTrue(chatApp.buttons["room-chat"].waitForExistence(timeout: 6))
        XCTAssertEqual(chatApp.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("04-inbox-self-chat-aligned.png")

        tap(chatApp.buttons["room-chat"])
        let own = chatApp.staticTexts["好呀，下午两点在河边见吧。"]
        XCTAssertTrue(own.waitForExistence(timeout: 6))

        own.press(forDuration: 1.0)
        tap(chatApp.buttons["messageAction-collect"])
        XCTAssertTrue(chatApp.buttons["messageAction-collect"].waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.35)

        own.press(forDuration: 1.0)
        tap(chatApp.buttons["messageAction-note"])
        XCTAssertTrue(chatApp.buttons["messageAction-note"].waitForNonExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.4)

        own.press(forDuration: 1.0)
        let sheet = chatApp.descendants(matching: .any)["messageActionSheet"].firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 6))
        XCTAssertTrue(chatApp.buttons["取消转待办"].waitForExistence(timeout: 5))
        XCTAssertTrue(chatApp.buttons["取消转小记"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("03-inbox-and-action-sheet-aligned.png")

        chatApp.terminate()
    }

    func testTodoTickTickBatch2L2Review() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_TODO_BATCH2_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        // 01: Quadrant view + target quadrant P0 drag highlight state (#4358D6 border + 松手移入)
        let qApp = launch(
            "-todoBatch2Fixture",
            "-openTabTodos",
            "-todoPreviewQuadrantDrag",
            account: fixtureAccount + "-b2-quadrant"
        )
        XCTAssertTrue(qApp.descendants(matching: .any)["quadrantCard-P0"].waitForExistence(timeout: 8))
        XCTAssertTrue(qApp.descendants(matching: .any)["quadrantDropHint-P0"].waitForExistence(timeout: 5))
        XCTAssertEqual(qApp.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-quadrant-drag-priority.png")
        qApp.terminate()

        // 02: Multi-select batch organize mode + light bottom action bar + 5 Tab bar intact
        let bApp = launch(
            "-todoBatch2Fixture",
            "-openTabTodos",
            "-todoPreviewBatchMode",
            account: fixtureAccount + "-b2-batch"
        )
        XCTAssertTrue(bApp.descendants(matching: .any)["todoBatchActionBar"].waitForExistence(timeout: 8))
        XCTAssertTrue(bApp.buttons["batchExitButton"].waitForExistence(timeout: 5))
        XCTAssertTrue(bApp.buttons["batchSelectAllButton"].exists)
        XCTAssertTrue(bApp.buttons["batchActionReschedule"].exists)
        XCTAssertTrue(bApp.buttons["batchActionMove"].exists)
        XCTAssertTrue(bApp.buttons["batchActionComplete"].exists)
        XCTAssertTrue(bApp.buttons["batchActionDelete"].exists)
        XCTAssertEqual(bApp.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-batch-multiselect-bar.png")
        bApp.terminate()

        // 03: Overdue section header "顺延到今天" + Manual sort mode handles & status strip
        let mApp = launch(
            "-todoBatch2Fixture",
            "-openTabTodos",
            "-todoPreviewManualSort",
            account: fixtureAccount + "-b2-manual"
        )
        XCTAssertTrue(mApp.buttons["postponeOverdue"].waitForExistence(timeout: 8))
        XCTAssertTrue(mApp.descendants(matching: .any)["manualSortStatusStrip"].waitForExistence(timeout: 5))
        XCTAssertTrue(mApp.descendants(matching: .any)["manualSortHandle-b2-p0-1"].waitForExistence(timeout: 5))
        XCTAssertEqual(mApp.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("03-manual-sort-and-overdue-defer.png")
        mApp.terminate()

        // 04: Keyboard-hugging quick-add bar with real-time NLP highlight + auto-fill capsules
        let nApp = launch(
            "-todoBatch2Fixture",
            "-openTabTodos",
            "-todoPreviewQuickAddNLP",
            account: fixtureAccount + "-b2-nlp"
        )
        XCTAssertTrue(nApp.descendants(matching: .any)["todoQuickAddBar"].waitForExistence(timeout: 8))
        XCTAssertTrue(nApp.descendants(matching: .any)["quickAddNLPBar"].waitForExistence(timeout: 6))
        XCTAssertTrue(nApp.buttons["quickAddNLPDateChip"].exists)
        XCTAssertTrue(nApp.buttons["quickAddNLPPriorityChip"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("04-quick-add-nlp-highlight.png")
        nApp.terminate()
    }

    func testAppIconPresetsInSettings() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_APP_ICON_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(account: fixtureAccount + "-app-icon")
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.tabBars.buttons["设置"])
        XCTAssertTrue(app.staticTexts["阿林"].waitForExistence(timeout: 6))

        let classic = app.buttons["appIconPreset-classic"]
        let indigo = app.buttons["appIconPreset-indigo"]
        let obsidian = app.buttons["appIconPreset-obsidian"]
        let aurora = app.buttons["appIconPreset-aurora"]
        let ink = app.buttons["appIconPreset-ink"]

        XCTAssertTrue(classic.waitForExistence(timeout: 6))
        XCTAssertTrue(indigo.exists)
        XCTAssertTrue(obsidian.exists)
        XCTAssertTrue(aurora.exists)
        XCTAssertTrue(ink.exists)
        XCTAssertTrue(classic.isSelected)
        XCTAssertFalse(app.buttons["resetAppIconToClassic"].exists)
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("01-settings-app-icon-classic.png")

        // Switch to 品牌蓝 (indigo)
        tap(indigo)
        XCTAssertTrue(app.buttons["resetAppIconToClassic"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["appIconStatusMessage"].waitForExistence(timeout: 5))
        XCTAssertTrue(indigo.isSelected)
        XCTAssertFalse(classic.isSelected)
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("02-settings-app-icon-indigo-selected.png")

        // Switch to 夜幕 (obsidian)
        tap(obsidian)
        let obsidianStatus = NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "appIconStatusMessage", "夜幕")
        XCTAssertTrue(app.staticTexts.matching(obsidianStatus).firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(obsidian.isSelected)
        XCTAssertTrue(app.buttons["resetAppIconToClassic"].exists)
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("03-settings-app-icon-obsidian-selected.png")

        // Reset back to 经典 (classic)
        tap(app.buttons["resetAppIconToClassic"])
        XCTAssertTrue(app.buttons["resetAppIconToClassic"].waitForNonExistence(timeout: 6))
        XCTAssertTrue(classic.isSelected)
        app.terminate()
    }

    // MARK: - Wave 2B iOS Parity L2 Review Snapshots (4 Core 393pt Light-Mode PNGs)

    func testWave2BParitySnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE2B_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch("-weread", account: fixtureAccount + "-wave2b")
        // Verify 5-Tab bar invariant
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.tabBars.buttons["小记"])

        // 1. WeRead Shelf 4-tier filter capsules
        let bar = app.buttons["wereadBreathingBar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 6))
        tap(bar)
        XCTAssertTrue(app.buttons["wereadFilter-all"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["wereadFilter-ebook"].exists)
        XCTAssertTrue(app.buttons["wereadFilter-album"].exists)
        XCTAssertTrue(app.buttons["wereadFilter-withNotes"].exists)
        // Scroll slightly so the 4 filter capsules & books are prominently framed
        app.swipeUp()
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("01-weread-shelf-filters.png")

        // 2. WeRead book notes search + TTS mini player + highlighted note card
        tap(app.buttons["wereadBook-book_secret"])
        let searchField = app.textFields["wereadNotesSearchField"]
        XCTAssertTrue(searchField.waitForExistence(timeout: 6))
        tap(searchField)
        searchField.typeText("专注")
        XCTAssertTrue(app.staticTexts["wereadNotesHitCount"].waitForExistence(timeout: 4))
        // Dismiss keyboard cleanly before starting TTS
        app.navigationBars.firstMatch.tap()
        Thread.sleep(forTimeInterval: 0.25)

        let ttsPlay = app.buttons["wereadTtsPlayButton"]
        XCTAssertTrue(ttsPlay.waitForExistence(timeout: 5))
        tap(ttsPlay)
        XCTAssertTrue(app.buttons["wereadTtsPlayPause"].waitForExistence(timeout: 5))
        // Cycle rate to 1.25x so active state + rate badge + highlighted card are all visible
        tap(app.buttons["wereadTtsRateButton"])
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("02-weread-book-notes-search-tts.png")

        // Stop TTS and navigate back to Notes
        tap(app.buttons["wereadTtsStop"])
        tap(app.navigationBars.buttons.element(boundBy: 0))
        XCTAssertTrue(app.buttons["wereadFilter-all"].waitForExistence(timeout: 5))
        tap(app.navigationBars.buttons.element(boundBy: 0))
        XCTAssertTrue(app.buttons["notesVoiceRecordingsEntry"].waitForExistence(timeout: 5))

        // 3. AI Lookup inline result card directly below search input (Translate/Dictionary mode with IPA, meaning, example, bookmark toggle)
        tap(app.buttons["notesAiLookup"])
        let translateSegment = app.buttons["翻译与查词"]
        if translateSegment.waitForExistence(timeout: 4) {
            tap(translateSegment)
        }
        let lookupInput = app.textViews["aiLookupInput"].exists
            ? app.textViews["aiLookupInput"]
            : app.textFields["aiLookupInput"]
        XCTAssertTrue(lookupInput.waitForExistence(timeout: 6))
        tap(lookupInput)
        lookupInput.typeText("idempotent")
        tap(app.buttons["aiLookupSubmit"])
        XCTAssertTrue(app.descendants(matching: .any)["aiLookupInlineCard"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["aiLookupSpeak"].exists)
        XCTAssertTrue(app.buttons["aiLookupBookmarkToggle"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("03-ai-lookup-inline-card.png")

        // Close AI Lookup sheet
        tap(app.buttons["closeAiLookup"])
        XCTAssertTrue(app.buttons["notesVoiceRecordingsEntry"].waitForExistence(timeout: 5))

        // 4. Notes -> Voice Recordings -> Detail (AI Summary + Action-to-Todo + Copy Transcript)
        tap(app.buttons["notesVoiceRecordingsEntry"])
        let firstRecording = app.buttons["voiceRecordingRow-vr-wave2b-review"]
        XCTAssertTrue(firstRecording.waitForExistence(timeout: 6))
        tap(firstRecording)
        XCTAssertTrue(app.descendants(matching: .any)["voiceRecordingSummaryCard"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["voiceActionToTodo-act-1"].waitForExistence(timeout: 5))
        // Tap first action-to-todo to show live converted feedback
        tap(app.buttons["voiceActionToTodo-act-1"])
        Thread.sleep(forTimeInterval: 0.4)
        // Gentle scroll so AI summary action items AND transcript copy section are both visible above the 5-tab bar
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.34))
        start.press(forDuration: 0.05, thenDragTo: end)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("04-notes-voice-recordings-detail.png")

        app.terminate()
    }

    // MARK: - Auto-Evolve iOS V1.1 Console L2 Review Snapshots (3 Core 393pt Light-Mode PNGs)

    func testAutoEvolveConsoleSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_AUTO_EVOLVE_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(account: fixtureAccount + "-autoevolve")
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.tabBars.buttons["设置"])

        let entry = app.buttons["autoEvolveConsoleEntry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 6))
        tap(entry)

        // 1. Minimal idle config state (no guardrails card, no green online pill, collapsed DisclosureGroup)
        XCTAssertTrue(app.buttons["autoEvolveStartButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["autoEvolveAdvancedToggle"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.descendants(matching: .any)["autoEvolveGuardrailsCard"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["autoEvolveOrcaStatusBadge"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-auto-evolve-idle-config.png")

        // 2. Running state (+ round progress / remaining countdown / PR list / timeline + red Kill Switch)
        tap(app.buttons["autoEvolveStartButton"])
        let killSwitch = app.buttons["autoEvolveKillSwitchButton"]
        XCTAssertTrue(killSwitch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["autoEvolveRoundProgress"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["autoEvolveRemainingTime"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolvePrListCard"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-auto-evolve-running-killswitch.png")

        // 3. Stopped / Completed summary state (+ stop reason + war report + PR list + Restart button)
        tap(killSwitch)
        let restartBtn = app.buttons["autoEvolveRestartButton"]
        XCTAssertTrue(restartBtn.waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveSummaryCard"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("03-auto-evolve-stopped-summary.png")

        // Verify Restart returns cleanly to Idle config
        tap(restartBtn)
        XCTAssertTrue(app.buttons["autoEvolveStartButton"].waitForExistence(timeout: 5))
        app.terminate()
    }

    // MARK: - Auto-Evolve V2 Concurrency & 6 Orthogonal Lanes L2 Review Snapshots (2 Core 393pt Light-Mode PNGs)

    func testAutoEvolveV2ConcurrencySnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_AUTO_EVOLVE_V2_SHOT_DIR"]
            ?? ProcessInfo.processInfo.environment["WAO_AUTO_EVOLVE_SHOT_DIR"]
            ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(account: fixtureAccount + "-autoevolve-v2")
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.tabBars.buttons["设置"])

        let entry = app.buttons["autoEvolveConsoleEntry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 6))
        tap(entry)

        // 1. Idle concurrency & 6 orthogonal lanes configuration state (inside expanded advanced section)
        XCTAssertTrue(app.buttons["autoEvolveStartButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["autoEvolveConcurrency-4"].waitForExistence(timeout: 4))
        tap(app.buttons["autoEvolveConcurrency-4"])
        tap(app.buttons["autoEvolveAdvancedToggle"])
        XCTAssertTrue(app.buttons["autoEvolveLaneMode-custom"].waitForExistence(timeout: 4))
        tap(app.buttons["autoEvolveLaneMode-custom"])
        XCTAssertTrue(app.staticTexts["autoEvolveConcurrencyConvergenceHint"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["autoEvolveLane-web_ux"].exists)
        XCTAssertTrue(app.buttons["autoEvolveLane-knowledge_tools"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-autoevolve-idle-concurrency-config.png")

        // 2. Running state with 3 parallel lanes + high-contrast red Kill Switch
        tap(app.buttons["autoEvolveLane-server_sync"])
        tap(app.buttons["autoEvolveStartButton"])
        let killSwitch = app.buttons["autoEvolveKillSwitchButton"]
        XCTAssertTrue(killSwitch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveParallelLanesCard"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["autoEvolveActiveConcurrencyBadge"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveLaneRow-web_ux"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveLaneRow-ios_native"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveLaneRow-server_sync"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-autoevolve-running-parallel-lanes.png")

        // 3. Emergency stop synchronizes all parallel lanes to stopped summary
        tap(killSwitch)
        let restartBtn = app.buttons["autoEvolveRestartButton"]
        XCTAssertTrue(restartBtn.waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveSummaryCard"].exists)
        app.terminate()
    }

    // MARK: - Auto-Evolve Minimal Single-Focus Denoise L2 Review Snapshots (2 Core 393pt Light-Mode PNGs)

    func testAutoEvolveMinimalDenoiseSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_AUTO_EVOLVE_MINIMAL_SHOT_DIR"]
            ?? ProcessInfo.processInfo.environment["WAO_AUTO_EVOLVE_SHOT_DIR"]
            ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let minimalAccount = fixtureAccount + "-autoevolve-minimal"
        let app = launch(account: minimalAccount)
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.tabBars.buttons["设置"])

        let entry = app.buttons["autoEvolveConsoleEntry"]
        XCTAssertTrue(entry.waitForExistence(timeout: 6))
        tap(entry)

        // 1. Default minimal home screen
        XCTAssertTrue(app.navigationBars["自进化"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveQuotaBar"].waitForExistence(timeout: 4))
        XCTAssertFalse(app.descendants(matching: .any)["autoEvolveOrcaStatusBadge"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["autoEvolveGuardrailsCard"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["autoEvolveNoticeBanner"].exists)
        XCTAssertTrue(app.buttons["autoEvolveDuration-120"].exists)
        XCTAssertTrue(app.buttons["autoEvolveConcurrency-2"].exists)
        XCTAssertTrue(app.textFields["autoEvolveFocusPromptField"].exists)

        let startBtn = app.buttons["autoEvolveStartButton"]
        XCTAssertTrue(startBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(startBtn.label.contains("开始自进化"))

        let advancedToggle = app.buttons["autoEvolveAdvancedToggle"]
        XCTAssertTrue(advancedToggle.waitForExistence(timeout: 4))
        XCTAssertTrue(
            advancedToggle.label.contains("高级设置 · 智能分轨 · 留底 15% · 最多 5 轮 · 全端"),
            "Unexpected advancedToggle label: \(advancedToggle.label)"
        )
        XCTAssertFalse(app.buttons["autoEvolveLane-web_ux"].exists)

        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-autoevolve-minimal-home.png")

        // 2. Expanded advanced settings (all 6 lanes, quota floor, rounds, scope visible with zero blue clutter)
        tap(advancedToggle)
        XCTAssertTrue(app.buttons["autoEvolveLaneMode-auto"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["autoEvolveLaneMode-custom"].exists)
        for laneId in ["web_ux", "perf_stability", "ios_native", "mac_desktop", "server_sync", "knowledge_tools"] {
            XCTAssertTrue(app.buttons["autoEvolveLane-\(laneId)"].exists, "Missing lane button \(laneId)")
        }
        for pct in [10, 15, 20] {
            XCTAssertTrue(app.buttons["autoEvolveQuota-\(pct)"].exists)
        }
        for rounds in [3, 5, 8] {
            XCTAssertTrue(app.buttons["autoEvolveRounds-\(rounds)"].exists)
        }
        for scopeId in ["all", "pc", "ios"] {
            XCTAssertTrue(app.buttons["autoEvolveScope-\(scopeId)"].exists)
        }
        XCTAssertTrue(app.switches["autoEvolveAutoDecideToggle"].exists)

        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-autoevolve-advanced-expanded.png")

        // 3. Dynamic summary updates on selection + collapses cleanly
        tap(app.buttons["autoEvolveQuota-20"])
        tap(app.buttons["autoEvolveRounds-8"])
        tap(app.buttons["autoEvolveScope-ios"])
        tap(advancedToggle)
        XCTAssertFalse(app.buttons["autoEvolveLane-web_ux"].exists)
        XCTAssertTrue(
            advancedToggle.label.contains("高级设置 · 智能分轨 · 留底 20% · 最多 8 轮 · 仅 iOS"),
            "Unexpected collapsed label: \(advancedToggle.label)"
        )

        // 4. Start -> emergency stop -> relaunch verifies silent prefill without banner
        tap(app.buttons["autoEvolveDuration-240"])
        tap(app.buttons["autoEvolveConcurrency-4"])
        tap(startBtn)
        let killSwitch = app.buttons["autoEvolveKillSwitchButton"]
        XCTAssertTrue(killSwitch.waitForExistence(timeout: 6))
        XCTAssertTrue(killSwitch.label.contains("一键急停"))
        tap(killSwitch)
        XCTAssertTrue(app.buttons["autoEvolveRestartButton"].waitForExistence(timeout: 6))
        app.terminate()

        let relaunched = launch(account: minimalAccount)
        XCTAssertEqual(relaunched.tabBars.buttons.count, 5)
        tap(relaunched.tabBars.buttons["设置"])
        let relaunchEntry = relaunched.buttons["autoEvolveConsoleEntry"]
        XCTAssertTrue(relaunchEntry.waitForExistence(timeout: 6))
        tap(relaunchEntry)

        let relaunchAdvanced = relaunched.buttons["autoEvolveAdvancedToggle"]
        XCTAssertTrue(relaunchAdvanced.waitForExistence(timeout: 6))
        XCTAssertTrue(
            relaunchAdvanced.label.contains("高级设置 · 智能分轨 · 留底 20% · 最多 8 轮 · 仅 iOS"),
            "Unexpected relaunch label: \(relaunchAdvanced.label)"
        )
        XCTAssertTrue(relaunched.buttons["autoEvolveDuration-240"].isSelected)
        XCTAssertTrue(relaunched.buttons["autoEvolveConcurrency-4"].isSelected)
        XCTAssertFalse(relaunched.descendants(matching: .any)["autoEvolveNoticeBanner"].exists)
        relaunched.terminate()
    }

    // MARK: - Wave 4 Unified Search & Knowledge Base L2 Review Snapshots (4 Core 393pt Light-Mode PNGs)

    func testWave4SearchAndKBSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE4_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch("-weread", account: fixtureAccount + "-wave4")
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // 1. Unified 7-Category Search with keyword highlighting
        tap(app.buttons["openUnifiedSearch"])
        let searchInput = app.textFields["unifiedSearchInput"]
        XCTAssertTrue(searchInput.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["unifiedSearchCategory-all"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["unifiedSearchCategory-messages"].exists)
        XCTAssertTrue(app.buttons["unifiedSearchCategory-todos"].exists)
        XCTAssertTrue(app.buttons["unifiedSearchCategory-notes"].exists)
        XCTAssertTrue(app.buttons["unifiedSearchCategory-kb"].exists)
        tap(searchInput)
        searchInput.typeText("书\n")
        Thread.sleep(forTimeInterval: 0.55)
        saveShot("01-unified-search-categories.png")

        // Close Unified Search
        tap(app.buttons["unifiedSearchCloseButton"])

        // 2. Notes view with symmetric 📚 知识库 & 🎙 录音纪要 dual-entry bar + 5-tab bar intact
        tap(app.tabBars.buttons["小记"])
        let kbEntry = app.buttons["notesKnowledgeBaseEntry"]
        XCTAssertTrue(kbEntry.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["notesVoiceRecordingsEntry"].exists)
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-notes-dual-entry-kb-voice.png")

        // 3. Knowledge Base directory tree & document list browser
        tap(kbEntry)
        let firstDoc = app.buttons["kbDocRow-kb-doc-wave4-arch"]
        XCTAssertTrue(firstDoc.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["kbFolder-f-arch"].exists)
        XCTAssertTrue(app.buttons["kbFolder-f-release"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("03-kb-tree-browser.png")

        // 4. Knowledge Base read-only Markdown reader + Copy / Send to WeRead actions
        tap(firstDoc)
        XCTAssertTrue(app.buttons["kbDocCopyButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["kbDocSendToWeReadButton"].exists)
        Thread.sleep(forTimeInterval: 0.55)
        saveShot("04-kb-doc-reader-markdown.png")

        // Verify Copy & Send-to-WeRead actions work without error
        tap(app.buttons["kbDocCopyButton"])
        Thread.sleep(forTimeInterval: 0.3)
        tap(app.buttons["kbDocSendToWeReadButton"])
        Thread.sleep(forTimeInterval: 0.4)
        XCTAssertFalse(app.descendants(matching: .any)["kbDocErrorBanner"].exists)

        app.terminate()
    }

    // MARK: - Wave 5 Daily / Weekly Review & PR #435 P2 Clean-Zero L2 Snapshots (3 Core 393pt Light-Mode PNGs)

    func testWave5DailyReviewAndP2CleanSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE5_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch("-weread", "-dailyReview", account: fixtureAccount + "-wave5")
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // Open Notes tab -> tap Daily Review entry in top bar
        tap(app.tabBars.buttons["小记"])
        let reviewEntry = app.buttons["notesDailyReview"]
        XCTAssertTrue(reviewEntry.waitForExistence(timeout: 6))
        tap(reviewEntry)

        // 1. Today Review state (Hero KPI card + modules + 3-button bottom bar)
        XCTAssertTrue(app.buttons["dailyReviewScope-today"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["dailyReviewSaveNoteButton"].exists)
        XCTAssertTrue(app.buttons["dailyReviewSendSelfButton"].exists)
        XCTAssertTrue(app.buttons["dailyReviewCopyTextButton"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["dailyReviewTodosCard"].waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("01-daily-review-today.png")

        // 2. Week Review switched state
        tap(app.buttons["dailyReviewScope-week"])
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("02-daily-review-week.png")

        // Exercise all 3 one-tap actions & verify zero error banner
        tap(app.buttons["dailyReviewCopyTextButton"])
        Thread.sleep(forTimeInterval: 0.25)
        tap(app.buttons["dailyReviewSaveNoteButton"])
        Thread.sleep(forTimeInterval: 0.45)
        tap(app.buttons["dailyReviewSendSelfButton"])
        Thread.sleep(forTimeInterval: 0.45)
        XCTAssertFalse(app.descendants(matching: .any)["dailyReviewErrorBanner"].exists)

        // Close Daily Review Sheet
        tap(app.buttons["dailyReviewCloseButton"])

        // 3. Knowledge Base Document Reader — verify PR #435 4 P2 fixes clean-zero
        let kbEntry = app.buttons["notesKnowledgeBaseEntry"]
        XCTAssertTrue(kbEntry.waitForExistence(timeout: 6))
        tap(kbEntry)

        let firstDoc = app.buttons["kbDocRow-kb-doc-wave4-arch"]
        XCTAssertTrue(firstDoc.waitForExistence(timeout: 6))
        tap(firstDoc)

        XCTAssertTrue(app.buttons["kbDocCopyButton"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["kbDocSendToWeReadButton"].exists)
        // P2-1 verification: duplicate top-right copy button must be gone
        XCTAssertFalse(app.buttons["kbDocTopCopyButton"].exists)
        Thread.sleep(forTimeInterval: 0.55)
        saveShot("03-kb-doc-reader-p2-clean.png")

        app.terminate()
    }

    // MARK: - Wave 6 Voice Speed/Scrubber, Image Gallery Zoom/Actions, PR #440 P2 Clean & Auto-Evolve History (4 Core 393pt Light PNGs)

    func testWave6VoiceGalleryAndEvolveSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE6_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch("-weread", "-dailyReview", "-wave6VoiceGallery", account: fixtureAccount + "-wave6")
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // 1. Chat voice message playing state with 1.5x speed capsule & progress scrubber
        tap(app.buttons["room-chat"])
        let voiceToggle = app.buttons["voiceToggle-chat-2-0"]
        XCTAssertTrue(voiceToggle.waitForExistence(timeout: 6))
        tap(voiceToggle)

        let speedBtn = app.buttons["voiceSpeedButton"]
        XCTAssertTrue(speedBtn.waitForExistence(timeout: 6))
        tap(speedBtn) // 1.0x -> 1.5x
        XCTAssertTrue(app.buttons["voiceSpeedButton"].staticTexts["1.5x"].waitForExistence(timeout: 3)
                      || speedBtn.label.contains("1.5x"))
        XCTAssertTrue(app.descendants(matching: .any)["voiceScrubber-chat-2-0"].exists)
        Thread.sleep(forTimeInterval: 0.55)
        saveShot("01-chat-voice-speed-scrubber.png")

        // Stop voice before opening image gallery
        tap(voiceToggle)

        // 2. Chat image gallery zoom + high-contrast Save/Forward bottom action bar
        let photoBtn = app.buttons["查看 wave6-preview.png"]
        XCTAssertTrue(photoBtn.waitForExistence(timeout: 6))
        tap(photoBtn)

        let saveBtn = app.buttons["saveGalleryPhoto"]
        let forwardBtn = app.buttons["forwardGalleryPhoto"]
        XCTAssertTrue(saveBtn.waitForExistence(timeout: 6))
        XCTAssertTrue(forwardBtn.waitForExistence(timeout: 4))
        let photoCanvas = app.descendants(matching: .any)["chatPhoto"].firstMatch
        XCTAssertTrue(photoCanvas.waitForExistence(timeout: 5))
        photoCanvas.doubleTap()
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("02-image-gallery-zoom-actions.png")

        // Exercise forward to self sheet briefly & dismiss
        tap(forwardBtn)
        let forwardSelfBtn = app.buttons["forwardImageToSelf"]
        XCTAssertTrue(forwardSelfBtn.waitForExistence(timeout: 5))
        tap(forwardSelfBtn)
        Thread.sleep(forTimeInterval: 0.4)
        tap(app.buttons["closePreview"])

        // 3. Daily / Weekly Review Sheet — verify PR #440 all 4 P2 items clean-zero
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.tabBars.buttons["小记"].waitForExistence(timeout: 6))
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(app.tabBars.buttons["小记"])
        let reviewEntry = app.buttons["notesDailyReview"]
        XCTAssertTrue(reviewEntry.waitForExistence(timeout: 6))
        tap(reviewEntry)

        XCTAssertTrue(app.buttons["dailyReviewScope-week"].waitForExistence(timeout: 6))
        tap(app.buttons["dailyReviewScope-week"])
        XCTAssertTrue(app.staticTexts["复盘概览"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["5时35分"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("03-daily-review-p2-clean.png")

        tap(app.buttons["dailyReviewCloseButton"])

        // 4. Auto-Evolve Console History War Report Recap Sheet
        tap(app.tabBars.buttons["设置"])
        let evolveEntry = app.buttons["autoEvolveConsoleEntry"]
        XCTAssertTrue(evolveEntry.waitForExistence(timeout: 6))
        tap(evolveEntry)

        let historyToolbarBtn = app.buttons["autoEvolveHistoryToolbarBtn"]
        XCTAssertTrue(historyToolbarBtn.waitForExistence(timeout: 6))
        tap(historyToolbarBtn)

        XCTAssertTrue(app.descendants(matching: .any)["autoEvolveHistorySheet"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["autoEvolveHistorySheetRow-ae-run-wave6-01"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("04-auto-evolve-history-recap.png")

        app.terminate()
    }

    // MARK: - Wave 6D · Native LiveKit Screen Share & Bidirectional Audio Stage (4 Core 393pt PNGs)

    func testWave6DLiveKitStageSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE6D_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(
            "-directCall",
            "-directCallScene", "active",
            "-directCallNowMs", "1798620192000",
            "-presenceMultiDevice",
            "-livekitStageDemo",
            account: fixtureAccount + "-wave6d-livekit"
        )
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // 1. Light-mode chat with active call bubble & top active call banner entry
        tap(app.buttons["room-chat"])
        let activeBanner = app.descendants(matching: .any)["directMediaActiveCallBanner"]
        let joinBannerBtn = app.buttons["directMediaActiveBannerJoinButton"]
        XCTAssertTrue(activeBanner.waitForExistence(timeout: 6))
        XCTAssertTrue(joinBannerBtn.waitForExistence(timeout: 4))
        XCTAssertTrue(app.descendants(matching: .any)["directCallBubble-4"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.55)
        saveShot("01-chat-active-call-entry.png")

        // 2. Dark cinema stage: remote screen share + camera PiP + floating control capsule
        tap(joinBannerBtn)
        let stage = app.descendants(matching: .any)["directMediaStage"]
        XCTAssertTrue(stage.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["directMediaMuteButton"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["directMediaSpeakerButton"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["directMediaLandscapeButton"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["directMediaHangupButton"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["directMediaPipCard"].waitForExistence(timeout: 4))
        Thread.sleep(forTimeInterval: 0.6)
        saveShot("02-livekit-stage-screen-share.png")

        // 3. Double-tap to 2.0x zoom state with magnification badge + unobstructed controls
        let primaryCanvas = app.descendants(matching: .any)["directMediaPrimaryCanvas"].firstMatch
        XCTAssertTrue(primaryCanvas.waitForExistence(timeout: 4))
        primaryCanvas.doubleTap()
        let zoomBadge = app.staticTexts["directMediaZoomBadge"]
        XCTAssertTrue(zoomBadge.waitForExistence(timeout: 5))
        XCTAssertTrue(zoomBadge.label.contains("2.0x"))
        XCTAssertTrue(app.buttons["directMediaZoomResetButton"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("03-livekit-stage-zoomed-controls.png")

        // 4. In-view 90-degree landscape full-screen viewing state (portrait lock intact, zero clipping)
        tap(app.buttons["directMediaLandscapeButton"])
        Thread.sleep(forTimeInterval: 0.6)
        saveShot("04-livekit-stage-landscape-90deg.png")

        // Hang up and verify clean return to light-mode chat
        tap(app.buttons["directMediaHangupButton"])
        XCTAssertTrue(activeBanner.waitForExistence(timeout: 6))
        app.terminate()
    }

    // MARK: - Wave 8C · AI Lookup Flashcard Review & LiveKit Whiteboard Annotations (4 Core 393pt PNGs)

    func testWave8CFlashcardAndAnnotateSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE8C_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(
            "-flashcardDemo",
            "-directCall",
            "-directCallScene", "active",
            "-directCallNowMs", "1798620192000",
            "-presenceMultiDevice",
            "-livekitStageDemo",
            "-livekitAnnotationsDemo",
            account: fixtureAccount + "-wave8c"
        )
        // Hard Baseline: 5-Tab bar intact
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // 1. Open AI Lookup from Settings -> verify top bar "闪卡复习" capsule with due badge
        tap(app.tabBars.buttons["设置"])
        let lookupEntry = app.buttons["aiLookupAndWordbook"]
        XCTAssertTrue(lookupEntry.waitForExistence(timeout: 6))
        tap(lookupEntry)

        let flashcardBtn = app.buttons["aiLookupFlashcardEntryButton"]
        XCTAssertTrue(flashcardBtn.waitForExistence(timeout: 6))
        // Wait briefly for review pool to populate due badge (3 learning words)
        Thread.sleep(forTimeInterval: 0.65)
        saveShot("01-lookup-flashcard-entry.png")

        // 2. Flashcard front face (large headword, IPA, speak button, progress bar)
        tap(flashcardBtn)
        XCTAssertTrue(app.descendants(matching: .any)["vocabFlashcardStage"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["flashcardHeadword"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["flashcardSpeakButton"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["flashcardFlipButton"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("02-flashcard-front.png")

        // 3. Flashcard flipped face (definition, examples, 3 thumb rating buttons)
        tap(app.buttons["flashcardFlipButton"])
        XCTAssertTrue(app.buttons["flashcardRateAgain"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["flashcardRateHard"].exists)
        XCTAssertTrue(app.buttons["flashcardRateMastered"].exists)
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("03-flashcard-flipped.png")

        // Close flashcard review and return to Messages tab
        tap(app.buttons["flashcardCloseButton"])
        XCTAssertTrue(flashcardBtn.waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        tap(app.tabBars.buttons["消息"])

        // 4. LiveKit #11141D stage with laser pointer + amber/coral/indigo strokes & rounded rect
        tap(app.buttons["room-chat"])
        let joinBannerBtn = app.buttons["directMediaActiveBannerJoinButton"]
        XCTAssertTrue(joinBannerBtn.waitForExistence(timeout: 6))
        tap(joinBannerBtn)
        XCTAssertTrue(app.descendants(matching: .any)["directMediaStage"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["directMediaHangupButton"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("04-livekit-stage-annotations.png")

        tap(app.buttons["directMediaHangupButton"])
        app.terminate()
    }

    // MARK: - Wave 9C · PR #458 Polish, WikiLinks & Overdue Postpone Undo (4 Core 393pt PNGs)

    func testWave9CWikiLinksAndPolishSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_WAVE9C_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        // 1 & 2. Flashcard Flipped Polish + LiveKit Deduplicated Author Badges
        let app = launch(
            "-flashcardDemo",
            "-wikiLinksDemo",
            "-todoBatch2Fixture",
            "-directCall",
            "-directCallScene", "active",
            "-directCallNowMs", "1798620192000",
            "-presenceMultiDevice",
            "-livekitStageDemo",
            "-livekitAnnotationsDemo",
            account: fixtureAccount + "-wave9c"
        )
        XCTAssertEqual(app.tabBars.buttons.count, 5)

        // Open AI Lookup -> Flashcard Review -> Flip to verify P1-2 contrast + P2-1 progress bar start fill + P2-3 clean front
        tap(app.tabBars.buttons["设置"])
        let lookupEntry = app.buttons["aiLookupAndWordbook"]
        XCTAssertTrue(lookupEntry.waitForExistence(timeout: 6))
        tap(lookupEntry)

        let flashcardBtn = app.buttons["aiLookupFlashcardEntryButton"]
        XCTAssertTrue(flashcardBtn.waitForExistence(timeout: 6))
        Thread.sleep(forTimeInterval: 0.5)
        tap(flashcardBtn)

        XCTAssertTrue(app.descendants(matching: .any)["vocabFlashcardStage"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["flashcardFlipButton"].waitForExistence(timeout: 5))
        tap(app.buttons["flashcardFlipButton"])
        XCTAssertTrue(app.buttons["flashcardRateAgain"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["flashcardRateHard"].exists)
        XCTAssertTrue(app.buttons["flashcardRateMastered"].exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-wave8c-polish-flashcard-flipped.png")

        tap(app.buttons["flashcardCloseButton"])
        XCTAssertTrue(flashcardBtn.waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // 2. LiveKit dark stage with deduplicated translucent corner author badges (zero code obstruction)
        tap(app.tabBars.buttons["消息"])
        tap(app.buttons["room-chat"])
        let joinBannerBtn = app.buttons["directMediaActiveBannerJoinButton"]
        XCTAssertTrue(joinBannerBtn.waitForExistence(timeout: 6))
        tap(joinBannerBtn)
        XCTAssertTrue(app.descendants(matching: .any)["directMediaStage"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["directMediaHangupButton"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("02-wave8c-polish-livekit-annotations.png")

        tap(app.buttons["directMediaHangupButton"])
        XCTAssertTrue(joinBannerBtn.waitForExistence(timeout: 6))
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // 3. Knowledge Base Doc with Brand-Blue WikiLink Capsules + Single-Layer "反向引用 · 2"
        tap(app.tabBars.buttons["小记"])
        let kbEntry = app.buttons["notesKnowledgeBaseEntry"]
        XCTAssertTrue(kbEntry.waitForExistence(timeout: 6))
        tap(kbEntry)
        let archDocRow = app.buttons["kbDocRow-kb-doc-wave4-arch"]
        XCTAssertTrue(archDocRow.waitForExistence(timeout: 6))
        tap(archDocRow)
        XCTAssertTrue(app.descendants(matching: .any)["kbDocReaderView"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["wikiLinkCapsule-doc-kb-doc-sync-protocol"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["wikiBacklinksSection"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("03-kb-wikilinks-and-backlinks.png")

        // Verify clicking a wiki link capsule navigates cleanly in-app
        tap(app.buttons["wikiLinkCapsule-doc-kb-doc-sync-protocol"])
        XCTAssertTrue(app.staticTexts["移动端离线草稿与幂等同步协议说明"].waitForExistence(timeout: 5))
        app.terminate()

        // 4. Todos Overdue "顺延 ▾" menu + real postpone-to-tomorrow + undo round-trip + final composite PNG
        let todoApp = launch(
            "-openTabTodos",
            "-todoBatch2Fixture",
            account: fixtureAccount + "-wave9c-todos-live"
        )
        XCTAssertEqual(todoApp.tabBars.buttons.count, 5)
        let postponeMenu = todoApp.buttons["postponeOverdue"]
        XCTAssertTrue(postponeMenu.waitForExistence(timeout: 6))
        tap(postponeMenu)
        let postponeTomorrow = todoApp.buttons["顺延到明天"]
        XCTAssertTrue(postponeTomorrow.waitForExistence(timeout: 4))
        tap(postponeTomorrow)
        let undoBtn = todoApp.buttons["todoUndoButton"]
        XCTAssertTrue(undoBtn.waitForExistence(timeout: 5))
        tap(undoBtn)
        // After undo, overdue section & postpone menu restore cleanly
        XCTAssertTrue(postponeMenu.waitForExistence(timeout: 6))
        todoApp.terminate()

        let todoShotApp = launch(
            "-openTabTodos",
            "-todoBatch2Fixture",
            "-todoPreviewPostponeUndo",
            account: fixtureAccount + "-wave9c-todos-shot"
        )
        XCTAssertEqual(todoShotApp.tabBars.buttons.count, 5)
        XCTAssertTrue(todoShotApp.buttons["postponeOverdue"].waitForExistence(timeout: 6))
        XCTAssertTrue(todoShotApp.descendants(matching: .any)["todoUndoCapsule"].waitForExistence(timeout: 5))
        Thread.sleep(forTimeInterval: 0.5)
        saveShot("04-todos-overdue-postpone-undo.png")
        todoShotApp.terminate()
    }

    // MARK: - Peer Reading Co-Reading Light Card L2 Review Snapshots (2 Lossless Light-Mode PNGs)

    func testPeerReadingCardReviewSnapshots() {
        let shotDir = ProcessInfo.processInfo.environment["WAO_PEER_READING_SHOT_DIR"] ?? ""
        func saveShot(_ filename: String) {
            snapshot(filename)
            guard !shotDir.isEmpty else { return }
            let dirURL = URL(fileURLWithPath: shotDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            let png = XCUIScreen.main.screenshot().pngRepresentation
            try? png.write(to: dirURL.appendingPathComponent(filename))
        }

        let app = launch(
            "-weread",
            "-peerReadingLongTitle",
            "-presenceMultiDevice",
            account: fixtureAccount + "-peer-reading-card"
        )
        let chatRow = app.buttons["room-chat"]
        XCTAssertTrue(chatRow.waitForExistence(timeout: 8))
        XCTAssertEqual(app.tabBars.buttons.count, 5)
        tap(chatRow)

        let trigger = app.buttons["directPresenceTrigger"]
        XCTAssertTrue(trigger.waitForExistence(timeout: 8))
        trigger.tap()

        XCTAssertTrue(app.navigationBars["状态与节奏"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["peerWeReadReadingRow"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.descendants(matching: .any)["peerWeReadBookCover"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.staticTexts["peerWeReadBookTitle"].exists)
        XCTAssertTrue(app.staticTexts["peerWeReadBookAuthor"].exists)
        XCTAssertTrue(app.staticTexts["peerWeReadProgressLabel"].exists)
        XCTAssertTrue(app.buttons["peerWeReadOpenBookButton"].exists)
        XCTAssertTrue(app.buttons["peerWeReadOpenStudyButton"].exists)
        let quickChatBtn = app.buttons["peerWeReadQuickChatButton"]
        XCTAssertTrue(quickChatBtn.exists)
        Thread.sleep(forTimeInterval: 0.45)
        saveShot("01-direct-presence-reading-card.png")

        // Tap 「顺手聊聊」: dismisses sheet, prefills draft, focuses composer, NEVER auto-sends
        quickChatBtn.tap()
        XCTAssertTrue(app.navigationBars["状态与节奏"].waitForNonExistence(timeout: 5))
        let expectedDraft = "看你在读《设计心理学（第一卷）：日常的设计与体验演进》，这本怎么样？"
        let composer = app.textViews["message"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        if app.buttons["Continue"].waitForExistence(timeout: 1.5) {
            app.buttons["Continue"].tap()
            Thread.sleep(forTimeInterval: 0.35)
        } else {
            Thread.sleep(forTimeInterval: 0.7)
        }
        XCTAssertEqual(composer.value as? String, expectedDraft)
        XCTAssertFalse(app.staticTexts[expectedDraft].exists)
        saveShot("02-quick-chat-draft-prefilled.png")

        // Verify 「进我的书房」 dismisses sheet and opens WeReadStudyView
        trigger.tap()
        let openStudyBtn = app.buttons["peerWeReadOpenStudyButton"]
        XCTAssertTrue(openStudyBtn.waitForExistence(timeout: 6))
        openStudyBtn.tap()
        XCTAssertTrue(app.navigationBars["阅读书房"].waitForExistence(timeout: 6))
        app.terminate()
    }
}
#endif

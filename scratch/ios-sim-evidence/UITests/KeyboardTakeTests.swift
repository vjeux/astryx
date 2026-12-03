// Copyright (c) Meta Platforms, Inc. and affiliates.

// Scratch evidence test. Never merged.
// Drives Mobile Safari on the iOS Simulator. An XCUITest tap (a HID touch at
// a coordinate) opens the planned surface, and another focuses the planned
// field, so the software keyboard comes up as it does for a finger. The test
// records the keyboard as XCUITest sees it, takes screenshots, and dismisses
// the keyboard with Safari's Done button when it shows one. The page harness
// reports what the page read. Each record prints as one `HARNESS-JSON` line.
import XCTest

final class KeyboardTakeTests: XCTestCase {
  private let env = ProcessInfo.processInfo.environment
  private var label: String { env["HARNESS_LABEL"] ?? "unknown" }
  private var openLabel: String { env["HARNESS_OPEN"] ?? "" }
  private var fieldLabel: String { env["HARNESS_FIELD"] ?? "" }

  private func record(_ step: String, _ fields: [String: Any]) {
    var body = fields
    body["label"] = label
    body["step"] = step
    if let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]),
      let text = String(data: data, encoding: .utf8)
    {
      print("HARNESS-JSON \(text)")
    }
  }

  private func frame(_ rect: CGRect) -> [Double] {
    [rect.minX, rect.minY, rect.width, rect.height].map { (Double($0) * 10).rounded() / 10 }
  }

  private func snap(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = "\(label)-\(name)"
    shot.lifetime = .keepAlways
    add(shot)
  }

  private func tapCenter(_ element: XCUIElement) {
    element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
  }

  /// Closes a Safari or keyboard tip that covers the page, and records it.
  private func closeTips(_ app: XCUIApplication, _ when: String) {
    for name in ["Close", "Not Now", "Continue"] {
      let button = app.buttons[name]
      if button.exists && button.isHittable {
        record("tip", ["when": when, "tapped": name])
        button.tap()
        sleep(1)
      }
    }
  }

  /// The planned field: a text view or a text field with the planned label.
  private func findField(_ app: XCUIApplication, timeout: TimeInterval) -> XCUIElement? {
    let predicate = NSPredicate(format: "label == %@", fieldLabel)
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      for query in [app.webViews.textViews, app.webViews.textFields] {
        let element = query.matching(predicate).firstMatch
        if element.exists { return element }
      }
      usleep(250_000)
    }
    return nil
  }

  /// Waits until `element`'s frame holds still for `quiet` seconds.
  private func waitForStill(_ element: XCUIElement, quiet: TimeInterval, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    var last = element.frame
    var since = Date()
    while Date() < deadline {
      usleep(100_000)
      let now = element.frame
      if now != last {
        last = now
        since = Date()
      } else if Date().timeIntervalSince(since) >= quiet {
        return true
      }
    }
    return false
  }

  /// The page harness's status line, when the accessibility tree shows it.
  private func statusLabel(_ app: XCUIApplication) -> String {
    let predicate = NSPredicate(
      format: "label BEGINSWITH %@ OR label BEGINSWITH %@", "HARNESS \(label)", "RESULT \(label)")
    let status = app.webViews.descendants(matching: .any).matching(predicate).firstMatch
    return status.exists ? status.label : ""
  }

  func testKeyboardTake() throws {
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.activate()
    let window = safari.windows.firstMatch
    sleep(2)
    closeTips(safari, "start")
    snap("0-start")

    if !openLabel.isEmpty {
      let open = safari.webViews.buttons.matching(NSPredicate(format: "label == %@", openLabel)).firstMatch
      XCTAssertTrue(open.waitForExistence(timeout: 60), "\(label): no '\(openLabel)' button")
      record("open", ["button": frame(open.frame)])
      tapCenter(open)
    }

    guard let field = findField(safari, timeout: 20) else {
      record("rest", ["error": "no field labelled \(fieldLabel)", "status": statusLabel(safari)])
      XCTFail("\(label): no field labelled \(fieldLabel)")
      return
    }
    // The harness moves the field to the bottom of its sheet once the sheet
    // stops moving; wait for the field to hold still after that.
    let still = waitForStill(field, quiet: 1.5, timeout: 15)
    record("rest", [
      "field": frame(field.frame), "window": frame(window.frame), "still": still,
      "status": statusLabel(safari),
    ])
    snap("1-rest")

    tapCenter(field)
    let keyboard = safari.keyboards.firstMatch
    let shown = keyboard.waitForExistence(timeout: 8)
    if shown { closeTips(safari, "keyboard") }
    let upStill = waitForStill(field, quiet: 1.5, timeout: 10)
    sleep(1)
    record("up", [
      "keyboardShown": shown,
      "keyboard": shown && keyboard.exists ? frame(keyboard.frame) : [],
      "field": frame(field.frame),
      "fieldHittable": field.isHittable,
      "still": upStill,
      "status": statusLabel(safari),
    ])
    snap("2-keyboard-up")

    // Safari's Done button dismisses the keyboard as a person would. Without
    // one, the harness blurs the field 20 s after its up reading settles (the
    // blurAfter query in drive.mjs), and the page logs it. So the wait for the
    // keyboard to hide is longer than that wait.
    var dismissedBy = "none"
    let done = safari.buttons.matching(NSPredicate(format: "label == %@", "Done")).firstMatch
    if shown && done.exists && done.isHittable {
      tapCenter(done)
      dismissedBy = "done"
    }
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: keyboard)
    let hidden = XCTWaiter().wait(for: [gone], timeout: dismissedBy == "done" ? 8 : 35) == .completed
    sleep(3)
    record("down", [
      "dismissedBy": dismissedBy,
      "keyboardHidden": hidden,
      "field": frame(field.frame),
      "status": statusLabel(safari),
    ])
    snap("3-keyboard-down")

    XCTAssertTrue(shown, "\(label): the software keyboard never showed")
    XCTAssertTrue(hidden, "\(label): the software keyboard never hid")
  }
}

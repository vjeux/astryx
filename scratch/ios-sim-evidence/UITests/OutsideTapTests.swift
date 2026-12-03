// Copyright (c) Meta Platforms, Inc. and affiliates.

// Scratch evidence test. Never merged.
// Outside-tap takes on Mobile Safari. An XCUITest tap (a HID touch at a
// coordinate) on the planned trigger opens the layer, as a finger does. Three
// more taps land on the page's "Beneath" button: while the layer enters, once
// the page reports that it has entered, and once the page reports that it has
// closed. The menu closes on the second tap; the alert closes with its close
// button. The page harness logs where each tap landed and what it reached.
// Each record prints as one `HARNESS-JSON` line.
import XCTest

final class OutsideTapTests: XCTestCase {
  private let env = ProcessInfo.processInfo.environment
  private var label: String { env["HARNESS_LABEL"] ?? "unknown" }
  private var openLabel: String { env["HARNESS_OPEN"] ?? "" }
  private var closeLabel: String { env["HARNESS_CLOSE"] ?? "" }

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

  /// Closes a Safari tip that covers the page, and records it.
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

  private func button(_ app: XCUIApplication, _ name: String) -> XCUIElement {
    app.webViews.buttons.matching(NSPredicate(format: "label == %@", name)).firstMatch
  }

  /// The page harness's status line: "HARNESS <label> <state> reached=<n>".
  private func status(_ app: XCUIApplication) -> String {
    let predicate = NSPredicate(format: "label BEGINSWITH %@", "HARNESS \(label) ")
    let line = app.webViews.descendants(matching: .any).matching(predicate).firstMatch
    return line.exists ? line.label : ""
  }

  /// Waits until the status line names `state`.
  private func waitForState(_ app: XCUIApplication, _ state: String, timeout: TimeInterval) -> (Bool, String) {
    let deadline = Date().addingTimeInterval(timeout)
    var last = ""
    while Date() < deadline {
      last = status(app)
      if last.hasPrefix("HARNESS \(label) \(state) ") { return (true, last) }
      usleep(100_000)
    }
    return (false, last)
  }

  func testOutsideTapTake() throws {
    let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
    safari.activate()
    sleep(2)
    closeTips(safari, "start")
    let (ready, readyStatus) = waitForState(safari, "closed", timeout: 60)
    let trigger = button(safari, openLabel)
    let beneath = button(safari, "Beneath")
    XCTAssertTrue(trigger.waitForExistence(timeout: 30), "\(label): no '\(openLabel)' button")
    XCTAssertTrue(beneath.waitForExistence(timeout: 30), "\(label): no Beneath button")
    // The Beneath button's center as a point on the screen, read at rest: an
    // open layer, its shield or a modal's inert page can hide the button from
    // the accessibility tree later, and the taps still land on that point.
    let box = beneath.frame
    let point = safari.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
      .withOffset(CGVector(dx: box.midX, dy: box.midY))
    record("rest", [
      "ready": ready, "status": readyStatus, "trigger": frame(trigger.frame), "beneath": frame(box),
    ])
    snap("0-rest")

    trigger.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    // (a) While the layer enters. The page lengthens the entrance, so a tap
    // about 1 s after the open lands inside it; the page logs where it landed.
    sleep(1)
    point.tap()
    record("a", ["status": status(safari)])
    snap("1-a-entering")

    // (b) Just after the entrance ends.
    let (entered, enteredStatus) = waitForState(safari, "entered", timeout: 30)
    if entered { point.tap() }
    sleep(1)
    record("b", ["entered": entered, "statusBefore": enteredStatus, "status": status(safari)])
    snap("2-b-entered")

    // The menu closes on the tap at (b). The alert closes with its button.
    var closedBy = "b"
    if !closeLabel.isEmpty {
      let close = button(safari, closeLabel)
      if close.waitForExistence(timeout: 10) {
        close.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        closedBy = closeLabel
      } else {
        closedBy = "none"
      }
    }
    let (closed, closedStatus) = waitForState(safari, "closed", timeout: 30)
    // (c) After the layer has closed.
    if closed { point.tap() }
    sleep(2)
    record("c", ["closed": closed, "closedBy": closedBy, "statusBefore": closedStatus, "status": status(safari)])
    snap("3-c-closed")

    XCTAssertTrue(ready, "\(label): the page never reported a closed layer at rest")
    XCTAssertTrue(entered, "\(label): the page never reported that the layer entered")
    XCTAssertTrue(closed, "\(label): the page never reported that the layer closed")
  }
}

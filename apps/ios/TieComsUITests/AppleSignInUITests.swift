import XCTest

/// Layout/consent only against a closed local port. This does not authenticate an Apple Account.
final class AppleSignInUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    func testAppleIsNativeVisibleAndEquivalentOnLoginAndSignup() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-TCApiURL", "http://127.0.0.1:9", "-TCResetSession", "YES", "-TCNoSplash", "YES",
            "-TCNoPushPrompt", "YES", "-TCResetLanguage", "YES", "-AppleLanguages", "(es)", "-AppleLocale", "es_CO"]
        app.launch()
        let apple = app.buttons["login.sso.apple"]
        let google = app.buttons["login.sso.google"]
        XCTAssertTrue(apple.waitForExistence(timeout: 15))
        XCTAssertTrue(google.exists)
        // Entrar no pide marcar nada: los botones sirven desde el principio.
        XCTAssertTrue(apple.isEnabled)
        XCTAssertTrue(google.isEnabled)
        XCTAssertEqual(app.switches.count, 0)
        XCTAssertEqual(apple.frame.height, google.frame.height, accuracy: 1)
        XCTAssertEqual(apple.frame.width, google.frame.width, accuracy: 2)
        XCTAssertLessThan(apple.frame.minY, google.frame.minY)
        shot("apple-login")
        let create = app.buttons["login.createAccount"]
        if !create.isHittable { app.swipeUp() }
        create.tap()
        let signupApple = app.buttons["signup.sso.apple"]
        XCTAssertTrue(signupApple.waitForExistence(timeout: 8))
        XCTAssertTrue(signupApple.isEnabled)
        XCTAssertEqual(app.switches.count, 0)
        XCTAssertEqual(signupApple.frame.height, app.buttons["signup.sso.google"].frame.height, accuracy: 1)
        shot("apple-signup")
        // Crear la cuenta sí pide aceptar, una vez y al tocar el botón; cancelar deja todo como estaba.
        let company = app.textFields["signup.company"]
        company.tap()
        company.typeText("Prueba SAS")
        app.buttons["signup.sso.google"].tap()
        let accept = app.buttons["signup.acceptContinue"]
        XCTAssertTrue(accept.waitForExistence(timeout: 8))
        shot("apple-signup-terms")
        app.buttons["signup.acceptCancel"].tap()
        XCTAssertTrue(accept.waitForNonExistence(timeout: 8))
        XCTAssertTrue(app.buttons["signup.sso.google"].isEnabled)
        app.terminate()
    }

    private func shot(_ name: String) {
        let screenshot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let directory = ProcessInfo.processInfo.environment["TC_SHOTS"] {
            try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
        }
    }
}

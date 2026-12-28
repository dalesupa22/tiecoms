import XCTest

/// 1.7.7 (docs/CONTRATO-GG-CHAT-WA-INBOX.md): WhatsApp en Grupos/DMs, cabecera compacta, accesos con logo y gg en el chat,
/// contra un API LOCAL con DeepSeek falso. Fixture: grupos-fixture.mjs + `waGroupKey`/`waDmKey` (chats de WhatsApp sembrados
/// con inbox_place). `TEST_RUNNER_TC_FIXTURE_WAGG=/ruta.json`, capturas con `TEST_RUNNER_TC_SHOTS=/dir`.
final class WaGgUITests: XCTestCase {
    struct Fixture: Decodable {
        struct Person: Decodable { var email: String; var id: String }
        var apiUrl: String
        var password: String
        var a: Person
        var generalId: String
        var waGroupKey: String
        var waDmKey: String
    }

    override func setUp() { continueAfterFailure = false }

    private func fixture() throws -> Fixture {
        guard let path = ProcessInfo.processInfo.environment["TC_FIXTURE_WAGG"], !path.isEmpty else { throw XCTSkip("Sin TC_FIXTURE_WAGG") }
        let f = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        guard f.apiUrl.contains("localhost") || f.apiUrl.contains("127.0.0.1") else { throw XCTSkip("solo API local") }
        return f
    }

    private func shot(_ name: String) {
        let s = XCUIScreen.main.screenshot()
        let a = XCTAttachment(screenshot: s); a.name = name; a.lifetime = .keepAlways; add(a)
        if let dir = ProcessInfo.processInfo.environment["TC_SHOTS"], !dir.isEmpty {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? s.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    private func login(_ f: Fixture) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-TCApiURL", f.apiUrl, "-TCResetSession", "YES", "-TCNoSplash", "YES", "-TCNoPushPrompt", "YES",
                               "-TCNoAnimations", "YES", "-AppleLanguages", "(es)", "-AppleLocale", "es_CO", "-TCResetLanguage", "YES"]
        app.launch()
        let email = app.textFields["login.email"]
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline && !email.exists && !app.tabBars.firstMatch.exists { usleep(300_000) }
        if app.tabBars.firstMatch.exists && !email.exists { return app }
        XCTAssertTrue(email.waitForExistence(timeout: 2))
        email.tap(); email.typeText(f.a.email)
        let pw = app.secureTextFields["login.password"]
        pw.tap(); pw.typeText(f.password)
        app.buttons["login.submit"].tap()
        let notNow = app.buttons.matching(NSPredicate(format: "label IN %@", ["Not Now", "Ahora no"])).firstMatch
        if notNow.waitForExistence(timeout: 5) { notNow.tap() }
        if app.buttons["push.later"].waitForExistence(timeout: 2) { app.buttons["push.later"].tap() }
        return app
    }

    private func smallest(_ q: XCUIElementQuery) -> XCUIElement {
        q.allElementsBoundByIndex.min { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height } ?? q.firstMatch
    }

    func testWhatsAppInboxHeaderAndGgInChat() throws {
        let f = try fixture()
        let app = login(f)

        // 1. Grupos: «Recientes | Por empresa», los accesos con el logo de WhatsApp y la fila de WhatsApp mezclada con su
        //    contador verde.
        let waRow = app.buttons["wa.row.\(f.waGroupKey)"]
        XCTAssertTrue(waRow.waitForExistence(timeout: 25), "fila de WhatsApp en Grupos")
        XCTAssertTrue(app.buttons["grp.view.list"].isSelected, "empieza en Recientes")
        XCTAssertTrue(app.buttons["access.whatsapp"].waitForExistence(timeout: 10), "acceso con logo de WhatsApp")
        sleep(1)
        shot("01-grupos-lista")

        app.buttons["grp.view.tree"].tap()
        XCTAssertTrue(app.buttons["grp.view.tree"].isSelected, "Por empresa")
        XCTAssertTrue(app.descendants(matching: .any)["grp.section.whatsapp"].waitForExistence(timeout: 5), "WhatsApp en su propia tarjeta")
        sleep(1)
        shot("02-grupos-arbol")
        app.buttons["grp.view.list"].tap()

        // 2. Deslizar a la derecha: Fijar.
        waRow.swipeRight()
        let pin = app.buttons["swipe.pin.\(f.waGroupKey)"]
        XCTAssertTrue(pin.waitForExistence(timeout: 5), "deslizar = Fijar")
        shot("03-deslizar-fijar")
        pin.tap()
        sleep(2)
        shot("04-wa-fijado")

        // 3. Pulsación larga: Quitar de fijados · Mover a DMs · Sacar de mi lista principal.
        app.buttons["wa.row.\(f.waGroupKey)"].press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["wa.menu.moveDms"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["wa.menu.remove"].exists)
        shot("05-menu-fila-wa")
        XCTAssertTrue(app.buttons["wa.menu.pinWa"].exists, "los dos pines con nombre propio")
        app.buttons["wa.menu.pinMain"].tap() // quita el fijado de la pantalla principal
        sleep(1)

        // 4. DMs: el chat 1 a 1 fijado.
        app.tabBars.buttons["DMs"].tap()
        XCTAssertTrue(app.buttons["wa.row.\(f.waDmKey)"].waitForExistence(timeout: 10), "WhatsApp en DMs")
        sleep(1)
        shot("06-dms")

        // 5. Pantalla WhatsApp desde el acceso con logo: «Mover a mi lista principal».
        if let access = app.buttons.matching(identifier: "access.whatsapp").allElementsBoundByIndex.first(where: \.isHittable) {
            access.tap()
            // La pantalla abre en «Grupos» de WhatsApp: «Vecinos Edificio» no está en la bandeja.
            let vecinos = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Vecinos Edificio")).firstMatch
            if vecinos.waitForExistence(timeout: 10) {
                vecinos.press(forDuration: 1.0)
                if app.buttons["wa.inbox.move"].waitForExistence(timeout: 4) {
                    shot("07-wa-menu-mover")
                    app.buttons["wa.inbox.move"].tap()
                    XCTAssertTrue(app.buttons["wa.inbox.to.groups"].waitForExistence(timeout: 4))
                    shot("08-wa-submenu")
                    app.buttons["wa.inbox.to.groups"].tap()
                    sleep(1)
                }
            }
            let back = app.navigationBars.buttons.element(boundBy: 0)
            if back.exists { back.tap() }
            sleep(1)
        }

        // 6. Chat con gg: botón en el encabezado, hoja con saludo y pendientes, Responder por mí → borrador.
        if app.tabBars.buttons["Grupos"].exists { app.tabBars.buttons["Grupos"].tap() }
        sleep(1)
        shot("09-grupos-con-vecinos")
        let general = app.buttons["conv.row.\(f.generalId)"]
        XCTAssertTrue(general.waitForExistence(timeout: 10))
        general.tap()
        let ggButton = app.buttons["chat.gg"]
        XCTAssertTrue(ggButton.waitForExistence(timeout: 15), "píldora gg sobre la caja")
        sleep(1)
        shot("10-chat-boton-gg")
        // 7. Pulsación larga en un mensaje: el menú de siempre + «✨ Preguntar a gg» y «Seleccionar».
        // Se cierra el teclado y se busca la burbuja de Bruno.
        let q = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'msg.' AND label CONTAINS %@", "Movemos la mentoría"))
        let msg = q.allElementsBoundByIndex.first(where: \.isHittable) ?? q.allElementsBoundByIndex.first
        XCTAssertNotNil(msg, "mensaje de Bruno a la vista")
        if let msg {
            msg.press(forDuration: 1.2)
            XCTAssertTrue(app.buttons["menu.askGg"].waitForExistence(timeout: 5), "✨ Preguntar a gg en el menú")
            shot("15-menu-mensaje")
            app.buttons["menu.select"].tap()
            XCTAssertTrue(app.buttons["gg.select.ask"].waitForExistence(timeout: 5))
            shot("16-seleccion")
            app.buttons["gg.select.ask"].tap()
            let task = app.buttons["gg.suggest.task"]
            XCTAssertTrue(task.waitForExistence(timeout: 15), "sugerencias con casilla")
            task.tap()
            shot("17-sugerencias")
            app.buttons["gg.suggest.do"].tap()
            XCTAssertTrue(app.textViews["issue.titleField"].waitForExistence(timeout: 8) || app.textFields["issue.titleField"].waitForExistence(timeout: 2), "diálogo de tarea ya lleno")
            sleep(1)
            shot("18-tarea-prellenada")
            // Nada se crea sin confirmar: se cancela el diálogo.
            app.buttons.matching(NSPredicate(format: "label IN %@", ["Cancelar", "Cancel"])).firstMatch.tap()
            sleep(1)
        }

        // 8. gg de este chat.
        ggButton.tap()
        let allow = app.buttons.matching(identifier: "gg.consent.allow").firstMatch
        if allow.waitForExistence(timeout: 8) { shot("11-gg-permiso"); allow.tap() }
        XCTAssertTrue(app.descendants(matching: .any)["gg.input"].waitForExistence(timeout: 10), "hoja de gg")
        XCTAssertTrue(app.buttons["gg.chip.reply"].waitForExistence(timeout: 15), "chips de arranque")
        sleep(1)
        shot("12-gg-hoja")
        app.buttons.matching(identifier: "gg.chip.reply").firstMatch.tap()
        XCTAssertTrue(app.buttons["gg.useDraft.warm"].firstMatch.waitForExistence(timeout: 15), "3 borradores")
        sleep(1)
        shot("13-gg-responder-por-mi")
        // El historial sigue de otras veces: se usa el último.
        (app.buttons.matching(identifier: "gg.useDraft.warm").allElementsBoundByIndex.last(where: \.isHittable) ?? app.buttons["gg.useDraft.warm"].firstMatch).tap()
        XCTAssertTrue(app.otherElements["gg.draftBar"].waitForExistence(timeout: 8) || app.staticTexts["Borrador de gg"].exists, "borrador en el compositor")
        sleep(1)
        shot("14-borrador-en-compositor")

    }

    /// 2-oct-2026: gg en TODOS los chats y la cabecera sin cortes feos (nombre con «…», 📞 🎥 🔍 ⋯ y gg visibles).
    /// Fixture: grupos-fixture.mjs + `longGroup` (un grupo de nombre largo). `TEST_RUNNER_TC_FIXTURE_CABECERA=/ruta.json`.
    func testCabeceraConGgEnTodosLosChats() throws {
        struct F: Decodable { struct P: Decodable { var email: String }; var apiUrl: String; var password: String; var a: P; var generalId: String; var longGroup: String; var pagosId: String }
        guard let path = ProcessInfo.processInfo.environment["TC_FIXTURE_CABECERA"], !path.isEmpty else { throw XCTSkip("Sin TC_FIXTURE_CABECERA") }
        let f = try JSONDecoder().decode(F.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        guard f.apiUrl.contains("localhost") || f.apiUrl.contains("127.0.0.1") else { throw XCTSkip("solo API local") }
        let app = login(Fixture(apiUrl: f.apiUrl, password: f.password, a: .init(email: f.a.email, id: ""), generalId: f.generalId, waGroupKey: "", waDmKey: ""))
        for (name, id) in [("largo", f.longGroup), ("general", f.generalId), ("pagos", f.pagosId)] {
            if app.tabBars.buttons["Grupos"].exists { app.tabBars.buttons["Grupos"].tap() }
            let row = app.buttons["conv.row.\(id)"]
            if !row.waitForExistence(timeout: 6), app.tabBars.buttons["DMs"].exists { app.tabBars.buttons["DMs"].tap() }
            XCTAssertTrue(row.waitForExistence(timeout: 12), "fila del chat \(name)")
            row.tap()
            XCTAssertTrue(app.buttons["chat.gg"].waitForExistence(timeout: 10), "botón gg en \(name)")
            sleep(1); shot("cabecera-\(name)")
            XCTAssertTrue(app.buttons["chat.search"].exists, "buscar en \(name)")
            XCTAssertTrue(app.buttons["chat.menu"].exists, "⋯ en \(name)")
            XCTAssertTrue(app.buttons["call.start"].exists, "📞 en \(name)")
            let header = app.descendants(matching: .any)["chat.header"]
            XCTAssertTrue(header.exists, "nombre en \(name)")
            // El nombre no se monta sobre ‹ ni sobre los botones.
            let back = app.navigationBars.buttons.element(boundBy: 0)
            if back.exists { XCTAssertGreaterThanOrEqual(header.frame.minX, back.frame.maxX - 1, "nombre sobre ‹ en \(name)") }
            // 1.7.13: gg ya no está en la cabecera, sino abajo (píldora «✨ Preguntar a gg» sobre la caja).
            XCTAssertGreaterThan(app.buttons["chat.gg"].frame.minY, header.frame.maxY + 100, "gg abajo, no en la cabecera, en \(name)")
            XCTAssertLessThanOrEqual(header.frame.maxX, app.buttons["chat.search"].frame.minX + 1, "nombre sobre 🔍 en \(name)")
            if back.exists { back.tap() }
            sleep(1)
        }
    }

    /// 2-oct-2026: gg prepara la reunión y redacta el correo con el chat; nada se agenda ni se envía sin confirmar.
    /// Fixture: tools/fixtures/gg-acciones-fixture.mjs (API local + fake-mail.mjs MOCK). `TEST_RUNNER_TC_FIXTURE_GGACCIONES=/ruta.json`.
    func testGgAgendaYCorreoConConfirmacion() throws {
        struct F: Decodable { struct P: Decodable { var email: String }; var apiUrl: String; var fakeMail: String; var password: String; var a: P; var generalId: String }
        guard let path = ProcessInfo.processInfo.environment["TC_FIXTURE_GGACCIONES"], !path.isEmpty else { throw XCTSkip("Sin TC_FIXTURE_GGACCIONES") }
        let f = try JSONDecoder().decode(F.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        guard f.apiUrl.contains("localhost") || f.apiUrl.contains("127.0.0.1"), f.fakeMail.contains("localhost") else { throw XCTSkip("solo API local") }
        func sent() throws -> [[String: Any]] {
            let data = try Data(contentsOf: URL(string: "\(f.fakeMail)/sent")!)
            return (try JSONSerialization.jsonObject(with: data) as? [[String: Any]]) ?? []
        }
        let before = try sent().count
        let app = login(Fixture(apiUrl: f.apiUrl, password: f.password, a: .init(email: f.a.email, id: ""), generalId: f.generalId, waGroupKey: "", waDmKey: ""))
        if app.tabBars.buttons["Grupos"].exists { app.tabBars.buttons["Grupos"].tap() }
        let row = app.buttons["conv.row.\(f.generalId)"]
        if !row.waitForExistence(timeout: 8), app.tabBars.buttons["DMs"].exists { app.tabBars.buttons["DMs"].tap() }
        XCTAssertTrue(row.waitForExistence(timeout: 12), "fila del chat")
        row.tap()
        XCTAssertTrue(app.buttons["chat.gg"].waitForExistence(timeout: 10), "botón gg")
        app.buttons["chat.gg"].tap()
        func openFromGg(_ chip: String, _ menuItem: String) {
            let c = app.buttons[chip]
            if c.waitForExistence(timeout: 15) && c.isHittable { c.tap(); return }
            app.buttons["gg.menu"].tap()
            XCTAssertTrue(app.buttons[menuItem].waitForExistence(timeout: 5), menuItem)
            app.buttons[menuItem].tap()
        }

        // 1. Agendar: gg llena el formulario; nada se agenda (sin calendario conectado ni siquiera sale «Confirmar y agendar»).
        openFromGg("gg.chip.meeting", "gg.meeting.open")
        XCTAssertTrue(app.staticTexts["gg.meeting.notice"].waitForExistence(timeout: 20), "aviso de borrador de reunión")
        let title = app.descendants(matching: .any)["gg.meeting.title"]
        XCTAssertEqual(title.value as? String, "Revisión de la propuesta")
        XCTAssertTrue(app.descendants(matching: .any)["gg.meeting.invitee"].firstMatch.exists, "Beto como invitado del chat")
        XCTAssertTrue(app.staticTexts["Beto Ríos"].exists)
        XCTAssertEqual(app.descendants(matching: .any)["gg.meeting.emails"].value as? String, "jorge@cliente.com", "solo el correo escrito en el chat")
        XCTAssertTrue(app.descendants(matching: .any)["gg.meeting.missing"].firstMatch.exists, "aviso de quién falta")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Marta Gil")).firstMatch.exists, "no encontré a Marta")
        XCTAssertTrue((app.descendants(matching: .any)["gg.meeting.description"].value as? String ?? "").contains("https://docs.example.com/propuesta"), "enlace en la descripción")
        sleep(2); shot("gg-reunion-borrador")
        XCTAssertFalse(app.buttons["gg.meeting.create"].exists, "nada se agenda solo")
        // Quitar a Beto de los invitados.
        app.buttons["gg.meeting.invitee.remove"].firstMatch.tap()
        sleep(1); XCTAssertFalse(app.buttons["gg.meeting.invitee.remove"].exists, "Beto quitado")
        app.navigationBars.buttons[app.navigationBars.buttons["Cerrar"].exists ? "Cerrar" : "Close"].firstMatch.tap()

        // 2. Correo: borrador editable, aviso, validación, alerta de confirmación y envío una vez.
        openFromGg("gg.chip.mail", "gg.mail.open")
        XCTAssertTrue(app.staticTexts["gg.mail.notice"].waitForExistence(timeout: 20), "aviso de borrador de correo")
        XCTAssertTrue(app.descendants(matching: .any)["gg.mail.from"].firstMatch.exists, "Desde")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "@example.com")).firstMatch.exists, "Desde: el buzón conectado")
        let to = app.descendants(matching: .any)["gg.mail.to"]
        XCTAssertEqual(to.value as? String, "jorge@cliente.com", "solo correos escritos en el chat; hacker@malo.com no")
        XCTAssertTrue(app.descendants(matching: .any)["gg.mail.missing"].firstMatch.exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "No veo el correo de Marta Gil")).firstMatch.exists)
        XCTAssertEqual(app.descendants(matching: .any)["gg.mail.subject"].value as? String, "Propuesta para revisar")
        sleep(1); shot("gg-correo-borrador")
        let cc = app.descendants(matching: .any)["gg.mail.cc"]
        cc.tap(); cc.typeText("luis")
        app.buttons["gg.mail.send"].tap()
        sleep(1)
        // Si el toque solo cerró el teclado, un segundo toque.
        if !app.descendants(matching: .any)["gg.mail.validation"].firstMatch.exists && !app.alerts.firstMatch.exists { app.buttons["gg.mail.send"].tap() }
        shot("gg-correo-validacion")
        XCTAssertTrue(app.descendants(matching: .any)["gg.mail.validation"].firstMatch.waitForExistence(timeout: 3), "correo inválido")
        cc.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap(); sleep(1)
        cc.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 8))
        let ccValue = cc.value as? String ?? ""
        XCTAssertTrue(ccValue.isEmpty || ccValue == "Opcional", "copia vacía: \(ccValue)")
        XCTAssertFalse(app.descendants(matching: .any)["gg.mail.validation"].firstMatch.exists, "al editar se quita el aviso")
        app.buttons["gg.mail.send"].tap()
        if !app.alerts.firstMatch.waitForExistence(timeout: 2) { app.buttons["gg.mail.send"].tap() }
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "alerta de confirmación")
        XCTAssertTrue(alert.staticTexts.allElementsBoundByIndex.contains { $0.label.contains("jorge@cliente.com") }, "la alerta dice a quién")
        shot("gg-correo-confirmar")
        alert.buttons[alert.buttons["Cancelar"].exists ? "Cancelar" : "Cancel"].tap()
        sleep(1)
        XCTAssertEqual(try sent().count, before, "cancelar no envía")
        app.buttons["gg.mail.send"].tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        alert.buttons["gg.mail.confirmSend"].firstMatch.exists ? alert.buttons["gg.mail.confirmSend"].firstMatch.tap() : alert.buttons["Enviar"].firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["gg.mail.sent"].firstMatch.waitForExistence(timeout: 15), "✓ Enviado")
        shot("gg-correo-enviado")
        let out = try sent()
        XCTAssertEqual(out.count, before + 1, "salió una sola vez")
        let last = String(describing: out.last ?? [:])
        XCTAssertTrue(last.contains("jorge@cliente.com"), last)
        XCTAssertFalse(last.contains("hacker@malo.com"), last)
    }

    // MARK: 2-oct-2026: tocar abre el chat, cabecera compacta, dos pines, «💼 Solo trabajo» y pines de correo

    struct PinesFixture: Decodable {
        struct Person: Decodable { var email: String; var id: String }
        var apiUrl: String
        var password: String
        var a: Person
        var personal: String
        var ventasKey: String
        var acmeKey: String
        var familiaKey: String
        var vecinosKey: String
        var lauraKey: String
        var amigoKey: String
        var pedidosKey: String
        var mailThread: String
    }

    private func waitGone(_ e: XCUIElement, _ timeout: TimeInterval = 8) -> Bool {
        let until = Date().addingTimeInterval(timeout)
        while Date() < until && e.exists { usleep(250_000) }
        return !e.exists
    }

    private func back(_ app: XCUIApplication) {
        let b = app.navigationBars.buttons.element(boundBy: 0)
        if b.exists { b.tap() }
        sleep(1)
    }

    func testWhatsAppTapOpensChatCompactHeaderAndPins() throws {
        guard let path = ProcessInfo.processInfo.environment["TC_FIXTURE_PINES"], !path.isEmpty else { throw XCTSkip("Sin TC_FIXTURE_PINES") }
        let p = try JSONDecoder().decode(PinesFixture.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
        guard p.apiUrl.contains("localhost") || p.apiUrl.contains("127.0.0.1") else { throw XCTSkip("solo API local") }
        let app = login(Fixture(apiUrl: p.apiUrl, password: p.password, a: .init(email: p.a.email, id: p.a.id), generalId: "", waGroupKey: "", waDmKey: ""))

        // 1. Grupos: tocar el chat de WhatsApp abre sus mensajes (no un menú ni una hoja de ajustes).
        let acme = app.buttons["wa.row.\(p.acmeKey)"]
        XCTAssertTrue(acme.waitForExistence(timeout: 25), "Clientes Acme en Grupos")
        // Al entrar, la app revalida WhatsApp (resync): se espera a que la lista quede quieta antes de tocar.
        sleep(4)
        XCTAssertTrue(acme.waitForExistence(timeout: 15))
        acme.tap()
        XCTAssertTrue(app.navigationBars["Clientes Acme"].waitForExistence(timeout: 10), "abre la conversación")
        sleep(1); shot("p00-tras-tocar")
        XCTAssertTrue(app.buttons["wa.enableSend"].waitForExistence(timeout: 12),
                      "cuenta personal en solo lectura: barra para activar «Responder desde chaggu»")
        XCTAssertFalse(app.buttons["wa.inbox.move"].exists, "sin la hoja de ajustes arriba de los mensajes")
        XCTAssertTrue(app.buttons["wa.chat.more"].exists, "los ajustes del chat van en ⋯")
        sleep(1); shot("p01-grupos-toque-abre-chat")
        app.buttons["wa.chat.more"].tap()
        XCTAssertTrue(app.buttons["wa.menu.pinMain"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["wa.menu.pinWa"].exists)
        XCTAssertTrue(app.buttons["wa.chat.settings"].exists)
        shot("p02-chat-menu-dos-pines")
        // «📌 Fijar en la pantalla principal» desde ⋯ del chat.
        app.buttons["wa.menu.pinMain"].tap()
        sleep(1)
        back(app)
        XCTAssertTrue(app.descendants(matching: .any)["row.pinned.\(p.acmeKey)"].waitForExistence(timeout: 8), "📌 en la fila de Grupos")
        XCTAssertTrue(app.descendants(matching: .any)["grp.bucket.pinned"].exists, "sale en Fijados")
        shot("p03-grupos-fijado-principal")

        // 2. Pantalla WhatsApp: cabecera compacta y buscador arriba.
        let access = app.buttons.matching(identifier: "access.whatsapp").allElementsBoundByIndex.first(where: \.isHittable)
        XCTAssertNotNil(access); access?.tap()
        let line = app.buttons["wa.accounts"]
        XCTAssertTrue(line.waitForExistence(timeout: 10), "línea de cuentas")
        XCTAssertTrue(line.label.contains("2 cuentas conectadas"), line.label)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Conecta tu WhatsApp personal'")).firstMatch.exists, "el texto explicativo solo sin cuentas")
        XCTAssertFalse(app.buttons["Desconectar"].exists, "sin tarjetas grandes de cuenta")
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertLessThan(search.frame.minY, line.frame.minY, "buscador arriba")
        XCTAssertTrue(app.buttons["wa.workOnly"].exists, "«💼 Solo trabajo» junto a las categorías")
        // Se recuerda en el dispositivo: si una corrida anterior lo dejó encendido, se apaga para empezar.
        if app.buttons["wa.workOnly"].isSelected { app.buttons["wa.workOnly"].tap(); sleep(1) }
        let ventas = app.buttons["wa.chat.\(p.ventasKey)"]
        XCTAssertTrue(ventas.waitForExistence(timeout: 10))
        sleep(1); shot("p04-whatsapp-cabecera-compacta")
        app.buttons["wa.more"].tap()
        XCTAssertTrue(app.buttons["wa.more.reorganize"].waitForExistence(timeout: 4), "Reorganizar en ⋯")
        XCTAssertTrue(app.switches["wa.more.showHidden"].exists || app.buttons["wa.more.showHidden"].exists, "Mostrar ocultos en ⋯")
        shot("p05-whatsapp-menu-mas")
        app.buttons["wa.more.accounts"].tap()
        XCTAssertTrue(app.switches["wa.sendToggle.\(p.personal)"].waitForExistence(timeout: 6), "«Responder desde chaggu» en la hoja de cuentas")
        XCTAssertTrue(app.buttons["Desconectar"].exists)
        shot("p06-hoja-cuentas")
        app.buttons["wa.accounts.done"].tap()
        sleep(1)

        // 3. Tocar un chat de la pantalla WhatsApp abre los mensajes.
        ventas.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "descuento por volumen")).firstMatch.waitForExistence(timeout: 10), "mensajes del chat")
        sleep(1); shot("p07-whatsapp-chat-mensajes")
        back(app)

        // 4. Deslizar a la derecha: «Fijar en WhatsApp» → arriba con 📌.
        let familia = app.buttons["wa.chat.\(p.familiaKey)"]
        XCTAssertTrue(familia.waitForExistence(timeout: 8))
        familia.swipeRight()
        let pinWa = app.buttons["wa.swipe.pin.\(p.familiaKey)"]
        XCTAssertTrue(pinWa.waitForExistence(timeout: 5))
        pinWa.tap()
        XCTAssertTrue(app.descendants(matching: .any)["wa.pinned.\(p.familiaKey)"].waitForExistence(timeout: 8), "📌 fijado en WhatsApp")
        sleep(2)
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'wa.chat.'")).allElementsBoundByIndex
        XCTAssertEqual(rows.min { $0.frame.minY < $1.frame.minY }?.identifier, "wa.chat.\(p.familiaKey)", "el fijado sale primero")
        shot("p08-fijado-en-whatsapp-arriba")

        // 5. «💼 Solo trabajo»: se esconden familia, amigos y comunidad.
        app.buttons["wa.workOnly"].tap()
        XCTAssertTrue(app.buttons["wa.workOnly"].isSelected)
        XCTAssertTrue(waitGone(app.buttons["wa.chat.\(p.familiaKey)"]), "familia fuera")
        XCTAssertTrue(app.buttons["wa.chat.\(p.ventasKey)"].exists, "trabajo se queda")
        XCTAssertTrue(app.buttons["wa.chat.\(p.pedidosKey)"].exists, "clientes se queda")
        XCTAssertTrue(app.buttons["wa.workOnly"].label.contains("4"), app.buttons["wa.workOnly"].label)
        shot("p09-solo-trabajo")
        back(app)
        app.tabBars.buttons["DMs"].tap()
        XCTAssertTrue(app.buttons["wa.row.\(p.lauraKey)"].waitForExistence(timeout: 10), "Laura (trabajo) en DMs")
        XCTAssertFalse(app.buttons["wa.row.\(p.amigoKey)"].exists, "Amigo Fútbol (amigos) escondido en DMs")
        shot("p10-dms-solo-trabajo")
        app.tabBars.buttons["Grupos"].tap()
        sleep(1)

        // 6. Correo: «📌 Fijar en Correo» y «📌 Fijar en la pantalla principal».
        let mailAccess = app.buttons.matching(identifier: "access.mail").allElementsBoundByIndex.first(where: \.isHittable)
        XCTAssertNotNil(mailAccess); mailAccess?.tap()
        let g1 = app.buttons["mail.row.g1"]
        XCTAssertTrue(g1.waitForExistence(timeout: 15))
        g1.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["mail.menu.pinMail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["mail.menu.pinMain"].exists)
        shot("p11-correo-menu-pines")
        app.buttons["mail.menu.pinMail"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["mail.pinnedHeader"].waitForExistence(timeout: 8), "sección Fijados arriba en Correo")
        let pinnedRow = app.buttons["mail.pinned.\(p.mailThread)"]
        XCTAssertTrue(pinnedRow.waitForExistence(timeout: 5))
        sleep(1); shot("p12-correo-fijados")
        pinnedRow.tap()
        XCTAssertTrue(app.buttons["mail.preview.more"].waitForExistence(timeout: 8), "⋯ en el correo abierto")
        app.buttons["mail.preview.more"].tap()
        XCTAssertTrue(app.buttons["mail.menu.pinMain"].waitForExistence(timeout: 4))
        shot("p13-correo-abierto-menu")
        app.buttons["mail.menu.pinMain"].tap()
        sleep(1)
        app.buttons["Cerrar"].firstMatch.tap()
        sleep(1)
        back(app)
        // Sale en Grupos y en DMs (las dos pestañas viven a la vez): se toca el que está a la vista.
        XCTAssertTrue(app.buttons["mailpin.row.\(p.mailThread)"].firstMatch.waitForExistence(timeout: 10), "el correo sale en Fijados de Grupos")
        sleep(1); shot("p14-grupos-correo-fijado")
        let mailPin = app.buttons.matching(identifier: "mailpin.row.\(p.mailThread)").allElementsBoundByIndex.first(where: \.isHittable)
        XCTAssertNotNil(mailPin)
        mailPin?.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "comité")).firstMatch.waitForExistence(timeout: 10), "abre ese correo")
        shot("p15-correo-desde-principal")
        app.buttons["Cerrar"].firstMatch.tap()
        sleep(1)

        // 7. Business con «Responder desde chaggu»: compositor y envío (sin puente queda «Enviando…»).
        let access2 = app.buttons.matching(identifier: "access.whatsapp").allElementsBoundByIndex.first(where: \.isHittable)
        access2?.tap()
        let pedidos = app.buttons["wa.chat.\(p.pedidosKey)"]
        XCTAssertTrue(pedidos.waitForExistence(timeout: 10))
        pedidos.tap()
        let composer = app.textViews["wa.composer"].exists ? app.textViews["wa.composer"] : app.textFields["wa.composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10), "compositor")
        composer.tap(); composer.typeText("Sí, tenemos talla M")
        app.buttons["wa.sendButton"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["wa.pending"].waitForExistence(timeout: 20), "burbuja «Enviando…»")
        sleep(1); shot("p16-business-compositor-enviando")
        back(app)
        // Deja «Solo trabajo» apagado y el chat fijado como estaban.
        if app.buttons["wa.workOnly"].waitForExistence(timeout: 5) { app.buttons["wa.workOnly"].tap() }
    }
}

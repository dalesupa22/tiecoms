import XCTest

/// Grupos por empresa y comunidades (CH125, docs/GRUPOS.md): la tarjeta y el perfil de cada empresa, lo que ofrece y a quién
/// pedírselo, qué abre cada parte de una fila, los grupos de varias empresas, entrar o pedir entrar en una comunidad, su
/// directorio, los mensajes con alias y crear la cuenta desde un enlace.
///
/// Fixture: `tools/fixtures/empresas-fixture.mjs` por `TEST_RUNNER_TC_FIXTURE_EMPRESAS` (una nueva por corrida); capturas con
/// `TEST_RUNNER_TC_SHOTS=/dir`.
final class EmpresasUITests: XCTestCase {
    struct Fixture: Decodable {
        struct Person: Decodable { var email: String; var id: String }
        var apiUrl: String
        var password: String
        var tag: String
        /// Ana (yo), Bruno y Diana de Ongoing, Gloria de Acelera.
        var a: Person, b: Person, e: Person, g: Person
        var orgA: String, orgB: String, orgG: String
        /// Mi grupo de equipo; con Ongoing: el de los dos, el que ellos no ven y uno donde también está Acelera.
        var ownId: String, relationId: String, insideId: String, sharedId: String
        /// Con Nestlé, que todavía no entra; y uno de mi equipo donde se puede escribir en anónimo (Carlos y yo lo hicimos).
        var pendingId: String, everyoneId: String
        /// «Red QA», mía: dos personas piden entrar a la Junta. «Club QA», de Bruno: Lectura es público y Cierre, privado.
        var redId: String, doubtsId: String, boardId: String, clubId: String, readingId: String, plansId: String
        /// Un enlace al grupo con Ongoing, para quien todavía no tiene cuenta.
        var joinToken: String
    }

    override func setUp() { continueAfterFailure = false }

    private func fixture() throws -> Fixture {
        guard let path = ProcessInfo.processInfo.environment["TC_FIXTURE_EMPRESAS"], !path.isEmpty else { throw XCTSkip("Sin TC_FIXTURE_EMPRESAS") }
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

    /// Alguien escribe desde otro lado mientras la app está abierta.
    private func say(_ f: Fixture, as p: Fixture.Person, in conv: String, _ body: String) throws {
        func post(_ path: String, _ json: [String: Any], token: String? = nil) throws -> [String: Any] {
            var r = URLRequest(url: URL(string: "\(f.apiUrl)/api/v1\(path)")!)
            r.httpMethod = "POST"; r.httpBody = try JSONSerialization.data(withJSONObject: json)
            r.setValue("application/json", forHTTPHeaderField: "content-type")
            if let token { r.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
            var out: (Data?, Int) = (nil, 0)
            let done = expectation(description: path)
            URLSession.shared.dataTask(with: r) { data, res, _ in out = (data, (res as? HTTPURLResponse)?.statusCode ?? 0); done.fulfill() }.resume()
            wait(for: [done], timeout: 15)
            XCTAssertTrue((200..<300).contains(out.1), "\(path) → \(out.1)")
            return try JSONSerialization.jsonObject(with: out.0 ?? Data()) as? [String: Any] ?? [:]
        }
        let session = try post("/auth/login", ["email": p.email, "password": f.password, "device": ["deviceId": UUID().uuidString.lowercased(), "name": "Prueba", "platform": "agent"]])
        _ = try post("/conversations/\(conv)/messages", ["clientMessageId": UUID().uuidString.lowercased(), "body": body], token: session["accessToken"] as? String)
    }

    /// La app sin sesión.
    private func launch(_ f: Fixture) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-TCApiURL", f.apiUrl, "-TCResetSession", "YES", "-TCNoSplash", "YES", "-TCNoXmas", "YES", "-TCNoPushPrompt", "YES",
                               "-AppleLanguages", "(es)", "-AppleLocale", "es_CO", "-TCResetLanguage", "YES"]
        app.launch()
        return app
    }

    /// Entra como Ana y espera sus grupos.
    private func login(_ f: Fixture) -> XCUIApplication {
        let app = launch(f)
        let email = app.textFields["login.email"]
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline && !email.exists && !app.tabBars.firstMatch.exists { usleep(300_000) }
        if email.exists {
            email.tap(); email.typeText(f.a.email)
            let pw = app.secureTextFields["login.password"]
            pw.tap(); pw.typeText(f.password)
            app.buttons["login.submit"].tap()
        }
        settle(app, app.buttons["grp.view.list"], "la pestaña Grupos")
        return app
    }

    /// «¿Guardar contraseña?» del sistema llega un momento después de entrar y tapa la pantalla.
    private func settle(_ app: XCUIApplication, _ el: XCUIElement, _ what: String) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard"), ready = Date().addingTimeInterval(20)
        while Date() < ready && !(el.exists && el.isHittable) { later([app, springboard]); usleep(300_000) }
        for _ in 0..<4 { later([app, springboard]); usleep(500_000) }
        XCTAssertTrue(el.waitForExistence(timeout: 5), what)
    }

    private func later(_ apps: [XCUIApplication]) {
        for surface in apps { for label in ["Not Now", "Ahora no"] where surface.buttons[label].exists { surface.buttons[label].tap() } }
    }

    private func byCompany(_ app: XCUIApplication) {
        let button = app.buttons["grp.view.tree"]
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        if !button.isSelected { button.tap() }
        XCTAssertTrue(button.isSelected, "Por empresa")
    }

    /// Baja por la lista hasta que el elemento se pueda tocar.
    @discardableResult private func reveal(_ app: XCUIApplication, _ el: XCUIElement, _ what: String) -> XCUIElement {
        // La barra de pestañas flota sobre la lista: lo que queda debajo se ve, pero no recibe el toque.
        let bar = app.tabBars.firstMatch
        for _ in 0..<12 where !(el.exists && el.isHittable) || (bar.exists && el.frame.maxY > bar.frame.minY) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(el.exists && el.isHittable, what)
        return el
    }
    private func wait(_ seconds: TimeInterval, _ ready: () -> Bool) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end { if ready() { return true }; usleep(200_000) }
        return ready()
    }
    private func top(_ app: XCUIApplication) { for _ in 0..<5 { app.swipeDown(velocity: .fast) } }
    private func back(_ app: XCUIApplication) { app.navigationBars.buttons.element(boundBy: 0).tap() }
    private func any(_ app: XCUIApplication, _ id: String) -> XCUIElement { app.descendants(matching: .any)[id].firstMatch }

    func testEachGroupLivesWithItsCompany() throws {
        let f = try fixture(), app = login(f)

        // Recientes dice con quién es cada grupo, sin tener que abrirlo.
        app.buttons["grp.view.list"].tap()
        let shared = app.buttons["conv.row.\(f.sharedId)"]
        reveal(app, shared, "el grupo de varias empresas")
        XCTAssertTrue(shared.label.contains("Ongoing") && shared.label.contains("Acelera"), shared.label)
        XCTAssertTrue(reveal(app, app.buttons["conv.row.\(f.relationId)"], "el de Ongoing").label.contains("Ongoing"))
        top(app)
        shot("empresas-01-recientes")

        // Por empresa: cada grupo una sola vez, bajo su empresa.
        byCompany(app)
        XCTAssertTrue(reveal(app, app.buttons["home.card.\(f.orgA)"], "mi empresa").label.contains("Tu empresa"))
        reveal(app, app.buttons["conv.row.\(f.ownId)"], "el de mi equipo")
        reveal(app, app.buttons["home.card.\(f.orgB)"], "Ongoing")
        reveal(app, app.buttons["conv.row.\(f.relationId)"], "su grupo")
        reveal(app, app.buttons["conv.row.\(f.insideId)"], "el que ellos no ven")
        let also = reveal(app, app.buttons["home.card.also.\(f.orgB)"], "«1 más con otras empresas»")
        XCTAssertTrue(also.label.contains("1 más con otras empresas") && also.label.contains("Acelera"), also.label)
        shot("empresas-02-por-empresa")
        XCTAssertTrue(reveal(app, app.buttons["home.card.shared"], "Entre varias empresas").label.contains("Entre varias empresas"))
        reveal(app, shared, "en su propia tarjeta")
        XCTAssertEqual(app.buttons.matching(identifier: "conv.row.\(f.sharedId)").count, 1)
        shot("empresas-03-entre-varias")
        // Con Acelera solo comparto ese: no tiene tarjeta propia (estaría vacía); se llega por su cara.
        XCTAssertFalse(app.buttons["home.card.\(f.orgG)"].exists)

        // La flecha pliega sin entrar.
        top(app)
        app.buttons["home.card.fold.\(f.orgA)"].tap()
        XCTAssertTrue(app.buttons["conv.row.\(f.ownId)"].waitForNonExistence(timeout: 3), "plegada")
        app.buttons["home.card.fold.\(f.orgA)"].tap()
        XCTAssertTrue(app.buttons["conv.row.\(f.ownId)"].waitForExistence(timeout: 3))
    }

    /// El perfil es una hoja encima de donde se esté, y se llega desde cualquier parte donde se nombre la empresa.
    func testTheProfileOfACompany() throws {
        let f = try fixture(), app = login(f), hero = any(app, "company.hero"), close = app.buttons["company.close"]
        byCompany(app)

        // Desde el encabezado de su tarjeta.
        reveal(app, app.buttons["home.card.\(f.orgB)"], "la tarjeta de Ongoing").tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5), "el perfil de Ongoing")
        XCTAssertTrue(hero.label.contains("Ongoing") && hero.label.contains("3 grupos"), hero.label)
        XCTAssertFalse(app.buttons["company.openChat"].exists, "no se abrió desde un chat")
        for id in ["company.invite", "company.newGroup", "company.meeting", "company.task"] { XCTAssertTrue(app.buttons[id].exists, id) }
        shot("empresas-04-perfil")
        // En el orden de la web.
        for (id, what) in [("company.groups", "Grupos"), ("company.also", "También con otras empresas"), ("company.inside", "Solo mi empresa"), ("company.people", "Personas")] { reveal(app, any(app, id), what) }
        reveal(app, app.buttons["company.person.\(f.b.id)"], "su gente")
        shot("empresas-05-perfil-abajo")
        // Bruno, y desde su ficha otra vez su empresa: se vuelve a este perfil, no se apila otro.
        app.buttons["company.person.\(f.b.id)"].tap()
        let company = app.buttons["person.company"]
        XCTAssertTrue(company.waitForExistence(timeout: 5), "la ficha de Bruno")
        company.tap()
        XCTAssertTrue(company.waitForNonExistence(timeout: 5)); XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5), "había una sola hoja")

        // Una que todavía no entra también tiene perfil.
        let waiting = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "home.card.pending:")).firstMatch
        reveal(app, waiting, "la tarjeta de Nestlé").tap()
        XCTAssertTrue(any(app, "company.waiting").waitForExistence(timeout: 5), "falta que entre alguien")
        XCTAssertTrue(app.buttons["company.invite"].exists)
        shot("empresas-06-perfil-sin-entrar")
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))

        // Con Acelera solo coincido en un grupo de varias: no tiene tarjeta, pero la búsqueda la encuentra (desde dos letras).
        top(app)
        let search = app.searchFields.firstMatch, found = app.buttons["search.company.\(f.orgG)"]
        search.tap(); search.typeText("a")
        XCTAssertFalse(found.waitForExistence(timeout: 1))
        search.typeText("ce")
        XCTAssertTrue(found.waitForExistence(timeout: 5), "la sección «Empresas»")
        shot("empresas-07-buscar")
        found.tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Acelera"), hero.label)
        // Un grupo de adentro se abre y la hoja se quita.
        // Detrás de la hoja sigue la búsqueda con esa misma fila: sirve la que se puede tocar.
        let rows = app.buttons.matching(identifier: "conv.row.\(f.sharedId)")
        func onTop() -> XCUIElement? { rows.allElementsBoundByIndex.first { $0.isHittable } }
        for _ in 0..<12 where onTop() == nil { app.swipeUp(velocity: .slow) }
        try XCTUnwrap(onTop(), "el grupo donde coincidimos").tap()
        XCTAssertTrue(any(app, "chat.header").waitForExistence(timeout: 8)); XCTAssertFalse(hero.exists)

        // Dentro del chat: cada nombre de arriba y el que va junto a quien escribió.
        app.buttons["chat.header.company.\(f.orgB)"].tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Ongoing"), hero.label)
        XCTAssertFalse(app.buttons["company.openChat"].exists, "ya estoy en ese chat")
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        let beside = any(app, "msg.company.\(f.orgG)")
        XCTAssertTrue(beside.waitForExistence(timeout: 5))
        beside.tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Acelera"), hero.label)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        // Y en la info del grupo.
        app.buttons["chat.header"].tap()
        let chip = app.buttons["details.company.\(f.orgB)"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        chip.tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Ongoing"), hero.label)
    }

    /// Con qué se presenta, y pedirle algo: el mensaje queda escrito en el chat con quien atiende ventas y no sale solo.
    func testWhatACompanyOffersAndAskingForIt() throws {
        let f = try fixture(), app = login(f), hero = any(app, "company.hero")
        byCompany(app)
        reveal(app, app.buttons["home.card.\(f.orgB)"], "la tarjeta de Ongoing").tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5))
        XCTAssertTrue(any(app, "show.site").waitForExistence(timeout: 5), "su página"); XCTAssertTrue(any(app, "show.net.linkedin").exists, "su red")
        XCTAssertTrue(any(app, "show.site").label.contains("example.com/ongoing"), any(app, "show.site").label)
        let help = app.buttons.matching(NSPredicate(format: "identifier == 'show.offer' AND label CONTAINS 'Mesa de ayuda'")).firstMatch
        reveal(app, help, "lo que ofrece").tap()
        XCTAssertTrue(any(app, "offer.name").waitForExistence(timeout: 5)); shot("empresas-20-lo-que-ofrece")
        app.buttons["offer.ask"].tap()
        let header = any(app, "chat.header"), field = any(app, "composer.field")
        XCTAssertTrue(header.waitForExistence(timeout: 10)); XCTAssertTrue(header.label.contains("Diana"), header.label)
        XCTAssertTrue(wait(5) { (field.value as? String ?? "").contains("Mesa de ayuda") }, "\(field.value ?? "vacío")")
        XCTAssertTrue(app.buttons["composer.send"].exists, "queda por enviar"); XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'msg.author.'")).count, 0)
        shot("empresas-21-queda-escrito")
    }

    /// El directorio de la comunidad busca por lo que ofrecen y abre el perfil de quien lo ofrece.
    func testTheDirectoryFindsWhoOffersIt() throws {
        let f = try fixture(), app = login(f)
        byCompany(app)
        reveal(app, app.buttons["home.card.community:\(f.redId)"], "la comunidad").tap()
        XCTAssertTrue(any(app, "community.hero").waitForExistence(timeout: 8))
        app.buttons["community.directory"].tap()
        let ongoing = app.buttons["directory.firm.\(f.orgB)"], mine = app.buttons["directory.firm.\(f.orgA)"], q = app.textFields["directory.search"]
        XCTAssertTrue(ongoing.waitForExistence(timeout: 8)); XCTAssertTrue(mine.exists)
        q.tap(); q.typeText("impresion")
        XCTAssertTrue(mine.waitForNonExistence(timeout: 5), "la mía no lo ofrece"); XCTAssertTrue(ongoing.exists, "sin tilde también")
        shot("empresas-22-directorio")
        q.typeText(" en marte"); XCTAssertTrue(any(app, "directory.none").waitForExistence(timeout: 5))
        q.buttons.firstMatch.exists ? q.buttons.firstMatch.tap() : app.buttons["Borrar"].firstMatch.tap()
        ongoing.tap()
        XCTAssertTrue(any(app, "company.hero").waitForExistence(timeout: 5)); XCTAssertTrue(any(app, "company.hero").label.contains("Ongoing"), any(app, "company.hero").label)
    }

    /// Quien crea su cuenta desde la invitación cae en ese grupo, sin volver a aceptarla.
    func testCreatingTheAccountFromALinkLandsInThatGroup() throws {
        let f = try fixture(), app = launch(f)
        XCTAssertTrue(app.buttons["login.createAccount"].waitForExistence(timeout: 15))
        app.open(URL(string: "chaggu://invite/\(f.joinToken)")!)
        XCTAssertTrue(app.buttons["invite.signup"].waitForExistence(timeout: 10), "la invitación")
        app.buttons["invite.signup"].tap()
        let from = any(app, "signup.invited")
        XCTAssertTrue(from.waitForExistence(timeout: 8)); XCTAssertTrue(from.label.contains("Soporte credenciales") && from.label.contains("Ana Márquez"), from.label)
        XCTAssertFalse(app.textFields["signup.company"].exists, "a quien viene invitado no se le pregunta su empresa")
        for (id, text) in [("signup.name", "Laura Pineda"), ("signup.email", "laura.\(f.tag)@qa.tiecoms.test")] {
            let field = app.textFields[id]
            if !field.isHittable { app.swipeUp(velocity: .slow) }
            field.tap(); field.typeText(text)
        }
        let secret = app.secureTextFields["signup.password"], go = app.buttons["signup.submit"], accept = app.buttons["signup.acceptContinue"]
        if !secret.isHittable { app.swipeUp(velocity: .slow) }
        secret.tap(); secret.typeText(f.password)
        shot("empresas-23-crear-cuenta")
        for _ in 0..<4 where !go.isHittable { app.swipeUp(velocity: .slow) }
        go.tap()
        XCTAssertTrue(accept.waitForExistence(timeout: 8)); accept.tap()
        settle(app, any(app, "chat.header"), "el grupo de la invitación")
        XCTAssertTrue(any(app, "chat.header").label.contains("Soporte credenciales"), any(app, "chat.header").label)
        XCTAssertFalse(app.buttons["invite.accept"].exists, "ya quedó aceptada")
        shot("empresas-24-cae-en-el-grupo")
    }

    /// docs/GRUPOS.md, «Tocar una fila de la lista»: manda abrir el chat. Se toca por puntos, como un dedo: la foto, el título, la
    /// hora, el mensaje, el contador, los huecos y el borde de arriba de las letras abren el chat; solo las letras, el perfil.
    func testTheRowOpensTheChatAndOnlyTheLettersOpenTheCompany() throws {
        let f = try fixture(), app = login(f), chat = any(app, "chat.header"), hero = any(app, "company.hero"), close = app.buttons["company.close"]
        app.buttons["grp.view.list"].tap()
        let row = app.buttons["conv.row.\(f.relationId)"]
        // La fila (HierarchyConvRow): el texto arranca a 68; el título va a 0,3 del alto y la segunda línea a 0,7. x < 0: desde la derecha.
        func at(_ x: CGFloat, _ y: CGFloat, in row: XCUIElement) -> XCUICoordinate {
            let size = row.frame.size
            return row.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x < 0 ? size.width + x : x, dy: size.height * y))
        }
        XCTAssertTrue(row.waitForExistence(timeout: 5), "el grupo con Ongoing")
        // Lo último que pasó: su fila queda arriba, con contador y lejos de lo que flota abajo.
        try say(f, as: f.b, in: f.relationId, "Mejor el viernes")
        XCTAssertTrue(wait(12) { row.label.contains("sin leer") && row.label.contains("viernes") }, "con contador: \(row.label)")
        shot("empresas-12-fila")
        let points: [(what: String, x: CGFloat, y: CGFloat)] = [
            ("el contador", -26, 0.7), ("la foto", 37, 0.5), ("el título", 100, 0.3), ("la hora", -32, 0.32), ("el mensaje", 240, 0.7), ("el final del renglón", -40, 0.72),
            ("el hueco entre el título y la hora", -100, 0.3), ("entre la foto y el texto", 62, 0.7), ("el borde de la izquierda", 6, 0.5), ("lo de arriba de las letras", 100, 0.57), ("debajo de las letras", 100, 0.94),
        ]
        for p in points {
            reveal(app, row, p.what)
            at(p.x, p.y, in: row).tap()
            XCTAssertTrue(chat.waitForExistence(timeout: 8), "\(p.what) abre el chat")
            XCTAssertFalse(hero.exists, p.what)
            back(app)
            XCTAssertTrue(row.waitForExistence(timeout: 5))
        }

        // Un dedo que se mueve o que se queda quería otra cosa.
        reveal(app, row, "la fila")
        at(90, 0.7, in: row).press(forDuration: 0.02, thenDragTo: at(104, 0.7, in: row))
        XCTAssertFalse(hero.waitForExistence(timeout: 1.5), "un toque que se mueve no abre el perfil")
        if chat.exists { back(app); XCTAssertTrue(row.waitForExistence(timeout: 5)) }
        reveal(app, row, "la fila")
        at(90, 0.7, in: row).press(forDuration: 1)
        let menu = app.buttons["menu.company.\(f.orgB)"]
        XCTAssertTrue(menu.waitForExistence(timeout: 5), "mantener presionado abre el menú de la fila, con su empresa")
        XCTAssertFalse(hero.exists)
        shot("empresas-13-menu")
        menu.tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Ongoing"), hero.label)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))

        // Las letras: el perfil, y desde él se llega al chat de la fila.
        at(90, 0.7, in: row).tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5), "las letras abren el perfil"); XCTAssertFalse(chat.exists)
        XCTAssertTrue(hero.label.contains("Ongoing"), hero.label)
        let enter = app.buttons["company.openChat"]
        XCTAssertTrue(enter.label.contains("Soporte credenciales"), enter.label)
        enter.tap()
        XCTAssertTrue(chat.waitForExistence(timeout: 8)); XCTAssertFalse(hero.exists)
        back(app)

        // Con dos empresas, cada nombre abre la suya.
        let shared = app.buttons["conv.row.\(f.sharedId)"]
        reveal(app, shared, "el de Ongoing y Acelera")
        at(90, 0.7, in: shared).tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Ongoing"), hero.label)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        let first = ("Ongoing \(f.tag)" as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: 13, weight: .semibold)]).width
        at(68 + first + 40, 0.7, in: shared).tap()
        XCTAssertTrue(hero.waitForExistence(timeout: 5)); XCTAssertTrue(hero.label.contains("Acelera"), hero.label)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))

        // El de una comunidad abre la comunidad.
        let doubts = app.buttons["conv.row.\(f.doubtsId)"]
        reveal(app, doubts, "Dudas")
        at(80, 0.7, in: doubts).tap()
        XCTAssertTrue(any(app, "community.hero").waitForExistence(timeout: 5), "Red QA")
        back(app)

        // Deslizar desde las letras mueve la lista, y hacia un lado muestra el gesto de la fila.
        reveal(app, row, "la fila")
        at(110, 0.7, in: row).press(forDuration: 0.02, thenDragTo: at(-300, 0.7, in: row))
        XCTAssertTrue(app.buttons["swipe.read.\(f.relationId)"].waitForExistence(timeout: 3), "leído o no leído")
        XCTAssertFalse(hero.exists || chat.exists)
        at(100, 0.3, in: row).press(forDuration: 0.02, thenDragTo: at(300, 0.3, in: row))
        XCTAssertTrue(app.buttons["swipe.read.\(f.relationId)"].waitForNonExistence(timeout: 3))
        let before = row.frame.minY
        at(90, 0.7, in: row).press(forDuration: 0.02, thenDragTo: at(90, before > 400 ? -3 : 4, in: row))
        XCTAssertTrue(!row.exists || abs(row.frame.minY - before) > 30, "la lista se mueve")
        XCTAssertFalse(hero.exists || chat.exists)
    }

    /// El ✓ de la barra solo está si hay algo por leer: lo marca todo, se va, y «Deshacer» lo devuelve.
    func testTheCheckMarksEverythingAsReadAndLeaves() throws {
        let f = try fixture(), app = login(f), check = app.buttons["read.menu"], unread = app.buttons["home.tab.unread"]
        XCTAssertTrue(check.waitForExistence(timeout: 5), "hay mensajes sin leer")
        let before = unread.label
        XCTAssertNotEqual(before, "Sin leer, 0")
        shot("empresas-11-por-leer")
        check.tap()
        XCTAssertTrue(app.buttons["read.all"].waitForExistence(timeout: 5))
        app.buttons["read.all"].tap()
        XCTAssertTrue(check.waitForNonExistence(timeout: 5), "al día: sin botón")
        XCTAssertEqual(unread.label, "Sin leer, 0")
        app.buttons["toast.undo"].tap()
        XCTAssertTrue(check.waitForExistence(timeout: 5), "«Deshacer» los devuelve")
        XCTAssertEqual(unread.label, before)
    }

    func testJoinAskAndAnswerInACommunity() throws {
        let f = try fixture(), app = login(f)
        byCompany(app)

        // La de Bruno: a un grupo público se entra de una; en uno privado se pide entrar, y se puede retirar.
        reveal(app, app.buttons["home.card.more.community:\(f.clubId)"], "«Explorar 2 grupos más»").tap()
        XCTAssertTrue(any(app, "community.hero").waitForExistence(timeout: 5), "la comunidad")
        XCTAssertTrue(any(app, "community.hero").label.contains("Para vernos fuera del trabajo"), any(app, "community.hero").label)
        let ask = app.buttons["community.ask.\(f.plansId)"], asked = app.buttons["community.asked.\(f.plansId)"]
        reveal(app, ask, "«Pedir entrar»").tap()
        XCTAssertTrue(asked.waitForExistence(timeout: 5), "«Pedida»")
        shot("empresas-07-pedida")
        // El menú tarda en abrirse, y justo después de pedir un toque puede perderse mientras la fila cambia.
        let withdraw = app.buttons["Retirar la solicitud"].firstMatch
        asked.tap()
        if !withdraw.waitForExistence(timeout: 3) { asked.tap() }
        XCTAssertTrue(withdraw.waitForExistence(timeout: 3), "«Retirar la solicitud»")
        withdraw.tap()
        XCTAssertTrue(ask.waitForExistence(timeout: 5), "retirada")
        XCTAssertTrue(reveal(app, app.buttons["community.join.\(f.readingId)"], "«Unirme»").label.contains("Unirme"))
        app.buttons["community.join.\(f.readingId)"].tap()
        XCTAssertTrue(any(app, "chat.header").waitForExistence(timeout: 8), "abre el grupo al que entré")
        back(app)
        XCTAssertTrue(app.buttons["community.group.\(f.readingId)"].waitForExistence(timeout: 5), "ahora es uno de los míos")
        nothingLeftForTheWeb(app)
        back(app)

        // La mía: respondo a quien pide entrar. «Ahora no» se puede deshacer.
        XCTAssertTrue(reveal(app, app.buttons["home.card.asks.community:\(f.redId)"], "quién pide entrar").label.contains("2 personas piden entrar"))
        app.buttons["home.card.asks.community:\(f.redId)"].tap()
        let no = app.buttons["community.no.\(f.g.id)"], yes = app.buttons["community.yes.\(f.b.id)"]
        XCTAssertTrue(no.waitForExistence(timeout: 5))
        shot("empresas-08-solicitudes")
        no.tap()
        XCTAssertTrue(no.waitForNonExistence(timeout: 5))
        app.buttons["toast.undo"].tap()
        XCTAssertTrue(no.waitForExistence(timeout: 5), "«Deshacer» la devuelve")
        yes.tap()
        XCTAssertTrue(yes.waitForNonExistence(timeout: 5), "aceptada")
        XCTAssertTrue(any(app, "community.asks").label.contains("1 persona pide entrar"), any(app, "community.asks").label)
        nothingLeftForTheWeb(app)
        back(app)
        XCTAssertTrue(reveal(app, app.buttons["home.card.asks.community:\(f.redId)"], "queda una").label.contains("1 persona pide entrar"))
    }

    /// Lo que por ahora solo existe en la web no se menciona: no hay cómo abrirlo.
    private func nothingLeftForTheWeb(_ app: XCUIApplication) {
        for word in ["anónim", "tablero", "tienda"] {
            XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[cd] %@", word)).count, 0, word)
        }
    }

    func testAnAliasIsNobody() throws {
        let f = try fixture(), app = login(f)
        app.buttons["grp.view.list"].tap()
        reveal(app, app.buttons["conv.row.\(f.doubtsId)"], "Dudas").tap()
        XCTAssertTrue(any(app, "chat.header").waitForExistence(timeout: 8))
        let first = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Pregunta tonta")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 8))
        // Dos personas escribieron con alias: se ven dos, cada una con el suyo y la etiqueta «Anónimo».
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Anónimo")).count, 2)
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "msg.author.0a9a9a9a")).count, 0, "el nombre no se toca")
        shot("empresas-09-alias")
        // En el menú no está lo que necesita saber quién fue.
        first.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["menu.thread"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["menu.privateReply"].exists, "sin «Responder en privado»")
        shot("empresas-10-alias-menu")
    }

    /// También en un grupo de mi equipo. Lo que escribí en anónimo va de mi lado, con mi alias; lo de otra persona, no dice de quién es.
    func testWritingWithoutANameInATeamGroup() throws {
        let f = try fixture(), app = login(f)
        app.buttons["grp.view.list"].tap()
        reveal(app, app.buttons["conv.row.\(f.everyoneId)"], "Toda la casa").tap()
        XCTAssertTrue(any(app, "chat.header").waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Ahora aquí puedes escoger si escribes con tu nombre o en anónimo."].waitForExistence(timeout: 8), "el aviso")
        let theirs = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "parqueadero")).firstMatch, mine = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "A mí también")).firstMatch
        XCTAssertTrue(theirs.waitForExistence(timeout: 5) && mine.exists)
        XCTAssertTrue(app.staticTexts["Tú · Anónimo"].waitForExistence(timeout: 5), "el mío")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Anónimo")).count, 1, "el de Carlos")
        XCTAssertGreaterThan(mine.frame.maxX, theirs.frame.maxX, "cada quien de su lado")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Carlos")).firstMatch.exists, "no dice de quién es")
        shot("empresas-14-anonimo")
        app.buttons["chat.header"].tap()
        XCTAssertTrue(reveal(app, any(app, "details.anon"), "la línea de la info").label.contains("Aquí puedes escribir en anónimo"))
        shot("empresas-15-anonimo-info")
    }
}

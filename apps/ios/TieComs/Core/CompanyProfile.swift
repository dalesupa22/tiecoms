import Foundation
import UIKit

// El perfil de una empresa (CH125 · docs/GRUPOS.md, «El perfil de una empresa»; Company.tsx y company-profile.ts): quién es,
// según ella, y todo lo que tengo con ella.

/// GET /organizations/:id/profile. Lo escribe quien administra la empresa; todo es opcional.
struct OrgProfileDTO: Decodable, Equatable, Sendable, Showcase {
    var id: String
    /// Cómo se llama y cómo se ve, para cuando solo llega el perfil (el directorio de una comunidad).
    var name: String
    var logoUrl: String?
    /// Su color, si escogió uno; si no, el de su cuadro.
    var color: String?
    var tagline: String?
    var website: String?
    var description: String?
    var industry: String?
    var city: String?
    var size: String?
    var founded: Int?
    var cover: ShowPhotoDTO?
    var links: [String]
    var offers: [OrgOfferDTO]
    var gallery: [ShowPhotoDTO]
    var contacts: [OrgContactDTO]
    /// El servidor decide quién ve cada papel: lo que no llega, no se nombra.
    var documents: [OrgDocumentDTO]

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        name = c.v("name", ""); logoUrl = filled(c.o("logoUrl")); color = filled(c.o("color"))
        tagline = filled(c.o("tagline")); website = filled(c.o("website")); description = filled(c.o("description"))
        industry = filled(c.o("industry")); city = filled(c.o("city")); size = filled(c.o("size"))
        founded = c.intOpt("founded")
        cover = c.o("cover"); links = c.v("links", []); offers = c.lossyArray("offers"); gallery = c.lossyArray("gallery")
        contacts = c.lossyArray("contacts"); documents = c.lossyArray("documents")
    }

    /// El tamaño se guarda con estas palabras; quien tiene la app en inglés lo lee en inglés.
    private static let sizes = ["1–10 personas": "1–10 people", "11–50 personas": "11–50 people", "51–200 personas": "51–200 people",
                                "201–1.000 personas": "201–1,000 people", "Más de 1.000": "Over 1,000 people"]
    static func sizeText(_ size: String) -> String { L10n.lang == "en" ? sizes[size] ?? size : size }

    /// «Educación · Bogotá · 1.000 a 5.000 personas · Desde 1948».
    var facts: String { [industry, city, size.map(Self.sizeText), founded.map { L("co.since", ["year": String($0)]) }].compactMap { $0 }.joined(separator: " · ") }
}

extension AppStore {
    /// Sin red, o con un servidor que todavía no tiene la ruta, queda lo que ya se sabe de ella: no es un error que mostrar.
    func loadOrgProfile(_ id: String) async {
        let stamp = sessionStamp
        do {
            let p: OrgProfileDTO = try await api.request("/organizations/\(id)/profile")
            if stamp == sessionStamp, orgProfiles[id] != p { orgProfiles[id] = p }
        } catch let e as ApiRequestError where e.status == 403 {
            // Ya no tengo acceso: lo guardado (papeles, contactos) no se sigue mostrando.
            if stamp == sessionStamp { orgProfiles[id] = nil }
        } catch {}
    }
}

extension GroupsHome {
    /// La caja con la que se arma el perfil. Una empresa con la que no comparto ningún grupo (solo un directo, o alguien de una
    /// comunidad) también lo tiene, sin grupos. nil: ya no la conozco.
    func company(_ id: String, _ d: BootstrapDTO, people: @autoclosure () -> [String: [PersonDTO]]) -> GroupBox? {
        if let b = box(id) { return b.kind == .own || b.kind == .company ? b : nil }
        return d.organization(id: id).map { GroupBox(id: id, kind: $0.myRole != nil ? .own : .company, company: Company($0), people: people()[id] ?? []) }
    }
}

extension GroupBox {
    /// Dónde agendar o dejar una tarea con ella: los grupos donde puedo escribir y no soy invitado.
    func places(_ d: BootstrapDTO) -> [ConversationDTO] { (own + also).map(\.conv).filter { $0.canPost && !Naming.isGuest(d, $0) } }

    /// De qué salen sus reuniones y sus tareas. De la mía, solo de sus grupos: las de mi gente en otros son de otras empresas.
    /// `tasks`: también cuentan las de los grupos que solo ve mi gente.
    func reach(_ d: BootstrapDTO, tasks: Bool = false) -> AgendaRules.Reach {
        let ix = ReadTree.Index(d), rows = own + (kind == .own ? also : []) + (tasks ? inside : [])
        return .init(people: kind == .own ? [] : Set(people.map(\.id)), groups: Set(rows.flatMap { [$0.id] + ix.derived(of: $0.id).map(\.id) }))
    }

    /// Las comunidades donde también está su gente. De la mía, las que organiza.
    func communities(_ d: BootstrapDTO) -> [WorkspaceDTO] {
        let theirs = Set(people.map(\.id))
        return d.workspaces.filter { w in w.isCommunity && (w.owningOrgId == id || (kind != .own && w.memberIds.contains { theirs.contains($0) })) }
    }
    /// «La organiza», «3 personas de allá» o, si es de la mía, cuánta gente tiene.
    func role(in w: WorkspaceDTO) -> String {
        if kind == .own { return L10n.count(w.memberIds.count, "cm.person", "cm.persons") }
        if w.owningOrgId == id { return L("co.runs") }
        let theirs = Set(people.map(\.id))
        return L("co.fromIt", ["people": L10n.count(w.memberIds.filter { theirs.contains($0) }.count, "cm.person", "cm.persons")])
    }
}

// MARK: - Lo que escribí en anónimo

/// GET /anon/conversations/:id/me. De aquí solo se usan las claves de mis alias de estos días (el alias cambia cada día).
struct AnonMineDTO: Decodable, Sendable {
    var mine: [String]
    init(from decoder: Decoder) throws { mine = try container(decoder).v("mine", []) }
}

extension AppStore {
    /// Qué alias de este chat son míos. Nunca toca el disco: ni la caché de red ni la copia local dicen quién escribió qué.
    func loadAnonMine(_ id: String) async {
        let stamp = sessionStamp
        guard let me: AnonMineDTO = try? await api.request("/anon/conversations/\(id)/me"), stamp == sessionStamp else { return }
        let keys = Set(me.mine)
        if anonMine[id] != keys { anonMine[id] = keys }
    }
    /// ¿Lo escribí yo con un alias?
    func isOwnAlias(_ m: MessageDTO) -> Bool { m.anon.map { anonMine[m.conversationId]?.contains($0.key) ?? false } ?? false }
    /// Los mismos mensajes, con los de mis alias puestos a mi nombre: para las reglas que cuentan lo que no he leído.
    func asMine(_ messages: [MessageDTO], in conversationId: String) -> [MessageDTO] {
        guard let me = me?.id, anonMine[conversationId]?.isEmpty == false else { return messages }
        return messages.map { m in guard isOwnAlias(m) else { return m }; var x = m; x.authorId = me; return x }
    }

    /// Un aviso de un alias que aún no sé de quién es: primero se pregunta si es mío. Si lo es, no suena ni cuenta.
    func announceAlias(_ m: MessageDTO) async {
        let stamp = sessionStamp
        await loadAnonMine(m.conversationId)
        guard stamp == sessionStamp else { return }
        guard isOwnAlias(m) else { return announce(m) }
        namedOK.remove(m.conversationId)
        if let c = meta(m.conversationId), c.lastMessageSeq == m.seq, c.unread == 1 {
            patchMeta(m.conversationId) { $0.lastReadSeq = m.seq; $0.unread = 0 }
        }
    }

    /// Mío con mi nombre o con mi alias: no me avisa ni me cuenta como sin leer.
    func isMine(_ m: MessageDTO) -> Bool { m.authorId == me?.id || isOwnAlias(m) }

    // MARK: Desde el iPhone no se escribe en anónimo

    /// «Con mi nombre o en anónimo» se escoge en la web y queda solo en ese navegador: el teléfono no puede saberlo. Por eso,
    /// donde se puede escribir así (o ya escribí así), nada sale con mi nombre sin que antes lo diga yo.
    func needsNameConsent(_ id: String) -> Bool {
        (meta(id)?.anonAllowed == true || anonMine[id]?.isEmpty == false) && !namedOK.contains(id)
    }

    /// Corre `run` cuando se puede escribir con mi nombre en ese chat: ya, o después de que lo confirme.
    func withName(_ id: String, _ run: @escaping () -> Void, no: @escaping () -> Void = {}) {
        guard needsNameConsent(id) else { return run() }
        if let i = nameAsks.firstIndex(where: { $0.conversationId == id }) {
            nameAsks[i].yes.append(run); nameAsks[i].no.append(no)
            if i == 0 && !nameAlertShowing() { presentNameAsk() }
            return
        }
        nameAsks.append(NameAsk(conversationId: id, yes: [run], no: [no]))
        if nameAsks.count == 1 || !nameAlertShowing() { presentNameAsk() }
    }

    /// La misma pregunta para lo que se envía esperando respuesta del servidor. Si dice que no, no sale y se dice por qué.
    func requireName(_ ids: [String]) async throws {
        for id in ids where needsNameConsent(id) {
            let ok = await withCheckedContinuation { (c: CheckedContinuation<Bool, Never>) in
                withName(id, { c.resume(returning: true) }, no: { c.resume(returning: false) })
            }
            guard ok else { throw ApiRequestError(status: 400, code: "anon_not_sent", message: L("anon.phoneNotSent")) }
        }
    }

    /// gg nombra el destino, no el chat: si el nombre es el de un chat donde se escribe en anónimo, se pregunta.
    func requireName(target: String) async throws {
        guard let d = data, !target.isEmpty else { return }
        let ids = d.conversations.filter { needsNameConsent($0.id) && target.localizedCaseInsensitiveContains(Naming.title(d, $0)) }.map(\.id)
        try await requireName(ids)
    }

    private func presentNameAsk() {
        guard let ask = nameAsks.first else { return }
        let chat = data.flatMap { d in meta(ask.conversationId).map { Naming.title(d, $0) } } ?? ""
        let stamp = sessionStamp
        namePrompt(L("anon.phoneAskTitle"), L("anon.phoneAsk", ["chat": chat, "name": me?.name ?? ""])) { [weak self] ok in
            guard let self, stamp == self.sessionStamp, self.nameAsks.first?.conversationId == ask.conversationId else { return }
            let answered = self.nameAsks.removeFirst()
            if ok { self.namedOK.insert(answered.conversationId); answered.yes.forEach { $0() } }
            else { self.show(L("anon.phoneNotSent")); answered.no.forEach { $0() } }
            self.presentNameAsk()
        }
    }

    /// Al cerrar sesión: lo que esperaba respuesta queda en «no».
    func dropNameAsks() {
        let waiting = nameAsks
        nameAsks = []; namedOK = []
        waiting.forEach { $0.no.forEach { $0() } }
    }

    /// Deja un texto al final del borrador guardado de ese chat (una respuesta desde el aviso que no se envió).
    func keepAsDraft(_ conversationId: String, text: String) {
        guard let me = me?.id ?? Prefs.lastUserId, let url = DraftStorage.url(server: api.baseURL.absoluteString, account: me, conversation: conversationId) else { return }
        var draft = DraftStorage.load(url) ?? ComposerDraft(text: "", mentions: [], files: [], gifs: [], voice: nil)
        draft.text = draft.text.isEmpty ? text : draft.text + "\n" + text
        do { try DraftStorage.save(draft, to: url) } catch { show(L("draft.saveFailed")) }
    }
}

struct NameAsk {
    var conversationId: String
    var yes: [() -> Void]
    var no: [() -> Void]
}

/// La pregunta se presenta encima de lo que haya (también de una hoja). Sin ventana donde preguntar, la respuesta es «no».
@MainActor enum NameAlert {
    private static weak var shown: UIAlertController?
    static var showing: Bool { shown?.presentingViewController != nil }
    static func ask(_ title: String, _ message: String, _ answer: @escaping (Bool) -> Void) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let windows = scenes.flatMap(\.windows)
        var top = (windows.first(where: \.isKeyWindow) ?? windows.first)?.rootViewController
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        guard let top else { return answer(false) }
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L("common.cancel"), style: .cancel) { _ in answer(false) })
        alert.addAction(UIAlertAction(title: L("anon.phoneSend"), style: .default) { _ in answer(true) })
        shown = alert
        top.present(alert, animated: true)
    }
}

import Foundation

// La página de una comunidad (CH125 · packages/contracts/src/social.ts y Community.tsx de la web): sus grupos, a cuáles entro
// de una y a cuáles les pido entrar, y quién espera mi respuesta. Crear y cambiar grupos se hace en la web por ahora.

/// Un grupo de una comunidad: los míos, los que puedo abrir y los privados que aparecen con candado.
struct CommunityGroupDTO: Decodable, Identifiable, Equatable, Sendable {
    /// Alguien que pide entrar (solo lo recibe quien administra el grupo).
    struct Ask: Decodable, Equatable, Sendable {
        let userId: String
        let at: String
        init(userId: String, at: String) { self.userId = userId; self.at = at }
        init(from decoder: Decoder) throws { let c = try container(decoder); userId = try c.decode(String.self, forKey: AnyKey("userId")); at = c.v("at", "") }
    }

    let conversationId: String
    var name: String
    var description: String
    /// announcements · everyone · open · private · hidden.
    var access: String
    var memberCount: Int
    var joined: Bool
    var avatarUrl: String?
    /// Ya pedí entrar y me falta la respuesta.
    var requested: Bool
    /// Es público, pero de él me sacaron: para volver hay que pedirlo.
    var mustAsk: Bool
    var requests: [Ask]
    /// Hasta tres personas que administran un grupo privado: a quién le llega mi solicitud.
    var hosts: [String]
    var id: String { conversationId }

    var isAnnouncements: Bool { access == "announcements" }
    /// Se entra sin pedirle permiso a nadie. Un tipo que no se conoce se trata como privado.
    var isOpen: Bool { ["announcements", "everyone", "open"].contains(access) }
    /// Para entrar tienen que aceptarme: un grupo privado, o uno público del que me sacaron.
    var asksToEnter: Bool { !isOpen || mustAsk }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        conversationId = try c.decode(String.self, forKey: AnyKey("conversationId"))
        name = c.v("name", "")
        description = c.v("description", "")
        access = c.v("access", "private")
        memberCount = c.int("memberCount")
        joined = c.v("joined", false)
        avatarUrl = c.o("avatarUrl")
        requested = c.v("requested", false)
        mustAsk = c.v("mustAsk", false)
        requests = c.lossyArray("requests")
        hosts = c.v("hosts", [])
    }

    /// Solo «Avisos» se traduce: es el nombre que pone el servidor. Si lo cambiaron, va el suyo.
    func title(_ conv: ConversationDTO?) -> String {
        isAnnouncements && ["Avisos", "Announcements"].contains(name) ? L("cm.announcements") : conv?.name ?? name
    }

    /// Lo que se sabe de él antes de entrar: de qué es y cuánta gente hay o, si se pide entrar, a quién le llega.
    func about(_ d: BootstrapDTO) -> String {
        let run = joined || isOpen ? [] : hosts.compactMap { d.person(id: $0)?.name }.map(WelcomeCards.firstName)
        let who = !run.isEmpty ? L("cm.askWho", ["name": run.formatted(.list(type: .and).locale(L10n.locale))]) : isAnnouncements ? "" : L10n.count(memberCount, "cm.person", "cm.persons")
        return [isAnnouncements && description.isEmpty ? L("cm.announceHint") : description, who].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

/// GET /communities/:id. Los grupos ocultos donde no estoy no vienen, salvo que la administre.
struct CommunityDTO: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    var name: String
    var info: CommunityInfoDTO
    var canManage: Bool
    var memberIds: [String]
    /// Quiénes la administran: a uno de ellos le llega «Me interesa».
    var adminIds: [String]
    var groups: [CommunityGroupDTO]
    /// Con qué se presenta, además de su nombre, su descripción y su cara.
    var show: CommunityShowDTO?

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        name = c.v("name", "")
        info = try CommunityInfoDTO(from: decoder)
        canManage = c.v("canManage", false)
        memberIds = c.v("memberIds", []); adminIds = c.v("adminIds", [])
        groups = c.lossyArray("groups")
        show = c.o("show")
    }

    /// Los avisos, los míos, los que puedo abrir y los que piden permiso, cada uno en su lugar.
    var news: [CommunityGroupDTO] { groups.filter(\.isAnnouncements) }
    var yours: [CommunityGroupDTO] { groups.filter { !$0.isAnnouncements && $0.joined } }
    var open: [CommunityGroupDTO] { groups.filter { !$0.isAnnouncements && !$0.joined && $0.isOpen } }
    var closed: [CommunityGroupDTO] { groups.filter { !$0.joined && !$0.isOpen } }

    struct Waiting: Identifiable, Equatable, Sendable {
        var group: CommunityGroupDTO
        var ask: CommunityGroupDTO.Ask
        var id: String { group.id + "|" + ask.userId }
    }
    /// Quiénes esperan mi respuesta, primero quien lleva más tiempo.
    var waiting: [Waiting] { groups.flatMap { g in g.requests.map { Waiting(group: g, ask: $0) } }.sorted { $0.ask.at < $1.ask.at } }

    /// De qué empresas es su gente: la mía primero y luego las que más tienen.
    static func companies(_ d: BootstrapDTO, _ memberIds: [String]) -> [Company] {
        let count = memberIds.reduce(into: [String: Int]()) { if let o = d.person(id: $1)?.orgId { $0[o, default: 0] += 1 } }, mine = d.me.primaryOrgId
        return count.compactMap { id, n in Naming.org(d, id).map { Company($0, people: n) } }.sorted { a, b in
            if (a.id == mine) != (b.id == mine) { return a.id == mine }
            return a.people == b.people ? a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending : a.people > b.people
        }
    }

    /// Los grupos donde entré desde la última vez que miré, si los había pedido.
    func accepted(since before: CommunityDTO?) -> [CommunityGroupDTO] {
        let asked = Set((before?.groups ?? []).filter { $0.requested && !$0.joined }.map(\.id))
        return groups.filter { $0.joined && asked.contains($0.id) }
    }
}

extension AppStore {
    /// Cambió una comunidad. Si no la tengo, me acaban de sumar. Se espacia: entran muchas personas seguidas y avisa a todas.
    func communityChanged(_ id: String) {
        guard data?.workspaces.contains(where: { $0.id == id }) == true else { scheduleBootstrap(); return }
        guard communityTasks[id] == nil else { return }
        let stamp = sessionStamp
        communityTasks[id] = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64.random(in: 300_000_000...1_500_000_000))
            guard let self, !Task.isCancelled, stamp == self.sessionStamp else { return }
            self.communityTasks[id] = nil
            _ = try? await self.loadCommunity(id)
        }
    }

    @discardableResult func loadCommunity(_ id: String) async throws -> CommunityDTO {
        let stamp = sessionStamp, c: CommunityDTO
        do { c = try await api.request("/communities/\(id)") } catch {
            // Me sacaron, me salí o la archivaron.
            if stamp == sessionStamp, (error as? ApiRequestError)?.status == 404 { communities[id] = nil; scheduleBootstrap() }
            throw error
        }
        try requireSession(stamp)
        if communities[id] != c { communities[id] = c }
        // Lo que se ve de ella en Grupos, sin esperar al próximo snapshot.
        if let w = data?.workspaces.first(where: { $0.id == id }), w.community != nil, w.name != c.name || w.memberIds != c.memberIds || w.community != c.info {
            patchWorkspace(id) { $0.name = c.name; $0.memberIds = c.memberIds; $0.community = c.info }
        }
        if let d = data, c.memberIds.contains(where: { $0 != d.me.id && d.person(id: $0) == nil }) { scheduleBootstrap() }
        return c
    }

    private struct Entry: Decodable { var joined = false; init(from d: Decoder) throws { joined = (try container(d)).v("joined", false) } }
    /// Tras un cambio mío: la comunidad y, si entré a un grupo, la lista de chats.
    private func afterCommunity(_ id: String, lists: Bool) async {
        async let page: CommunityDTO? = try? loadCommunity(id)
        if lists { try? await loadBootstrap() }
        _ = await page
    }

    func joinCommunityGroup(_ id: String, _ conversationId: String) async throws {
        let _: Entry = try await api.request("/communities/\(id)/groups/\(conversationId)/join", method: "POST", json: [:])
        await afterCommunity(id, lists: true)
    }
    /// Pedir entrar a un grupo privado, o a uno público del que me sacaron. `true`: mientras miraba la lista lo volvieron público, así que ya entré.
    func requestCommunityGroup(_ id: String, _ conversationId: String) async throws -> Bool {
        let r: Entry = try await api.request("/communities/\(id)/groups/\(conversationId)/request", method: "POST", json: [:])
        await afterCommunity(id, lists: r.joined)
        return r.joined
    }
    func cancelCommunityRequest(_ id: String, _ conversationId: String) async throws {
        let _: Entry = try await api.request("/communities/\(id)/groups/\(conversationId)/request", method: "DELETE")
        await afterCommunity(id, lists: false)
    }
    /// `nil` deshace un «Ahora no».
    func answerCommunityRequest(_ id: String, _ conversationId: String, user: String, accept: Bool?) async throws {
        let _: Entry = try await api.request("/communities/\(id)/groups/\(conversationId)/requests/\(user)", method: "POST", json: ["accept": accept.map { $0 as Any } ?? NSNull()])
        await afterCommunity(id, lists: false)
    }
}

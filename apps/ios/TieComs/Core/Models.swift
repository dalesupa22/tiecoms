import Foundation

/// Versión del contrato que habla esta app (ver packages/contracts).
enum Contract {
    static let version = "2026-09-29.1"
}

// MARK: - Decodificación tolerante
//
// Regla del contrato: el API solo hace cambios aditivos. Una app instalada debe
// seguir funcionando cuando aparezcan campos nuevos o un opcional llegue nulo,
// así que cada DTO ignora claves desconocidas (comportamiento por defecto de
// Codable) y usa valores por defecto cuando falta un campo, llega null o llega
// con otro tipo.

struct AnyKey: CodingKey {
    var stringValue: String
    var intValue: Int?
    init(_ s: String) { stringValue = s }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { stringValue = String(intValue); self.intValue = intValue }
}

extension KeyedDecodingContainer where K == AnyKey {
    /// Valor o `fallback` si falta, es null o tiene otro tipo.
    func v<T: Decodable>(_ key: String, _ fallback: T) -> T {
        (try? decodeIfPresent(T.self, forKey: AnyKey(key))) ?? fallback
    }
    /// Opcional tolerante.
    func o<T: Decodable>(_ key: String) -> T? {
        (try? decodeIfPresent(T.self, forKey: AnyKey(key))) ?? nil
    }
    /// Número entero aunque llegue como Double o String.
    func int(_ key: String, _ fallback: Int = 0) -> Int {
        if let i = try? decodeIfPresent(Int.self, forKey: AnyKey(key)) { return i }
        if let d = try? decodeIfPresent(Double.self, forKey: AnyKey(key)) { return Int(d) }
        if let s = try? decodeIfPresent(String.self, forKey: AnyKey(key)), let i = Int(s) { return i }
        return fallback
    }
    func intOpt(_ key: String) -> Int? {
        if let i = try? decodeIfPresent(Int.self, forKey: AnyKey(key)) { return i }
        if let d = try? decodeIfPresent(Double.self, forKey: AnyKey(key)) { return Int(d) }
        return nil
    }
}

func container(_ d: Decoder) throws -> KeyedDecodingContainer<AnyKey> {
    try d.container(keyedBy: AnyKey.self)
}

// MARK: - Entidades

struct AvailabilityDTO: Codable, Equatable, Sendable {
    var mode: String?
    var until: String?
    var silent: Bool
    var revision: Int
    var active: Bool { until.flatMap(ISODate.parse).map { $0 > Date() } ?? (mode != nil && !silent) }
    var effectiveSilent: Bool { active && silent }
}

struct UserDTO: Codable, Equatable, Sendable {
    var id: String
    var name: String
    var email: String?
    var kind: String
    var title: String?
    var area: String?
    var primaryOrgId: String?
    /// Ruta relativa de la foto (/api/v1/avatars/<uuid>) o nil.
    var avatarUrl: String?
    /// «No molestar» hasta esta fecha (bootstrap `me.dndUntil`; null o ausente = apagado). SPEC-silencio §3.
    var dndUntil: String?
    /// Modo sueño (bootstrap `me.sleep`, evento `me.sleep`); ausente = servidor anterior. docs/PROGRAMADOS.md.
    var sleep: SleepDTO?
    /// Sonido predeterminado de los chats y tono de llamada (docs/SONIDOS.md); nil = los de fábrica (pop, clasico).
    var messageSound: String?
    var ringtone: String?
    /// Permiso de IA guardado (users.ai_consent_at; gg en el chat lo exige). Ausente = servidor anterior.
    var aiConsent: Bool?
    var availability: AvailabilityDTO?

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        sleep = c.o("sleep")
        messageSound = c.o("messageSound")
        ringtone = c.o("ringtone")
        name = c.v("name", "")
        email = c.o("email")
        kind = c.v("kind", "human")
        title = c.o("title")
        area = c.o("area")
        primaryOrgId = c.o("primaryOrgId")
        avatarUrl = c.o("avatarUrl")
        dndUntil = c.o("dndUntil")
        aiConsent = c.o("aiConsent")
        availability = c.o("availability")
    }
}

/// Modo sueño: todas las noches, de `start` a `end` (HH:MM en `tz`), no suena nada.
struct SleepDTO: Codable, Equatable, Sendable {
    var on: Bool
    var start: String
    var end: String
    var tz: String
    var tzAuto: Bool
    init(on: Bool = true, start: String = "22:00", end: String = "07:00", tz: String = "America/Bogota", tzAuto: Bool = true) {
        self.on = on; self.start = start; self.end = end; self.tz = tz; self.tzAuto = tzAuto
    }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        on = c.v("on", true); start = c.v("start", "22:00"); end = c.v("end", "07:00")
        tz = c.v("tz", "America/Bogota"); tzAuto = c.v("tzAuto", true)
    }
    var window: SleepWindow? { on ? SleepWindow(start: start, end: end, tz: tz) : nil }
}

/// Ventana de descanso de otra persona (`people[].sleep`).
struct SleepWindow: Codable, Equatable, Sendable {
    var start: String
    var end: String
    var tz: String
    init(start: String, end: String, tz: String) { self.start = start; self.end = end; self.tz = tz }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        start = c.v("start", "22:00"); end = c.v("end", "07:00"); tz = c.v("tz", "America/Bogota")
    }
}

/// Un texto vacío es lo mismo que ninguno.
func filled(_ s: String?) -> String? { s.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } }

struct OrganizationDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var mark: String
    var colorBg: String
    var colorFg: String
    /// Su logo (/api/v1/avatars/<id>), si subió uno: reemplaza a la marca de letras.
    var logoUrl: String?
    var myRole: String?
    /// none | idp | dns
    var verification: String
    var verifiedDomain: String?
    /// El dominio de un correo que alguien de ahí comprobó, aunque la empresa no esté verificada.
    var mailDomain: String?
    /// No es una empresa: es esta persona, que entró con un correo personal y participa a su nombre.
    var personId: String?
    /// 👀 y ✅ con acción para la gente de esta empresa (docs/REACCIONES_ENLACES.md). Activas por defecto.
    var reactionActions = true

    var canAdmin: Bool { myRole == "owner" || myRole == "admin" }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        verification = c.v("verification", "none")
        verifiedDomain = c.o("verifiedDomain")
        mailDomain = filled(c.o("mailDomain"))
        personId = filled(c.o("personId"))
        name = c.v("name", "")
        mark = c.v("mark", "")
        colorBg = c.v("colorBg", "#E0DACE")
        colorFg = c.v("colorFg", "#5C554C")
        logoUrl = c.o("logoUrl")
        myRole = c.o("myRole")
        reactionActions = c.v("reactionActions", true)
    }
}

struct PersonDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var kind: String
    var orgId: String?
    var title: String?
    var area: String?
    var guest: Bool
    var guestUntil: String?
    /// Ruta relativa de la foto (/api/v1/avatars/<uuid>) o nil: se muestran iniciales.
    var avatarUrl: String?
    /// Su horario de descanso (`people[].sleep`), o nil si lo tiene apagado.
    var sleep: SleepWindow?
    var availability: AvailabilityDTO?
    /// Datos de su perfil (CH102 ficha de persona): opcionales, servidores viejos no los mandan.
    var phone: String?
    var company: String?
    var bio: String?

    init(id: String, name: String, kind: String = "human", orgId: String? = nil, avatarUrl: String? = nil) {
        self.id = id; self.name = name; self.kind = kind; self.orgId = orgId; self.avatarUrl = avatarUrl; self.guest = false
    }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        sleep = c.o("sleep")
        availability = c.o("availability")
        name = c.v("name", "")
        kind = c.v("kind", "human")
        orgId = c.o("orgId")
        title = c.o("title")
        area = c.o("area")
        guest = c.v("guest", false)
        guestUntil = c.o("guestUntil")
        avatarUrl = c.o("avatarUrl")
        phone = c.o("phone")
        company = c.o("company")
        bio = c.o("bio")
    }
}

/// Lo que viaja con cada espacio que es una comunidad (CH125). Todo es opcional: un servidor anterior manda menos.
struct CommunityInfoDTO: Codable, Equatable, Sendable {
    var description: String
    /// Su emoji y su color («#RRGGBB»); sin ellos, su inicial y un color fijo según su id.
    var icon: String?
    var color: String?
    var photoUrl: String?
    var coverUrl: String?
    /// El grupo de avisos: lo leen todas las personas y escribe quien administra.
    var announcementsId: String?
    /// Personas que piden entrar a un grupo que yo administro.
    var requests: Int
    /// Grupos a la vista donde no estoy.
    var more: Int

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        description = c.v("description", "")
        icon = c.o("icon")
        color = c.o("color")
        photoUrl = c.o("photoUrl")
        coverUrl = filled(c.o("coverUrl"))
        announcementsId = c.o("announcementsId")
        requests = max(0, c.int("requests"))
        more = max(0, c.int("more"))
    }
}

struct WorkspaceDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    var department: String?
    var glyph: String?
    var owningOrgId: String
    var organizationIds: [String]
    var memberIds: [String]
    var myRole: String
    var createdAt: String
    var pinnedAt: String?
    /// Espacio casa de la empresa («Tu organización»): sus grupos van sin cabecera de espacio. API viejo: false.
    var isOrgHome: Bool = false
    /// Empresa invitada que aún no entra: la relación se muestra con este nombre y como pendiente.
    var counterpartName: String?
    /// Es una comunidad: junta gente de varias empresas y sus grupos no son una relación con ninguna de ellas.
    var community: CommunityInfoDTO?
    var isCommunity: Bool { community != nil }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        isOrgHome = c.v("isOrgHome", false)
        community = c.o("community")
        counterpartName = c.o("counterpartName")
        name = c.v("name", "")
        department = c.o("department")
        glyph = c.o("glyph")
        owningOrgId = c.v("owningOrgId", "")
        organizationIds = c.v("organizationIds", [])
        memberIds = c.v("memberIds", [])
        myRole = c.v("myRole", "member")
        createdAt = c.v("createdAt", "")
        pinnedAt = c.o("pinnedAt")
    }
}

/// `multi` = chat grupal entre personas (de una o varias empresas) que no vive en un espacio.
enum ConversationKind: String, Codable, Sendable { case group, `internal`, direct, multi
    /// Directos y chats grupales van juntos en la lista (no pertenecen a un espacio).
    var isChat: Bool { self == .direct || self == .multi }
}

struct ConversationDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var workspaceId: String?
    var kind: ConversationKind
    var level: String?
    var name: String?
    var internalOrgId: String?
    var memberIds: [String]
    var lastMessageSeq: Int
    var lastEventSeq: Int
    var lastMessageAt: String?
    var lastMessagePreview: String?
    var lastReadSeq: Int
    var unread: Int
    var canPost: Bool
    var canManage: Bool
    var historyFromSeq: Int
    // Campos nuevos (bifurcaciones/issues): opcionales para convivir con API antiguos.
    var parentId: String?
    /// Sidechat abierto desde un asunto: las tareas creadas aquí son hijas de él (docs/TAREAS.md).
    var sideIssueId: String?
    var parentMessageId: String?
    var parentMessageSeq: Int?
    var deriveKind: String?
    var deriveReason: String?
    var returnedAt: String?
    var openIssues: Int
    /// Preferencia personal: fijada arriba.
    var pinnedAt: String?
    /// Foto del grupo (/api/v1/avatars/<id>), si tiene.
    var avatarUrl: String?
    /// Último mensaje de una persona (el API lo manda para que la lista no muestre mensajes de sistema).
    var lastHumanPreview: HumanPreview?
    /// Preferencia personal: silenciada hasta esta fecha (no avisa).
    var mutedUntil: String?
    /// Sonido de este chat (docs/SONIDOS.md): uno de MESSAGE_SOUNDS, "none" o nil = el predeterminado.
    var sound: String?
    /// Menciones a mí (o @todos) sin leer (SPEC-v4 H).
    var readRevision: Int?
    var unreadMentions: Int = 0
    /// Admins explícitos del grupo (orden de ingreso). Solo en group/internal/multi; nil = servidor anterior
    /// (docs/ADMINS-INTEGRACIONES.md §1).
    var adminIds: [String]? = nil
    /// Quien creó el grupo: no se le quita el admin ni se le saca. nil = servidor anterior.
    var createdBy: String? = nil
    /// Rol de cada quien en el grupo, con sus palabras (CH125, como la etiqueta de miembro de WhatsApp): persona → texto.
    /// nil = servidor anterior o un directo (no se muestra nada de esto).
    var memberTags: [String: String]? = nil
    /// Archivado para mí: no sale en las listas ni cuenta; se encuentra al buscar y en «Archivados».
    var archived = false
    /// En una comunidad, quién entra: announcements, everyone, open, private o hidden. nil en los demás grupos.
    var communityAccess: String? = nil
    /// Aquí se puede escribir en anónimo, sea o no de una comunidad.
    var anonAllowed = false

    /// Un grupo de la comunidad al que no se entra solo. `closed` es como lo llamaba el servidor anterior.
    var isPrivateHere: Bool { ["private", "hidden", "closed"].contains(communityAccess ?? "") }
    var isMuted: Bool { (ISODate.parse(mutedUntil) ?? .distantPast) > Date() }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        workspaceId = c.o("workspaceId")
        // Un tipo desconocido se trata como grupo: se ve y se puede leer.
        kind = ConversationKind(rawValue: c.v("kind", "group")) ?? .group
        level = c.o("level")
        name = c.o("name")
        internalOrgId = c.o("internalOrgId")
        memberIds = c.v("memberIds", [])
        lastMessageSeq = c.int("lastMessageSeq")
        lastEventSeq = c.int("lastEventSeq")
        lastMessageAt = c.o("lastMessageAt")
        lastMessagePreview = c.o("lastMessagePreview")
        lastReadSeq = c.int("lastReadSeq")
        readRevision = c.intOpt("readRevision")
        unread = c.int("unread")
        canPost = c.v("canPost", true)
        canManage = c.v("canManage", false)
        historyFromSeq = c.int("historyFromSeq")
        parentId = c.o("parentId")
        sideIssueId = c.o("sideIssueId")
        parentMessageId = c.o("parentMessageId")
        parentMessageSeq = c.intOpt("parentMessageSeq")
        deriveKind = c.o("deriveKind")
        deriveReason = c.o("deriveReason")
        returnedAt = c.o("returnedAt")
        pinnedAt = c.o("pinnedAt")
        avatarUrl = c.o("avatarUrl")
        lastHumanPreview = c.o("lastHumanPreview")
        unreadMentions = c.int("unreadMentions")
        openIssues = c.int("openIssues")
        mutedUntil = c.o("mutedUntil")
        sound = c.o("sound")
        adminIds = c.o("adminIds")
        createdBy = c.o("createdBy")
        memberTags = c.o("memberTags")
        archived = c.v("archived", false)
        communityAccess = c.o("communityAccess")
        anonAllowed = c.v("anonAllowed", false)
    }
}

/// Quien escribe sin decir quién es (CH125): un alias fijo en ese grupo, distinto en cada uno.
struct AnonAliasDTO: Codable, Equatable, Hashable, Sendable {
    /// Autor de todos los mensajes anónimos. Es uno solo para todas las personas: no es nadie, no tiene perfil ni directo.
    static let userId = "0a9a9a9a-0000-4000-8000-0000000000a0"
    var key: String
    var name: String
    var nameEn: String
    var emoji: String
    var color: String

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        key = c.v("key", "")
        name = c.v("name", "")
        nameEn = c.v("nameEn", "")
        emoji = c.v("emoji", "")
        color = c.v("color", "")
    }

    /// Su nombre en el idioma de la app.
    var shown: String { L10n.lang == "en" && !nameEn.isEmpty ? nameEn : name }
    /// Como firma en un aviso, donde no va su cara (igual que el push del servidor).
    var signature: String { [emoji, shown].filter { !$0.isEmpty }.joined(separator: " ") }
}

struct MessageDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var conversationId: String
    var seq: Int
    var authorId: String
    /// Escrito con un alias: `authorId` es el de todos los anónimos y quien escribe se reconoce por este.
    var anon: AnonAliasDTO?
    /// No hay una persona a quien escribirle, llamar, ver o bloquear: detrás de esa cuenta hay varias.
    var isAnonymous: Bool { anon != nil || authorId == AnonAliasDTO.userId }
    var clientMessageId: String?
    var kind: String
    var body: String
    var displayBody: String?
    var visibleBody: String { displayBody ?? body }
    var replyTo: String?
    var mergedFrom: String?
    /// 'side' | 'same' | 'internal' | 'directive' (qué tipo de conversación se llevó al hilo).
    var mergedKind: String?
    var forwarded: ForwardedInfo?
    /// Vista previa del primer enlace; llega después del envío con `message.updated`.
    var linkPreview: LinkPreviewDTO?
    /// Adjuntos (vacío en mensajes viejos).
    var attachments: [AttachmentDTO] = []
    /// Menciones válidas, ordenadas por start (offsets UTF-16 sobre body).
    var mentions: [Mention] = []
    /// Reacciones (orden de la primera). Llegan en vivo con `message.updated`: no suben no leídos ni marcan «editado».
    var reactions: [ReactionDTO] = []
    /// Tema del mensaje (docs/TEMAS.md). nil = sin tema o servidor anterior que no lo manda.
    var topicId: String?
    /// Quién le puso el tema (cualquiera del chat puede).
    var topicBy: String?
    /// `#Nombre` de conversaciones en el texto (tanda 1.7 §1).
    var refs: [MessageRef] = []
    /// Una sola vista (tanda 1.7 §7): el contenido solo sale por POST /messages/:id/open.
    var viewOnce = false
    /// 'unopened' | 'opened' (para quien no es autor) o 'sent' (para el autor).
    var viewOnceState: String?
    /// Solo para el autor: quién lo abrió.
    var openedBy: [ViewOnceOpen] = []
    var createdAt: String
    var editedAt: String?
    var deletedAt: String?

    var isSystem: Bool { kind == "system" }
    /// Mensaje de sistema estructurado ({"k": …}).
    /// Se decodifica una vez por texto (CH035): las tarjetas lo consultan varias veces por pintada.
    var systemPayload: [String: Any]? {
        guard isSystem, body.hasPrefix("{") else { return nil }
        let key = body as NSString
        if let hit = Self.payloadCache.object(forKey: key) { return hit.value }
        let parsed = body.data(using: .utf8).flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
        Self.payloadCache.setObject(PayloadBox(parsed), forKey: key, cost: key.length)
        return parsed
    }
    private final class PayloadBox { let value: [String: Any]?; init(_ v: [String: Any]?) { value = v } }
    private static let payloadCache: NSCache<NSString, PayloadBox> = {
        let c = NSCache<NSString, PayloadBox>(); c.countLimit = 600; c.totalCostLimit = 1_000_000; return c
    }()

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        conversationId = c.v("conversationId", "")
        seq = c.int("seq")
        authorId = c.v("authorId", "")
        anon = c.o("anon")
        clientMessageId = c.o("clientMessageId")
        kind = c.v("kind", "text")
        body = c.v("body", "")
        displayBody = c.o("displayBody")
        replyTo = c.o("replyTo")
        mergedFrom = c.o("mergedFrom")
        mergedKind = c.o("mergedKind")
        forwarded = c.o("forwarded")
        linkPreview = c.o("linkPreview")
        attachments = c.lossyArray("attachments")
        mentions = c.lossyArray("mentions")
        reactions = c.lossyArray("reactions")
        topicId = c.o("topicId")
        topicBy = c.o("topicBy")
        refs = c.lossyArray("refs")
        viewOnce = c.v("viewOnce", false)
        viewOnceState = c.o("viewOnceState")
        openedBy = c.lossyArray("openedBy")
        createdAt = c.v("createdAt", "")
        editedAt = c.o("editedAt")
        deletedAt = c.o("deletedAt")
    }

    init(id: String, conversationId: String, seq: Int, authorId: String, clientMessageId: String?, kind: String = "text",
         body: String, createdAt: String) {
        self.id = id; self.conversationId = conversationId; self.seq = seq; self.authorId = authorId
        self.clientMessageId = clientMessageId; self.kind = kind; self.body = body; self.createdAt = createdAt
    }
}

// Temas del chat (docs/TEMAS.md). Aquí y no en Topics.swift: la extensión Compartir compila este archivo.
/// Tema fijo de una conversación. `archivedAt` ≠ nil = archivado (sale de la fila, sus mensajes quedan en gris).
struct TopicDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var conversationId: String
    var name: String
    /// Uno de `TopicRules.colors`; un color que esta versión no conoce se pinta azul.
    var color: String
    var icon: String
    var position: Int
    var archivedAt: String?
    var createdBy: String
    var createdAt: String

    var isArchived: Bool { archivedAt != nil }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        conversationId = c.v("conversationId", "")
        name = c.v("name", "")
        color = c.v("color", "blue")
        icon = c.v("icon", "#")
        position = c.int("position")
        archivedAt = c.o("archivedAt")
        createdBy = c.v("createdBy", "")
        createdAt = c.v("createdAt", "")
    }

    init(id: String, conversationId: String, name: String, color: String = "blue", icon: String = "#", position: Int = 0,
         archivedAt: String? = nil, createdBy: String = "", createdAt: String = "") {
        self.id = id; self.conversationId = conversationId; self.name = name; self.color = color; self.icon = icon
        self.position = position; self.archivedAt = archivedAt; self.createdBy = createdBy; self.createdAt = createdAt
    }
}

/// `{ topics }` (GET, PATCH, DELETE) o `{ topic, topics }` (POST).
struct TopicsResult: Decodable, Sendable {
    var topic: TopicDTO?
    var topics: [TopicDTO]
    var cleared: Int?
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        topic = c.o("topic")
        topics = c.lossyArray("topics")
        cleared = c.intOpt("cleared")
    }
}

/// Vista previa de un enlace. `imageUrl` es relativa al API (/api/v1/previews/<uuid>), pública y cacheable.
struct LinkPreviewDTO: Codable, Equatable, Sendable {
    var url: String
    var title: String?
    var description: String?
    var siteName: String?
    var imageUrl: String?

    init(url: String, title: String? = nil, description: String? = nil, siteName: String? = nil, imageUrl: String? = nil) {
        self.url = url; self.title = title; self.description = description; self.siteName = siteName; self.imageUrl = imageUrl
    }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        url = try c.decode(String.self, forKey: AnyKey("url"))
        title = c.o("title")
        description = c.o("description")
        siteName = c.o("siteName")
        imageUrl = c.o("imageUrl")
    }

    /// Sitio para mostrar: siteName o el host sin «www.».
    var host: String {
        if let s = siteName, !s.isEmpty { return s }
        let h = URL(string: url)?.host ?? url
        return h.hasPrefix("www.") ? String(h.dropFirst(4)) : h
    }
}

struct BootstrapDTO: Codable, Equatable, Sendable {
    var contract: String
    var serverTime: String
    var me: UserDTO
    var organizations: [OrganizationDTO] { didSet { lookup = Lookup() } }
    var workspaces: [WorkspaceDTO]
    var conversations: [ConversationDTO] { didSet { convLookup = ConvLookup() } }
    var people: [PersonDTO] { didSet { lookup = Lookup() } }
    /// Funciones que el servidor tiene prendidas (aditivo: un servidor viejo no lo manda).
    var features: FeaturesDTO?
    /// Índices por id (1.7.1): `Naming.person`/`org` se llaman miles de veces por pintada (autor de cada burbuja,
    /// filas de Inicio). Se arman la primera vez y se descartan al cambiar `people`/`organizations`.
    private var lookup = Lookup()
    /// Índices de conversaciones (CH035): `meta(id)` y los hilos/laterales que cuelgan de cada mensaje se consultan por
    /// cada burbuja en cada pintada. Aparte del de personas: `conversations` cambia con cada mensaje y no debe tirarlo.
    private var convLookup = ConvLookup()

    private enum CodingKeys: String, CodingKey { case contract, serverTime, me, organizations, workspaces, conversations, people, features }

    static func == (a: BootstrapDTO, b: BootstrapDTO) -> Bool {
        a.contract == b.contract && a.serverTime == b.serverTime && a.me == b.me && a.organizations == b.organizations
            && a.workspaces == b.workspaces && a.conversations == b.conversations && a.people == b.people && a.features == b.features
    }

    /// Mismo contenido aunque el servidor lo haya generado en otro instante (`serverTime` cambia en cada respuesta).
    /// Incluye lo que `==` deja fuera. Sirve para no reasignar el snapshot —y repintar toda la app— si nada cambió (CH035).
    func sameContent(as o: BootstrapDTO) -> Bool {
        contract == o.contract && me == o.me && organizations == o.organizations && workspaces == o.workspaces
            && conversations == o.conversations && people == o.people && features == o.features
            && myActiveCall == o.myActiveCall && missedCalls == o.missedCalls && waInbox == o.waInbox && mailPins == o.mailPins
    }

    func person(id: String) -> PersonDTO? { lookup.person(id, people) }
    func organization(id: String) -> OrganizationDTO? { lookup.org(id, organizations) }
    /// La primera conversación con ese id (como `conversations.first { $0.id == id }`), en O(1).
    func conversation(id: String) -> ConversationDTO? { convLookup.byId(id, conversations) }
    func conversationIndex(id: String) -> Int? { convLookup.index(id, conversations) }
    /// Las que cuelgan de un mensaje (`parentMessageId`), en el orden de `conversations`.
    func conversations(parentMessageId: String) -> [ConversationDTO] { convLookup.children(ofMessage: parentMessageId, conversations) }
    /// Las que cuelgan de una conversación (`parentId`), en el orden de `conversations`.
    func conversations(parentId: String) -> [ConversationDTO] { convLookup.children(of: parentId, conversations) }

    final class ConvLookup: @unchecked Sendable {
        private let lock = NSLock()
        private var ids: [String: Int]?
        private var byMessage: [String: [Int]]?
        private var byParent: [String: [Int]]?
        func index(_ id: String, _ list: [ConversationDTO]) -> Int? {
            lock.lock(); defer { lock.unlock() }
            if ids == nil {
                var out: [String: Int] = [:]
                out.reserveCapacity(list.count)
                for (i, c) in list.enumerated() where out[c.id] == nil { out[c.id] = i }
                ids = out
            }
            return ids?[id]
        }
        func byId(_ id: String, _ list: [ConversationDTO]) -> ConversationDTO? { index(id, list).map { list[$0] } }
        func children(ofMessage id: String, _ list: [ConversationDTO]) -> [ConversationDTO] {
            lock.lock(); defer { lock.unlock() }
            if byMessage == nil {
                var out: [String: [Int]] = [:]
                for (i, c) in list.enumerated() { if let m = c.parentMessageId { out[m, default: []].append(i) } }
                byMessage = out
            }
            return (byMessage?[id] ?? []).map { list[$0] }
        }
        func children(of id: String, _ list: [ConversationDTO]) -> [ConversationDTO] {
            lock.lock(); defer { lock.unlock() }
            if byParent == nil {
                var out: [String: [Int]] = [:]
                for (i, c) in list.enumerated() { if let p = c.parentId { out[p, default: []].append(i) } }
                byParent = out
            }
            return (byParent?[id] ?? []).map { list[$0] }
        }
    }

    final class Lookup: @unchecked Sendable {
        private let lock = NSLock()
        private var people: [String: Int]?
        private var orgs: [String: Int]?
        func person(_ id: String, _ list: [PersonDTO]) -> PersonDTO? {
            lock.lock(); defer { lock.unlock() }
            if people == nil { people = Self.index(list.map(\.id)) }
            return people?[id].map { list[$0] }
        }
        func org(_ id: String, _ list: [OrganizationDTO]) -> OrganizationDTO? {
            lock.lock(); defer { lock.unlock() }
            if orgs == nil { orgs = Self.index(list.map(\.id)) }
            return orgs?[id].map { list[$0] }
        }
        /// El primero con cada id (como `first { $0.id == id }`).
        private static func index(_ ids: [String]) -> [String: Int] {
            var out: [String: Int] = [:]
            out.reserveCapacity(ids.count)
            for (i, id) in ids.enumerated() where out[id] == nil { out[id] = i }
            return out
        }
    }

    /// 1.7.1: mi llamada en curso (en cualquiera de mis dispositivos).
    var myActiveCall: CallDTO?
    /// Llamadas perdidas que no he visto (se quita al abrir Llamadas). Ausente = servidor anterior (0).
    var missedCalls: Int?
    /// Chats de WhatsApp movidos a la bandeja (contrato 1-oct-2026). nil = servidor anterior.
    var waInbox: [WaChatDTO]?
    /// Correos fijados (migr. 096). nil = servidor anterior.
    var mailPins: [MailPinDTO]?

    /// Llamadas de voz y video (docs/LLAMADAS.md): sin esto no hay botones, franja ni pestaña.
    var callsEnabled: Bool { features?.calls == true }
    /// Correo en el chat: sin esto no hay ＋ › Correo, ni Tú › Correo, ni tarjeta en Hoy.
    var mailEnabled: Bool { features?.mail == true }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        features = c.o("features")
        myActiveCall = c.o("myActiveCall")
        missedCalls = c.intOpt("missedCalls")
        waInbox = c.contains(AnyKey("waInbox")) ? c.lossyArray("waInbox") : nil
        mailPins = c.contains(AnyKey("mailPins")) ? c.lossyArray("mailPins") : nil
        contract = c.v("contract", "")
        serverTime = c.v("serverTime", "")
        me = try c.decode(UserDTO.self, forKey: AnyKey("me"))
        organizations = c.lossyArray("organizations")
        workspaces = c.lossyArray("workspaces")
        conversations = c.lossyArray("conversations")
        people = c.lossyArray("people")
    }
}

struct FeaturesDTO: Codable, Equatable, Sendable {
    var calls: Bool
    /// Correo y WhatsApp en el chat (docs/CORREO.md, MAIL_ENABLED). Ausente = servidor anterior (apagado).
    var mail: Bool = false
    init(calls: Bool, mail: Bool = false) { self.calls = calls; self.mail = mail }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        calls = c.v("calls", false)
        mail = c.v("mail", false)
    }
}

// Llamadas (docs/LLAMADAS.md). Aquí y no en Calls.swift: los eventos de este archivo los usa también la extensión Compartir.
/// Una llamada de una conversación (a lo sumo una activa por conversación).
struct CallDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var conversationId: String
    /// 'audio' | 'video'
    var kind: String
    var startedBy: String
    var startedAt: String
    var endedAt: String?
    /// Quienes están dentro ahora mismo.
    var activeUserIds: [String]
    /// La transcripción está prendida (todos lo ven en la llamada).
    var transcribing: Bool
    /// Hay transcripción guardada para leer.
    var hasTranscript: Bool
    /// Agregados a la llamada que no están en el chat (POST /calls/:id/invite).
    var invitedUserIds: [String] = []
    /// Nombres de quienes no están en mi lista de personas (p. ej. si me agregaron a la llamada).
    var names: [String: String] = [:]
    /// 1.7.1: mis dispositivos dentro de la llamada (solo los míos).
    struct MyDevice: Codable, Equatable, Sendable {
        var deviceKey: String
        var platform: String
        var label: String
        init(deviceKey: String, platform: String, label: String) { self.deviceKey = deviceKey; self.platform = platform; self.label = label }
        init(from decoder: Decoder) throws {
            let c = try container(decoder)
            deviceKey = c.v("deviceKey", ""); platform = c.v("platform", ""); label = c.v("label", "")
        }
    }
    var myDevices: [MyDevice] = []
    /// 1.7.1: a quién se llamó con «＋ Agregar» y si ya entró («Llamando…» / «No contestó»).
    struct Invited: Codable, Equatable, Sendable {
        var userId: String
        var at: String
        var joined: Bool
        init(userId: String, at: String, joined: Bool) { self.userId = userId; self.at = at; self.joined = joined }
        init(from decoder: Decoder) throws {
            let c = try container(decoder)
            userId = c.v("userId", ""); at = c.v("at", ""); joined = c.v("joined", false)
        }
    }
    var invited: [Invited] = []
    /// Invitados por enlace que están dentro (sin cuenta; en Chime son «guest:{id}»).
    var guests: [CallGuestDTO] = []
    /// CH029: a quién le está sonando el teléfono ahora (lo confirmó su dispositivo): «Sonando…» en vez de «Llamando…».
    var ringingUserIds: [String] = []
    /// Título de la conversación (GET /calls/active).
    var title: String?

    var isVideo: Bool { kind == "video" }
    var isLive: Bool { endedAt == nil }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        conversationId = c.v("conversationId", "")
        kind = c.v("kind", "audio")
        startedBy = c.v("startedBy", "")
        startedAt = c.v("startedAt", "")
        endedAt = c.o("endedAt")
        activeUserIds = c.v("activeUserIds", [])
        transcribing = c.v("transcribing", false)
        hasTranscript = c.v("hasTranscript", false)
        invitedUserIds = c.v("invitedUserIds", [])
        names = c.v("names", [:])
        myDevices = c.lossyArray("myDevices")
        invited = c.lossyArray("invited")
        guests = c.lossyArray("guests")
        ringingUserIds = c.v("ringingUserIds", [])
        title = c.o("title")
    }

    init(id: String, conversationId: String, kind: String = "audio", startedBy: String = "", startedAt: String = "", endedAt: String? = nil,
         activeUserIds: [String] = [], transcribing: Bool = false, hasTranscript: Bool = false) {
        self.id = id; self.conversationId = conversationId; self.kind = kind; self.startedBy = startedBy; self.startedAt = startedAt
        self.endedAt = endedAt; self.activeUserIds = activeUserIds; self.transcribing = transcribing; self.hasTranscript = hasTranscript
    }
}

/// Invitado por enlace dentro de una llamada: `{ id, name }`.
struct CallGuestDTO: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var name: String
    init(id: String, name: String) { self.id = id; self.name = name }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        name = c.v("name", "")
    }
}

struct CallTranscriptSegmentDTO: Decodable, Equatable, Identifiable, Sendable {
    var resultId: String
    var speakerUserId: String?
    var speakerName: String?
    var language: String?
    var text: String
    var startMs: Int
    var endMs: Int
    var id: String { resultId }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        resultId = c.v("resultId", UUID().uuidString)
        speakerUserId = c.o("speakerUserId")
        speakerName = c.o("speakerName")
        language = c.o("language")
        text = c.v("text", "")
        startMs = c.int("startMs")
        endMs = c.int("endMs")
    }
    init(resultId: String, speakerUserId: String?, speakerName: String?, text: String, startMs: Int, endMs: Int = 0) {
        self.resultId = resultId; self.speakerUserId = speakerUserId; self.speakerName = speakerName
        self.text = text; self.startMs = startMs; self.endMs = endMs
    }
}

struct AuthResult: Decodable, Sendable {
    var accessToken: String
    var accessExpiresAt: String
    var refreshToken: String?
    var sessionId: String
    var user: UserDTO
    /// A dónde entra quien acaba de crear su cuenta desde un enlace («/c/<grupo>»).
    var next: String?

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        next = c.o("next")
        accessToken = try c.decode(String.self, forKey: AnyKey("accessToken"))
        accessExpiresAt = c.v("accessExpiresAt", "")
        refreshToken = c.o("refreshToken")
        sessionId = c.v("sessionId", "")
        user = try c.decode(UserDTO.self, forKey: AnyKey("user"))
    }
}

struct MessagesPage: Decodable, Sendable {
    var messages: [MessageDTO]
    var hasMore: Bool
    var lastEventSeq: Int
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        messages = c.lossyArray("messages")
        hasMore = c.v("hasMore", false)
        lastEventSeq = c.int("lastEventSeq")
    }
}

struct SendResult: Decodable, Sendable {
    var message: MessageDTO
    var duplicate: Bool
    var droppedMentions: [String]
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        message = try c.decode(MessageDTO.self, forKey: AnyKey("message"))
        duplicate = c.v("duplicate", false)
        droppedMentions = c.v("droppedMentions", [])
    }
}

/// Si la empresa de quien invita comprobó su dominio. Su nombre es lo que alguien escribió, y podría traer un «@banco.com».
struct OrgProof: Equatable, Sendable {
    var org: String
    /// nil: sin comprobar.
    var domain: String?
    /// Nada que decir: un servidor anterior no lo manda, y quien invita a su nombre no trae empresa.
    fileprivate init?(_ c: KeyedDecodingContainer<AnyKey>, _ key: String, org: String) {
        guard !org.isEmpty, c.contains(AnyKey(key)) else { return nil }
        self.org = org
        domain = filled(c.o(key))
    }
}

struct InvitationPreviewDTO: Decodable, Equatable, Sendable {
    var workspaceName: String
    var invitedByName: String
    var invitedByOrg: String
    var role: String
    var email: String?
    var expiresAt: String
    var valid: Bool
    /// Grupos a los que entra la persona (API viejo: vacío).
    var groupNames: [String] = []
    /// Enlace o código para varias personas.
    var multiUse = false
    /// Invitación a un grupo interno de una empresa (se entra como invitado de fuera).
    var orgHome = false
    /// Es para entrar a una empresa como colega: la cuenta se crea con el enlace del equipo.
    var isTeam = false
    var isCommunity = false
    /// Lo que se ve de la comunidad antes de entrar.
    var community: CommunityInfoDTO?
    var communityMembers = 0
    /// La hizo alguien a su nombre: a quien no tiene cuenta solo le sirve con el correo de su empresa.
    var workEmailOnly = false
    var proof: OrgProof?
    /// A qué lo invitan: los grupos o, si es una comunidad (o no trae grupos), su nombre.
    var target: String { isCommunity || groupNames.isEmpty ? workspaceName : groupNames.joined(separator: ", ") }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        isTeam = c.v("kind", "") == "org"
        isCommunity = c.contains(AnyKey("community")) && (try? c.decodeNil(forKey: AnyKey("community"))) == false
        community = c.o("community")
        communityMembers = (c.o("community") as CommunityPreviewCount?)?.memberCount ?? 0
        workEmailOnly = c.v("workEmailOnly", false)
        groupNames = c.v("groupNames", [String]()).filter { !$0.isEmpty }
        multiUse = c.v("multiUse", false)
        orgHome = c.v("orgHome", false)
        // Invitación a una empresa (kind 'org', SPEC-invitar): sin espacio, se nombra la empresa.
        workspaceName = c.v("workspaceName", "")
        if workspaceName.isEmpty { workspaceName = c.v("orgName", "") }
        invitedByName = c.v("invitedByName", "")
        invitedByOrg = c.v("invitedByOrg", "")
        proof = OrgProof(c, "invitedByDomain", org: filled(c.o("orgName")) ?? invitedByOrg)
        role = c.v("role", "member")
        email = c.o("email")
        expiresAt = c.v("expiresAt", "")
        valid = c.v("valid", false)
    }
}

private struct CommunityPreviewCount: Decodable { var memberCount: Int? }

struct OrgInvitationPreviewDTO: Decodable, Equatable, Sendable {
    var orgName: String
    var invitedByName: String
    var email: String?
    var expiresAt: String
    var valid: Bool
    /// Grupos a los que entra además de la empresa.
    var groupNames: [String]
    var proof: OrgProof?
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        orgName = c.v("orgName", "")
        invitedByName = c.v("invitedByName", "")
        email = c.o("email")
        expiresAt = c.v("expiresAt", "")
        valid = c.v("valid", false)
        groupNames = c.v("groupNames", [String]()).filter { !$0.isEmpty }
        proof = OrgProof(c, "orgDomain", org: orgName)
    }
}

struct AcceptInvitationResult: Decodable, Sendable {
    var workspaceId: String
    var conversationIds: [String]
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        workspaceId = c.v("workspaceId", "")
        conversationIds = c.v("conversationIds", [])
    }
}

// MARK: - Eventos

/// Evento durable de una conversación. Los tipos que esta versión no conoce
/// (p. ej. `issue.updated`) o que no traen datos útiles (`redacted`) se
/// conservan como `.other` para que su `eventSeq` avance el cursor.
enum ConversationEvent: Decodable, Equatable, Sendable {
    case messageCreated(conversationId: String, eventSeq: Int, message: MessageDTO)
    case messageUpdated(conversationId: String, eventSeq: Int, message: MessageDTO)
    /// `adminIds` llega desde la migración 030; nil = servidor anterior (no cambia los admins conocidos).
    /// `memberTags`: los roles del grupo (CH125); nil = servidor anterior (no cambia los conocidos).
    case membersChanged(conversationId: String, eventSeq: Int, memberIds: [String], adminIds: [String]? = nil, memberTags: [String: String]? = nil)
    case issueUpdated(conversationId: String, eventSeq: Int, issue: IssueDTO)
    case pinsChanged(conversationId: String, eventSeq: Int, messageIds: [String])
    /// Temas del chat: trae la lista completa (activos y archivados) y reemplaza la local.
    case topicsChanged(conversationId: String, eventSeq: Int, topics: [TopicDTO])
    case calendarUpdated(conversationId: String, eventSeq: Int, event: CalendarEventDTO)
    /// Empezó, cambió quién está dentro o terminó una llamada de la conversación.
    case callUpdated(conversationId: String, eventSeq: Int, call: CallDTO)
    /// Un correo compartido cambió (comentario, respuesta, tarea). Llega SIN cuerpo (docs/CORREO.md).
    case mailUpdated(conversationId: String, eventSeq: Int, email: SharedMailDTO)
    case other(type: String, conversationId: String, eventSeq: Int)

    var conversationId: String {
        switch self {
        case .messageCreated(let c, _, _), .messageUpdated(let c, _, _), .membersChanged(let c, _, _, _, _), .issueUpdated(let c, _, _),
             .pinsChanged(let c, _, _), .topicsChanged(let c, _, _), .calendarUpdated(let c, _, _), .callUpdated(let c, _, _), .mailUpdated(let c, _, _), .other(_, let c, _): return c
        }
    }
    var eventSeq: Int {
        switch self {
        case .messageCreated(_, let s, _), .messageUpdated(_, let s, _), .membersChanged(_, let s, _, _, _), .issueUpdated(_, let s, _),
             .pinsChanged(_, let s, _), .topicsChanged(_, let s, _), .calendarUpdated(_, let s, _), .callUpdated(_, let s, _), .mailUpdated(_, let s, _), .other(_, _, let s): return s
        }
    }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        let type: String = c.v("type", "")
        let conv: String = c.v("conversationId", "")
        let seq = c.int("eventSeq")
        switch type {
        case "message.created":
            if let m: MessageDTO = c.o("message") { self = .messageCreated(conversationId: conv, eventSeq: seq, message: m); return }
        case "message.updated":
            if let m: MessageDTO = c.o("message") { self = .messageUpdated(conversationId: conv, eventSeq: seq, message: m); return }
        case "members.changed":
            self = .membersChanged(conversationId: conv, eventSeq: seq, memberIds: c.v("memberIds", []), adminIds: c.o("adminIds"), memberTags: c.o("memberTags")); return
        case "issue.updated":
            if let i: IssueDTO = c.o("issue") { self = .issueUpdated(conversationId: conv, eventSeq: seq, issue: i); return }
        case "pins.changed":
            self = .pinsChanged(conversationId: conv, eventSeq: seq, messageIds: c.v("messageIds", [])); return
        case "topics.changed":
            self = .topicsChanged(conversationId: conv, eventSeq: seq, topics: c.lossyArray("topics")); return
        case "calendar.updated":
            if let e: CalendarEventDTO = c.o("event") { self = .calendarUpdated(conversationId: conv, eventSeq: seq, event: e); return }
        case "call.updated":
            if let x: CallDTO = c.o("call") { self = .callUpdated(conversationId: conv, eventSeq: seq, call: x); return }
        case "mail.updated":
            if let x: SharedMailDTO = c.o("email") { self = .mailUpdated(conversationId: conv, eventSeq: seq, email: x); return }
        default: break
        }
        self = .other(type: type, conversationId: conv, eventSeq: seq)
    }
}

enum AccountEvent: Decodable, Equatable, Sendable {
    case scopeChanged(reason: String)
    case readUpdated(conversationId: String, seq: Int, revision: Int? = nil, unreadMentions: Int? = nil)
    case availabilityChanged(userId: String, availability: AvailabilityDTO)
    case reminderDue(ReminderDTO)
    /// Aviso de reunión (10 min antes). SPEC-v4 E.
    case eventSoon(CalendarEventDTO, minutes: Int)
    case prefsUpdated(conversationId: String?, workspaceId: String?)
    case whatsappUpdated(accountId: String)
    case driveUpdated
    /// 👀/✅ en otro dispositivo crearon o cerraron recordatorios: volver a pedir GET /reminders.
    case remindersChanged
    /// «No molestar» cambió en otra sesión (PUT /me/dnd): `{ type: "me.dnd", dndUntil }`.
    case dndChanged(until: String?)
    /// Un mensaje programado mío cambió en cualquier dispositivo (docs/PROGRAMADOS.md).
    case scheduledUpdated(ScheduledMessageDTO)
    /// Cambió mi modo sueño (desde este u otro dispositivo).
    case sleepChanged(SleepDTO)
    /// Un asunto restringido que puedo ver cambió (no viaja por la conversación; sin eventSeq).
    case issueUpdated(IssueDTO)
    /// Mi asunto personal cambió (sin conversación; solo llega a mi cuenta). Contrato 2026-09-28.
    case issuePersonal(IssueDTO)
    /// Perdí acceso a un asunto: sacarlo de la lista.
    case issueHidden(issueId: String, conversationId: String)
    /// Me están llamando (no llega a quien la empezó ni a quien tiene No molestar).
    case callRinging(call: CallDTO, conversationTitle: String?, callerName: String)
    /// Una llamada a la que me agregaron sin estar en el chat cambió (llega por la cuenta).
    case callUpdated(CallDTO)
    /// 1.7.1: otro dispositivo mío contestó o rechazó la llamada: dejar de sonar.
    case callAnswered(callId: String, deviceKey: String, platform: String, label: String)
    case callDeclined(callId: String)
    /// Transcripción por pedazos (Groq): uno se está procesando o ya trae sus frases.
    case callProcessing(callId: String, userId: String, segId: String)
    case callTranscript(callId: String, userId: String, segId: String, segments: [CallTranscriptSegmentDTO], failed: Bool)
    /// Cambió mi número de llamadas perdidas sin ver: al colgar una que me perdí (con callId) o 0 al abrir Llamadas
    /// en otro dispositivo (callId null). Siempre reemplaza el número, no lo suma.
    case callsMissed(callId: String?, missedCalls: Int)
    /// Un chat de WhatsApp de la bandeja cambió (se movió, se fijó, se sacó o le llegó un mensaje). Sin `chat`: recargar.
    case waInbox(WaChatDTO?)
    case waPrivacy(accountId: String, jids: [String], reset: Bool)
    /// Cambió una comunidad mía: sus grupos, su gente o quién pide entrar.
    case communityUpdated(id: String)
    case other(type: String)

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        let type: String = c.v("type", "")
        switch type {
        case "scope.changed": self = .scopeChanged(reason: c.v("reason", ""))
        case "read.updated", "me.read":
            self = .readUpdated(conversationId: c.v("conversationId", ""), seq: c.intOpt("lastReadSeq") ?? c.int("seq"),
                                revision: c.intOpt("readRevision"), unreadMentions: c.intOpt("unreadMentions"))
        case "person.availability":
            if let a: AvailabilityDTO = c.o("availability") { self = .availabilityChanged(userId: c.v("userId", ""), availability: a) } else { self = .other(type: type) }
        case "reminder.due":
            if let r: ReminderDTO = c.o("reminder") { self = .reminderDue(r) } else { self = .other(type: type) }
        case "event.soon":
            if let e: CalendarEventDTO = c.o("event") { self = .eventSoon(e, minutes: c.intOpt("minutes") ?? 10) } else { self = .other(type: type) }
        case "prefs.updated": self = .prefsUpdated(conversationId: c.o("conversationId"), workspaceId: c.o("workspaceId"))
        case "whatsapp.updated": self = .whatsappUpdated(accountId: c.v("accountId", ""))
        case "drive.updated": self = .driveUpdated
        case "reminders.changed": self = .remindersChanged
        case "me.dnd": self = .dndChanged(until: c.o("dndUntil"))
        case "issue.updated":
            if let i: IssueDTO = c.o("issue") { self = .issueUpdated(i) } else { self = .other(type: type) }
        case "issue.personal":
            if let i: IssueDTO = c.o("issue") { self = .issuePersonal(i) } else { self = .other(type: type) }
        case "issue.hidden": self = .issueHidden(issueId: c.v("issueId", ""), conversationId: c.v("conversationId", ""))
        case "me.sleep":
            if let x: SleepDTO = c.o("sleep") { self = .sleepChanged(x) } else { self = .other(type: type) }
        case "scheduled.updated":
            if let x: ScheduledMessageDTO = c.o("scheduled") { self = .scheduledUpdated(x) } else { self = .other(type: type) }
        case "call.updated":
            if let x: CallDTO = c.o("call") { self = .callUpdated(x) } else { self = .other(type: type) }
        case "call.answered":
            self = .callAnswered(callId: c.v("callId", ""), deviceKey: c.v("deviceKey", ""), platform: c.v("platform", ""), label: c.v("label", ""))
        case "call.declined":
            self = .callDeclined(callId: c.v("callId", ""))
        case "call.processing":
            self = .callProcessing(callId: c.v("callId", ""), userId: c.v("userId", ""), segId: c.v("segId", ""))
        case "call.transcript":
            self = .callTranscript(callId: c.v("callId", ""), userId: c.v("userId", ""), segId: c.v("segId", ""),
                                   segments: c.lossyArray("segments"), failed: c.v("failed", false))
        case "wa.inbox": self = .waInbox(c.o("chat"))
        case "wa.privacy": self = .waPrivacy(accountId: c.v("accountId", ""), jids: c.v("jids", []), reset: c.v("reset", false))
        case "community.updated": self = .communityUpdated(id: c.v("communityId", ""))
        case "calls.missed":
            self = .callsMissed(callId: c.o("callId"), missedCalls: max(0, c.int("missedCalls")))
        case "call.ringing":
            if let x: CallDTO = c.o("call") { self = .callRinging(call: x, conversationTitle: c.o("conversationTitle"), callerName: c.v("callerName", "")) }
            else { self = .other(type: type) }
        default: self = .other(type: type)
        }
    }
}

struct EventsPage: Decodable, Sendable {
    var events: [ConversationEvent]
    var resetRequired: Bool
    var lastEventSeq: Int
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        events = c.lossyArray("events")
        resetRequired = c.v("resetRequired", false)
        lastEventSeq = c.int("lastEventSeq")
    }
}

struct TypingEvent: Decodable, Sendable {
    var conversationId: String
    var userId: String
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        conversationId = c.v("conversationId", "")
        userId = c.v("userId", "")
    }
}

struct ApiErrorBody: Decodable {
    var code: String
    var message: String
    var details: [ErrorDetail]
    /// details.userIds (p. ej. side_outsider: quienes no se pueden sumar).
    var userIds: [String]
    var meetingId: String?
    /// details.orgName: la empresa a la que entra quien confirma su correo (email_confirm_sent).
    var orgName: String?
    /// details.join: ya hay una empresa con ese dominio. Al abrir el enlace del correo escoge si entra con ella o a su nombre.
    var joinOrg: String?
    /// details.reason: el motivo preciso; en inglés se dice con el texto `err.why.<motivo>` de la web.
    var reason: String?
    struct ErrorDetail: Decodable { var path: String? }
    init(from decoder: Decoder) throws {
        let root = try container(decoder)
        let c = try root.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("error"))
        code = c.v("code", "")
        message = c.v("message", "")
        details = c.v("details", [])
        let d = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("details"))
        meetingId = d?.o("meetingId")
        orgName = d?.o("orgName")
        joinOrg = (try? d?.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("join")))?.o("orgName")
        reason = d?.o("reason")
        userIds = d?.v("userIds", [String]()) ?? []
    }
}

// MARK: - Arreglos con elementos defectuosos

private struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

extension KeyedDecodingContainer where K == AnyKey {
    /// Un elemento que no se puede leer se descarta en vez de invalidar toda la respuesta.
    func lossyArray<T: Decodable>(_ key: String) -> [T] {
        ((try? decodeIfPresent([Lossy<T>].self, forKey: AnyKey(key))) ?? nil)?.compactMap(\.value) ?? []
    }
}

// MARK: - Fechas ISO-8601

enum ISODate {
    private static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let plain: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime]; return f
    }()
    /// 1.7.1: el chat vuelve a leer las mismas fechas en cada pintada (días, hora de cada burbuja); ISO8601DateFormatter
    /// cuesta microsegundos por llamada. Memoria acotada: se vacía al pasar de 8000 fechas.
    private static let lock = NSLock()
    nonisolated(unsafe) private static var memo: [String: Date] = [:]
    static func parse(_ s: String?) -> Date? {
        guard let s, !s.isEmpty else { return nil }
        lock.lock()
        if let d = memo[s] { lock.unlock(); return d }
        lock.unlock()
        PerfCounters.bump("iso.parse")
        guard let d = withFraction.date(from: s) ?? plain.date(from: s) else { return nil }
        lock.lock()
        if memo.count >= 8000 { memo.removeAll(keepingCapacity: true) }
        memo[s] = d
        lock.unlock()
        return d
    }
    static func string(_ d: Date = Date()) -> String { withFraction.string(from: d) }
}

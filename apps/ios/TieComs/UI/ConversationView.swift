import SwiftUI
import UIKit

private enum ChatItem: Identifiable, Equatable, Sendable {
    case day(String, Date)
    case message(MessageDTO, showAuthor: Bool)
    case system(MessageDTO)
    /// `startsRun`: igual que `showAuthor` del mensaje ya enviado (primera burbuja de una racha mía).
    case pending(PendingMessage, startsRun: Bool)
    /// Línea «N mensajes nuevos» antes del primer no leído (1.6.4).
    case newDivider(Int)

    var id: String {
        switch self {
        case .newDivider: return ChatNavIds.divider
        case .day(let k, _): return "day-\(k)"
        case .message(let m, _), .system(let m): return SentRows.rowId(m)
        case .pending(let p, _): return SentRows.pendingId(p.clientMessageId)
        }
    }
}

enum ChatNavIds {
    static let divider = "new-divider"
    static let bottom = "bottom"
}

/// Borde inferior del contenido del chat y posición de la línea de no leídos, en coordenadas de la vista del chat.
private struct ChatContentFrameKey: PreferenceKey {
    static let defaultValue: CGRect = .zero
    static func reduce(value: inout CGRect, nextValue: () -> CGRect) { let v = nextValue(); if v.maxY > value.maxY { value = v } }
}
/// Secuencias de filas cuyo centro está dentro de la pantalla; estar por encima no cuenta como visto.
private struct ChatSeenSeqKey: PreferenceKey {
    static let defaultValue: Set<Int> = []
    static func reduce(value: inout Set<Int>, nextValue: () -> Set<Int>) { value.formUnion(nextValue()) }
}
private struct ChatDividerYKey: PreferenceKey {
    static let defaultValue: CGFloat? = nil
    static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) { value = nextValue() ?? value }
}

/// Emitted only after SwiftUI has laid out the requested initial anchor.
private struct ChatInitialLayoutKey: PreferenceKey {
    static let defaultValue: String? = nil
    static func reduce(value: inout String?, nextValue: () -> String?) { value = nextValue() ?? value }
}

private struct PendingVoiceSend: Codable {
    let data: Data
    let durationMs: Int
    let waveform: [Double]
    let replyTo: String?
    var topicId: String? = nil
    /// Una sola vista (el ① estaba prendido al grabar).
    var viewOnce = false
    /// Permiso de IA elegido para esta nota (se conserva al reintentar la subida).
    var aiConsent = false
}

/// Hojas que se abren desde el menú de un mensaje o de la conversación.
enum ChatSheet: Identifiable {
    case derive(MessageDTO), returnResult, newIssue(MessageDTO?), newEvent(MessageDTO?), forward(MessageDTO)
    case reminder(MessageDTO?), pins, issuesHere, report(MessageDTO), threads, agenda, react(MessageDTO)
    /// «⑂ N sin leer en X conversaciones de este grupo · Ver» (2026-09-28).
    case treePending
    /// Reunión con Meet, Teams o Zoom: ahora o agendada (2026-09-28).
    case meeting(now: Bool)
    /// Temas (docs/TEMAS.md): nuevo (desde la fila o para etiquetar un mensaje), renombrar y archivados.
    case newTopic(MessageDTO?), renameTopic(TopicDTO), archivedTopics
    var id: String {
        switch self {
        case .derive(let m): return "derive-\(m.id)"
        case .returnResult: return "return"
        case .newIssue(let m): return "issue-\(m?.id ?? "")"
        case .newEvent(let m): return "event-\(m?.id ?? "")"
        case .forward(let m): return "fwd-\(m.id)"
        case .reminder(let m): return "rem-\(m?.id ?? "")"
        case .report(let m): return "report-\(m.id)"
        case .pins: return "pins"
        case .issuesHere: return "issues"
        case .threads: return "threads"
        case .agenda: return "agenda"
        case .react(let m): return "react-\(m.id)"
        case .treePending: return "tree"
        case .meeting(let now): return "meeting-\(now)"
        case .newTopic(let m): return "topic-new-\(m?.id ?? "")"
        case .renameTopic(let t): return "topic-edit-\(t.id)"
        case .archivedTopics: return "topics-archived"
        }
    }
}

private let excerptSpaces = try? NSRegularExpression(pattern: "\\s+")
func excerpt(_ s: String, _ n: Int = 120) -> String {
    // El patrón se compila una vez (CH035); antes se compilaba por cada cita en cada pintada.
    let t = (excerptSpaces?.stringByReplacingMatches(in: s, range: NSRange(location: 0, length: (s as NSString).length), withTemplate: " ") ?? s)
        .trimmingCharacters(in: .whitespaces)
    return t.count > n ? String(t.prefix(n)) + "…" : t
}

/// Frontera de invalidación (CH035): lo que `content` lee del modelo del chat o del store queda suscrito a ESTA vista y
/// no a la pantalla entera. Así cada tecla solo vuelve a evaluar el compositor, y cruzar un umbral del scroll, los
/// botones flotantes.
private struct ChatSection<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View { content() }
}

/// Lo que hace distinta a una fila del chat (CH035). Mientras su clave no cambie, SwiftUI no vuelve a evaluarla aunque
/// la pantalla sí se evalúe (mensaje en otro chat, «escribiendo…», teclado, una fila nueva al final).
private struct ChatRowKey: Equatable, Sendable {
    var item: ChatItem
    /// Personas, empresas, espacios, yo y funciones del servidor (ChatDerived.envRev): cambia muy poco.
    var env = 0
    /// Este chat sin lo que cambia con cada mensaje (no leídos, último mensaje, cursor de lectura).
    var conv: ConversationDTO
    var embedded = false
    var quoted: MessageDTO?
    var pinned = false
    /// Texto que la búsqueda resalta en esta fila.
    var search: String?
    var anchor = false
    var topic: TopicDTO?
    var selecting = false
    var selected = false
    var highlighted = false
    var threads: [ConversationDTO] = []
    var sides: [ConversationDTO] = []
    var merged: String?
    var forwarded: String?
    /// «Abrir» el chat de origen de una respuesta en privado.
    var origin = false
    /// Lo escribí yo en anónimo (desde la web).
    var ownAlias = false
    /// Día en curso: las etiquetas «Hoy» y «Ayer» cambian a medianoche.
    var today = 0
}

/// Una fila que solo se evalúa cuando cambia su clave. Su contenido NO debe leer del store nada que cambie con cada
/// evento (`data`, `conversations`, `typing`): todo eso le llega por la clave.
private struct ChatRow<Content: View>: View, Equatable {
    let key: ChatRowKey
    @ViewBuilder let content: () -> Content
    nonisolated static func == (a: ChatRow, b: ChatRow) -> Bool { a.key == b.key }
    var body: some View {
        let _ = PerfCounters.bump("chat.row.body")
        content()
    }
}

/// Derivados del chat memorizados por sus entradas reales (CH035): antes se recalculaban en cada evaluación de la vista
/// (cada tecla, cada evento de cualquier chat). No es observable: escribir aquí no invalida nada.
@MainActor
private final class ChatDerived {
    struct ItemsKey: Equatable {
        var messages: [MessageDTO]
        var pending: [PendingMessage]
        var blocked: Set<String>
        var filter: String?
        var active: Set<String>
        var all: Bool
        var revealed: Set<Int>
        var dividerId: String?
        var dividerCount: Int
        /// Los asuntos solo cuentan con temas (tarjetas de tarea dentro de un tema); sin temas no entran a la clave.
        var issues: [String: IssueDTO]?
    }
    private var itemsKey: ItemsKey?
    private var cachedItems: [ChatItem] = []
    func items(_ key: ItemsKey, build: () -> [ChatItem]) -> [ChatItem] {
        if key == itemsKey { return cachedItems }
        cachedItems = PerfCounters.measure("chat.buildItems", build)
        itemsKey = key
        return cachedItems
    }

    private var byIdKey: (messages: [MessageDTO], blocked: Set<String>)?
    private var cachedById: [String: MessageDTO] = [:]
    func byId(_ messages: [MessageDTO], blocked: Set<String>) -> [String: MessageDTO] {
        if let k = byIdKey, k.blocked == blocked, k.messages == messages { return cachedById }
        cachedById = Dictionary(messages.filter { !blocked.contains($0.authorId) }.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        byIdKey = (messages, blocked)
        return cachedById
    }

    private var countsKey: [MessageDTO]?
    private var cachedCounts: [String: Int] = [:]
    func topicCounts(_ messages: [MessageDTO]) -> [String: Int] {
        if let k = countsKey, k == messages { return cachedCounts }
        cachedCounts = TopicRules.counts(messages)
        countsKey = messages
        return cachedCounts
    }

    private var unreadKey: (messages: [MessageDTO], read: Int, me: String, active: Set<String>)?
    private var cachedUnread: [String: Int] = [:]
    func topicUnread(_ messages: [MessageDTO], read: Int, me: String, active: Set<String>) -> [String: Int] {
        if let k = unreadKey, k.read == read, k.me == me, k.active == active, k.messages == messages { return cachedUnread }
        cachedUnread = TopicRules.unreadCounts(messages, read: read, me: me, active: active)
        unreadKey = (messages, read, me, active)
        return cachedUnread
    }

    /// Lo que las filas toman del snapshot aparte de las conversaciones. Los arreglos comparten memoria entre un
    /// snapshot y el siguiente (un mensaje nuevo solo toca `conversations`), así que comparar es inmediato.
    private var envOf: BootstrapDTO?
    private(set) var envRev = 0
    func env(_ d: BootstrapDTO) -> Int {
        if let e = envOf, e.me == d.me, e.people == d.people, e.organizations == d.organizations, e.workspaces == d.workspaces, e.features == d.features { return envRev }
        var e = d
        e.conversations = []
        envOf = e
        envRev += 1
        PerfCounters.bump("chat.env.changed")
        return envRev
    }

    /// Valores de entorno que se crean una vez: las vistas que los leen (burbujas, adjuntos) se invalidan cuando el
    /// entorno «cambia», y un cierre nuevo en cada evaluación cuenta como cambio (ver `ChatLinkOpener`).
    private var urlAction: OpenURLAction?
    func openURL(_ handler: @escaping (URL) -> OpenURLAction.Result) -> OpenURLAction {
        if let a = urlAction { return a }
        let a = OpenURLAction(handler: handler)
        urlAction = a
        return a
    }
    private var chatOpenAction: ChatLinkOpener?
    func chatOpen(_ handler: @escaping (URL) -> Void) -> ChatLinkOpener {
        if let a = chatOpenAction { return a }
        let a = ChatLinkOpener(handler)
        chatOpenAction = a
        return a
    }
    private var askGgAction: ((String) -> Void)?
    func askGg(_ handler: @escaping (String) -> Void) -> (String) -> Void {
        if let a = askGgAction { return a }
        askGgAction = handler
        return handler
    }

    /// Pila perezosa o normal (CH035): se decide al abrir el chat y no se cambia en caliente — pasar de una a otra
    /// destruye y vuelve a crear la lista entera (se perdía el estado de las filas y las fotos volvían a cargar, justo al
    /// paginar hacia atrás). Única excepción: un historial enorme cargado en una pila normal pasa a la perezosa.
    private var lazyDecided: Bool?
    func lazy(count: Int) -> Bool {
        if let v = lazyDecided {
            if !v && count > ChatStackRule.lazyAbove * ChatStackRule.hardFactor { lazyDecided = true }
            return lazyDecided ?? v
        }
        let v = count > ChatStackRule.lazyAbove
        lazyDecided = v
        return v
    }

    /// Este chat sin lo que cambia con cada mensaje: lo que de él depende una fila (permisos, tipo, nombre, miembros).
    static func stable(_ c: ConversationDTO) -> ConversationDTO {
        var k = c
        k.lastMessageSeq = 0; k.lastEventSeq = 0; k.lastMessageAt = nil; k.lastMessagePreview = nil; k.lastHumanPreview = nil
        k.lastReadSeq = 0; k.unread = 0; k.readRevision = nil; k.unreadMentions = 0; k.openIssues = 0
        return k
    }
}

/// Estado de la pantalla de un chat (CH035). Antes eran ~60 `@State` de `ConversationView`: cualquier cambio (cada tecla,
/// cada umbral del scroll) reevaluaba la vista entera con su lista. En un `@Observable` cada propiedad invalida solo las
/// vistas que la leen: el compositor lee `draft`, los botones flotantes `farFromBottom`, la lista sus filas.
@MainActor @Observable
private final class ChatModel {
    var draft: String = ""
    var sidePanel: String? = nil
    /// Pide desplazar el chat a un mensaje (ancla de un sidechat) y resaltarlo.
    var reveal: String? = nil
    var addingToSide: Bool = false
    /// Menciones del borrador (offsets UTF-16) y ficha de una persona mencionada.
    var draftMentions: [Mention] = []
    /// Programar envío: «Elegir fecha y hora…» y la lista de programados del chat.
    var pickingSchedule: Bool = false
    var showScheduled: Bool = false
    var personCard: String? = nil
    var contact: MessageContact?
    var sideForPerson: String? = nil
    var highlighted: String? = nil
    var staged: [LocalAttachment] = []
    var stagedGifs: [GifMediaItem] = []
    var pickingGifs: Bool = false
    var uploadProgress: [UUID: Double] = [:]
    var uploading: Bool = false
    var askSide: MessageDTO? = nil
    var replyTo: MessageDTO? = nil
    var editing: MessageDTO? = nil
    /// «Comenta esta tarea…» desde su tarjeta: lo que se escribe va como comentario de la tarea (no al chat).
    var commentingIssue: IssueDTO? = nil
    /// «Responder» de la franja de comentarios de un evento (tanda 1.7 §5): el compositor comenta el evento.
    var commentingEvent: CalendarEventDTO? = nil
    /// Para medir de tocar el chat a ver sus mensajes (Perf).
    @ObservationIgnored var openedAt: Date = Date()
    /// Buscar dentro del chat (tanda 1.7 §6).
    var search: ChatSearchState = ChatSearchState()
    /// ① «una vista» para el próximo mensaje (tanda 1.7 §7).
    var viewOnceNext: Bool = false
    var sheet: ChatSheet? = nil
    var confirmDelete: MessageDTO? = nil
    /// Banderita elegida: filtra el chat y es el tema de lo que escribo (nil = «Todo»).
    var topicFilter: String? = nil
    var confirmRemoveTopic: TopicDTO? = nil
    /// Mensajes con tema a los que se saltó desde «Todo»: quedan a la vista aunque «Todo» esconda lo leído de los temas.
    var revealed: Set<Int> = []
    /// El filtro lo puso la apertura (todo lo no leído en un tema): no se baja al final, se queda en el primer no leído.
    var autoFiltered: Bool = false
    /// Se abrió (o se está abriendo) en un mensaje concreto: la apertura por no leídos no cambia el tema ni baja al divisor.
    var jumped: Bool = false
    @ObservationIgnored var unreadJumpTask: Task<Void, Never>? = nil
    var jumpingUnread: Bool = false
    @ObservationIgnored var gapFix: Task<Void, Never>? = nil
    var blockUserId: String? = nil
    @ObservationIgnored var draftFileURL: URL? = nil
    @ObservationIgnored var draftSave: Task<Void, Never>? = nil
    @ObservationIgnored var uploadedFiles: [UUID: AttachmentDTO] = [:]
    @ObservationIgnored var uploadedGifs: [String: GifImport] = [:]
    var pendingVoice: PendingVoiceSend? = nil
    /// Nota cuya subida falló (413, red…): se conserva para reintentar, no se pierde en silencio.
    var failedVoice: PendingVoiceSend? = nil
    var showingVoiceAIConsent: Bool = false
    var composerFocused: Bool = false
    /// Cursor del compositor (UTF-16).
    var draftCursor: Int = 0
    /// ✅ sobre un mensaje que abrió un asunto aún abierto: «¿Cerrar también el asunto?».
    var closeIssuePrompt: String? = nil
    /// Lo no leído al abrir (antes de marcar leído); la línea «N mensajes nuevos» queda hasta salir del chat.
    var unreadSnap: ChatNav.Snapshot? = nil
    @ObservationIgnored var readingSession: AppStore.SessionStamp? = nil
    /// Primer mensaje no leído (la línea va justo antes).
    var dividerId: String? = nil
    /// Ya se colocó el chat al abrir (en el primer no leído o al final).
    var positioned: Bool = false
    /// Hay una página vieja en camino (no se pide otra a la vez).
    var loadingOlder: Bool = false
    /// A más de una pantalla del final: sale el botón ⌄ y los mensajes nuevos no arrastran la vista.
    var farFromBottom: Bool = false
    /// Último seq visto estando al final: lo que llegue después cuenta en el globo del ⌄.
    var bottomSeq: Int = 0
    /// La línea de no leídos quedó por encima de la vista: píldora «↑ N nuevos».
    var dividerAbove: Bool = false
    /// Lo que está a la vista ya se leyó: lo pendiente sigue hacia abajo y la píldora «↑ N nuevos» sobra.
    var pendingBelow: Bool = false
    /// Último sin leer al que llevó una flecha; se olvida si la persona mueve la lista.
    @ObservationIgnored var unreadStepSeq: Int? = nil
    /// Menciones a mí sin leer al abrir, por visitar con el botón «@».
    var mentionQueue: [String] = []
    var viewportHeight: CGFloat = 0
    /// Al final del chat (a menos de 40 pt); esto no implica que se hayan visto las filas anteriores.
    var atBottom: Bool = false
    /// Filas visibles y visitadas desde la colocación inicial, sin saltar huecos del cursor.
    @ObservationIgnored var readPauseID: UUID? = nil
    var positioning: Bool = false
    var positioningFailed: Bool = false
    var initialLayoutAnchor: String? = nil
    @ObservationIgnored var waitingForUnreadViewport: Bool = false
    @ObservationIgnored var dividerPositionY: CGFloat? = nil
    /// gg dentro del chat (contrato 1-oct-2026, parte B).
    var gg: GgChatState = GgChatState()
    /// Cambia al tocar la ✕ de la píldora gg o al volver a mostrarla (GgPillPrefs vive en UserDefaults).
    var ggPillRev: Int = 0
    /// Ancho de la pantalla del chat, para que el nombre en la cabecera quepa con los botones (headerTitleWidth).
    var screenWidth: CGFloat = 393
}

struct ConversationView: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    @Environment(\.scenePhase) private var scenePhase
    /// Enlaces que abre la propia pantalla (wa.me, mailto): directo al sistema. No se lee `openURL` del entorno: ese
    /// valor nunca compara igual y cada cambio del entorno de arriba volvía a evaluar el chat (CH035).
    private func openURL(_ url: URL) { UIApplication.shared.open(url) }
    @Environment(\.horizontalSizeClass) private var sizeClass
    let conversationId: String
    /// Dentro del panel de una conversación lateral.
    var embedded = false
    /// Todo el estado vive en `ChatModel` (CH035); estas propiedades solo lo reenvían para no cambiar el resto del código.
    @State private var m = ChatModel()
    /// Enlaces (`bind.draft` de antes): `bind.draft`.
    private var bind: Bindable<ChatModel> { Bindable(m) }
    private var draft: String { get { m.draft } nonmutating set { m.draft = newValue } }
    private var sidePanel: String? { get { m.sidePanel } nonmutating set { m.sidePanel = newValue } }
    private var reveal: String? { get { m.reveal } nonmutating set { m.reveal = newValue } }
    private var addingToSide: Bool { get { m.addingToSide } nonmutating set { m.addingToSide = newValue } }
    private var draftMentions: [Mention] { get { m.draftMentions } nonmutating set { m.draftMentions = newValue } }
    private var pickingSchedule: Bool { get { m.pickingSchedule } nonmutating set { m.pickingSchedule = newValue } }
    private var showScheduled: Bool { get { m.showScheduled } nonmutating set { m.showScheduled = newValue } }
    private var personCard: String? { get { m.personCard } nonmutating set { m.personCard = newValue } }
    private var sideForPerson: String? { get { m.sideForPerson } nonmutating set { m.sideForPerson = newValue } }
    private var highlighted: String? { get { m.highlighted } nonmutating set { m.highlighted = newValue } }
    private var staged: [LocalAttachment] { get { m.staged } nonmutating set { m.staged = newValue } }
    private var stagedGifs: [GifMediaItem] { get { m.stagedGifs } nonmutating set { m.stagedGifs = newValue } }
    private var pickingGifs: Bool { get { m.pickingGifs } nonmutating set { m.pickingGifs = newValue } }
    private var uploadProgress: [UUID: Double] { get { m.uploadProgress } nonmutating set { m.uploadProgress = newValue } }
    private var uploading: Bool { get { m.uploading } nonmutating set { m.uploading = newValue } }
    private var askSide: MessageDTO? { get { m.askSide } nonmutating set { m.askSide = newValue } }
    private var replyTo: MessageDTO? { get { m.replyTo } nonmutating set { m.replyTo = newValue } }
    private var editing: MessageDTO? { get { m.editing } nonmutating set { m.editing = newValue } }
    private var commentingIssue: IssueDTO? { get { m.commentingIssue } nonmutating set { m.commentingIssue = newValue } }
    private var commentingEvent: CalendarEventDTO? { get { m.commentingEvent } nonmutating set { m.commentingEvent = newValue } }
    private var openedAt: Date { get { m.openedAt } nonmutating set { m.openedAt = newValue } }
    private var search: ChatSearchState { get { m.search } nonmutating set { m.search = newValue } }
    private var viewOnceNext: Bool { get { m.viewOnceNext } nonmutating set { m.viewOnceNext = newValue } }
    private var sheet: ChatSheet? { get { m.sheet } nonmutating set { m.sheet = newValue } }
    private var confirmDelete: MessageDTO? { get { m.confirmDelete } nonmutating set { m.confirmDelete = newValue } }
    private var topicFilter: String? { get { m.topicFilter } nonmutating set { m.topicFilter = newValue } }
    private var confirmRemoveTopic: TopicDTO? { get { m.confirmRemoveTopic } nonmutating set { m.confirmRemoveTopic = newValue } }
    private var revealed: Set<Int> { get { m.revealed } nonmutating set { m.revealed = newValue } }
    private var autoFiltered: Bool { get { m.autoFiltered } nonmutating set { m.autoFiltered = newValue } }
    private var jumped: Bool { get { m.jumped } nonmutating set { m.jumped = newValue } }
    private var unreadJumpTask: Task<Void, Never>? { get { m.unreadJumpTask } nonmutating set { m.unreadJumpTask = newValue } }
    private var jumpingUnread: Bool { get { m.jumpingUnread } nonmutating set { m.jumpingUnread = newValue } }
    private var gapFix: Task<Void, Never>? { get { m.gapFix } nonmutating set { m.gapFix = newValue } }
    private var blockUserId: String? { get { m.blockUserId } nonmutating set { m.blockUserId = newValue } }
    private var draftFileURL: URL? { get { m.draftFileURL } nonmutating set { m.draftFileURL = newValue } }
    private var draftSave: Task<Void, Never>? { get { m.draftSave } nonmutating set { m.draftSave = newValue } }
    private var uploadedFiles: [UUID: AttachmentDTO] { get { m.uploadedFiles } nonmutating set { m.uploadedFiles = newValue } }
    private var uploadedGifs: [String: GifImport] { get { m.uploadedGifs } nonmutating set { m.uploadedGifs = newValue } }
    private var pendingVoice: PendingVoiceSend? { get { m.pendingVoice } nonmutating set { m.pendingVoice = newValue } }
    private var failedVoice: PendingVoiceSend? { get { m.failedVoice } nonmutating set { m.failedVoice = newValue } }
    private var showingVoiceAIConsent: Bool { get { m.showingVoiceAIConsent } nonmutating set { m.showingVoiceAIConsent = newValue } }
    private var composerFocused: Bool { get { m.composerFocused } nonmutating set { m.composerFocused = newValue } }
    private var draftCursor: Int { get { m.draftCursor } nonmutating set { m.draftCursor = newValue } }
    private var closeIssuePrompt: String? { get { m.closeIssuePrompt } nonmutating set { m.closeIssuePrompt = newValue } }
    private var unreadSnap: ChatNav.Snapshot? { get { m.unreadSnap } nonmutating set { m.unreadSnap = newValue } }
    private var readingSession: AppStore.SessionStamp? { get { m.readingSession } nonmutating set { m.readingSession = newValue } }
    private var dividerId: String? { get { m.dividerId } nonmutating set { m.dividerId = newValue } }
    private var positioned: Bool { get { m.positioned } nonmutating set { m.positioned = newValue } }
    private var loadingOlder: Bool { get { m.loadingOlder } nonmutating set { m.loadingOlder = newValue } }
    private var farFromBottom: Bool { get { m.farFromBottom } nonmutating set { m.farFromBottom = newValue } }
    private var bottomSeq: Int { get { m.bottomSeq } nonmutating set { m.bottomSeq = newValue } }
    private var dividerAbove: Bool { get { m.dividerAbove } nonmutating set { m.dividerAbove = newValue } }
    private var mentionQueue: [String] { get { m.mentionQueue } nonmutating set { m.mentionQueue = newValue } }
    private var viewportHeight: CGFloat { get { m.viewportHeight } nonmutating set { m.viewportHeight = newValue } }
    private var atBottom: Bool { get { m.atBottom } nonmutating set { m.atBottom = newValue } }
    private var readPauseID: UUID? { get { m.readPauseID } nonmutating set { m.readPauseID = newValue } }
    private var positioning: Bool { get { m.positioning } nonmutating set { m.positioning = newValue } }
    private var positioningFailed: Bool { get { m.positioningFailed } nonmutating set { m.positioningFailed = newValue } }
    private var initialLayoutAnchor: String? { get { m.initialLayoutAnchor } nonmutating set { m.initialLayoutAnchor = newValue } }
    private var waitingForUnreadViewport: Bool { get { m.waitingForUnreadViewport } nonmutating set { m.waitingForUnreadViewport = newValue } }
    private var dividerPositionY: CGFloat? { get { m.dividerPositionY } nonmutating set { m.dividerPositionY = newValue } }
    private var gg: GgChatState { get { m.gg } nonmutating set { m.gg = newValue } }
    private var ggPillRev: Int { get { m.ggPillRev } nonmutating set { m.ggPillRev = newValue } }
    private var screenWidth: CGFloat { get { m.screenWidth } nonmutating set { m.screenWidth = newValue } }
    @FocusState private var searchFocused: Bool
    /// Medidas del scroll que cambian en cada fotograma (fondo del contenido, filas visibles y vistas). Viven en una
    /// referencia: escribirlas no vuelve a pintar el chat entero (1.7.1; antes, una pintada por cada arrastre).
    @State private var track = ScrollTrack()
    final class ScrollTrack {
        var contentBottom: CGFloat = 0
        var contentTop: CGFloat = 0
        var contentHeight: CGFloat = 0
        /// El dedo (o su impulso) está moviendo la lista; nil en iOS 17, donde no se sabe.
        var scrolling: Bool?
        var endFix: Task<Void, Never>?
        /// Recién abierto en el primer no leído: hasta cuándo se cuida que la línea siga a la vista.
        var holdDividerUntil: Date?
        var visibleSeqs: Set<Int> = []
        var seenSeqs: Set<Int> = []
        /// Alto visible (copia de `viewportHeight` para los cierres de medición, sin que leerlo suscriba la lista).
        var viewport: CGFloat = 0
    }
    @State private var recorder = VoiceRecorder()
    @StateObject private var composerFormatting = ComposerFormattingController()
    /// Derivados memorizados (filas, índices, conteos por tema): no se recalculan si sus entradas no cambiaron.
    @State private var derived = ChatDerived()

    @ViewBuilder private var chatPresentation: some View {
        let _ = PerfCounters.bump("chat.body")
        Group {
            if let d = store.data, let c = store.meta(conversationId) {
                content(d, c).modifier(removeTopicDialog)
                    // 1.7.14: «✨ Preguntar a gg» desde el visor de un archivo cita el mensaje que lo trae.
                    .environment(\.askGgAboutMessage, embedded || store.ggSide.available != true ? nil : derived.askGg { id in
                        guard let d = store.data, let m = store.conversations[conversationId]?.messages.first(where: { $0.id == id }) else { return }
                        showGgPill(); gg.quotes = [ggQuote(d, m)]; gg.open = true
                    })
                    .officeEditorHost()
            } else {
                ContentUnavailableView(L("chat.notFound"), systemImage: "lock.slash")
            }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        // Cabecera opaca: los mensajes no se ven por detrás del título ni de las pestañas.
        .toolbarBackground(Theme.background, for: .navigationBar)
        // Solo en pantalla ancha (en iPhone el vidrio del sistema se ve bien y el color fijo se oscurecía con el teclado).
        .toolbarBackground(!embedded && sizeClass == .regular ? .visible : .automatic, for: .navigationBar)
        .onAppear {
            snapshotUnread()
            // Un hilo o sidechat abierto al lado recibe el cursor.
            store.openConversationId = conversationId
            markReadIfVisible()
            // A los 15 min la grabación se detiene sola: se envía lo grabado (pasa por el permiso de IA).
            recorder.onAutoStop = { if let r = recorder.finish() { sendVoice(r.data, r.durationMs, r.waveform) } }
            let id = conversationId
            VoicePlayer.shared.nextProvider = { [weak store] finished in
                VoicePlayer.next(after: finished, in: store?.conversations[id]?.messages ?? [])
            }
        }
        .modifier(BurstLayer(conversationId: conversationId))
        .onDisappear {
            store.cancelConversationRecovery(conversationId)
            store.namedOK.remove(conversationId)
            if store.openConversationId == conversationId { store.openConversationId = nil }
        }
        .task(id: conversationId) {
            // Temas en paralelo con los mensajes; la llamada en curso (franja «Unirse») llega después en vivo con call.updated.
            let id = conversationId
            Task { try? await store.loadTopics(id) }
            if store.data?.callsEnabled == true, !embedded { Task { await store.loadCall(id) } }
            // Un 502/503/504 (API reiniciándose en un despliegue) o un corte de red se reintentan solos ≈30 s;
            // el borrador del compositor es estado de esta vista y no se pierde.
            let stamp = store.sessionStamp
            guard await store.openConversationRecovering(conversationId), !Task.isCancelled, stamp == store.sessionStamp else { return }
            // Sugerencias de la hoja de compartir: abrir una conversación también cuenta (como mucho una vez por hora).
            Donations.donate(store, conversationId: conversationId, minInterval: 3600)
            // Fijados, tareas y eventos (CH035): cuando ya terminó la transición de entrada (sus respuestas no caen en
            // plena animación) y los tres a la vez, no uno detrás de otro.
            await settleAfterOpen()
            guard !Task.isCancelled, stamp == store.sessionStamp else { return }
            let app = store
            await withTaskGroup(of: Void.self) { group in
                group.addTask { _ = try? await app.loadPins(id) }
                group.addTask { _ = try? await app.loadIssues(conversationId: id) }
                group.addTask { _ = try? await app.loadEvents(from: Date().addingTimeInterval(-30 * 86400), to: Date().addingTimeInterval(90 * 86400), conversationId: id) }
            }
        }
        // Qué mensajes en anónimo son míos: solo donde se puede (o se pudo) escribir así, y otra vez si cambia el día, porque
        // el alias también.
        .task(id: "\(conversationId)|\(anonHere)|\(Calendar.current.startOfDay(for: Date()).timeIntervalSince1970)") {
            if anonHere { await store.loadAnonMine(conversationId) }
        }
        .sheet(item: bind.sheet) { s in sheetView(s) }
        .modifier(GgChatSheets(gg: bind.gg, source: ggSource, conversationId: conversationId, chatTitle: store.data.flatMap { d in store.meta(conversationId).map { Naming.title(d, $0) } } ?? "",
                               messages: store.conversations[conversationId]?.messages ?? [], onDraft: putGgDraft))
        // El número del botón gg (y saber que el servidor tiene gg). Se había perdido en 1.7.8 y el botón no salía (2-oct-2026).
        .task(id: conversationId) {
            guard !embedded else { return }
            await settleAfterOpen()
            guard !Task.isCancelled else { return }
            await store.ggSidePending([ggSource])
            // Mensajes nuevos de otra persona: el API recalcula el número (con tope por fuente).
            if let d = store.data, lastIsFromOther(d) { await store.ggSideRefreshPending(ggSource) }
        }
    }

    private var composerLifecycle: some View {
        chatPresentation
        .task(id: "\(conversationId)|\(store.foregroundOwner)") { await restoreComposerDraft(); putPrefill() }
        .onChange(of: store.prefills[conversationId]) { putPrefill() }
        // Guardar el borrador al cambiar el texto o los adjuntos: va en la sección del compositor (`composerSection`),
        // para que cada tecla no vuelva a evaluar la pantalla (CH035).
        .onDisappear {
            composerFocused = false; searchFocused = false
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            if recorder.isActive, let r = recorder.finish() { sendVoice(r.data, r.durationMs, r.waveform) }
            saveComposerDraft(immediate: true)
            unreadJumpTask?.cancel(); unreadJumpTask = nil
            gg.selecting = false; gg.selected = []; gg.quotes = []
        }
        .onChange(of: store.callCenter.inCall) { _, active in
            if active, recorder.isActive, let r = recorder.finish() { sendVoice(r.data, r.durationMs, r.waveform) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            if recorder.isActive, let r = recorder.finish() { sendVoice(r.data, r.durationMs, r.waveform) }
            saveComposerDraft(immediate: true)
        }
    }

    var body: some View {
        composerLifecycle
        .sheet(item: Binding(get: { askSide }, set: { askSide = $0 })) { m in
            NewSideSheet(conversationId: conversationId, message: m, preselect: sideForPerson.map { [$0] } ?? []) { id in sidePanel = id; sideForPerson = nil }
        }
        // iPad / pantalla ancha: panel a la derecha; iPhone: hoja casi completa sobre el chat.
        .modifier(SidePanelPresenter(sideId: bind.sidePanel,
                                     anchorColor: activeAnchor.flatMap { id in store.conversations[conversationId]?.messages.first { $0.id == id } }
                                        .map(\.authorInk) ?? Theme.orange,
                                     onRevealAnchor: { reveal = $0 }))
        // «Buscar» desde la ficha del chat: al volver se abre la búsqueda.
        .onChange(of: store.searchInChat, initial: true) { _, v in
            if v == conversationId { store.searchInChat = nil; openSearch() }
        }
        // Push de un sidechat: abre el origen con el sidechat desplegado.
        .onChange(of: store.sideToOpen[conversationId], initial: true) { _, v in
            if let v { sidePanel = v; store.sideToOpen[conversationId] = nil }
        }
        .sheet(isPresented: bind.addingToSide) { AddMembersSheet(conversationId: conversationId) }
        .sheet(item: Binding(get: { personCard.map(IdBox.init) }, set: { personCard = $0?.id })) { box in
            PersonCardSheet(personId: box.id, conversationId: conversationId).presentationDetents([.medium, .large])
        }
        .sheet(item: bind.contact) { MessageContactSheet(contact: $0) }
        // Tocar una mención abre la ficha de la persona.
        // Para los `Text` con enlaces y las tarjetas, que usan `openURL` del sistema. Las burbujas leen `chatOpenURL`,
        // una referencia creada una sola vez: así un cambio del entorno no vuelve a pintarlas todas (CH035).
        .environment(\.openURL, derived.openURL { url in
            handleChatURL(url) ? .handled : .systemAction
        })
        .environment(\.chatOpenURL, derived.chatOpen { url in
            if !handleChatURL(url) { UIApplication.shared.open(url) }
        })
        .onChange(of: sidePanel) { _, v in
            if v == nil { store.openConversationId = conversationId; markReadIfVisible() }
        }
        .confirmationDialog(L("safety.blockConfirm"), isPresented: Binding(get: { blockUserId != nil }, set: { if !$0 { blockUserId = nil } }), titleVisibility: .visible) {
            Button(L("safety.block"), role: .destructive) {
                if let id = blockUserId { act(toast: L("safety.blocked")) { try await store.setUserBlocked(id, blocked: true) } }
            }
            Button(L("common.cancel"), role: .cancel) {}
        } message: { Text(L("safety.blockHint")) }
        .confirmationDialog(L("menu.deleteConfirm"), isPresented: Binding(get: { confirmDelete != nil }, set: { if !$0 { confirmDelete = nil } }), titleVisibility: .visible) {
            Button(L("menu.delete"), role: .destructive) {
                if let m = confirmDelete { act { try await store.deleteMessage(m.id) } }
            }
            Button(L("common.cancel"), role: .cancel) {}
        }
        .confirmationDialog(L("react.closeIssue", ["title": closeIssuePrompt.flatMap { store.issues[$0]?.title } ?? ""]),
                            isPresented: Binding(get: { closeIssuePrompt != nil }, set: { if !$0 { closeIssuePrompt = nil } }), titleVisibility: .visible) {
            Button(L("react.closeIssueBtn")) {
                if let id = closeIssuePrompt { act(toast: L("react.issueClosed")) { try await store.setIssueStatus(id, .done) } }
            }
            Button(L("common.cancel"), role: .cancel) {}
        }
        .alert(L("ai.voice.title"), isPresented: bind.showingVoiceAIConsent, presenting: pendingVoice) { voice in
            Button(L("ai.voice.allow")) { uploadVoice(voice, aiConsent: true) }
            Button(L("ai.voice.without")) { uploadVoice(voice, aiConsent: false) }
            Button(L("common.cancel"), role: .cancel) {}
        } message: { _ in Text(L("ai.voice.message")) }
    }

    /// Lo que no hace falta para pintar el chat espera a que termine la transición de entrada (≈0,35 s desde abrir).
    private func settleAfterOpen() async {
        let left = ChatOpenRule.settle - Date().timeIntervalSince(openedAt)
        if left > 0 { try? await Task.sleep(nanoseconds: UInt64(left * 1_000_000_000)) }
    }

    /// Quitar un tema: pide confirmación; sus mensajes quedan sin tema y no se borra ningún mensaje.
    private var removeTopicDialog: RemoveTopicDialog {
        RemoveTopicDialog(topic: bind.confirmRemoveTopic, count: confirmRemoveTopic.flatMap { topicCounts[$0.id] } ?? 0) { t in
            if topicFilter == t.id { topicFilter = nil }
            act(toast: L("topic.removed", ["name": t.name])) { try await store.deleteTopic(t) }
        }
    }

    @ViewBuilder private func sheetView(_ s: ChatSheet) -> some View {
        switch s {
        // El hilo nuevo se abre al lado, sin salir del chat (como en Slack).
        case .derive(let m): DeriveSheet(conversationId: conversationId, message: m) { id in openThread(id) }
        case .returnResult: ReturnResultSheet(conversationId: conversationId)
        case .newIssue(let m): NewIssueSheet(conversationId: conversationId, origin: m, topicId: activeTopic?.id)
        case .newEvent(let m): EventEditorSheet(conversationId: conversationId, origin: m, event: nil)
        case .forward(let m): ForwardSheet(source: m)
        case .reminder(let m): ReminderSheet(conversationId: conversationId, message: m)
        case .report(let m): ReportContentSheet(userId: m.authorId, messageId: m.id, alias: m.anon?.shown)
        case .pins: PinsSheet(conversationId: conversationId)
        case .issuesHere: ConversationIssuesSheet(conversationId: conversationId)
        case .threads: ChatThreadsSheet(conversationId: conversationId) { id in openThread(id) }
        case .meeting(let now): MeetingSheet(conversationId: conversationId, now: now)
        case .treePending:
            TreePendingSheet(conversationId: conversationId) { id in
                // Un hilo se abre al lado (como en Slack); una rama o interna, a pantalla completa.
                if let x = store.meta(id), Naming.isThread(x) { openThread(id) } else { store.push(.conversation(id)) }
            }
        case .react(let m): EmojiPickerSheet(actions: store.data.map(Reactions.actionsEnabled) ?? true) { e in react(m, e) }
        case .agenda:
            let c = store.meta(conversationId)
            ChatAgendaSheet(conversationId: conversationId,
                            onNewEvent: c?.canPost == true ? { sheet = .newEvent(nil) } : nil,
                            onNewIssue: canOpenIssues ? { sheet = .newIssue(nil) } : nil)
        case .newTopic(let m):
            // Desde la fila: el tema nuevo queda elegido. Desde un mensaje: se le pone al mensaje.
            TopicEditorSheet(conversationId: conversationId) { t in
                if let m { MessageTopicMenu.set(store, m, t.id, list: store.topics[conversationId] ?? []) } else { topicFilter = t.id }
            }
        case .renameTopic(let t): TopicEditorSheet(conversationId: conversationId, edit: t)
        case .archivedTopics: ArchivedTopicsSheet(conversationId: conversationId)
        }
    }

    /// «Todo» (con temas activos): todos los mensajes con su etiqueta; lo que se escribe va sin tema.
    private var showAll: Bool { !embedded && topicFilter == TopicRules.all && !activeTopicIds.isEmpty }

    /// Saltar a un mensaje (burbuja, notificación, mención, búsqueda o enlace): el filtro pasa a su tema, o a «Todo» si no
    /// tiene. En «Todo» no cambia salvo al abrir un enlace directo.
    private func followTopic(_ m: MessageDTO?, fromLink: Bool = false) {
        guard !embedded, let m else { return }
        let issueTopic = m.isSystem ? ChatCards.kind(m)?.issueId.flatMap { store.issues[$0]?.topicId } : nil
        setJumpFilter(TopicRules.filterForJump(m, active: activeTopicIds, current: showAll ? TopicRules.all : activeTopic?.id, issueTopic: issueTopic, fromLink: fromLink))
    }

    private func setJumpFilter(_ want: String?) {
        if want != (showAll ? TopicRules.all : activeTopic?.id) { autoFiltered = true; topicFilter = want }
    }

    /// Antes de saltar: los temas tienen que estar cargados (si no, el salto no sabe que el tema existe y queda en General).
    /// Con la pista del push (`topicId`) el chat ya se ve en ese tema mientras carga el mensaje.
    private func prepareJump(messageId: String?, seq: Int?, fromLink: Bool = false) async {
        guard !embedded else { return }
        jumped = true
        if store.topics[conversationId] == nil { try? await store.loadTopics(conversationId) }
        guard !Task.isCancelled else { return }
        let hint = store.jumpTopic.removeValue(forKey: conversationId)
        if let want = TopicRules.filterForJump(messageId: messageId, seq: seq, in: store.conversations[conversationId]?.messages ?? [],
                                               hint: hint, active: activeTopicIds, current: showAll ? TopicRules.all : activeTopic?.id, fromLink: fromLink) {
            setJumpFilter(want)
        }
    }

    /// Tema elegido si sigue activo (si lo archivan o quitan en otro dispositivo, el chat vuelve a «General»).
    private var activeTopic: TopicDTO? {
        guard !embedded, let id = TopicRules.effectiveFilter(topicFilter, in: store.topics[conversationId] ?? []) else { return nil }
        return store.topics[conversationId]?.first { $0.id == id }
    }

    private var topicCounts: [String: Int] { derived.topicCounts(store.conversations[conversationId]?.messages ?? []) }
    private var activeTopicIds: Set<String> { embedded ? [] : TopicRules.activeIds(store.topics[conversationId] ?? []) }
    /// Lo leído al abrir (la regla de «Todo» no cambia mientras se lee).
    private var baseRead: Int { max(unreadSnap?.lastReadSeq ?? store.meta(conversationId)?.lastReadSeq ?? 0, store.meta(conversationId)?.historyFromSeq ?? 0) }
    /// Sin leer por banderita, con lo leído en vivo.
    private var topicUnread: [String: Int] {
        guard let c = store.meta(conversationId), let me = store.me?.id else { return [:] }
        return derived.topicUnread(store.asMine(store.conversations[conversationId]?.messages ?? [], in: conversationId), read: max(c.lastReadSeq, c.historyFromSeq), me: me, active: activeTopicIds)
    }

    /// Asuntos: solo quien puede escribir y no es tercero (el API responde 403 a los terceros).
    private var canOpenIssues: Bool {
        guard let d = store.data, let c = store.meta(conversationId) else { return false }
        return c.canPost && !Naming.isGuest(d, c)
    }

    /// Abre un hilo o sidechat al lado; espera a que se cierre la hoja que lo pidió.
    private func openThread(_ id: String) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { sidePanel = id }
    }

    /// Pone o quita mi reacción (optimista). 👀 avisa cuándo lo recuerda; ✅ cierra recordatorios y ofrece cerrar el asunto.
    private func react(_ m: MessageDTO, _ raw: String) {
        guard let d = store.data else { return }
        guard let emoji = Reactions.normalize(raw) else { store.show(L("react.invalid")); return }
        let current = store.conversations[conversationId]?.messages.first { $0.id == m.id } ?? m
        let on = !current.reactions.contains { $0.emoji == emoji && $0.userIds.contains(d.me.id) }
        Haptics.tap()
        Task {
            do {
                let r = try await store.react(current, emoji: emoji, on: on)
                if let rem = r.reminder, let at = ISODate.parse(rem.remindAt) {
                    store.show(L("react.lookDone", ["time": at.formatted(Date.FormatStyle().weekday(.abbreviated).hour().minute().locale(L10n.locale))]))
                } else if on && emoji == Reactions.done && !r.closedReminderIds.isEmpty {
                    store.show(L("react.doneReminders"))
                }
                if let issue = r.openIssueId { closeIssuePrompt = issue }
            } catch let e as ApiRequestError where e.status == 409 {
                store.show(L("react.limit"))
            } catch {
                store.show(L10n.errorText(error))
            }
        }
    }

    private func act(toast: String? = nil, _ f: @escaping () async throws -> Void) {
        Task {
            do { try await f(); if let toast { store.show(toast) } } catch { store.show(L10n.errorText(error)) }
        }
    }

    @ViewBuilder
    private func content(_ d: BootstrapDTO, _ c: ConversationDTO) -> some View {
        let state = store.conversations[conversationId]
        GeometryReader { available in
        VStack(spacing: 0) {
            if store.connection != .online {
                ConnectionBanner(connection: store.connection).padding(.horizontal, 16).padding(.vertical, 6)
                    .background(Theme.surface)
            }
            if !embedded { LineageBar(conv: c, onReturn: { sheet = .returnResult }) }
            // Barra de accesos: reemplaza las franjas de fijados, asuntos y ramas. Dentro de un hilo al lado no va.
            if !embedded {
                ChatBar(conv: c, onPins: { sheet = .pins }, onIssues: { sheet = .issuesHere },
                        onThreads: { sheet = .threads }, onAgenda: { sheet = .agenda })
                // Lo que falta por leer en sus hilos y ramas (aunque este chat ya esté leído).
                // Temas: banderitas con scroll horizontal justo debajo de la barra de accesos.
                TopicDock(conv: c, filter: showAll ? TopicRules.all : activeTopic?.id, counts: topicCounts, unread: topicUnread,
                          onFilter: { topicFilter = $0; autoFiltered = false; Haptics.tap() }, onNew: { sheet = .newTopic(nil) },
                          onRename: { sheet = .renameTopic($0) }, onRemove: { confirmRemoveTopic = $0 },
                          onArchived: { sheet = .archivedTopics })
                TreeUnreadStrip(conversationId: conversationId) { sheet = .treePending }
                CallBanner(conversationId: conversationId)
                // La reunión de este chat que está pasando o empieza pronto, con «Unirse» (CH125).
                if !search.active { MeetingStrip(conversationId: conversationId) }
                // CH102: «Configura tu empresa» en los grupos de una relación que otra empresa abrió conmigo.
                CompanySetupBanner(conversation: c)
                if search.active { searchBar }
            }
            if let state, state.loaded {
                // Sección propia: lo que la lista lee del modelo (colocación, altura visible, resaltado) no vuelve a
                // evaluar la cabecera ni el compositor.
                ChatSection { messages(d, c, state) }
            } else if let state, state.error != nil, state.transient {
                // Error pasajero: se sigue reintentando (y al reconectar el socket). Sin «bad gateway».
                ContentUnavailableView {
                    Label { Text(L(store.connection == .online ? "chat.updatingRetrying" : "chat.reconnecting")) } icon: { ProgressView() }
                        .accessibilityIdentifier("chat.reconnecting")
                } actions: {
                    // Un intento ya, sin cortar el ciclo de reintentos en curso.
                    Button(L("common.retry")) { Task { try? await store.openConversation(conversationId) } }
                        .accessibilityIdentifier("chat.retry")
                }
                .frame(maxHeight: .infinity)
            } else if let err = state?.error {
                ContentUnavailableView {
                    Label(err, systemImage: "exclamationmark.bubble").accessibilityIdentifier("chat.loadError")
                } actions: {
                    Button(L("common.retry")) { store.startConversationRecovery(conversationId) }
                        .accessibilityIdentifier("chat.retry")
                }
                .frame(maxHeight: .infinity)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).accessibilityLabel(L("common.loading"))
            }
            // «Escribiendo…» de CUALQUIER chat cambia `store.typing`: que solo se entere esta línea.
            ChatSection { typingLine }
        }
        .frame(width: available.size.width, height: available.size.height, alignment: .top)
        .clipped()
        .onAppear { screenWidth = available.size.width }
        .onChange(of: available.size.width) { _, w in screenWidth = w }
        }
        // Anchor input above the keyboard even when landscape/accessibility chrome needs more room.
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Group {
            if gg.selecting {
                GgSelectionBar(count: gg.selected.count, onCancel: { gg.selecting = false; gg.selected = [] }, onAsk: { gg.suggesting = true })
            } else if c.kind == .direct && c.memberIds.contains(where: { store.blockedUserIds.contains($0) }) {
                Text(L("safety.directBlocked")).font(.footnote).foregroundStyle(Theme.textSecondary).padding(14)
            } else if c.canPost { composerSection(d, c) } else {
                Text(L("chat.readOnly"))
                    .font(.footnote).foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity).padding(14)
                    .background(Theme.surface)
                    .accessibilityIdentifier("chat.readOnly")
            }
            }
            .modifier(LiftsToast(id: conversationId))
        }

        .toolbar {
            // Dentro del panel del sidechat la cabecera es la del panel (no se mezcla con la del chat de origen).
            if !embedded {
            ToolbarItem(placement: .principal) {
                // 1.7.13: gg ya no va en la cabecera (vive abajo, en la píldora «✨ Preguntar a gg»): el nombre gana ese espacio.
                // El nombre abre la info; debajo, cada empresa abre su perfil (CH125).
                let with = Naming.headerPieces(d, c), wide = Naming.headerPieces(d, c, wide: true)
                // Ancho según lo que queda entre ‹ y la píldora de botones: el nombre termina en «…» en vez de recortarse a los
                // lados o montarse sobre la flecha de volver (2-oct-2026). Va dentro del botón: la barra le da lo que mida.
                let width = headerTitleWidth(c)
                VStack(spacing: 1) {
                    NavigationLink(value: Route.details(conversationId)) {
                        NoWider(width: width) {
                            HStack(spacing: 4) {
                                if c.avatarUrl != nil { ConvIcon(d: d, c: c, size: 20) }
                                if c.kind == .internal { Image(systemName: "lock.fill").font(.caption2) }
                                Text(Naming.title(d, c)).font(.headline).lineLimit(1)
                                if c.isMuted { Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(Theme.textSecondary) }
                            }
                        }
                        .foregroundStyle(Theme.textPrimary)
                        // El dedo tiene todo el alto de la barra que no es de las empresas.
                        .padding(.top, 9).padding(.bottom, with.isEmpty ? 9 : 0).contentShape(Rectangle())
                        .padding(.top, -9).padding(.bottom, with.isEmpty ? -9 : 0)
                    }
                    .accessibilityLabel(([Naming.title(d, c)] + (with.isEmpty ? [] : [wide.map(\.text).joined()])).joined(separator: ", "))
                    .accessibilityHint(L("chat.details"))
                    .accessibilityIdentifier("chat.header")
                    // 1.7.1: arriba solo el grupo o la persona; debajo, pequeño y en gris, la empresa (grupos) o
                    // «cargo · empresa» (directos); los chats de varias personas, sus empresas.
                    if !with.isEmpty {
                        NoWider(width: width) { ChatWithLine(pieces: with, wide: wide) { store.push(.details(conversationId)) } }
                    }
                }
            }
            ToolbarItem(placement: .topBarTrailing) { CallHeaderButtons(conv: c, compact: true) }
            ToolbarItem(placement: .topBarTrailing) {
                Button { openSearch() } label: { Image(systemName: "magnifyingglass") }
                    .accessibilityLabel(L("search.inChat"))
                    .accessibilityIdentifier("chat.search")
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    ConversationMenuItems(conv: c, onRemindCustom: { sheet = .reminder(nil) },
                                          onMeeting: c.canPost ? { sheet = .newEvent(nil) } : nil)
                    Divider()
                    if c.canPost || c.openIssues > 0 {
                        Button { sheet = .issuesHere } label: { Label("\(L("issue.here")) · \(c.openIssues)", systemImage: "checklist") }
                    }
                    if (store.pins[conversationId]?.count ?? 0) > 0 { Button { sheet = .pins } label: { Label(L("pins.title"), systemImage: "pin") } }
                    Button { openSearch() } label: { Label(L("search.inChat"), systemImage: "magnifyingglass") }
                    // gg también desde ⋯: abre la hoja y, si se había escondido con su ✕, la píldora vuelve abajo (1.7.14).
                    if store.ggSide.available != false {
                        Button { showGgPill(); gg.open = true } label: { Label(L("ggs.askPlain"), systemImage: "sparkles") }
                            .accessibilityIdentifier("chat.menu.gg")
                    }
                    NavigationLink(value: Route.details(conversationId)) { Label(L("chat.details"), systemImage: "info.circle") }
                } label: { Image(systemName: "ellipsis.circle") }
                .accessibilityLabel(L("menu.open"))
                .accessibilityIdentifier("chat.menu")
            }
            }
        }
    }

    /// Lo que puede medir el nombre en la cabecera: el ancho de la pantalla menos ‹ y la píldora (📞, 🔍, ⋯).
    /// Desde 1.7.13 gg no ocupa la cabecera.
    private func headerTitleWidth(_ c: ConversationDTO) -> CGFloat {
        let calls = store.data?.callsEnabled == true && c.canPost ? 1 : 0
        let slots = CGFloat(calls + 2)
        // Medido en iPhone 17 (iOS 26): cada botón de la píldora ocupa ≈ 52 pt; ‹ ≈ 60 pt.
        let trailing = slots * 52 + 16, leading: CGFloat = 60
        return max(72, min(280, screenWidth - leading - trailing - 12))
    }

    /// Aquí se puede escribir en anónimo, o se pudo antes y quedaron mensajes con alias.
    private var anonHere: Bool {
        guard let c = store.meta(conversationId), c.canPost else { return false }
        return c.anonAllowed || store.conversations[conversationId]?.messages.contains { $0.anon != nil } == true
    }

    /// ¿Escondió la píldora gg de este chat con su ✕? (ggPillRev la vuelve a leer al cambiar).
    private var ggPillHidden: Bool { let _ = ggPillRev; return GgPillPrefs.hidden(ggSource) }

    /// ✕ de la píldora: se esconde en este chat con «Deshacer» y el aviso de dónde recuperarla.
    private func hideGgPill() {
        let source = ggSource
        GgPillPrefs.setHidden(true, source); ggPillRev += 1
        store.show(L("ggs.pillHidden")) { [self] in GgPillPrefs.setHidden(false, source); ggPillRev += 1 }
    }

    private func showGgPill() {
        guard ggPillHidden else { return }
        GgPillPrefs.setHidden(false, ggSource); ggPillRev += 1
    }

    private func buildItems(_ state: ConversationState, pending: [PendingMessage]) -> [ChatItem] {
        var items: [ChatItem] = []
        var lastDay: DateComponents?
        var prev: MessageDTO?
        var prevDate: Date?
        let cal = Calendar.current
        let filter = activeTopic?.id
        let active = activeTopicIds
        // Tres vistas (docs/TEMAS.md): un tema, solo lo suyo y las tarjetas de sus tareas; «General», solo lo sin tema
        // (y el mensaje al que se saltó); «Todo», todo con su etiqueta.
        let all = showAll
        for m in state.messages where !store.blockedUserIds.contains(m.authorId) && (filter == nil || TaskCard.matches(m, filter: filter, issues: store.issues))
            && !TopicRules.hiddenInGeneral(m, filter: filter, showAll: all, active: active, revealed: revealed,
                                           issueTopic: m.isSystem && filter == nil && !all ? ChatCards.kind(m)?.issueId.flatMap { store.issues[$0]?.topicId } : nil) {
            let date = ISODate.parse(m.createdAt) ?? Date()
            let day = cal.dateComponents([.year, .month, .day], from: date)
            if day != lastDay {
                items.append(.day("\(day.year ?? 0)-\(day.month ?? 0)-\(day.day ?? 0)", date))
                lastDay = day
                prev = nil
            }
            // Bajo «N mensajes nuevos» el primero vuelve a decir quién escribe, como en la web.
            if m.id == dividerId, let n = unreadSnap?.unread, n > 0 { items.append(.newDivider(n)); prev = nil }
            if m.isSystem {
                // Los hilos no ensucian el chat: el aviso «se abrió un hilo» lo reemplaza el chip bajo su mensaje.
                if (m.systemPayload?["k"] as? String) == "derived.from" { continue }
                items.append(.system(m))
                prev = nil
            } else {
                items.append(.message(m, showAuthor: ChatGrouping.startsRun(previous: prev, current: m)))
                prev = m
            }
            prevDate = date
        }
        // Un pendiente cuyo mensaje ya llegó no se repite (comparten id de fila, SentRows).
        let confirmed = pending.isEmpty ? [] : Set(state.messages.suffix(60).compactMap(\.clientMessageId))
        // El margen de arriba de un pendiente es el que tendrá al confirmarse (misma racha o no): la burbuja no se mueve.
        var mineBefore = prev.map { $0.authorId == store.me?.id && Date().timeIntervalSince(prevDate ?? .distantPast) < ChatGrouping.window } ?? false
        for p in pending where (filter == nil || p.topicId == filter) && !confirmed.contains(p.clientMessageId) {
            items.append(.pending(p, startsRun: !(mineBefore && p.replyTo == nil && p.forwarded == nil)))
            mineBefore = true
        }
        return items
    }

    @ViewBuilder
    private func messages(_ d: BootstrapDTO, _ c: ConversationDTO, _ state: ConversationState) -> some View {
        // Filas e índice memorizados (CH035): solo se rehacen si cambian los mensajes de ESTE chat, lo pendiente, el
        // tema elegido o el divisor; no con cada tecla ni con cada evento de otro chat.
        let _ = PerfCounters.bump("chat.list.body")
        let key = itemsKey(state)
        let items = derived.items(key) { buildItems(state, pending: key.pending) }
        // Pila perezosa o normal: se decide una vez, al abrir, y no se cambia en caliente (cambiarla destruye la lista).
        let lazyRows = derived.lazy(count: items.count)
        let shared = rowShared(d, c, state)
        ScrollViewReader { proxy in
            ScrollView {
                ChatStack(lazy: lazyRows) {
                    if state.hasMore {
                        ProgressView()
                            .padding(8)
                            .accessibilityLabel(L("chat.loadingOlder"))
                            // Solo en la perezosa: ahí aparecer es estar a la vista. En la pila normal (VStack) la rueda existe
                            // desde que abre el chat y `onAppear` llega otra vez al volver de una pantalla de encima (la ficha del
                            // grupo): pedía la página vieja y mandaba al primer mensaje a quien estaba leyendo abajo (CH125).
                            .onAppear { if lazyRows { loadOlder(proxy, state) } }
                            // En la normal, las páginas viejas se piden cuando la rueda entra en la pantalla al desplazar.
                            .background(GeometryReader { g in
                                Color.clear.onChange(of: positioned && !loadingOlder && g.frame(in: .named("chat.scroll")).minY > -40) { _, visible in
                                    if visible { loadOlder(proxy, state) }
                                }
                            })

                    } else if c.historyFromSeq > 0 {
                        Text(L("chat.lateJoin")).font(.footnote).foregroundStyle(Theme.textSecondary)
                            .multilineTextAlignment(.center).padding(12)
                    }
                    if embedded && Naming.isSide(c) && !state.messages.contains(where: { !$0.isSystem }) {
                        SideEmptyState()
                    } else if let t = activeTopic, !items.contains(where: { if case .day = $0 { return false }; return true }) {
                        Text(L("topic.empty", ["name": t.name])).font(.subheadline).foregroundStyle(Theme.textSecondary)
                            .multilineTextAlignment(.center).padding(.horizontal, 24).padding(.top, 40)
                            .accessibilityIdentifier("topic.empty")
                    } else if state.messages.isEmpty && items.isEmpty {
                        Text(L("conv.noMessages")).font(.subheadline).foregroundStyle(Theme.textSecondary).padding(.top, 40)
                    }
                    ForEach(items) { item in
                        let k = rowKey(d, item, shared)
                        ChatRow(key: k) { row(d, c, k) }.equatable()
                            .modifier(LazyRowCap(cap: lazyRows ? ChatRowCapRule.cap(viewport: viewportHeight) : 0))
                            .environment(\.chatRowCap, lazyRows ? ChatRowCapRule.cap(viewport: viewportHeight) : 0)
                            .id(item.id)
                            .background {
                                if let seq = trackedSeq(item) {
                                    GeometryReader { g in
                                        Color.clear.preference(key: ChatSeenSeqKey.self,
                                                               value: ChatNav.isVisible(midY: g.frame(in: .named("chat.scroll")).midY, viewport: viewportHeight) ? [seq] : [])
                                    }
                                }
                            }
                    }
                    Color.clear.frame(height: 4).id(ChatNavIds.bottom)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(GeometryReader { g in
                    Color.clear.preference(key: ChatContentFrameKey.self, value: g.frame(in: .named("chat.scroll")))
                        .preference(key: ChatInitialLayoutKey.self, value: initialLayoutAnchor)
                })
            }
            .coordinateSpace(name: "chat.scroll")
            .background(GeometryReader { g in
                Color.clear
                    .onAppear { viewportHeight = g.size.height }
                    .onChange(of: g.size.height) { old, h in
                        viewportHeight = h
                        viewportShrank(by: old - h, proxy)
                    }
            })
            .onPreferenceChange(ChatInitialLayoutKey.self) { anchor in
                guard let anchor, initialLayoutAnchor == anchor else { return }
                if !jumped && store.jumpTo[conversationId] == nil && store.jumpToMessage[conversationId] == nil {
                    var transaction = Transaction(); transaction.disablesAnimations = true
                    withTransaction(transaction) { proxy.scrollTo(anchor, anchor: anchor == ChatNavIds.divider ? .top : .bottom) }
                }
                initialLayoutAnchor = nil
                track.seenSeqs = []
                let jumping = jumped || store.jumpTo[conversationId] != nil || store.jumpToMessage[conversationId] != nil
                waitingForUnreadViewport = anchor == ChatNavIds.divider && !jumping
                if !waitingForUnreadViewport || dividerPositionY.map({ $0 >= -1 && $0 < viewportHeight }) == true { finishInitialPosition() }
                else { insistOnDivider(proxy) }
            }
            .onPreferenceChange(ChatSeenSeqKey.self) { seqs in
                track.visibleSeqs = seqs
                updatePendingBelow()
                if positioned { markReadIfVisible() }
            }
            .onPreferenceChange(ChatContentFrameKey.self) { f in
                let maxY = f.maxY, grew = f.height - track.contentHeight, moved = abs(f.minY - track.contentTop)
                track.contentBottom = maxY; track.contentTop = f.minY; track.contentHeight = f.height
                // La LazyVStack re-estima el alto de filas que aún no ha dibujado (tarjetas de tarea): tras ubicar el chat
                // podía quedar pasada del final, con la pantalla en blanco. Si el hueco sigue un momento después, al final.
                if positioned, readPauseID == nil, viewportHeight > 0, maxY < viewportHeight - 80, gapFix == nil {
                    gapFix = Task { @MainActor in
                        try? await Task.sleep(nanoseconds: 350_000_000)
                        if !Task.isCancelled, readPauseID == nil, track.contentBottom < viewportHeight - 80 { proxy.scrollTo(ChatNavIds.bottom, anchor: .bottom) }
                        gapFix = nil
                    }
                }
                let bottom = viewportHeight > 0 && maxY - viewportHeight < 40
                // Una tarjeta que termina de cargar crece: quien estaba al final sigue al final (antes quedaba tapada, CH125).
                if !bottom, readPauseID == nil, ChatNav.keepsEnd(wasAtBottom: positioned && atBottom, changed: grew, moved: moved, scrolling: track.scrolling) {
                    keepEnd(proxy)
                    return
                }
                let far = ChatNav.showsJumpToLatest(distanceFromBottom: maxY - viewportHeight, viewport: viewportHeight)
                if far != farFromBottom { farFromBottom = far }
                // Llegar al final marca leído aquí mismo (antes era un `onChange(of: atBottom)` que suscribía la lista).
                if bottom != atBottom { atBottom = bottom; if bottom { markReadIfVisible() } }
                // De vuelta al final: lo que llegó mientras estaba arriba ya se vio.
                if !far, let last = store.conversations[conversationId]?.messages.last?.seq, last > bottomSeq {
                    bottomSeq = last
                    if positioned { markReadIfVisible() }
                }
            }
            .onPreferenceChange(ChatDividerYKey.self) { y in
                dividerPositionY = y
                if waitingForUnreadViewport, let y, y >= -1, y < viewportHeight { finishInitialPosition() }
                let above = y.map { $0 < 0 } ?? false
                if above != dividerAbove { dividerAbove = above }
            }
            // Los flotantes y la píldora de «nuevos» van en secciones: cruzar el umbral del final o del divisor en pleno
            // scroll solo las vuelve a evaluar a ellas (CH035; antes, la lista entera a mitad del gesto).
            .overlay(alignment: .bottomTrailing) {
                ChatSection { jumpButtons(d, proxy).animation(.easeInOut(duration: 0.2), value: farFromBottom) }
            }
            .overlay(alignment: .top) { ChatSection { topNotice(proxy) } }
            // Al abrir: si hay no leídos, al primero (cargando todas las páginas necesarias) con la línea «N mensajes nuevos».
            // Tras la recuperación (ios-avisos) la primera página llega con loaded y aún loading: se espera a que termine.
            .task(id: state.loaded && (!state.loading || positioning)) {
                guard state.loaded, !state.loading, !positioned else { return }
                Perf.mark("chat.loaded", "\(Int(Date().timeIntervalSince(openedAt) * 1000)) ms desde abrir")
                await positionAtFirstUnread(proxy)
            }
            .defaultScrollAnchor(.bottom)
            .modifier(ChatScrollPhase { track.scrolling = $0; if $0 { m.unreadStepSeq = nil } })
            // Teléfono con el sidechat a medias: espacio abajo para que el ancla pueda subir sobre la hoja.
            .contentMargins(.bottom, sidePanel != nil && sizeClass == .compact ? 420 : 0, for: .scrollContent)
            // ?m=<seq>: cargar hacia atrás hasta el mensaje, centrarlo y resaltarlo.
            .task(id: store.jumpTo[conversationId]) {
                guard let target = store.jumpTo[conversationId] else { return }
                let seq = target.seq
                let pause = UUID()
                readPauseID = pause
                defer {
                    if readPauseID == pause {
                        readPauseID = nil
                        if !Task.isCancelled { markReadIfVisible() }
                    }
                }
                // Si ya está en memoria no hay nada que esperar de la red ni del historial (CH035): solo un cuadro para que
                // la lista aplique el filtro de tema. Si hubo que cargarlo, la espera de siempre a que se maquete.
                let known = store.conversations[conversationId]?.messages.contains { $0.seq == seq } == true
                await prepareJump(messageId: nil, seq: seq, fromLink: target.fromLink)
                guard !Task.isCancelled, store.jumpTo[conversationId] == target else { return }
                if let id = await store.ensureMessage(conversationId, seq: seq) {
                    guard !Task.isCancelled, store.jumpTo[conversationId] == target else { return }
                    let message = store.conversations[conversationId]?.messages.first { $0.seq == seq }
                    if target.fromLink, !embedded, let topicId = message?.topicId,
                       store.topics[conversationId]?.contains(where: { $0.id == topicId }) != true {
                        // El tema pudo crearse en otro dispositivo después de abrir este chat.
                        try? await store.loadTopics(conversationId)
                        guard !Task.isCancelled, store.jumpTo[conversationId] == target else { return }
                    }
                    followTopic(message, fromLink: target.fromLink)
                    revealed.insert(seq)
                    do { try await Task.sleep(nanoseconds: known ? 30_000_000 : 250_000_000) } catch { return }
                    guard store.jumpTo[conversationId] == target else { return }
                    // Animado y rematado sin animar: en una lista larga un solo `scrollTo` se queda corto.
                    jump(proxy, to: id, anchor: .center)
                    highlighted = id
                    do { try await Task.sleep(nanoseconds: 1_800_000_000) } catch {
                        if highlighted == id { highlighted = nil }
                        return
                    }
                    if highlighted == id { withAnimation { highlighted = nil } }
                }
                if !Task.isCancelled, store.jumpTo[conversationId] == target { store.jumpTo[conversationId] = nil }
            }
            // Push de reacción: se conoce el id del mensaje, no su seq.
            .task(id: store.jumpToMessage[conversationId]) {
                guard let mid = store.jumpToMessage[conversationId] else { return }
                await prepareJump(messageId: mid, seq: nil)
                await store.resolveMessageJump(conversationId, messageId: mid)
            }
            .onChange(of: reveal) { _, id in
                guard let id else { return }
                reveal = nil
                // En teléfono queda arriba, visible sobre la hoja a medias.
                Task {
                    try? await Task.sleep(nanoseconds: 350_000_000)
                    withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo(rowId(id), anchor: UnitPoint(x: 0.5, y: sizeClass == .compact ? 0.12 : 0.4)) }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            // Tocar el área de mensajes cierra el teclado (simultáneo: no quita el toque a mensajes, menciones ni menús).
            .simultaneousGesture(TapGesture().onEnded { if composerFocused { composerFocused = false } })
            .onChange(of: items.last?.id) { _, _ in
                guard readPauseID == nil else { return }
                // Lo mío siempre baja al final; lo de otros no arrastra a quien está leyendo más arriba (sale en el ⌄).
                let mine: Bool = {
                    if case .pending = items.last { return true }
                    return state.messages.last?.authorId == d.me.id
                }()
                if positioned && farFromBottom && !mine { return }
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(ChatNavIds.bottom, anchor: .bottom) }
                if let last = state.messages.last?.seq { bottomSeq = max(bottomSeq, last) }
                markReadIfVisible()
            }
            // Cambiar de banderita lleva al final del chat filtrado.
            .onChange(of: topicFilter) { _, _ in
                if autoFiltered || readPauseID != nil { return }
                DispatchQueue.main.async { proxy.scrollTo(ChatNavIds.bottom, anchor: .bottom) }
            }
            .onChange(of: composerFocused) { _, focused in
                if focused && atBottom && readPauseID == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { if readPauseID == nil && atBottom { proxy.scrollTo("bottom", anchor: .bottom) } } }
            }
            .onAppear { positionFromMemory(); markReadIfVisible() }
            .onChange(of: store.meta(conversationId)?.lastReadSeq) { old, new in
                updatePendingBelow()
                guard let old, let new else { return }
                if new < old {
                    track.seenSeqs = []; unreadSnap = .init(lastReadSeq: new, unread: store.meta(conversationId)?.unread ?? 0)
                } else if new > old {
                    track.seenSeqs = track.seenSeqs.filter { $0 > new }
                    // Otro dispositivo puede haber cerrado el hueco hasta las filas ya visibles.
                    markReadIfVisible()
                }
            }
            .onChange(of: scenePhase) { _, p in if p == .active { markReadIfVisible() } }
        }
    }

    /// Avisos sobre la lista: reintentos de colocación o de lectura, la rueda al colocar y la píldora «N nuevos arriba».
    @ViewBuilder
    private func topNotice(_ proxy: ScrollViewProxy) -> some View {
        Group {
                if positioningFailed {
                    Button { Task { await positionAtFirstUnread(proxy) } } label: {
                        Label(L("chat.ios.unreadRetry"), systemImage: "arrow.clockwise").font(.footnote).padding(10)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
                    }.accessibilityIdentifier("chat.retryUnread")
                } else if store.readFailures.contains(conversationId) {
                    Button { markReadIfVisible() } label: {
                        Label(L("chat.ios.readRetry"), systemImage: "arrow.clockwise").font(.footnote).padding(10)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 10))
                    }.accessibilityIdentifier("chat.retryRead")
                } else if positioning { ProgressView().padding(10).background(Theme.surface) }
                else if let n = store.meta(conversationId)?.unread, n > 0,
                        dividerId != nil || ((dividerAbove || farFromBottom) && !m.pendingBelow) {
                    unreadBar(n, proxy)
                        .padding(.top, 8).padding(.horizontal, 8)
                        .transition(.move(edge: .top).combined(with: .opacity))
                }
        }
        .animation(.easeInOut(duration: 0.2), value: farFromBottom)
        .animation(.easeInOut(duration: 0.2), value: dividerAbove)
        .animation(.easeInOut(duration: 0.2), value: m.pendingBelow)
    }

    /// ↑ · cuántos · ↓ · «Leer todo»: recorrer lo pendiente uno por uno o darlo por leído.
    private func unreadBar(_ n: Int, _ proxy: ScrollViewProxy) -> some View {
        HStack(spacing: 0) {
            unreadBarButton("chevron.up", L("chat.unreadPrev"), "chat.unreadPrev") { stepUnread(proxy, forward: false) }
            Button { stepUnread(proxy, forward: false, toNewest: true) } label: {
                Text(activeTopic != nil ? L("chat.newHere") : (n == 1 ? L("chat.unreadOne") : L("chat.unreadCount", ["n": n])))
                    .lineLimit(1).monospacedDigit().padding(.horizontal, 2).frame(height: 36).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("chat.jumpNew")
            unreadBarButton("chevron.down", L("chat.unreadNext"), "chat.unreadNext") { stepUnread(proxy, forward: true) }
            Button { readEverything(proxy) } label: {
                Text(L("chat.readAll")).lineLimit(1).fixedSize()
                    .padding(.horizontal, 12).frame(height: 32)
                    .background(Capsule().fill(.white.opacity(0.22)))
            }
            .buttonStyle(.plain)
            .padding(.leading, 4)
            .accessibilityHint(L("chat.readAllHint"))
            .accessibilityIdentifier("chat.readAll")
        }
        .font(.footnote.weight(.semibold)).foregroundStyle(.white)
        .padding(3)
        .background(Capsule().fill(Theme.accentText))
        .shadow(color: .black.opacity(0.15), radius: 4, y: 2)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }

    private func unreadBarButton(_ icon: String, _ label: String, _ id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: icon).font(.footnote.weight(.bold)).frame(width: 40, height: 36).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
    }

    private func stepUnread(_ proxy: ScrollViewProxy, forward: Bool, toNewest: Bool = false) {
        guard let snap = unreadSnap, let messages = store.conversations[conversationId]?.messages else { return }
        // Historial pendiente sin cargar (se entró por un enlace): primero se trae y se salta al primero.
        if !toNewest, let first = messages.first, first.seq > snap.lastReadSeq + 1, store.conversations[conversationId]?.hasMore == true, dividerId == nil {
            jumpToCurrentUnread(proxy); return
        }
        let filter = activeTopic?.id
        // Solo lo que está en este filtro, igual que las filas pintadas.
        let unread = messages.filter { msg in
            msg.seq > snap.lastReadSeq && !msg.isSystem && msg.deletedAt == nil && msg.authorId != store.me?.id
                && !store.blockedUserIds.contains(msg.authorId)
                && (filter == nil || TaskCard.matches(msg, filter: filter, issues: store.issues))
                && !TopicRules.hiddenInGeneral(msg, filter: filter, showAll: showAll, active: activeTopicIds, revealed: revealed)
        }
        let seqs = unread.map(\.seq)
        let current = m.unreadStepSeq ?? messages.first { $0.id == dividerId }?.seq
        guard !seqs.isEmpty else { store.show(activeTopic != nil || !showAll ? L("chat.unreadOtherView") : L("chat.unreadNone")); return }
        // Tocar el número va al pendiente más nuevo; si ya estoy ahí, al anterior.
        let newest = toNewest ? seqs.last : nil
        let jumpNewest = newest.map { !($0 == current && track.visibleSeqs.contains($0)) } ?? false
        guard let seq = jumpNewest ? newest : ChatNav.unreadStep(unread: seqs, current: current, visible: track.visibleSeqs, forward: forward, atEnd: atBottom),
              let target = unread.first(where: { $0.seq == seq }) else {
            // ↓ sin otro pendiente por debajo: al final.
            jump(proxy, to: ChatNavIds.bottom, anchor: .bottom)
            return
        }
        // Se pasó al siguiente: el que se deja atrás cuenta como visto aunque su centro no haya cruzado la pantalla.
        if forward, let current, seqs.contains(current), current < seq { track.seenSeqs.insert(current) }
        m.unreadStepSeq = seq
        jump(proxy, to: target.id, anchor: .top)
        highlighted = target.id
        Task {
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            if highlighted == target.id { withAnimation { highlighted = nil } }
        }
        Haptics.tap()
    }

    /// Todo el chat queda leído sin recorrerlo; se puede deshacer.
    private func readEverything(_ proxy: ScrollViewProxy) {
        guard let c = store.meta(conversationId) else { return }
        let from = c.lastReadSeq
        store.markRead(conversationId, upTo: c.lastMessageSeq)
        jump(proxy, to: ChatNavIds.bottom, anchor: .bottom)
        bottomSeq = max(bottomSeq, c.lastMessageSeq)
        store.show(L("toast.markedRead"), undo: {
            Task { try? await store.markUnread(conversationId, seq: from + 1) }
        })
        Haptics.tap()
    }

    private func updatePendingBelow() {
        let below = ChatNav.pendingIsBelow(visible: track.visibleSeqs, lastRead: store.meta(conversationId)?.lastReadSeq ?? 0)
        if below != m.pendingBelow { m.pendingBelow = below }
    }

    /// «@consulta» justo antes del cursor, en cualquier posición (no si ese "@" ya es un token).
    /// Comentando una tarea o un evento desde su tarjeta.
    private var commenting: Bool { commentingIssue != nil || commentingEvent != nil }

    /// «#consulta» justo antes del cursor (no si ese "#" ya es un token).
    private var refQuery: (start: Int, query: String)? {
        let u = Array(draft.utf16)
        let cur = min(max(0, draftCursor), u.count)
        let prefix = String(utf16CodeUnits: Array(u[..<cur]), count: cur)
        guard let q = RefText.activeQuery(in: prefix), !draftMentions.contains(where: { q.start >= $0.start && q.start < $0.end }) else { return nil }
        return q
    }

    private func pickRef(_ d: BootstrapDTO, _ target: ConversationDTO, at start: Int) {
        let cur = min(max(start, draftCursor), (draft as NSString).length)
        let r = MentionText.insert(name: Naming.title(d, target), userId: "#" + target.id, into: draft, replacing: start, cur, mentions: draftMentions, sigil: "#")
        draftMentions = r.mentions
        draftCursor = r.cursor
        draft = r.text
        Haptics.tap()
    }

    private func handleChatURL(_ url: URL) -> Bool {
        if url.scheme == "chaggu-mention", let id = url.host { personCard = id; return true }
        if url.scheme == "chaggu-company", let id = url.host { companies?.open(id, store); return true }
        if url.scheme == "chaggu-ref", let id = url.host { openRef(id); return true }
        if let contact = MessageContact.from(url) { m.contact = contact; return true }
        return store.openChatLink(url, in: conversationId)
    }

    /// Tocar #grupo: lo abre si está en mi lista; si no, «No tienes acceso a #Nombre» (no navega).
    private func openRef(_ id: String) {
        if store.meta(id) != nil { store.push(.conversation(id)) }
        else { store.show(L("ref.noAccess", ["name": store.refName(id)])) }
    }

    // MARK: Buscar en el chat (tanda 1.7 §6)

    private func openSearch() {
        search.active = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { searchFocused = true }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(Theme.textSecondary)
            TextField(L("search.inChatPh"), text: bind.search.query)
                .focused($searchFocused)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.search)
                .onSubmit { goSearch(0) }
                .accessibilityIdentifier("chat.searchField")
            if search.loading { ProgressView().controlSize(.small) }
            else if search.query.count >= ChatSearch.minChars {
                Text(search.counter).font(.caption.monospacedDigit()).foregroundStyle(Theme.textSecondary).lineLimit(1)
                    .accessibilityIdentifier("chat.searchCounter")
            }
            Button { searchStep(older: true) } label: { Image(systemName: "chevron.up") }
                .disabled(!search.canOlder).accessibilityLabel(L("search.older")).accessibilityIdentifier("chat.searchOlder")
            Button { searchStep(older: false) } label: { Image(systemName: "chevron.down") }
                .disabled(!search.canNewer).accessibilityLabel(L("search.newer")).accessibilityIdentifier("chat.searchNewer")
            Button { search = ChatSearchState(); searchFocused = false } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textSecondary) }
                .accessibilityLabel(L("common.close")).accessibilityIdentifier("chat.searchClose")
        }
        .buttonStyle(.borderless)
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(Theme.surface)
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.textSecondary.opacity(0.15)).frame(height: 0.5) }
        .task(id: search.query) {
            // Espera 250 ms mientras se escribe.
            let q = search.query.trimmingCharacters(in: .whitespaces)
            guard q.count >= ChatSearch.minChars else { search.results = []; search.hasMore = false; return }
            try? await Task.sleep(nanoseconds: ChatSearch.debounceMs * 1_000_000)
            guard !Task.isCancelled else { return }
            search.loading = true
            defer { search.loading = false }
            if let page = try? await store.searchConversation(conversationId, query: q), search.query.trimmingCharacters(in: .whitespaces) == q {
                search.results = page.results.map(\.message); search.hasMore = page.hasMore; search.index = 0
                goSearch(0)
            }
        }
    }

    /// ↑ más viejo (pide la página siguiente al llegar al final), ↓ más nuevo.
    private func searchStep(older: Bool) {
        if older && search.index >= search.results.count - 1 && search.hasMore, let last = search.results.last {
            let q = search.query
            Task {
                if let page = try? await store.searchConversation(conversationId, query: q, before: last.seq) {
                    search.results += page.results.map(\.message).filter { n in !search.results.contains { $0.id == n.id } }
                    search.hasMore = page.hasMore
                    search.older(); goSearch(search.index)
                }
            }
            return
        }
        if older { search.older() } else { search.newer() }
        goSearch(search.index)
    }

    /// Salta al resultado (con filtro de tema se quita para que se vea) y lo resalta.
    private func goSearch(_ i: Int) {
        guard let m = search.current else { return }
        followTopic(m)
        revealed.insert(m.seq)
        store.jumpTo[conversationId] = .init(seq: m.seq)
    }

    private var mentionQuery: (start: Int, query: String)? {
        let u = Array(draft.utf16)
        let cur = min(max(0, draftCursor), u.count)
        let prefix = String(utf16CodeUnits: Array(u[..<cur]), count: cur)
        guard let q = MentionText.activeQuery(in: prefix), !draftMentions.contains(where: { q.start >= $0.start && q.start < $0.end }) else { return nil }
        return q
    }

    private func pickMention(name: String, userId: String, at start: Int) {
        let cur = min(max(start, draftCursor), (draft as NSString).length)
        let r = MentionText.insert(name: name, userId: userId, into: draft, replacing: start, cur, mentions: draftMentions)
        draftMentions = r.mentions
        draftCursor = r.cursor
        draft = r.text
        Haptics.tap()
    }

    /// Quien preguntó en este sidechat (autor del primer mensaje de una persona).
    private func sideAsker(_ c: ConversationDTO) -> MessageDTO? {
        guard Naming.isSide(c) else { return nil }
        return store.conversations[conversationId]?.messages.first { !$0.isSystem && $0.deletedAt == nil }
    }

    private func composerPlaceholder(_ d: BootstrapDTO, _ c: ConversationDTO) -> String {
        if let q = sideAsker(c), q.authorId != d.me.id, let name = Naming.person(d, q.authorId)?.name {
            return L("side.placeholder", ["name": name.split(separator: " ").first.map(String.init) ?? name])
        }
        if Naming.isSide(c) { return L("side.placeholderMany") }
        if commentingIssue != nil { return L("task.cardComment") }
        if commentingEvent != nil { return L("cal.commentPh") }
        if let t = activeTopic { return L("topic.placeholder", ["name": t.name]) }
        return L("chat.placeholder", ["name": Naming.title(d, c)])
    }

    /// Respuestas rápidas: en un sidechat donde me preguntaron y aún no he respondido.
    private func showQuickReplies(_ d: BootstrapDTO, _ c: ConversationDTO) -> Bool {
        guard editing == nil, draft.isEmpty, let q = sideAsker(c), q.authorId != d.me.id else { return false }
        let last = store.conversations[conversationId]?.messages.last { !$0.isSystem && $0.deletedAt == nil }
        return last?.authorId != d.me.id && store.pendingFor(conversationId).isEmpty
    }

    /// Mensaje ancla del sidechat abierto.
    private var activeAnchor: String? { sidePanel.flatMap { store.meta($0)?.parentMessageId } }

    /// Responder con cita: lo mismo que «Responder» del menú (mensajes vivos en chats donde puedo escribir).
    private func canReply(_ c: ConversationDTO, _ m: MessageDTO) -> Bool { c.canPost && m.deletedAt == nil && !m.isSystem }

    private func startReply(_ m: MessageDTO) {
        replyTo = m; editing = nil; commentingIssue = nil; commentingEvent = nil
        composerFocused = true
    }

    private func canAskSide(_ c: ConversationDTO, _ m: MessageDTO) -> Bool {
        m.kind == "text" && m.deletedAt == nil && !Naming.isSide(c) && !embedded
    }

    /// Avanza sólo por una secuencia continua de filas vistas. Los saltos y el final no borran pendientes intermedios.
    private func markReadIfVisible() {
        guard scenePhase == .active, store.openConversationId == conversationId else { return }
        snapshotUnread()
        guard positioned, readPauseID == nil, readingSession == store.sessionStamp else { return }
        guard let c = store.meta(conversationId), let state = store.conversations[conversationId] else { return }
        let floor = max(c.lastReadSeq, c.historyFromSeq)
        guard c.lastMessageSeq > floor else { return }
        track.seenSeqs.formUnion(track.visibleSeqs.lazy.filter { $0 > floor })
        let cursor = ChatNav.visibleReadCursor(store.asMine(state.messages, in: conversationId), after: floor, seen: track.seenSeqs,
                                               me: store.me?.id ?? "", blocked: store.blockedUserIds)
        if cursor > c.lastReadSeq { store.markRead(conversationId, upTo: cursor) }
    }

    /// Seq de una fila que cuenta para el cursor (mensajes y avisos posteriores a lo leído al abrir).
    private func trackedSeq(_ item: ChatItem) -> Int? {
        switch item {
        case .message(let m, _), .system(let m): return m.seq > (unreadSnap?.lastReadSeq ?? 0) ? m.seq : nil
        default: return nil
        }
    }

    /// Guarda lo no leído al abrir, una vez y antes de marcar leído.
    private func snapshotUnread() {
        guard unreadSnap == nil, let c = store.meta(conversationId) else { return }
        readingSession = store.sessionStamp
        unreadSnap = .init(lastReadSeq: c.lastReadSeq, unread: c.unread)
    }

    /// Pide la página anterior (una a la vez) y deja a la vista el mensaje que estaba arriba.
    private func loadOlder(_ proxy: ScrollViewProxy, _ state: ConversationState) {
        guard positioned, readPauseID == nil, !positioning, !loadingOlder, state.hasMore else { return }
        loadingOlder = true
        let anchor = state.messages.first?.id
        Task {
            await store.loadOlder(conversationId)
            if let anchor { proxy.scrollTo(rowId(anchor), anchor: .top) }
            try? await Task.sleep(nanoseconds: 300_000_000)
            loadingOlder = false
        }
    }

    /// Al final otra vez, ya con el alto nuevo. Uno a la vez: en una pila perezosa el alto se re-estima varias veces.
    private func keepEnd(_ proxy: ScrollViewProxy, animated: Bool = false) {
        guard track.endFix == nil else { return }
        track.endFix = Task { @MainActor in
            await Task.yield()
            if readPauseID == nil {
                if animated { withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo(ChatNavIds.bottom, anchor: .bottom) } }
                else { proxy.scrollTo(ChatNavIds.bottom, anchor: .bottom) }
            }
            try? await Task.sleep(nanoseconds: animated ? 280_000_000 : 60_000_000)
            track.endFix = nil
            if readPauseID == nil, track.scrolling != true, atBottom, track.contentBottom - viewportHeight > 4 { proxy.scrollTo(ChatNavIds.bottom, anchor: .bottom) }
        }
    }

    /// La lista perdió alto (teclado, borrador de varias líneas, la franja de la reunión que aparece arriba).
    private func viewportShrank(by lost: CGFloat, _ proxy: ScrollViewProxy) {
        guard lost > 1, positioned else { return }
        if atBottom {
            if ChatNav.keepsEnd(wasAtBottom: true, changed: lost, moved: 0, scrolling: track.scrolling) { keepEnd(proxy, animated: true) }
            return
        }
        // Recién abierto en «N mensajes nuevos»: la franja no tapa esa línea.
        guard !composerFocused, readPauseID == nil, track.scrolling != true, let until = track.holdDividerUntil, Date() < until else { return }
        DispatchQueue.main.async { proxy.scrollTo(ChatNavIds.divider, anchor: .top) }
    }

    /// El salto a «N mensajes nuevos» se pierde si en ese mismo instante cambia el alto de la lista (un borrador de dos líneas,
    /// la franja de la reunión): el chat quedaba a la mitad, con la rueda puesta y sin marcarse leído (CH125). Se repite
    /// hasta ver la línea y, si no se logra, el chat queda usable donde esté.
    private func insistOnDivider(_ proxy: ScrollViewProxy) {
        Task { @MainActor in
            for _ in 0..<10 {
                try? await Task.sleep(nanoseconds: 60_000_000)
                guard waitingForUnreadViewport else { return }
                proxy.scrollTo(ChatNavIds.divider, anchor: .top)
            }
            try? await Task.sleep(nanoseconds: 120_000_000)
            if waitingForUnreadViewport { finishInitialPosition() }
        }
    }

    private func finishInitialPosition() {
        if waitingForUnreadViewport { track.holdDividerUntil = Date().addingTimeInterval(1.5) }
        waitingForUnreadViewport = false
        positioned = true
        positioning = false
        bottomSeq = store.conversations[conversationId]?.messages.last?.seq ?? 0
        // The unread divider is now measured in the viewport (or there were no unread rows).
        markReadIfVisible()
        Perf.mark("chat.positioned", "\(Int(Date().timeIntervalSince(openedAt) * 1000)) ms desde abrir")
    }

    /// Colocación inmediata (CH035): si el chat ya está en memoria (copia local o precarga), el primer no leído, el tema
    /// y el ancla se resuelven aquí, al aparecer la lista, sin esperar a ninguna respuesta. Antes el chat se pintaba al
    /// final y saltaba al divisor cuando llegaban los temas. Si falta algo (historial, temas), sigue el camino de siempre.
    private func positionFromMemory() {
        guard !positioned, !positioning, !positioningFailed, initialLayoutAnchor == nil else { return }
        guard let state = store.conversations[conversationId], state.loaded, !state.loading else { return }
        snapshotUnread()
        guard let snap = unreadSnap, let c = store.meta(conversationId),
              let found = ChatNav.firstUnreadInMemory(store.asMine(state.messages, in: conversationId), snapshot: snap, historyFromSeq: c.historyFromSeq, lastMessageSeq: c.lastMessageSeq,
                                                      me: store.me?.id, blocked: store.blockedUserIds) else { return }
        if let first = found {
            let jumping = jumped || store.jumpTo[conversationId] != nil || store.jumpToMessage[conversationId] != nil
            if !embedded, !jumping, topicFilter == nil, let me = store.me?.id {
                guard let want = ChatNav.openFilterInMemory(state.messages, after: max(snap.lastReadSeq, c.historyFromSeq), me: me, topics: store.topics[conversationId]) else { return }
                if let want { autoFiltered = true; topicFilter = want }
            }
            dividerId = first.id
            mentionQueue = ChatNav.mentionIds(state.messages, after: first.seq - 1, me: store.me?.id ?? "")
        }
        positioning = true; track.seenSeqs = []
        initialLayoutAnchor = found == nil ? ChatNavIds.bottom : ChatNavIds.divider
    }

    private func positionAtFirstUnread(_ proxy: ScrollViewProxy) async {
        guard !positioning else { return }
        snapshotUnread()
        guard let snap = unreadSnap else { return }
        let retry = positioningFailed
        positioning = true; positioningFailed = false; positioned = false; track.seenSeqs = []
        initialLayoutAnchor = nil
        do {
            if retry { try await store.openConversation(conversationId, force: true) }
            let first = try await store.firstUnreadMessage(conversationId, snapshot: snap)
            if let first {
                // El chat abre en el tema del primer no leído (TopicRules.openFilter), en ese mensaje.
                // Los temas se piden en paralelo: si aún no llegan, se esperan aquí (una petición corta).
                // Si se abrió en un mensaje concreto (burbuja, push, enlace, búsqueda), manda ese salto: ni tema ni divisor.
                let jumping = jumped || store.jumpTo[conversationId] != nil || store.jumpToMessage[conversationId] != nil
                if !embedded, store.topics[conversationId] == nil { try? await store.loadTopics(conversationId) }
                if !embedded, !jumping, topicFilter == nil, let me = store.me?.id,
                   let want = TopicRules.openFilter(store.conversations[conversationId]?.messages ?? [], after: max(snap.lastReadSeq, store.meta(conversationId)?.historyFromSeq ?? 0),
                                                    me: me, active: activeTopicIds) {
                    autoFiltered = true
                    topicFilter = want
                }
                dividerId = first.id
                mentionQueue = ChatNav.mentionIds(store.conversations[conversationId]?.messages ?? [], after: first.seq - 1, me: store.me?.id ?? "")

            }
            try Task.checkCancellation()
            initialLayoutAnchor = first == nil ? ChatNavIds.bottom : ChatNavIds.divider
        } catch {
            positioning = false
            if !Task.isCancelled { positioningFailed = true }
        }
    }

    /// Botones flotantes sobre el compositor: «@» (siguiente mención sin leer) y ⌄ «Ir al final» con los nuevos.
    @ViewBuilder
    private func jumpButtons(_ d: BootstrapDTO, _ proxy: ScrollViewProxy) -> some View {
        let fresh = farFromBottom ? (store.conversations[conversationId]?.messages ?? [])
            .filter { $0.seq > bottomSeq && !$0.isSystem && $0.authorId != d.me.id && !store.isOwnAlias($0) }.count : 0
        VStack(spacing: 10) {
            if let next = mentionQueue.first {
                Button {
                    mentionQueue.removeFirst()
                    if let m = store.conversations[conversationId]?.messages.first(where: { $0.id == next }) { followTopic(m); revealed.insert(m.seq) }
                    jump(proxy, to: next, anchor: .center)
                    highlighted = next
                    Task {
                        try? await Task.sleep(nanoseconds: 1_600_000_000)
                        if highlighted == next { withAnimation { highlighted = nil } }
                    }
                } label: { floatingCircle(Text("@").font(.system(size: 17, weight: .heavy)), badge: 0) }
                .buttonStyle(.plain)
                .accessibilityLabel(L("chat.jumpMention"))
                .accessibilityIdentifier("chat.jumpMention")
                .transition(.scale.combined(with: .opacity))
            }
            if farFromBottom {
                Button {
                    jump(proxy, to: ChatNavIds.bottom, anchor: .bottom)
                    if let last = store.conversations[conversationId]?.messages.last?.seq { bottomSeq = max(bottomSeq, last) }
                    markReadIfVisible()
                } label: { floatingCircle(Image(systemName: "chevron.down").font(.system(size: 16, weight: .bold)), badge: fresh) }
                .buttonStyle(.plain)
                .accessibilityLabel(fresh > 0 ? "\(L("chat.jumpLatest")), \(L("a11y.unread", ["n": fresh]))" : L("chat.jumpLatest"))
                .accessibilityIdentifier("chat.jumpLatest")
                .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.trailing, 14)
        .padding(.bottom, 12)
    }

    private func jumpToCurrentUnread(_ proxy: ScrollViewProxy) {
        unreadJumpTask?.cancel()
        let token = UUID(), stamp = store.sessionStamp
        readPauseID = token; jumpingUnread = true; gapFix?.cancel(); gapFix = nil
        unreadJumpTask = Task { @MainActor in
            defer {
                if readPauseID == token { readPauseID = nil; jumpingUnread = false; markReadIfVisible() }
            }
            do {
                guard let meta = store.meta(conversationId) else { return }
                let snapshot = ChatNav.Snapshot(lastReadSeq: meta.lastReadSeq, unread: meta.unread)
                let target = try await store.firstUnreadMessage(conversationId, snapshot: snapshot, eligible: { m in
                    let filter = activeTopic?.id
                    return (filter == nil || TaskCard.matches(m, filter: filter, issues: store.issues)) && !TopicRules.hiddenInGeneral(m, filter: filter, showAll: showAll, active: activeTopicIds, revealed: revealed)
                })
                try store.requireSession(stamp)
                guard readPauseID == token else { return }
                guard let target else { store.show(activeTopic != nil || !showAll ? L("chat.unreadOtherView") : L("chat.unreadNone")); return }
                // Wait for layout after history loading and keyboard insets, then check an actual message row.
                highlighted = target.id
                for _ in 0..<5 {
                    try await Task.sleep(nanoseconds: 180_000_000)
                    guard readPauseID == token, !Task.isCancelled else { return }
                    proxy.scrollTo(rowId(target.id), anchor: .center)
                    try await Task.sleep(nanoseconds: 140_000_000)
                    if track.visibleSeqs.contains(target.seq) {
                        try await Task.sleep(nanoseconds: 200_000_000)
                        return
                    }
                }
                store.show(L("chat.unreadJumpFailed"))
            } catch {
                if !Task.isCancelled, stamp == store.sessionStamp { store.show(L("chat.unreadJumpFailed")) }
            }
        }
    }

    /// Tocar la cita de una respuesta: salta al mensaje citado; si no está cargado, se trae el historial hasta él
    /// (el mismo camino que un aviso que solo conoce el id del mensaje).
    private func openQuoted(_ messageId: String) {
        if let m = store.conversations[conversationId]?.messages.first(where: { $0.id == messageId }) {
            store.jumpTo[conversationId] = .init(seq: m.seq)
        } else {
            store.jumpToMessage[conversationId] = messageId
        }
    }

    /// Id de la fila de un mensaje (lo que mandé en esta sesión conserva el de su burbuja pendiente, SentRows).
    private func rowId(_ messageId: String) -> String {
        SentRows.rowId(messageId: messageId, in: store.conversations[conversationId]?.messages ?? [])
    }

    /// Salto animado; en una LazyVStack larga la animación se queda corta (alturas estimadas): se remata sin animar.
    private func jump(_ proxy: ScrollViewProxy, to messageId: String, anchor: UnitPoint) {
        let id = rowId(messageId)
        unreadJumpTask?.cancel(); unreadJumpTask = nil; jumpingUnread = false
        let pause = UUID()
        readPauseID = pause
        withAnimation(.easeInOut(duration: 0.3)) { proxy.scrollTo(id, anchor: anchor) }
        Task {
            for _ in 0..<2 {
                try? await Task.sleep(nanoseconds: 350_000_000)
                proxy.scrollTo(id, anchor: anchor)
            }
            try? await Task.sleep(nanoseconds: 150_000_000)
            if readPauseID == pause, !Task.isCancelled { readPauseID = nil; markReadIfVisible() }
        }
    }

    private func floatingCircle(_ content: some View, badge: Int) -> some View {
        content
            .foregroundStyle(Theme.accentText)
            .frame(width: 42, height: 42)
            .background(Circle().fill(Theme.surface))
            .overlay(Circle().strokeBorder(Theme.textSecondary.opacity(0.18), lineWidth: 1))
            .shadow(color: .black.opacity(0.14), radius: 5, y: 2)
            .overlay(alignment: .topTrailing) {
                if badge > 0 { UnreadPill(count: badge).offset(x: 6, y: -6) }
            }
            .contentShape(Circle())
    }

    // MARK: Filas (CH035)

    /// Entradas de `buildItems`: mientras no cambien, las filas no se rehacen (ChatDerived.items).
    private func itemsKey(_ state: ConversationState) -> ChatDerived.ItemsKey {
        let active = activeTopicIds, filter = activeTopic?.id
        // Lo pendiente de este chat; casi siempre vacío (y entonces no hace falta cruzarlo con lo ya recibido).
        let pending = store.pending.contains { $0.conversationId == conversationId } ? store.pendingFor(conversationId) : []
        return .init(messages: state.messages, pending: pending, blocked: store.blockedUserIds, filter: filter, active: active, all: showAll,
                     revealed: revealed, dividerId: dividerId, dividerCount: unreadSnap?.unread ?? 0,
                     issues: filter != nil || !active.isEmpty ? store.issues : nil)
    }

    /// Lo que comparten todas las filas en una pasada: se calcula una vez y cada fila toma de aquí su parte.
    private struct RowShared {
        var env: Int
        var conv: ConversationDTO
        var byId: [String: MessageDTO]
        var pins: Set<String>
        var topics: [TopicDTO]
        var anchor: String?
        var matchIds: Set<String>
        var query: String
        var selecting: Bool
        var selected: Set<String>
        var highlighted: String?
        var today: Int
    }

    private func rowShared(_ d: BootstrapDTO, _ c: ConversationDTO, _ state: ConversationState) -> RowShared {
        RowShared(env: derived.env(d), conv: ChatDerived.stable(c), byId: derived.byId(state.messages, blocked: store.blockedUserIds),
                  pins: Set(store.pins[conversationId] ?? []), topics: embedded ? [] : (store.topics[conversationId] ?? []),
                  anchor: activeAnchor, matchIds: search.active ? search.matchIds : [], query: search.query,
                  selecting: gg.selecting, selected: gg.selected, highlighted: highlighted,
                  today: Int(Calendar.current.startOfDay(for: Date()).timeIntervalSinceReferenceDate))
    }

    /// La clave de una fila: todo lo que su dibujo toma de fuera del propio mensaje. Lo que cambia con cada evento del
    /// store (`data`, `conversations`) se resuelve AQUÍ, en la lista, y a la fila le llega ya como valor.
    private func rowKey(_ d: BootstrapDTO, _ item: ChatItem, _ s: RowShared) -> ChatRowKey {
        var k = ChatRowKey(item: item, env: s.env, conv: s.conv, embedded: embedded)
        switch item {
        case .day: k.today = s.today
        case .newDivider, .system: break
        case .pending(let p, _): k.forwarded = p.forwarded.map { forwardedLabel(d, $0) }
        case .message(let m, _):
            k.ownAlias = store.isOwnAlias(m)
            let mine = m.authorId == d.me.id || k.ownAlias
            k.quoted = m.replyTo.flatMap { s.byId[$0] }
            k.pinned = s.pins.contains(m.id)
            k.search = s.matchIds.contains(m.id) ? s.query : nil
            k.anchor = s.anchor == m.id
            k.topic = embedded || m.deletedAt != nil ? nil : m.topicId.flatMap { id in s.topics.first { $0.id == id } }
            k.selecting = s.selecting
            k.selected = s.selecting && s.selected.contains(m.id)
            k.highlighted = s.highlighted == m.id
            if !embedded { k.threads = ChatThreads.of(d, conversationId, messageId: m.id).filter { !Naming.isSide($0) } }
            k.sides = d.conversations(parentMessageId: m.id).filter { Naming.isSide($0) }.sorted { ($0.lastMessageAt ?? "") > ($1.lastMessageAt ?? "") }
            if m.mergedKind == "side" { k.merged = L("side.fromSidechat") }
            else if let id = m.mergedFrom { k.merged = d.conversation(id: id).map { L("lin.resultOf", ["name": Naming.title(d, $0)]) } ?? L("lin.resultHidden") }
            if let f = m.forwarded {
                k.forwarded = forwardedLabel(d, f, mine: mine, authorName: Naming.author(d, m))
                if f.messageId != nil, let fromId = f.fromConversationId { k.origin = d.conversation(id: fromId) != nil }
            }
        }
        return k
    }

    @ViewBuilder
    private func row(_ d: BootstrapDTO, _ c: ConversationDTO, _ k: ChatRowKey) -> some View {
        // Un mensaje mío en camino y el mismo ya confirmado pasan por la MISMA rama (`bubbleRow`): al confirmarse la
        // fila se actualiza en su sitio, sin destruirse ni volver a cargar sus adjuntos (CH035).
        if let b = BubbleItem(k.item) {
            bubbleRow(d, c, b, k)
        } else {
            switch k.item {
            case .newDivider(let n):
                HStack(spacing: 8) {
                    Rectangle().fill(Theme.accentText.opacity(0.55)).frame(height: 1)
                    Text(n == 1 ? L("chat.newMessagesOne") : L("chat.newMessages", ["n": n]))
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.accentText).lineLimit(1).fixedSize()
                    Rectangle().fill(Theme.accentText.opacity(0.55)).frame(height: 1)
                }
                .padding(.vertical, 6)
                .background(GeometryReader { g in Color.clear.preference(key: ChatDividerYKey.self, value: g.frame(in: .named("chat.scroll")).minY) })
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("chat.newDivider")
            case .day(_, let date):
                Text(L10n.dayLabel(date))
                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(Capsule().fill(Theme.surface))
                    .padding(.vertical, 8)
                    .accessibilityAddTraits(.isHeader)
            case .system(let m):
                // 1.7.13: evento, tarea, correo y WhatsApp aceptan reacciones como un mensaje (barra arriba del menú y chips debajo).
                let reactable = CardReactions.allowed(m) && !embedded
                VStack(alignment: .leading, spacing: 3) {
                    systemCard(d, c, m)
                        .environment(\.cardReactions, reactable && c.canPost ? CardReactionContext(
                            mine: Set(m.reactions.filter { $0.userIds.contains(d.me.id) }.map(\.emoji)), actions: Reactions.actionsEnabled(d),
                            onPick: { react(m, $0) }, onMore: { sheet = .react(m) }) : nil)
                    if reactable && !m.reactions.isEmpty {
                        ReactionChips(d: d, message: m, mine: false, canReact: c.canPost, onToggle: { react(m, $0) }, onMore: { sheet = .react(m) })
                            .padding(.leading, 4)
                            .accessibilityIdentifier("card.reactions.\(m.id)")
                    }
                }
            case .message, .pending: EmptyView()
            }
        }
    }

    /// Una burbuja: un mensaje del chat o uno mío que aún se está enviando.
    private struct BubbleItem {
        var message: MessageDTO?
        var pending: PendingMessage?
        var showAuthor: Bool
        init?(_ item: ChatItem) {
            switch item {
            case .message(let m, let showAuthor): message = m; self.showAuthor = showAuthor
            case .pending(let p, let startsRun): pending = p; showAuthor = startsRun
            default: return nil
            }
        }
    }

    @ViewBuilder
    private func bubbleRow(_ d: BootstrapDTO, _ c: ConversationDTO, _ b: BubbleItem, _ k: ChatRowKey) -> some View {
        let sent = b.message, p = b.pending
        let mine = p != nil || sent?.authorId == d.me.id || k.ownAlias
        let showAuthor = b.showAuthor
        let live = sent.map { $0.deletedAt == nil } ?? true
        let bubble: MessageBubble = {
            guard let m = sent else {
                return MessageBubble(text: p?.body ?? "", time: "", mine: true, author: nil, status: p?.status == .failed ? .failed : .sending, italic: false,
                                     forwardedLabel: k.forwarded, attachments: p?.attachments ?? [], mentions: p?.mentions ?? [])
            }
            let author = Naming.person(d, m.authorId)
            return MessageBubble(
                text: m.deletedAt != nil ? L("chat.deleted") : MessageCopy.body(m.visibleBody, attachments: m.attachments),
                leading: mine || !ChatGrouping.showsAvatars(c.kind) ? .none
                    : !showAuthor ? .spacer
                    : m.anon.map { .alias($0) } ?? .person(name: author?.name ?? "?", photo: author?.avatarUrl, id: m.authorId, agent: author?.kind == "agent"),
                authorColor: m.authorInk,
                time: L10n.clock(m.createdAt) + (m.editedAt != nil && m.deletedAt == nil ? " " + L("msg.edited") : ""),
                mine: mine,
                // Lo mío en anónimo sí dice con qué nombre salió: es lo que ven los demás.
                author: (mine && !k.ownAlias) || !showAuthor ? nil : Naming.authorLine(d, m),
                role: (mine && !k.ownAlias) || !showAuthor ? nil : k.ownAlias ? "\(L("anon.you")) · \(L("am.tag"))" : m.anon != nil ? L("am.tag") : MemberTags.shown(d, c, author),
                authorId: mine || m.isAnonymous ? nil : m.authorId,
                companyId: mine || m.isAnonymous ? nil : d.organization(id: author?.orgId ?? "")?.id,
                status: nil, italic: m.deletedAt != nil,
                quote: m.replyTo == nil ? nil : (k.quoted.map { q in (Naming.author(d, q) ?? "", q.deletedAt != nil ? L("chat.deleted") : excerpt(MailText.quoteText(kind: q.kind, body: q.body))) } ?? ("", L("reply.quoteMissing"))),
                onQuote: m.deletedAt != nil ? nil : m.replyTo.map { target in { openQuoted(target) } },
                forwardedLabel: k.forwarded,
                merged: k.merged,
                pinned: k.pinned,
                linkify: m.deletedAt == nil && m.kind == "text",
                linkPreview: m.deletedAt == nil && !MessageCopy.body(m.visibleBody, attachments: m.attachments).isEmpty ? m.linkPreview : nil,
                attachments: m.deletedAt == nil ? m.attachments : [],
                messageId: m.id, conversationId: conversationId,
                mentions: m.deletedAt == nil ? m.mentions + RefText.tokens(m.refs) : [],
                highlight: k.search,
                mentionsMe: m.deletedAt == nil && MentionText.mentionsMe(m.mentions, me: d.me.id, authorId: m.authorId),
                sideAnchor: k.anchor,
                topic: k.topic,
                topicBy: TopicRules.byLine(m, me: d.me.id) { Naming.person(d, $0)?.name }
            )
        }()
        let failed = p?.status == .failed
        Group {
            if let m = sent, m.viewOnce && m.deletedAt == nil {
                // Una sola vista: burbuja cerrada, sin menú (no se copia, reenvía, fija ni convierte en tarea).
                ViewOnceBubble(message: m, mine: mine, time: L10n.clock(m.createdAt))
                    .padding(.leading, !mine && ChatGrouping.showsAvatars(c.kind) ? 40 : 0)
            } else if live {
                // Pulsación larga como en iPhone: vista previa de la burbuja + barra rápida de reacciones + menú.
                bubble.contextMenu {
                    if let m = sent {
                        if c.canPost && !m.isSystem {
                            QuickReactionBar(mineEmojis: Set(m.reactions.filter { $0.userIds.contains(d.me.id) }.map(\.emoji)),
                                             actions: Reactions.actionsEnabled(d), onPick: { react(m, $0) }, onMore: { sheet = .react(m) })
                        }
                        messageMenu(d, c, m, isPinned: k.pinned)
                    } else if let p, failed {
                        Button(L("chat.retry")) { store.retry(p.clientMessageId) }
                        Button(L("chat.discard"), role: .destructive) { store.discard(p.clientMessageId) }
                    }
                } preview: {
                    // La vista previa vive en otro contenedor y NO hereda el entorno: sin `.environment(store)` las
                    // burbujas con fotos, archivos o voz (AttachmentImage, VoiceNoteView leen AppStore) cerraban la app
                    // al mantenerlas presionadas (EXC_BREAKPOINT en EnvironmentValues.subscript.getter).
                    bubble.frame(width: 340).padding(.vertical, 10).padding(.horizontal, 6).background(Theme.background)
                        .environment(store)
                }
            } else { bubble }
        }
        .padding(.top, showAuthor ? 6 : 0)
        // «Seleccionar» (gg): círculo a la izquierda y tocar marca o desmarca el mensaje.
        .padding(.leading, k.selecting && sent != nil ? 30 : 0)
        .overlay(alignment: .leading) { if k.selecting && sent != nil { GgSelectCircle(on: k.selected).padding(.leading, 2) } }
        .overlay {
            if k.selecting, let m = sent {
                Color.clear.contentShape(Rectangle()).onTapGesture { toggleSelected(m.id) }
                    .accessibilityElement()
                    .accessibilityLabel(excerpt(m.body, 80))
                    .accessibilityAddTraits(k.selected ? [.isButton, .isSelected] : .isButton)
                    .accessibilityIdentifier("gg.select.\(m.id)")
            }
        }
        .background(RoundedRectangle(cornerRadius: 12).fill(Theme.orange.opacity(k.highlighted ? 0.18 : k.selected ? 0.1 : 0)))
        // Deslizar la burbuja a la derecha = responder con cita (1.7.1, como WhatsApp). El sidechat queda en el menú.
        .modifier(SwipeToReply(enabled: sent.map { canReply(c, $0) } == true && !k.selecting) { if let m = sent { startReply(m) } })
        // Un envío fallido se reintenta tocándolo (solo entonces el gesto está activo).
        .gesture(TapGesture().onEnded { if let p, failed { store.retry(p.clientMessageId) } }, including: failed ? .all : .subviews)
        .accessibilityActions {
            if let p {
                Button(L("chat.retry")) { store.retry(p.clientMessageId) }
                Button(L("chat.discard")) { store.discard(p.clientMessageId) }
            }
        }
        .accessibilityIdentifier(sent.map { "msg.\($0.id)" } ?? "pending.\(p?.clientMessageId ?? "")")
        if let m = sent {
            if m.deletedAt == nil && !m.reactions.isEmpty {
                ReactionChips(d: d, message: m, mine: mine, canReact: c.canPost, onToggle: { react(m, $0) }, onMore: { sheet = .react(m) })
                    .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
                    .padding(.leading, mine ? 48 : (ChatGrouping.showsAvatars(c.kind) ? 40 : 4))
                    .padding(.trailing, mine ? 4 : 48)
                    .padding(.top, -1)
            }
            if !k.threads.isEmpty {
                ThreadChip(threads: k.threads) { sidePanel = $0 }
                    .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
                    .padding(.horizontal, mine ? 4 : 40)
            }
            if !k.sides.isEmpty {
                SideChip(sides: k.sides) { sidePanel = $0 }
                    .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
                    .padding(.horizontal, mine ? 4 : 40)
            }
            if k.origin, let f = m.forwarded, let fromId = f.fromConversationId {
                Button {
                    if let seq = f.messageSeq { store.jumpTo[fromId] = .init(seq: seq) }
                    store.navigate(to: .conversation(fromId))
                } label: {
                    Label(L("preply.open"), systemImage: "arrow.up.forward").font(.caption2.weight(.semibold))
                }
                .buttonStyle(.borderless)
                .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
                .padding(.horizontal, mine ? 4 : 40)
                .accessibilityIdentifier("msg.privateOrigin.\(m.id)")
            }
        }
    }

    private func forwardedLabel(_ d: BootstrapDTO, _ f: ForwardedInfo, mine: Bool = true, authorName: String? = nil) -> String {
        if let mid = f.messageId {
            // Respuesta en privado: el servidor manda el extracto del original.
            if let ex = f.excerpt, !ex.isEmpty {
                return mine ? L("preply.you", ["excerpt": excerpt(ex, 80)]) : L("preply.other", ["name": authorName ?? "", "excerpt": excerpt(ex, 80)])
            }
            if let fromId = f.fromConversationId, let orig = store.conversations[fromId]?.messages.first(where: { $0.id == mid }), orig.deletedAt == nil {
                return mine ? L("preply.you", ["excerpt": excerpt(orig.body, 80)]) : L("preply.other", ["name": authorName ?? "", "excerpt": excerpt(orig.body, 80)])
            }
            if let from = f.fromConversationId.flatMap({ store.meta($0) }) {
                return L("privateReply.labelConv", ["name": Naming.title(d, from)])
            }
            return L("privateReply.labelHidden")
        }
        var label: String
        if let from = f.fromConversationId.flatMap({ store.meta($0) }) {
            label = L("fwd.fromConv", ["name": Naming.title(d, from)])
        } else if let a = f.author, !a.isEmpty {
            label = L("fwd.fromBy", ["source": L("src.\(f.source.rawValue)"), "author": a])
        } else {
            label = L("fwd.from", ["source": L("src.\(f.source.rawValue)")])
        }
        if let s = f.sentAt, !s.isEmpty { label += " · " + (s.contains("T") ? L10n.dateTime(ISODate.parse(s) ?? Date()) : s) }
        return label
    }

    /// La tarjeta o línea de un aviso de sistema. Una tarea nueva se ve como tarjeta completa (docs/TEMAS.md), no como
    /// la línea «Creó la tarea…».
    @ViewBuilder
    private func systemCard(_ d: BootstrapDTO, _ c: ConversationDTO, _ m: MessageDTO) -> some View {
        // Tanda 1.7: «Es hoy», completada, vencida y comentarios también van como la tarjeta de su evento o tarea.
        if let w = WelcomeCards.company(m) {
            // CH102: llegó la primera persona de otra empresa (docs/VIRALIDAD-EMPRESAS.md).
            CompanyWelcomeCard(message: m, payload: w, canPost: c.canPost)
        } else if let g = WelcomeCards.group(m) {
            // CH102: el grupo recién creado con otra empresa.
            GroupWelcomeCard(message: m, payload: g)
        } else if let gp = GG.actions(m) {
            // gg como chat (docs/GG-CHAT.md): lo que gg dejó listo; solo quien lo pidió confirma.
            GgActionsRow(message: m, payload: gp)
        } else if let mk = MailChatKind.parse(m.systemPayload) {
            // Correo y WhatsApp traídos al chat (docs/CORREO.md): mensaje de quien lo trajo + tarjeta, o la línea con «Abrir».
            MailChatRow(message: m, kind: mk, canPost: c.canPost,
                        onReply: c.canPost ? { startReply(m) } : nil,
                        onPrivateReply: m.authorId != d.me.id && c.kind != .direct ? { act { try await store.startPrivateReply(to: m) } } : nil)
        } else if let k = ChatCards.kind(m), k.isComments {
            // Comentarios agrupados: una línea que lleva a la tarea o al evento, sin repetir la tarjeta (como la web).
            switch k {
            case .issueComments(let id, let info):
                CommentsNoticeLine(count: info.count, title: ChatCards.title(m), lastByName: info.lastByName, lastExcerpt: info.lastExcerpt,
                                   icon: AnyView(Text("☑").font(.footnote))) { store.push(.issue(id)) }
            case .eventComments(let id, let info):
                CommentsNoticeLine(count: info.count, title: ChatCards.title(m), lastByName: info.lastByName, lastExcerpt: info.lastExcerpt,
                                   icon: AnyView(Text("📅").font(.footnote))) { store.push(.event(id)) }
            default: EmptyView()
            }
        } else if let k = ChatCards.kind(m), let eventId = k.eventId {
            EventChatCard(eventId: eventId, creatorId: m.authorId, kind: k, onComment: c.canPost ? { ev in
                commentingEvent = ev; commentingIssue = nil; replyTo = nil; editing = nil; composerFocused = true
            } : nil)
        } else if let k = ChatCards.kind(m), let issueId = k.issueId {
            IssueChatCard(issueId: issueId, creatorId: m.authorId, canPost: c.canPost, kind: k) { i in
                commentingIssue = i; commentingEvent = nil; replyTo = nil; editing = nil; composerFocused = true
            }
        } else {
            SystemRow(message: m)
        }
    }

    /// Menú de un mensaje (mismas acciones y orden que messageMenu de la web).
    @ViewBuilder
    private func messageMenu(_ d: BootstrapDTO, _ c: ConversationDTO, _ m: MessageDTO, isPinned: Bool) -> some View {
        let mine = m.authorId == d.me.id
        // Asuntos y reuniones también en directos y multi (SPEC-v4 E); derivar sigue siendo de espacios.
        let canWork = c.canPost
        let myWsRole = d.workspaces.first { $0.id == c.workspaceId }?.myRole
        // gg (contrato 1-oct): se agrega «✨ Preguntar a gg» y «Seleccionar»; no se quita nada del menú de siempre.
        if store.ggSide.available == true && m.kind == "text" {
            Button { gg.quotes = [ggQuote(d, m)]; gg.open = true } label: { Label(L("ggs.ask"), systemImage: "sparkles") }
                .accessibilityIdentifier("menu.askGg")
            Button { gg.selecting = true; gg.selected = [m.id]; composerFocused = false } label: { Label(L("ggs.select"), systemImage: "checkmark.circle") }
                .accessibilityIdentifier("menu.select")
            Divider()
        }
        // Bloque 1: responder aquí o por DM al autor. Bloque 2: responder aparte en un hilo o en un sidechat privado.
        // «Responder en privado» y el sidechat son opciones distintas (docs/GRUPOS.md).
        if c.canPost {
            Button { startReply(m) } label: { Label(L("menu.reply"), systemImage: "arrowshape.turn.up.left") }
        }
        // Con un alias no hay a quién escribirle por aparte.
        if !mine && c.kind != .direct && !m.isAnonymous {
            Button {
                act { try await store.startPrivateReply(to: m) }
            } label: {
                Text(L("preply.action")); Text(L("menu.hintDm", ["name": Naming.person(d, m.authorId)?.name ?? ""])); Image(systemName: "envelope")
            }
            .accessibilityIdentifier("menu.privateReply")
        }
        // Hilos también en directos y chats grupales (solo «same»); un hilo o sidechat de un chat no se deriva otra vez.
        let canThread = canWork && !embedded && myWsRole != "guest" && (c.workspaceId != nil ? c.kind != .direct : c.parentId == nil)
        if canThread || canAskSide(c, m) {
            Divider()
            if canThread {
                Button { sheet = .derive(m) } label: {
                    Text(L("menu.derive")); Text(L("menu.hintThread")); Image(systemName: "bubble.left.and.bubble.right")
                }
                .accessibilityIdentifier("menu.thread")
            }
            if canAskSide(c, m) {
                Button { askSide = m } label: {
                    Text(L("side.ask")); Text(L("menu.hintSide")); Image(systemName: "lock")
                }
                .accessibilityIdentifier("menu.sidechat")
            }
        }
        Divider()
        if m.kind == "text", !m.viewOnce, m.deletedAt == nil {
            Button { MessageCopy.write(MessageCopy.body(m.visibleBody, attachments: m.attachments), store: store) } label: { Label(L("copy.message"), systemImage: "doc.on.doc") }
                .disabled(MessageCopy.body(m.visibleBody, attachments: m.attachments).isEmpty)
        }
        // Mantener presionada una foto abre este menú (el de la burbuja tapa el de la foto): «Copiar imagen» va aquí.
        if !m.viewOnce, m.deletedAt == nil {
            let images = m.attachments.filter(\.isImage)
            ForEach(images, id: \.id) { a in
                Button { Task { await ImageClipboard.copy(a, store: store) } } label: {
                    Label(images.count > 1 ? "\(L("copy.image")) · \(a.name)" : L("copy.image"), systemImage: "photo.on.rectangle")
                }
                .accessibilityIdentifier("menu.copyImage.\(a.id)")
            }
        }
        Button { UIPasteboard.general.string = conversationLink(conversationId, seq: m.seq); store.show(L("toast.linkCopied")) } label: {
            Label(L("menu.copyLink"), systemImage: "link")
        }
        Divider()
        if c.canPost {
            Button { act(toast: isPinned ? L("toast.unpinned") : L("toast.pinned")) { try await store.setMessagePinned(m, !isPinned) } } label: {
                Label(isPinned ? L("menu.unpin") : L("menu.pin"), systemImage: isPinned ? "pin.slash" : "pin")
            }
        }
        // «🏷 Tema»: cualquiera del chat puede etiquetar cualquier mensaje de texto (docs/TEMAS.md).
        if c.canPost && m.kind == "text" && !embedded {
            MessageTopicMenu(message: m) { sheet = .newTopic(m) }
        }
        RemindMenu(conversationId: conversationId, message: m, onCustom: { sheet = .reminder(m) })
        Button { act(toast: L("toast.markedUnread")) { try await store.markUnread(conversationId, seq: m.seq) } } label: {
            Label(L("menu.markUnread"), systemImage: "circle.fill")
        }
        if canWork {
            Divider()
            // Los terceros participan en los asuntos, pero no los crean (docs/GRUPOS.md).
            if !Naming.isGuest(d, c) { Button { sheet = .newIssue(m) } label: { Label(L("menu.issue"), systemImage: "checklist") } }
            Button { sheet = .newEvent(m) } label: { Label(L("menu.meeting"), systemImage: "calendar.badge.plus") }
        }
        Button { sheet = .forward(m) } label: { Label(L("menu.forwardChat"), systemImage: "arrowshape.turn.up.right") }
            .accessibilityIdentifier("menu.forwardChat")
        Menu {
            Button { sheet = .forward(m) } label: { Label(L("fwd.tiecoms"), systemImage: "bubble.left.and.bubble.right") }
            Divider()
            let author = Naming.author(d, m) ?? ""
            let link = conversationLink(conversationId, seq: m.seq)
            let plain = "\(author): \(m.body)\n\n— \(Naming.title(d, c)) · chaggu\n\(link)"
            Button(L("fwd.whatsapp")) {
                if let u = URL(string: "https://wa.me/?text=\(plain.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")") { openURL(u) }
            }
            Button(L("fwd.slack")) {
                UIPasteboard.general.string = ">\(m.body.replacingOccurrences(of: "\n", with: "\n>"))\n— *\(author)* · \(Naming.title(d, c)) · <\(link)|chaggu>"
                store.show(L("toast.slackCopied"))
            }
            Button(L("fwd.teams")) { UIPasteboard.general.string = plain; store.show(L("toast.teamsCopied")) }
            Button(L("fwd.email")) {
                let subject = "\(Naming.title(d, c)) · chaggu".addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
                if let u = URL(string: "mailto:?subject=\(subject)&body=\(plain.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")") { openURL(u) }
            }
        } label: { Label(L("menu.forward"), systemImage: "arrowshape.turn.up.right") }
        if !mine && !store.isOwnAlias(m) {
            Divider()
            Button { sheet = .report(m) } label: { Label(L("safety.reportMessage"), systemImage: "flag") }
                .accessibilityIdentifier("safety.reportMessage")
            // La cuenta de los alias es una sola: bloquearla escondería lo de todos (el servidor tampoco lo acepta).
            if !m.isAnonymous {
                Button(role: .destructive) { blockUserId = m.authorId } label: { Label(L("safety.block"), systemImage: "person.slash") }
                    .accessibilityIdentifier("safety.block")
            }
        }
        if mine {
            Divider()
            Button { editing = m; replyTo = nil; draftMentions = m.mentions; draftCursor = (m.visibleBody as NSString).length; draft = m.visibleBody; composerFocused = true } label: { Label(L("menu.edit"), systemImage: "pencil") }
            Button(role: .destructive) { confirmDelete = m } label: { Label(L("menu.delete"), systemImage: "trash") }
        }
    }

    @ViewBuilder private var typingLine: some View {
        let names = store.typingNames(conversationId)
        if !names.isEmpty {
            Text(names.count == 1 ? L("chat.typingOne", ["names": names[0]]) : L("chat.typingMany", ["names": names.joined(separator: ", ")]))
                .font(.caption).italic().foregroundStyle(Theme.textSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16).padding(.vertical, 4)
                .accessibilityIdentifier("chat.typing")
                .transition(.opacity)
        }
    }

    /// El compositor en su propia sección (CH035): es la única vista que lee `draft`, el cursor y los adjuntos en
    /// preparación, así que escribir ya no vuelve a evaluar la pantalla ni la lista de mensajes.
    private func composerSection(_ d: BootstrapDTO, _ c: ConversationDTO) -> some View {
        ChatSection {
            composer(d, c)
                .onChange(of: draft) { _, v in if v.isEmpty && gg.draftActive { gg.draftActive = false }; saveComposerDraft() }
                .onChange(of: staged) { _, _ in saveComposerDraft() }
                .onChange(of: stagedGifs) { _, _ in saveComposerDraft() }
                .onChange(of: pendingVoice?.durationMs) { _, _ in saveComposerDraft() }
        }
    }

    @ViewBuilder
    private func composer(_ d: BootstrapDTO, _ c: ConversationDTO) -> some View {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        VStack(spacing: 0) {
            if c.anonAllowed && editing == nil {
                Label(L("cm.anonPhone"), systemImage: "theatermasks")
                    .font(.caption).foregroundStyle(Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.top, 6)
                    .accessibilityIdentifier("composer.anonPhone")
            }
            if let pr = store.privateReplies[conversationId] {
                ContextBar(icon: "lock.bubble", title: L("preply.bar", ["name": pr.author ?? ""]),
                           detail: "«\(excerpt(pr.excerpt, 100))»", cancelLabel: L("preply.cancel")) { store.privateReplies[conversationId] = nil }
                    .accessibilityIdentifier("composer.privateReplyBar")
            }
            if let r = replyTo {
                ContextBar(icon: "arrowshape.turn.up.left", title: L("reply.to", ["name": Naming.author(d, r) ?? ""]),
                           detail: excerpt(MailText.quoteText(kind: r.kind, body: r.body), 100), cancelLabel: L("reply.cancel")) { replyTo = nil }
                    .accessibilityIdentifier("composer.replyBar")
            }
            if let ce = commentingEvent {
                ContextBar(icon: "calendar", title: L("cal.commentingOn"), detail: ce.title, cancelLabel: L("common.cancel")) { commentingEvent = nil }
                    .accessibilityIdentifier("composer.eventCommentBar")
            }
            if let ci = commentingIssue {
                ContextBar(icon: "text.bubble", title: L("task.commentingOn"), detail: ci.title, cancelLabel: L("common.cancel")) { commentingIssue = nil }
                    .accessibilityIdentifier("composer.taskCommentBar")
            }
            if let e = editing {
                ContextBar(icon: "pencil", title: L("menu.edit"), detail: excerpt(e.body, 100), cancelLabel: L("common.cancel")) {
                    editing = nil; draft = ""; draftMentions = []
                }
                .accessibilityIdentifier("composer.editBar")
            }
            if mentionQuery == nil, let q = refQuery {
                RefPicker(d: d, query: q.query) { target in pickRef(d, target, at: q.start) }
            }
            if let q = mentionQuery {
                MentionPicker(d: d, c: c, query: q.query, messages: store.conversations[conversationId]?.messages ?? [],
                              onPick: { name, userId in pickMention(name: name, userId: userId, at: q.start) },
                              onAdd: { _ in sheet = nil; addingToSide = true },
                              onAskSide: { p in
                                  sideForPerson = p.id
                                  askSide = store.conversations[conversationId]?.messages.last { !$0.isSystem && $0.deletedAt == nil && $0.kind == "text" }
                              })
            }
            if let voice = pendingVoice {
                LocalVoicePreview(data: voice.data, durationMs: voice.durationMs, waveform: voice.waveform, onDiscard: { pendingVoice = nil; saveComposerDraft() }, onSend: { showingVoiceAIConsent = true }).disabled(uploading)
            }
            if draft.utf16.count > LongMessageRules.maxUTF16 {
                HStack {
                    Text(L("long.toFileHint")).font(.caption)
                    Spacer()
                    Button(L("long.toFile")) { convertLongDraft() }.disabled(uploading || editing != nil || commenting || viewOnceNext)
                }.padding(.horizontal, 12)
            }
            ForEach(staged.filter { $0.sourceText != nil }) { file in
                HStack {
                    Text(file.name).font(.caption).lineLimit(1)
                    Spacer()
                    Button(L("long.backEdit")) {
                        guard draft.isEmpty, let original = file.sourceText else { store.show(L("long.keepDraft")); return }
                        staged.removeAll { $0.id == file.id }; draft = original; draftCursor = original.utf16.count
                    }
                }.padding(.horizontal, 12)
            }
            if gg.draftActive { GgDraftBar { gg.draftActive = false } }
            if gg.reply.open && editing == nil && !commenting {
                GgReplyPanel(state: gg.reply, now: ggReplyTarget(d), compact: composerFocused,
                             onPick: { putGgDraft($0.text); gg.reply.open = false },
                             onLoad: { loadGgReply(tone: $0) }, onConsent: allowGgReply,
                             onClose: { withAnimation(.easeOut(duration: 0.18)) { gg.reply.open = false } })
            } else if !embedded && !search.active && !gg.draftActive && editing == nil && !commenting && store.ggSide.available != false && !ggPillHidden
                        // En el propio chat con gg la píldora sobra: ya se le está hablando a gg.
                        && !(c.kind == .direct && c.memberIds.contains(GG.id)) {
                // 1.7.13: la entrada a gg de este chat (salió de la cabecera). Ocupa su propia fila del compositor:
                // empuja los mensajes hacia arriba en vez de taparlos, y el aviso de descanso va debajo, aparte.
                GgAskPill(source: ggSource, onOpen: { gg.open = true }, onHide: hideGgPill,
                          onReply: store.ggSide.available == true && ggReplyTarget(d) != nil ? openGgReply : nil)
            }
            if showQuickReplies(d, c) {
                SideQuickReplies(onSend: { store.send(conversationId, body: $0) }, onAskOther: { addingToSide = true })
            }
            if let issueId = c.sideIssueId { SideIssueStrip(sideId: c.id, issueId: issueId) }
            ScheduledStrip(conversationId: conversationId) { showScheduled = true }
            SleepNoticeBar(conversation: c, typing: !trimmed.isEmpty && editing == nil, onSchedule: scheduleDraft)
            StagedAttachments(staged: bind.staged, progress: uploadProgress)
            StagedGifs(items: bind.stagedGifs).disabled(uploading)
            if let v = failedVoice {
                // La nota no se subió: queda aquí para reintentar o descartar.
                HStack(spacing: 10) {
                    Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red)
                    Text(L("voice.unsent", ["d": L10n.duration(v.durationMs)])).font(.footnote).foregroundStyle(Theme.textPrimary).lineLimit(2)
                    Spacer(minLength: 4)
                    Button(L("voice.retry")) { failedVoice = nil; uploadVoice(v, aiConsent: v.aiConsent) }
                        .font(.footnote.weight(.semibold)).disabled(uploading)
                        .accessibilityIdentifier("voice.retryUpload")
                    Button(role: .destructive) { failedVoice = nil; store.show(L("voice.cancelled")) } label: { Image(systemName: "trash") }
                        .accessibilityLabel(L("voice.discard"))
                        .accessibilityIdentifier("voice.discardUnsent")
                }
                .padding(.horizontal, 14).padding(.vertical, 8)
                .accessibilityIdentifier("voice.unsentBar")
            }
            HStack(alignment: .bottom, spacing: 8) {
                if recorder.isActive {
                    VoiceRecordingBar(recorder: recorder, onSend: sendVoice, onDiscard: { store.show(L("voice.cancelled")) }, onError: { store.show($0) })
                } else {
                // «＋»: fotos, archivos y, aparte, evento o asunto del chat.
                if editing == nil && !commenting {
                    AttachButton(staged: bind.staged, otherStagedCount: stagedGifs.count, onEvent: embedded ? nil : { sheet = .newEvent(nil) },
                                 onIssue: embedded || !canOpenIssues ? nil : { sheet = .newIssue(nil) },
                                 onMeeting: embedded ? nil : { now in sheet = .meeting(now: now) },
                                 // Correo en el chat (docs/CORREO.md): ＋ › Correo con este chat como destino; WhatsApp va a su pantalla.
                                 onMail: embedded || !store.mailEnabled || Naming.isGuest(d, c) ? nil : { store.push(.mailBox(conversationId: conversationId)) },
                                 onWhatsApp: embedded || !store.mailEnabled || Naming.isGuest(d, c) ? nil : { store.push(.whatsapp) },
                                 onWhatsAppShare: trimmed.isEmpty || viewOnceNext || !staged.isEmpty || !stagedGifs.isEmpty || pendingVoice != nil ? nil : {
                                     if let url = URL(string: "https://wa.me/?text=\(draft.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")") { openURL(url) }
                                 },
                                 onGifs: { pickingGifs = true },
                                 // ✨ 3 respuestas de gg sobre la caja si el último mensaje es de la otra persona (solo al pedirlas).
                                 onReplyIdeas: !gg.reply.open && editing == nil && !commenting && store.ggSide.available == true && ggReplyTarget(d) != nil ? openGgReply : nil,
                                 formatting: composerFormatting) { store.show($0) }
                        .disabled(uploading)
                }
                if editing == nil && !commenting && !embedded { ViewOnceToggle(on: bind.viewOnceNext) }
                // 1.7.13: la ✨ de «Ideas de respuesta» ya no sale sola en la barra (era redundante con la píldora gg);
                // vive en el menú del «＋».
                // UITextView: tokens resaltados, cursor real y retroceso que borra el token entero.
                ComposerTextView(text: bind.draft, mentions: bind.draftMentions, cursor: bind.draftCursor, focused: bind.composerFocused,
                                 placeholder: composerPlaceholder(d, c), accessibilityLabel: L("chat.composerLabel"),
                                 onChange: { new in if !new.isEmpty && editing == nil { store.userIsTyping(conversationId) } },
                                 onPasteAttachments: editing == nil && !commenting && !recorder.isActive && !uploading ? { stagePasted($0) } : nil,
                                 formatting: composerFormatting)
                    .overlay(alignment: .topLeading) {
                        if draft.isEmpty {
                            Text(composerPlaceholder(d, c)).font(.body).foregroundStyle(Theme.textSecondary.opacity(0.8))
                                .lineLimit(1).padding(.horizontal, 14).padding(.vertical, 10).allowsHitTesting(false).accessibilityHidden(true)
                        }
                    }
                    .background(RoundedRectangle(cornerRadius: 20).fill(Theme.background))
                    .overlay(RoundedRectangle(cornerRadius: 20).stroke(Theme.textSecondary.opacity(0.25)).allowsHitTesting(false))
                }
                // Compositor vacío: micrófono (mantener pulsado para grabar). Con texto o adjuntos: enviar.
                if editing == nil && !commenting && trimmed.isEmpty && staged.isEmpty && stagedGifs.isEmpty && !uploading && pendingVoice == nil && failedVoice == nil && recorder.state != .locked {
                    VoiceRecordButton(recorder: recorder, onSend: sendVoice)
                } else if !recorder.isActive {
                // Con texto (sin adjuntos): 🕒 para programar el envío.
                if canSchedule(trimmed) {
                    ScheduleButton(onPick: scheduleDraft, onCustom: { pickingSchedule = true })
                }
                Button(action: submit) {
                    Image(systemName: editing != nil ? "checkmark" : "arrow.up")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 40, height: 40)
                        .background(Circle().fill(trimmed.isEmpty && staged.isEmpty && stagedGifs.isEmpty ? Theme.textSecondary.opacity(0.35) : Theme.bubbleMine))
                }
                .disabled((trimmed.isEmpty && staged.isEmpty && stagedGifs.isEmpty) || uploading)
                .accessibilityLabel(editing != nil ? L("edit.save") : L("chat.send"))
                .accessibilityIdentifier("composer.send")
                // Mantener presionado ➤: el mismo menú de programar.
                .contextMenu {
                    if canSchedule(trimmed) { ScheduleMenuItems(onPick: scheduleDraft, onCustom: { pickingSchedule = true }) }
                }
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
        }
        .background(Theme.surface.ignoresSafeArea(edges: .bottom))
        .sheet(isPresented: bind.pickingSchedule) { PickWhenSheet(onPick: scheduleDraft) }
        .sheet(isPresented: bind.showScheduled) { ScheduledSheet(conversationId: conversationId) }
        .sheet(isPresented: bind.pickingGifs) {
            GifMemePicker(onGif: { item in
                guard staged.count + stagedGifs.count < AttachmentRules.maxPerMessage else { store.show(L("att.max", ["n": AttachmentRules.maxPerMessage])); return }
                if !stagedGifs.contains(where: { $0.id == item.id }) { stagedGifs.append(item) }
            }, onMeme: { stagePasted([$0]) })
        }
    }

    /// Imágenes pegadas: a la misma bandeja de adjuntos que Fotos (con sus límites de cantidad y tamaño).
    private func stagePasted(_ list: [LocalAttachment]) {
        for a in list {
            guard staged.count + stagedGifs.count < AttachmentRules.maxPerMessage else { store.show(L("att.max", ["n": AttachmentRules.maxPerMessage])); return }
            if a.tooBig { store.show(L("att.tooBigLarge", ["name": a.name])); continue }
            staged.append(a)
        }
        Haptics.tap()
    }

    /// Solo se programa texto (con menciones y respuesta); adjuntos, notas de voz y respuestas privadas salen al momento.
    private func canSchedule(_ trimmed: String) -> Bool {
        editing == nil && !commenting && !viewOnceNext && !trimmed.isEmpty && staged.isEmpty && stagedGifs.isEmpty && !uploading && store.privateReplies[conversationId] == nil
    }

    /// Programa el borrador: el compositor se vacía y el aviso trae «Deshacer» (devuelve el texto).
    private func scheduleDraft(_ at: Date) {
        // El texto tal cual (como al enviar): los offsets de las menciones se cuentan sobre él.
        let body = draft
        guard !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if store.needsNameConsent(conversationId) { return store.withName(conversationId) { scheduleDraft(at) } }
        let ms = draftMentions, reply = replyTo?.id
        draft = ""; draftMentions = []; replyTo = nil
        Task {
            let ok = await store.scheduleFromComposer(conversationId, body: body, at: at, mentions: ms, replyTo: reply) { text, mentions in
                if draft.isEmpty { draft = text; draftMentions = mentions }
            }
            if !ok && draft.isEmpty { draft = body; draftMentions = ms }
        }
    }

    /// Keep the recording on-device until the person chooses whether to use third-party AI.
    private func sendVoice(_ data: Data, _ durationMs: Int, _ waveform: [Double]) {
        guard !uploading, pendingVoice == nil else { return }
        pendingVoice = PendingVoiceSend(data: data, durationMs: durationMs, waveform: waveform, replyTo: replyTo?.id, topicId: activeTopic?.id, viewOnce: viewOnceNext)
        viewOnceNext = false
        saveComposerDraft()
    }

    private func uploadVoice(_ voice: PendingVoiceSend, aiConsent: Bool) {
        guard !uploading else { return }
        uploading = true
        var voice = voice
        voice.aiConsent = aiConsent
        let session = store.sessionStamp
        Task {
            defer { uploading = false }
            do {
                let a = try await store.api.uploadVoiceNote(conversationId, data: voice.data, durationMs: voice.durationMs, waveform: voice.waveform, aiConsent: aiConsent)
                guard session == store.sessionStamp, !Task.isCancelled else { return }
                // Con «no», la nota queda guardada para enviarla o descartarla.
                pendingVoice = nil; failedVoice = voice
                store.withName(conversationId, {
                    store.send(conversationId, body: "", replyTo: voice.replyTo, attachments: [a], topicId: voice.topicId, viewOnce: voice.viewOnce)
                    failedVoice = nil; saveComposerDraft()
                    replyTo = nil
                }, no: { saveComposerDraft() })
            } catch {
                guard session == store.sessionStamp else { return }
                pendingVoice = nil; failedVoice = voice; saveComposerDraft()
                store.show(VoiceRules.uploadErrorText(error))
            }
        }
    }

    // MARK: gg

    private var ggSource: String { GgSource.conversation(conversationId) }

    private func ggQuote(_ d: BootstrapDTO, _ m: MessageDTO) -> GgQuote {
        GgQuote(id: m.id, author: Naming.author(d, m) ?? "", text: excerpt(m.body, 200))
    }

    private func toggleSelected(_ id: String) {
        if gg.selected.contains(id) { gg.selected.remove(id) } else { gg.selected.insert(id) }
        Haptics.tap()
    }

    private func lastIsFromOther(_ d: BootstrapDTO) -> Bool {
        guard let last = store.conversations[conversationId]?.messages.last(where: { !$0.isSystem && $0.deletedAt == nil }) else { return false }
        return last.authorId != d.me.id
    }

    /// Elegir no es enviar: el texto cae en el compositor como «Borrador de gg». Si había algo escrito, se puede recuperar.
    private func putGgDraft(_ text: String) {
        let before = (text: draft, mentions: draftMentions, fromGg: gg.draftActive), wasEditing = editing != nil
        editing = nil
        draft = text
        draftMentions = []
        draftCursor = (text as NSString).length
        gg.draftActive = true
        composerFocused = true
        guard !wasEditing, before.text != text, !before.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        store.show(L("ggs.replaced"), undo: {
            draft = before.text; draftMentions = before.mentions; draftCursor = (before.text as NSString).length
            gg.draftActive = before.fromGg
        })
    }

    /// A quién se le respondería: el mensaje al que ya estoy respondiendo o el último, si es de otra persona.
    private func ggReplyTarget(_ d: BootstrapDTO) -> GgReplyState.Target? {
        let chosen = replyTo.flatMap { $0.authorId != d.me.id && !$0.isSystem ? $0 : nil }
        guard let m = chosen ?? store.conversations[conversationId]?.messages.last(where: { !$0.isSystem && $0.deletedAt == nil }), m.authorId != d.me.id else { return nil }
        return GgReplyState.Target(id: m.id, author: Naming.author(d, m) ?? "", text: L10n.messagePreview(m), chosen: chosen != nil)
    }

    private func openGgReply() {
        guard let d = store.data else { return }
        withAnimation(.easeOut(duration: 0.18)) { gg.reply.open = true }
        if gg.reply.stale(for: ggReplyTarget(d)) { loadGgReply() }
    }

    private func loadGgReply(tone: String? = nil) {
        guard let d = store.data else { return }
        let to = ggReplyTarget(d) ?? gg.reply.to, session = store.sessionStamp
        gg.reply.turn += 1
        let turn = gg.reply.turn
        gg.reply.to = to; gg.reply.tone = tone; gg.reply.busy = true; gg.reply.error = nil; gg.reply.needConsent = false
        Task {
            var drafts: [GgDraft]?, failure: Error?
            do {
                let quotes = to.map { $0.chosen ? [GgQuote(id: $0.id, author: $0.author, text: $0.text)] : [] } ?? []
                drafts = try await store.ggSideReplyForMe(ggSource, tone: tone, quotes: quotes, record: false)
            } catch { failure = error }
            // Una respuesta vieja (otro mensaje, otro tono, otra cuenta) no pisa lo que se ve.
            guard turn == gg.reply.turn, session == store.sessionStamp else { return }
            gg.reply.busy = false
            if let drafts { gg.reply.drafts = drafts; Haptics.tap() } else if let e = failure as? ApiRequestError, e.needsAIConsent { gg.reply.needConsent = true; composerFocused = false }
            else if let failure { gg.reply.error = L10n.errorText(failure) }
        }
    }

    /// «Permitir» en el mismo panel: guarda el permiso y sigue con lo que se había pedido.
    private func allowGgReply() {
        gg.reply.needConsent = false; gg.reply.busy = true
        Task {
            do { try await store.ggSideGrantConsent(); loadGgReply(tone: gg.reply.tone) }
            catch { gg.reply.busy = false; gg.reply.error = L10n.errorText(error) }
        }
    }

    private func restoreComposerDraft() async {
        let stamp = store.sessionStamp
        let desired = (store.me?.id).flatMap { DraftStorage.url(server: store.api.baseURL.absoluteString, account: $0, conversation: conversationId) }
        if let current = draftFileURL, current != desired {
            saveComposerDraft(immediate: true)
            draft = ""; draftMentions = []; staged = []; stagedGifs = []; pendingVoice = nil; failedVoice = nil
            uploadedFiles = [:]; uploadedGifs = [:]; recorder.cancel(); composerFocused = false
            draftFileURL = nil
        }
        guard let desired, draftFileURL == nil else { return }
        draftFileURL = desired
        recorder.canUseAudio = { !store.callCenter.inCall }
        let saved = await Task.detached { DraftStorage.load(desired) }.value
        guard stamp == store.sessionStamp, !Task.isCancelled, let saved else { return }
        if draft.isEmpty && staged.isEmpty && stagedGifs.isEmpty {
            draft = saved.text; draftMentions = saved.mentions; staged = saved.files; stagedGifs = saved.gifs
            if let v = saved.voice { pendingVoice = PendingVoiceSend(data: v.data, durationMs: v.durationMs, waveform: v.waveform, replyTo: v.replyTo, topicId: v.topicId, viewOnce: v.viewOnce, aiConsent: v.aiConsent) }
        }
    }
    /// «Me interesa» en lo que ofrece una empresa: el chat se abre con el texto escrito y sin enviarlo. Espera al borrador
    /// guardado para no reemplazarlo: va después de lo que ya hubiera.
    private func putPrefill() {
        guard !embedded, draftFileURL != nil, editing == nil, let text = store.takePrefill(conversationId, after: draft) else { return }
        draft = text
        draftCursor = (text as NSString).length
        composerFocused = true
    }
    private func saveComposerDraft(immediate: Bool = false) {
        guard !embedded, editing == nil, !commenting, let url = draftFileURL else { return }
        let voice = pendingVoice ?? failedVoice
        let saved = ComposerDraft(text: draft, mentions: draftMentions, files: staged, gifs: stagedGifs, voice: voice.map { VoiceDraft(data: $0.data, durationMs: $0.durationMs, waveform: $0.waveform, replyTo: $0.replyTo, topicId: $0.topicId, viewOnce: $0.viewOnce, aiConsent: $0.aiConsent) })
        draftSave?.cancel()
        let generation = DraftStorage.reserve(url)
        draftSave = Task {
            if !immediate { try? await Task.sleep(nanoseconds: 350_000_000) }
            guard !Task.isCancelled else { return }
            do { try await Task.detached { try DraftStorage.save(saved, to: url, generation: generation) }.value } catch { store.show(L("draft.saveFailed")) }
        }
    }
    private func convertLongDraft() {
        guard !viewOnceNext, staged.count + stagedGifs.count < AttachmentRules.maxPerMessage else { store.show(L("vo.onlyMedia")); return }
        guard let file = LongMessageRules.attachment(draft) else { store.show(L("long.tooLarge")); return }
        staged.append(file); draft = ""; draftMentions = []; draftCursor = 0
        saveComposerDraft()
    }

    private func submit() {
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard draft.utf16.count <= LongMessageRules.maxUTF16 else { store.show(L("long.toFileHint")); return }
        guard !body.isEmpty || !staged.isEmpty || !stagedGifs.isEmpty, !uploading else { return }
        gg.reply.open = false
        guard staged.count + stagedGifs.count <= AttachmentRules.maxPerMessage else { store.show(L("att.max", ["n": AttachmentRules.maxPerMessage])); return }
        // Antes de vaciar la caja o subir nada: donde se puede escribir en anónimo, primero digo que va con mi nombre.
        if editing == nil, store.needsNameConsent(conversationId) { return store.withName(conversationId) { submit() } }
        if let ce = commentingEvent {
            guard !body.isEmpty else { return }
            commentingEvent = nil
            draft = ""; draftMentions = []
            act { try await store.commentEvent(ce.id, body: body) }
            return
        }
        if viewOnceNext && !ViewOnceRules.allowed(staged) {
            store.show(L("vo.onlyMedia"))
            return
        }
        if let ci = commentingIssue {
            // Comentario de la tarea (POST /issues/:id/comments); la tarjeta muestra los últimos al recargar.
            guard !body.isEmpty else { return }
            commentingIssue = nil
            draft = ""; draftMentions = []
            act { try await store.commentIssue(ci.id, body: body) }
            return
        }
        if let e = editing {
            let originalDraft = draft, ms = draftMentions, session = store.sessionStamp
            uploading = true
            Task {
                defer { uploading = false }
                do {
                    if body != e.visibleBody || ms != e.mentions { try await store.editMessage(e.id, body: body, mentions: ms) }
                    guard session == store.sessionStamp else { return }
                    editing = nil
                    if draft == originalDraft { draft = ""; draftMentions = [] }
                } catch { if session == store.sessionStamp { store.show(L10n.errorText(error)) } }
            }
            return
        }
        if !staged.isEmpty || !stagedGifs.isEmpty {
            // Adjuntos: se suben (con progreso) y luego se envía el mensaje con sus ids.
            let files = staged, gifs = stagedGifs, text = draft, reply = replyTo?.id, ms = draftMentions, topic = activeTopic?.id, vo = viewOnceNext
            viewOnceNext = false
            uploading = true
            let session = store.sessionStamp
            Task {
                defer { uploading = false; uploadProgress = [:] }
                var done: [AttachmentDTO] = []
                var attributions = files.compactMap(\.attribution)
                for f in files {
                    guard store.sessionStamp == session else { return }
                    uploadProgress[f.id] = 0
                    do {
                        let a: AttachmentDTO
                        if let saved = uploadedFiles[f.id] { a = saved }
                        else { a = try await store.api.uploadAttachment(conversationId, f) { p in Task { @MainActor in uploadProgress[f.id] = p } }; uploadedFiles[f.id] = a }
                        guard store.sessionStamp == session else { return }
                        done.append(a)
                    } catch {
                        // Los adjuntos siguen en el compositor para reintentar; el aviso dice por qué.
                        viewOnceNext = vo
                        store.show(AttachmentRules.uploadErrorText(error, name: f.name))
                        return
                    }
                }
                for gif in gifs {
                    guard store.sessionStamp == session else { return }
                    do {
                        let imported: GifImport
                        if let saved = uploadedGifs[gif.id] { imported = saved }
                        else { imported = try await store.api.importGif(conversationId, item: gif); uploadedGifs[gif.id] = imported }
                        guard store.sessionStamp == session else { return }
                        done.append(imported.attachment)
                        if imported.attachment.provenance == nil, let attribution = imported.attribution { attributions.append(attribution) }
                    } catch {
                        viewOnceNext = vo
                        store.show(L10n.errorText(error)); return
                    }
                }
                guard store.sessionStamp == session else { return }
                // Si mientras subían se volvió a necesitar el sí (se salió de la app), se pregunta; con «no», todo sigue en la caja.
                store.withName(conversationId, {
                    guard store.send(conversationId, body: GifMediaRules.body(text, attributions: attributions), replyTo: reply, attachments: done, mentions: ms, topicId: topic, viewOnce: vo) != nil else { viewOnceNext = vo; return }
                    staged = []; stagedGifs = []; uploadedFiles = [:]; uploadedGifs = [:]
                    draftMentions = []
                    draft = ""
                    replyTo = nil
                }, no: { viewOnceNext = vo })
            }
            return
        }
        if let pr = store.privateReplies[conversationId] {
            store.sendPrivateReply(pr, body: draft)
        } else {
            // Con una banderita elegida, lo que escribo sale con ese tema.
            store.send(conversationId, body: draft, replyTo: replyTo?.id, mentions: draftMentions, topicId: activeTopic?.id, viewOnce: viewOnceNext)
            viewOnceNext = false
        }
        replyTo = nil
        draftMentions = []
        draft = ""
    }

}

/// Barra sobre el compositor (respondiendo a / editando).
struct ContextBar: View {
    var icon: String
    var title: String
    var detail: String
    var cancelLabel: String
    var onCancel: () -> Void
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: icon).foregroundStyle(Theme.accentText)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                Text(detail).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1)
            }
            Spacer()
            Button(action: onCancel) { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textSecondary) }
                .accessibilityLabel(cancelLabel)
                .frame(minWidth: 44, minHeight: 44)
        }
        .padding(.horizontal, 14)
        .background(Theme.orange.opacity(0.08))
    }
}

/// Mensaje de sistema: algunos enlazan a un asunto, una reunión o la conversación derivada.
struct SystemRow: View {
    @Environment(AppStore.self) private var store
    let message: MessageDTO
    var body: some View {
        let p = message.systemPayload
        let child = (p?["k"] as? String) == "derived.from" ? (p?["childId"] as? String).flatMap { store.meta($0) } : nil
        let issueId = p?["issueId"] as? String
        let eventId = p?["eventId"] as? String
        VStack(spacing: 6) {
            Text(L10n.systemText(message.body))
                .font(.footnote).foregroundStyle(Theme.textSecondary)
                .multilineTextAlignment(.center)
            if let child, let d = store.data {
                NavigationLink(value: Route.conversation(child.id)) { Text("💬 \(ChatThreads.title(d, child))").font(.footnote.weight(.semibold)) }
            }
            if let issueId {
                NavigationLink(value: Route.issue(issueId)) { Text(L("lin.open")).font(.footnote.weight(.semibold)) }
            }
            if let eventId { EventCard(eventId: eventId) }
            if (p?["k"] as? String) == "call.transcript", let callId = p?["callId"] as? String {
                NavigationLink(value: Route.callDetail(callId)) { Text(L("call.transcriptOpen")).font(.footnote.weight(.semibold)) }
                    .accessibilityIdentifier("call.transcriptOpen")
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("msg.system")
    }
}

/// Tarjeta de reunión dentro del chat.
struct EventCard: View {
    @Environment(AppStore.self) private var store
    let eventId: String
    var body: some View {
        NavigationLink(value: Route.event(eventId)) {
            if let ev = store.events[eventId] {
                let mine = ev.invitees.first { $0.userId == store.me?.id }
                HStack(spacing: 10) {
                    Image(systemName: "calendar").font(.title3).foregroundStyle(Theme.accentText)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(ev.title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).strikethrough(ev.isCancelled)
                        Text(ev.isCancelled ? L("cal.cancelled") : L10n.eventWhen(ev)).font(.caption).foregroundStyle(Theme.textSecondary)
                        if let mine, !ev.isCancelled { Text(L("cal.rsvp.\(mine.rsvp.rawValue)")).font(.caption2.weight(.semibold)).foregroundStyle(Theme.accentText) }
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.textSecondary)
                }
                .padding(12)
                .frame(maxWidth: 320)
                .background(RoundedRectangle(cornerRadius: 14).fill(Theme.surface))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.orange.opacity(0.35)))
            } else {
                Text(L("lin.open")).font(.footnote.weight(.semibold))
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("eventCard.\(eventId)")
    }
}

extension VerticalAlignment {
    /// Donde empieza la burbuja, debajo del nombre: ahí se alinea la foto de quien escribe.
    private enum BubbleTop: AlignmentID { static func defaultValue(in d: ViewDimensions) -> CGFloat { d[.top] } }
    static let bubbleTop = VerticalAlignment(BubbleTop.self)
}

struct MessageBubble: View {
    /// Emojis solos (1 a 3): 40 pt que escalan con Dynamic Type y con el tamaño del texto de la app.
    @ScaledMetric(relativeTo: .body) private var jumboSize: CGFloat = 40
    enum Status { case sending, failed }
    /// Columna del avatar a la izquierda de las burbujas ajenas (grupos, chats grupales, laterales).
    enum Leading { case none, spacer, person(name: String, photo: String?, id: String, agent: Bool), alias(AnonAliasDTO) }
    var text: String
    var leading: Leading = .none
    var authorColor: Color? = nil
    var time: String
    var mine: Bool
    var author: (name: String, org: String?)?
    /// Lo que hace en el grupo (`MemberTags.shown`): va junto al nombre, después de su institución.
    var role: String? = nil
    /// Id del autor: tocar su nombre o su foto abre su ficha («Enviar mensaje»), como tocar una mención.
    var authorId: String? = nil
    /// Su empresa: tocar su nombre abre el perfil de ella.
    var companyId: String? = nil
    var status: Status?
    var italic: Bool
    var quote: (author: String, text: String)? = nil
    /// Tocar la cita lleva al mensaje citado (CH035). nil = sin gesto.
    var onQuote: (() -> Void)? = nil
    var forwardedLabel: String? = nil
    var merged: String? = nil
    var pinned = false
    /// Enlaces del texto tocables (solo mensajes de texto no eliminados).
    var linkify = false
    var linkPreview: LinkPreviewDTO? = nil
    var attachments: [AttachmentDTO] = []
    var messageId: String? = nil
    var conversationId: String? = nil
    var mentions: [Mention] = []
    /// Búsqueda en el chat: lo que coincide va resaltado.
    var highlight: String? = nil
    var mentionsMe = false
    /// Ancla del sidechat abierto: halo y posición exacta de la burbuja para el conector.
    var sideAnchor = false
    /// Tema del mensaje (etiqueta junto a la hora) y «tema puesto por X» si no fue el autor.
    var topic: TopicDTO? = nil
    var topicBy: String? = nil
    /// Enlaces y menciones: la referencia estable del chat (CH035), no `openURL` del entorno (ver `ChatLinkOpener`).
    @Environment(\.chatOpenURL) private var chatOpenURL
    private func openURL(_ url: URL) { if let chatOpenURL { chatOpenURL.open(url) } else { UIApplication.shared.open(url) } }
    /// Mensaje muy largo (1.7.1): plegado a `LongText.collapsedLines` con «Ver más».
    @State private var expanded = false
    @State private var reading = false
    @Environment(\.chatLazyStack) private var inLazyStack
    @Environment(\.chatRowCap) private var rowCap

    var body: some View {
        let _ = PerfCounters.bump("chat.bubble.body")
        HStack(alignment: .bubbleTop, spacing: 8) {
            if mine { Spacer(minLength: 48) }
            switch leading {
            case .none: EmptyView()
            case .spacer: Color.clear.frame(width: 28, height: 1)
            case .person(let name, let photo, let id, let agent):
                Avatar(name: name, org: nil, isAgent: agent, size: 28, photo: photo, fill: PersonColor.fill(id))
                    .alignmentGuide(.bubbleTop) { $0[.top] + (author != nil ? 3 : 0) }
                    .contentShape(Rectangle())
                    .onTapGesture { openPerson(id) }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityLabel(name)
                    .accessibilityIdentifier("msg.authorPhoto.\(id)")
            // Un alias no es una persona: su cara no abre ficha, directo ni llamada.
            case .alias(let alias):
                AliasFace(alias: alias, size: 28).alignmentGuide(.bubbleTop) { $0[.top] + (author != nil ? 3 : 0) }
            }
            VStack(alignment: mine ? .trailing : .leading, spacing: 3) {
                if let author {
                    AuthorHeader(name: author.name, org: author.org, role: role, color: authorColor ?? Theme.textPrimary, authorId: authorId, companyId: companyId) {
                        if let companyId, let u = URL(string: "chaggu-company://\(companyId)") { openURL(u) } else if let authorId { openPerson(authorId) }
                    }
                    .padding(.horizontal, 4)
                    .contentShape(Rectangle())
                    .onTapGesture { if let authorId { openPerson(authorId) } }
                }
                VStack(alignment: .leading, spacing: 6) {
                    if let forwardedLabel {
                        Label(forwardedLabel, systemImage: "arrowshape.turn.up.right")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(mine ? Color.white.opacity(0.9) : Theme.textSecondary)
                    }
                    if let quote {
                        VStack(alignment: .leading, spacing: 1) {
                            if !quote.author.isEmpty { Text(quote.author).font(.caption.weight(.semibold)) }
                            Text(quote.text).font(.caption).lineLimit(2)
                        }
                        .foregroundStyle(mine ? Color.white.opacity(0.92) : Theme.textSecondary)
                        .padding(.leading, 8)
                        .overlay(alignment: .leading) { Rectangle().fill(mine ? Color.white.opacity(0.7) : Theme.orange).frame(width: 3) }
                        .contentShape(Rectangle())
                        .gesture(TapGesture().onEnded { onQuote?() }, including: onQuote != nil ? .all : .subviews)
                        .accessibilityIdentifier("msg.quote.\(messageId ?? "")")
                        .accessibilityAddTraits(onQuote != nil ? .isButton : [])
                    }
                    if let merged {
                        Label(merged, systemImage: "arrow.uturn.backward").font(.caption.weight(.semibold))
                            .foregroundStyle(mine ? Color.white : Theme.accentText)
                    }
                    if !attachments.isEmpty { AttachmentsBlock(attachments: attachments, mine: mine, messageId: messageId, conversationId: conversationId) }
                    if !text.isEmpty || attachments.isEmpty {
                    Group {
                        if collapsed {
                            Text(String(text.prefix(1800))).font(.body)
                        } else if !CodeMessages.blocks(text).isEmpty {
                            CodeMessageBody(text: text, mentions: mentions, mine: mine, linkify: linkify, highlight: highlight) { id in
                                if let u = URL(string: "chaggu-mention://\(id)") { openURL(u) }
                            }
                        } else
                        if !mentions.isEmpty || highlight != nil || !GGMention.typedRanges(in: text).isEmpty || (!italic && MessageFormat.hasFormat(text)) {
                            // Cada mención con el color de SU persona (y tocable); los enlaces http con el color de enlace.
                            RichMessageText(text: text, mentions: mentions, mine: mine, linkify: linkify, highlight: highlight,
                                            maxLines: collapsed ? collapsedLines : 0) { id in
                                if let u = URL(string: "chaggu-mention://\(id)") { openURL(u) }
                            }
                        } else if linkify { Text(Linkify.cachedAttributed(MessageFormat.bullets(text))) } else { Text(MessageFormat.bullets(text)) }
                    }
                    .lineLimit(collapsed ? collapsedLines : nil)
                    // Solo emojis (1 a 3): grandes, como en la web (isJumbo).
                    .font(jumbo ? .system(size: jumboSize) : .body)
                    .italic(italic)
                    .foregroundStyle(mine ? Color.white : Theme.textPrimary)
                    .tint(mine ? Color.white : Theme.accentText)
                    .textSelection(.enabled)
                    // Con fotos la burbuja se ciñe a ellas; el texto conserva su margen.
                    .padding(.horizontal, attachments.isEmpty ? 0 : 9).padding(.bottom, attachments.isEmpty ? 0 : 4)
                    if long {
                        Button { reading = true } label: {
                            Text(L("chat.readMore")).font(.subheadline.weight(.semibold))
                                .foregroundStyle(mine ? Color.white : Theme.accentText)
                                .padding(.vertical, 2).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("msg.readMore.\(messageId ?? "")")
                        .sheet(isPresented: $reading) { LongTextSheet(text: text, author: author?.name) }
                        .onChange(of: reading) { _, open in if open { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) } }
                    }
                    }
                    if let linkPreview { LinkPreviewCard(preview: linkPreview, mine: mine) }
                }
                .padding(.horizontal, attachments.isEmpty ? 13 : 4).padding(.vertical, attachments.isEmpty ? 8 : 4)
                .background(
                    RoundedRectangle(cornerRadius: 18)
                        .fill(mine ? Theme.bubbleMine : (mentionsMe ? Theme.orange.opacity(0.16) : Theme.bubbleOther))
                        .opacity(status == .sending ? 0.7 : 1)
                )
                // Me mencionaron: fondo naranja suave y barra lateral de acento.
                .overlay(alignment: .leading) {
                    if mentionsMe && !mine {
                        UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18).fill(Theme.orange).frame(width: 4)
                            .accessibilityHidden(true)
                    }
                }
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(Color.red, lineWidth: status == .failed ? 1.5 : 0))
                .background {
                    if sideAnchor {
                        RoundedRectangle(cornerRadius: 22).fill(authorColor?.opacity(0.14) ?? Theme.orange.opacity(0.14))
                            .shadow(color: (authorColor ?? Theme.orange).opacity(0.5), radius: 10)
                            .padding(-5)
                    }
                }
                .anchorPreference(key: SideAnchorKey.self, value: .bounds) { sideAnchor ? ["anchor": $0] : [:] }
                .alignmentGuide(.bubbleTop) { $0[.top] }
                HStack(spacing: 4) {
                    if pinned { Image(systemName: "pin.fill").foregroundStyle(Theme.accentText) }
                    switch status {
                    case .sending: Image(systemName: "clock"); Text(L("chat.sending"))
                    case .failed: Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.red); Text(L("chat.notSentTap")).foregroundStyle(.red)
                    case nil: Text(time)
                    }
                    if let topic { TopicTag(topic: topic, by: topicBy) }
                }
                .font(.caption2)
                .foregroundStyle(Theme.textSecondary)
                .padding(.horizontal, 4)
            }
            if !mine { Spacer(minLength: 48) }
        }
        // Con adjuntos (fotos, archivos, voz) sus controles siguen accesibles.
        .accessibilityElement(children: attachments.isEmpty ? .ignore : .contain)
        .accessibilityLabel(a11yLabel)
        .accessibilityHint(status == .failed ? L("chat.retry") : "")
        .accessibilityActions {
            // Con VoiceOver la burbuja es un solo elemento: los enlaces se abren como acciones.
            if linkify {
                ForEach(Array(Linkify.messageLinks(in: text, mentions: mentions).enumerated()), id: \.offset) { _, l in
                    if let contact = MessageContact.from(l.url) {
                        Button(L("contact.actions", ["value": contact.value])) { openURL(l.url) }
                    } else {
                        Button(L("link.open", ["host": l.url.host ?? l.url.absoluteString])) { openURL(l.url) }
                    }
                }
            }
        }
    }

    /// La ficha de la persona (la abre el chat que maneja `chaggu-mention://`, igual que al tocar una mención).
    private func openPerson(_ id: String) {
        // Detrás de un alias no hay ficha que abrir. Un mensaje guardado por una versión anterior llega sin `anon`.
        guard id != AnonAliasDTO.userId else { return }
        if let u = URL(string: "chaggu-mention://\(id)") { openURL(u) }
    }

    /// Muy largo y sin búsqueda activa (con búsqueda se ve entero para que se vea lo resaltado).
    private var long: Bool { !italic && LongText.isLong(text) }
    private var collapsed: Bool { long }
    /// En la pila perezosa, plegado por alto: las líneas que caben en el tope de la fila (≈ 60 % de lo visible) con la
    /// letra actual; una fila más alta que la pantalla dejaba la LazyVStack re-estimando sin fin.
    private var collapsedLines: Int { inLazyStack ? ChatRowCapRule.lines(cap: rowCap > 0 ? rowCap : ChatRowCapRule.cap(viewport: 0)) : LongText.collapsedLines }

    private var jumbo: Bool { !italic && attachments.isEmpty && mentions.isEmpty && Reactions.isJumbo(text) }

    private var a11yLabel: String {
        var parts: [String] = []
        if mine { parts.append(L("a11y.you")) } else if let author { parts.append([author.name, author.org, role].compactMap { $0 }.joined(separator: ", ")) }
        if let forwardedLabel { parts.append(forwardedLabel) }
        if let quote { parts.append(L("reply.to", ["name": quote.author]) + ": " + quote.text) }
        if let merged { parts.append(merged) }
        if mentionsMe { parts.append(L("mention.youMentioned")) }
        parts.append(text)
        if let p = linkPreview { parts.append([p.host, p.title].compactMap { $0 }.joined(separator: ": ")) }
        if pinned { parts.append(L("toast.pinned")) }
        if let topic { parts.append([L("topic.set") + ": " + topic.name, topic.isArchived ? L("topic.archivedTag") : nil, topicBy].compactMap { $0 }.joined(separator: ", ")) }
        switch status {
        case .sending: parts.append(L("chat.sending"))
        case .failed: parts.append(L("chat.notSent"))
        case nil: if !time.isEmpty { parts.append(time) }
        }
        return parts.joined(separator: ". ")
    }
}

/// Barra de linaje: de dónde viene, en qué derivó y devolver el resultado.
struct LineageBar: View {
    @Environment(AppStore.self) private var store
    let conv: ConversationDTO
    var onReturn: () -> Void
    var body: some View {
        if let d = store.data {
            let parent = conv.parentId.flatMap { store.meta($0) }
            // Los hilos que salen de aquí se ven en la barra del chat y como chip bajo su mensaje; aquí, solo de dónde viene.
            if conv.parentId != nil && !Naming.isSide(conv) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        Text(L("lin.label")).font(.caption2.weight(.bold)).textCase(.uppercase).foregroundStyle(Theme.textSecondary)
                        if conv.parentId != nil {
                            if let parent {
                                NavigationLink(value: Route.conversation(parent.id)) { chip("↖ \(L("lin.from")) «\(Naming.title(d, parent))»") }
                            } else { chip("↖ \(L("lin.fromHidden"))").opacity(0.7) }
                        }
                        if let k = conv.deriveKind { chip(L("lin.kind.\(k)"), tint: true) }
                        if conv.returnedAt != nil { Text("✓ \(L("lin.returned"))").font(.caption.weight(.semibold)).foregroundStyle(.green) }
                        if parent != nil, conv.returnedAt == nil, conv.canPost {
                            Button(L("lin.return"), action: onReturn)
                                .font(.caption.weight(.semibold))
                                .primaryProminent()
                                .accessibilityIdentifier("lineage.return")
                        }
                        NavigationLink(value: Route.trazo) { Text(L("lin.trazo")).font(.caption) }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 6)
                }
                .background(Theme.surface)
                .accessibilityIdentifier("lineage")
            }
        }
    }

    private func chip(_ text: String, tint: Bool = false) -> some View {
        Text(text).font(.caption.weight(.medium)).lineLimit(1)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .background(Capsule().fill(tint ? Theme.orange.opacity(0.15) : Theme.bubbleOther))
            .foregroundStyle(Theme.textPrimary)
    }
}

/// Pila de filas del chat. Hasta `lazyAbove` filas va una VStack normal: con la LazyVStack, abrir el teclado con una
/// tarjeta alta en pantalla (tarea, evento) dejaba la lista reubicando filas sin fin y la app congelada (medido en el
/// simulador: 4 de 4 sin congelarse con VStack; con LazyVStack se congelaba la mayoría de las veces). Con historiales muy
/// largos (se cargaron muchas páginas) vuelve a la perezosa para no dibujar cientos de filas en cada tecla.
/// Mensajes muy largos: más de 40 líneas o 3000 caracteres se muestran plegados a 30 líneas con «Ver más».
enum LongText {
    static let collapsedLines = 8
    static func isLong(_ s: String) -> Bool {
        if s.utf16.count > 1600 { return true }
        var lines = 1
        for c in s.utf16 where c == 10 { lines += 1; if lines > 18 { return true } }
        return false
    }
}

/// Apertura de un chat (CH035): las cargas que no hacen falta para pintarlo esperan a que acabe la transición.
enum ChatOpenRule {
    static let settle: TimeInterval = 0.45
}

enum ChatStackRule {
    /// `-TCLazyAbove <n>` (pruebas) fuerza la pila perezosa con menos filas.
    static let lazyAbove: Int = UserDefaults.standard.object(forKey: "TCLazyAbove") != nil ? UserDefaults.standard.integer(forKey: "TCLazyAbove") : 200
    /// Un chat abierto con pila normal solo pasa a la perezosa al superar `lazyAbove * hardFactor` filas (CH035).
    static let hardFactor = 4
}

/// Dice cuánto mide la barra de abajo del chat, para que el aviso con «Deshacer» salga encima (AppStore.chatBar).
private struct LiftsToast: ViewModifier {
    @Environment(AppStore.self) private var store
    let id: String
    func body(content: Content) -> some View {
        content
            .background(GeometryReader { g in
                Color.clear
                    .onAppear { store.chatBar = .init(id: id, height: g.size.height) }
                    .onChange(of: g.size.height) { _, h in store.chatBar = .init(id: id, height: h) }
            })
            .onDisappear { if store.chatBar?.id == id { store.chatBar = nil } }
    }
}

/// Avisa si el dedo (o su impulso) está moviendo la lista. En iOS 17 no hay cómo saberlo.
private struct ChatScrollPhase: ViewModifier {
    let onChange: (Bool) -> Void
    func body(content: Content) -> some View {
        if #available(iOS 18, *) {
            content.onScrollPhaseChange { _, phase in onChange(phase == .tracking || phase == .interacting || phase == .decelerating) }
        } else { content }
    }
}

struct ChatStack<Content: View>: View {
    let lazy: Bool
    @ViewBuilder var content: () -> Content
    var body: some View {
        if lazy { LazyVStack(spacing: 4, content: content).environment(\.chatLazyStack, true) } else { VStack(spacing: 4, content: content) }
    }
}

/// En la pila perezosa un mensaje muy largo no se despliega en el chat: la LazyVStack re-estimaba sin fin el alto de una
/// fila más alta que la pantalla (LazyStack.measureEstimates / placeSubviews en bucle, app congelada). Ahí «Ver más» abre
/// el texto completo en una hoja. Prueba: ChatScrollUITests.testLongMessageScrollsInLazyStack.
private struct ChatLazyStackKey: EnvironmentKey { static let defaultValue = false }
private struct ChatRowCapKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }
extension EnvironmentValues {
    var chatLazyStack: Bool {
        get { self[ChatLazyStackKey.self] }
        set { self[ChatLazyStackKey.self] = newValue }
    }
    /// Alto máximo de una fila en la pila perezosa (≈ 60 % de lo visible); 0 = sin tope.
    var chatRowCap: CGFloat {
        get { self[ChatRowCapKey.self] }
        set { self[ChatRowCapKey.self] = newValue }
    }
}

/// Tope de alto de las filas en la pila perezosa: ninguna fila pasa de ≈ 60 % de lo visible (iPhone SE, horizontal y
/// letra grande incluidos). Si la fila entera no cabe, se ve su parte de arriba y «Ver completo», que la abre en una
/// hoja. Una fila más alta que la pantalla dejaba la LazyVStack re-estimando sin fin (app congelada).
enum ChatRowCapRule {
    static let fraction: CGFloat = 0.6
    static func cap(viewport: CGFloat, screen: CGFloat = UIScreen.main.bounds.height) -> CGFloat {
        max(140, (viewport > 0 ? viewport : screen * 0.7) * fraction)
    }
    /// Líneas de un mensaje muy largo plegado que caben en el tope (con la letra actual).
    static func lines(cap: CGFloat, lineHeight: CGFloat = UIFont.preferredFont(forTextStyle: .body).lineHeight) -> Int {
        max(3, min(LongText.collapsedLines, Int((cap * 0.7) / max(1, lineHeight))))
    }
}

struct LazyRowCap: ViewModifier {
    let cap: CGFloat
    @State private var open = false
    func body(content: Content) -> some View {
        if cap > 0 {
            ViewThatFits(in: .vertical) {
                content
                VStack(spacing: 4) {
                    content.frame(height: max(60, cap - 44), alignment: .top).clipped().allowsHitTesting(false)
                        .overlay(alignment: .bottom) {
                            LinearGradient(colors: [Theme.background.opacity(0), Theme.background], startPoint: .top, endPoint: .bottom).frame(height: 36)
                        }
                    Button(L("chat.readMore")) { open = true }
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accentText)
                        .accessibilityIdentifier("row.showAll")
                }
                .frame(maxWidth: .infinity)
            }
            .frame(maxHeight: cap)
            .sheet(isPresented: $open) {
                NavigationStack {
                    ScrollView { content.padding(.vertical, 12).environment(\.chatRowCap, 0).environment(\.chatLazyStack, false) }
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("common.close")) { open = false } } }
                }
            }
        } else {
            content
        }
    }
}

/// El texto completo de un mensaje muy largo (desde la pila perezosa).
struct LongTextSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let text: String
    let author: String?
    var monospaced = false
    var body: some View {
        NavigationStack {
            ReaderTextView(text: text, identifier: "longText.body", monospaced: monospaced)
                .padding(.horizontal, 10)
            .navigationTitle(author ?? L("chat.readMore"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("copy.message")) { MessageCopy.write(text, store: store) }.accessibilityIdentifier("longText.copy") }
                ToolbarItem(placement: .confirmationAction) { Button(L("common.close")) { dismiss() }.accessibilityIdentifier("longText.close") }
            }
        }
    }
}


/// Estado de gg en un chat: la hoja, lo citado, la selección de varios mensajes y la cola de «Hacer estas N».
struct GgChatState {
    var open = false
    var quotes: [GgQuote] = []
    var ask: String?
    var selecting = false
    var selected: Set<String> = []
    var suggesting = false
    var queue: [GgOutcome] = []
    var task: GgPrefill?
    var reminder: GgPrefill?
    /// El texto del compositor lo puso gg (se edita y se envía a mano).
    var draftActive = false
    /// «Responder por mí» encima de la caja (solo tras tocarlo).
    var reply = GgReplyState()
}

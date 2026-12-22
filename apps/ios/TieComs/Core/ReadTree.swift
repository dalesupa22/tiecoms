import Foundation

// Pendientes del árbol y «Marcar como leído» (docs/TANDA-LECTURA-REUNIONES.md §1, contrato 2026-09-28).
//
// El caso de Danny: «Estudio Norte · General» tenía leídos todos sus mensajes (unread = 0), pero dos derivadas que
// nunca abrió sumaban 11 sin leer. La fila decía «💬 11», los filtros «No leídos 0» y el menú «Marcar como no leído».
// Regla común: pendientesDelÁrbol(g) = g.unread + Σ x.unread de las derivadas (deriveKind ≠ 'side') en las que participo.
// Los sidechats viven en DMs y cuentan allí. Las menciones del árbol se suman igual.
// Desde CH125 cuenta a cualquier profundidad, y los contadores dicen CHATS por leer, no mensajes (InboxCount).

/// Lo pendiente de una fila y de sus derivadas.
struct TreePending: Equatable {
    /// Sin leer del grupo más sus derivadas (sin mirar el silencio): decide «Marcar como leído».
    var unread = 0
    /// Igual, pero como cuentan la bandeja y el globo: una conversación silenciada solo cuenta si tiene mención.
    var pending = 0
    /// Menciones sin leer del árbol.
    var mentions = 0
    /// Solo de las derivadas.
    var derivedUnread = 0
    var derivedMentions = 0
    /// Derivadas con algo pendiente (la franja «… en X conversaciones de este grupo»).
    var derivedCount = 0

    /// El menú ofrece «Marcar como leído».
    var canMarkRead: Bool { unread > 0 || mentions > 0 }
    /// Cuenta en «No leídos», en el separador «Sin leer» y en los globos.
    var isUnread: Bool { pending > 0 }
}

/// Un elemento de POST /conversations/:id/read-tree: hasta el seq que el cliente conoce.
struct ReadTreeItem: Equatable, Hashable {
    var conversationId: String
    var seq: Int
    var json: [String: Any] { ["conversationId": conversationId, "seq": seq] }
}

/// Una fila de la bandeja (CH125, la misma regla de `inbox.ts` en la web y de `badges()` en el servidor).
struct InboxChat: Identifiable, Equatable {
    var conv: ConversationDTO
    /// El mismo chat con lo pendiente de sus hilos sumado: con esto se ordena, se separa y se cuenta.
    var sum: ConversationDTO
    /// De quién habla la fila: del chat, o del hilo si solo ahí hay algo por leer (primero el que me menciona, luego el
    /// más nuevo). La fila muestra ese mensaje y su hora, y al tocarla abre ahí: lo que ves es lo que se abre.
    var lead: ConversationDTO
    var tree: TreePending
    var id: String { conv.id }

    init(conv: ConversationDTO, sum: ConversationDTO? = nil, lead: ConversationDTO? = nil, tree: TreePending? = nil) {
        self.conv = conv
        self.sum = sum ?? conv
        self.lead = lead ?? conv
        self.tree = tree ?? TreePending(unread: conv.unread, pending: HomeOrder.pending(conv), mentions: conv.unreadMentions)
    }

    /// Los tres niveles de una fila: te mencionaron, hay algo nuevo, o nada que te deba llamar.
    enum Level { case mention, unread, muted, quiet }
    var level: Level {
        if sum.unreadMentions > 0 { return .mention }
        if HomeOrder.pending(sum) > 0 { return .unread }
        return sum.unread > 0 && sum.isMuted ? .muted : .quiet
    }
    /// La cifra de la fila (una sola): lo pendiente del chat y sus hilos; en uno silenciado, lo suyo en gris.
    var count: Int { level == .muted ? conv.unread : HomeOrder.pending(sum) }
}

enum ReadTree {
    /// Derivada que cuenta en el árbol de su padre (hilo, rama, interna o directiva; nunca un sidechat).
    static func isDerived(_ c: ConversationDTO) -> Bool { c.parentId != nil && !Naming.isSide(c) }

    /// Quién cuelga de quién, para no recorrer la lista una vez por fila. Lo archivado no está: ni sale ni cuenta.
    struct Index {
        private let shown: [String: ConversationDTO]
        private let children: [String: [ConversationDTO]]

        init(_ list: [ConversationDTO]) {
            let visible = list.filter { !$0.archived }
            shown = Dictionary(visible.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            var m: [String: [ConversationDTO]] = [:]
            for c in visible { if let p = Self.parent(of: c, in: shown) { m[p.id, default: []].append(c) } }
            children = m
        }
        init(_ d: BootstrapDTO) { self.init(d.conversations) }

        /// Cuelga de su origen si lo veo y es del mismo espacio; si no, tiene fila propia (nada sin leer queda escondido).
        private static func parent(of c: ConversationDTO, in shown: [String: ConversationDTO]) -> ConversationDTO? {
            guard isDerived(c), let p = shown[c.parentId!], p.workspaceId == c.workspaceId, p.id != c.id else { return nil }
            return p
        }

        /// ¿Va dentro de otra fila? (un hilo de un chat que veo).
        func isNested(_ c: ConversationDTO) -> Bool { !c.archived && Self.parent(of: c, in: shown) != nil }

        /// Todo lo que cuelga de un chat, a cualquier profundidad (un hilo de un hilo también).
        func derived(of id: String) -> [ConversationDTO] {
            guard let first = children[id] else { return [] }
            var out: [ConversationDTO] = [], seen: Set<String> = [id], next = first
            while !next.isEmpty {
                let level = next.filter { seen.insert($0.id).inserted }
                out += level
                next = level.flatMap { children[$0.id] ?? [] }
            }
            return out
        }

        func pending(_ c: ConversationDTO) -> TreePending { Self.pending(c, derived(of: c.id)) }
        private static func pending(_ c: ConversationDTO, _ kids: [ConversationDTO]) -> TreePending {
            var t = TreePending(unread: c.unread, pending: HomeOrder.pending(c), mentions: c.unreadMentions)
            for x in kids {
                t.unread += x.unread
                t.pending += HomeOrder.pending(x)
                t.mentions += x.unreadMentions
                t.derivedUnread += HomeOrder.pending(x)
                t.derivedMentions += x.unreadMentions
                if x.unread > 0 || x.unreadMentions > 0 { t.derivedCount += 1 }
            }
            return t
        }

        /// La fila de un chat, con lo de sus hilos sumado y de quién habla.
        func chat(_ c: ConversationDTO) -> InboxChat {
            let kids = derived(of: c.id)
            guard !kids.isEmpty else { return InboxChat(conv: c) }
            let t = Self.pending(c, kids)
            guard t.derivedUnread > 0 || t.derivedMentions > 0 else { return InboxChat(conv: c, tree: t) }
            let lead = HomeOrder.pending(c) > 0 ? c : kids.filter { HomeOrder.pending($0) > 0 }.min(by: HomeOrder.before) ?? c
            var sum = c
            sum.unread = t.pending
            sum.unreadMentions = t.mentions
            // Un hilo que no está silenciado avisa aunque su grupo sí lo esté (igual que sus notificaciones).
            sum.mutedUntil = nil
            sum.lastMessageAt = lead.lastMessageAt
            sum.lastHumanPreview = lead.lastHumanPreview
            return InboxChat(conv: c, sum: sum, lead: lead, tree: t)
        }

        /// Derivadas con pendientes: primero las que tienen mención, luego las de más sin leer, luego por actividad.
        func pendingDerived(of id: String) -> [ConversationDTO] {
            derived(of: id).filter { $0.unread > 0 || $0.unreadMentions > 0 }.sorted { a, b in
                if (a.unreadMentions > 0) != (b.unreadMentions > 0) { return a.unreadMentions > 0 }
                if a.unread != b.unread { return a.unread > b.unread }
                return (a.lastMessageAt ?? "") > (b.lastMessageAt ?? "")
            }
        }

        /// Lo que manda «Marcar como leído»: el grupo (siempre, con su último seq conocido) y cada derivada pendiente.
        /// Cada seq es el `lastMessageSeq` que el cliente conoce: lo que llegue después sigue sin leer.
        func items(for c: ConversationDTO) -> [ReadTreeItem] {
            [ReadTreeItem(conversationId: c.id, seq: c.lastMessageSeq)]
                + pendingDerived(of: c.id).map { ReadTreeItem(conversationId: $0.id, seq: $0.lastMessageSeq) }
        }
    }

    static func pending(_ d: BootstrapDTO, _ c: ConversationDTO) -> TreePending { Index(d).pending(c) }
    static func items(_ d: BootstrapDTO, _ c: ConversationDTO) -> [ReadTreeItem] { Index(d).items(for: c) }

    /// Estado local tras marcar hasta `seq` (el servidor nunca retrocede el cursor; lo nuevo sigue sin leer).
    static func applyRead(_ c: inout ConversationDTO, seq: Int) {
        if seq > c.lastReadSeq {
            c.lastReadSeq = seq
            c.unread = max(0, c.lastMessageSeq - max(seq, c.historyFromSeq))
        }
        if seq >= c.lastMessageSeq { c.unread = 0; c.unreadMentions = 0 }
    }
}

/// Respuesta de read-tree: el cursor de cada conversación que el servidor aceptó.
struct ReadTreeResult: Decodable, Sendable {
    struct Marked: Decodable, Sendable {
        var conversationId: String
        var lastReadSeq: Int
        var readRevision: Int?
        init(from d: Decoder) throws { let c = try container(d); conversationId = c.v("conversationId", ""); lastReadSeq = c.int("lastReadSeq"); readRevision = c.intOpt("readRevision") }
    }
    var marked: [Marked]
    init(from d: Decoder) throws { marked = (try container(d)).lossyArray("marked") }
}

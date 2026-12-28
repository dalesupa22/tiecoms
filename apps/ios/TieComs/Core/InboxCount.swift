import Foundation

// Cuánto falta por leer (CH125): se cuentan CHATS con algo pendiente, no mensajes. Un chat es una fila de la lista, así que
// un hilo sin leer cuenta por su grupo. Lo archivado no cuenta; lo silenciado solo si te mencionan. Los globos de la barra,
// los filtros y el número del ícono leen de aquí, y el servidor manda ese mismo número en los avisos (`badges()`):
// siempre dicen lo que vas a encontrar al entrar.
struct InboxCount: Equatable {
    var groups = 0
    var dms = 0
    var all: Int { groups + dms }

    static func totals(_ d: BootstrapDTO, wa: [WaChatDTO] = [], workOnly: Bool = false) -> InboxCount {
        let ix = ReadTree.Index(d)
        var n = InboxCount()
        for c in d.conversations where !c.archived && !ix.isNested(c) && ix.pending(c).isUnread {
            if Naming.isGroupRow(c) { n.groups += 1 } else { n.dms += 1 }
        }
        n.groups += WaInbox.rows(wa, place: WaInbox.groups, filter: .unread, workOnly: workOnly).count
        n.dms += WaInbox.rows(wa, place: WaInbox.dms, filter: .unread, workOnly: workOnly).count
        return n
    }

    /// «3 chats sin leer», para VoiceOver.
    static func spoken(_ n: Int) -> String { n == 1 ? L("row.chatsOne") : L("row.chats", ["n": n]) }
    /// «12 mensajes sin leer», en una fila.
    static func spokenMessages(_ n: Int) -> String { n == 1 ? L("row.unreadOne") : L("row.unread", ["n": n]) }
}

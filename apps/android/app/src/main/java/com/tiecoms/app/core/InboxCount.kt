package com.tiecoms.app.core

/**
 * CH125 · Cuánto falta por leer, en un solo lugar y con la misma regla de la web, iOS y el globo que manda el servidor.
 *
 * Se cuentan CHATS con algo pendiente, no mensajes. Un chat es una fila de la lista: un hilo, una rama o una interna
 * cuenta por el grupo del que cuelga ([ReadTree.rows]) y un sidechat por sí solo, en DMs. Lo archivado no cuenta; lo
 * silenciado, solo si me mencionan ([HomeTree.pending]). Suman los chats de WhatsApp puestos en la bandeja.
 *
 * El globo de Grupos, el de DMs y el número del ícono salen de aquí: siempre dicen cuántas filas vas a encontrar.
 */
object InboxCount {
    /** Chats por leer en total y en cada lista. */
    data class Count(val groups: Int = 0, val dms: Int = 0) { val all: Int get() = groups + dms }

    fun of(d: BootstrapDTO, nowMs: Long = System.currentTimeMillis()): Count {
        val tree = ReadTree.all(d, nowMs)
        val spaces = d.workspaces.mapTo(HashSet()) { it.id }
        var groups = 0; var dms = 0
        for (c in ReadTree.rows(d)) if (tree.getValue(c.id).total > 0) { if (GroupsTree.isGroup(spaces, c)) groups++ else dms++ }
        return Count(groups + WaInbox.unreadIn(d, WaInbox.GROUPS), dms + WaInbox.unreadIn(d, WaInbox.DMS))
    }

    /** Veces que me mencionaron y no he visto (el chip «@»), sin lo archivado. */
    fun mentions(d: BootstrapDTO): Int = d.conversations.sumOf { if (it.archived) 0 else it.unreadMentions }
}

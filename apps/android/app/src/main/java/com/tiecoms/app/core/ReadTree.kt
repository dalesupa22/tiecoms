package com.tiecoms.app.core

import kotlinx.serialization.Serializable

/**
 * Pendientes del árbol (docs/TANDA-LECTURA-REUNIONES.md §1, la misma regla en web, iOS y Android).
 *
 * El caso de Danny: «Estudio Norte · General» tenía todo leído (unread 0, el menú ofrecía «Marcar como no leído»),
 * pero dos conversaciones derivadas que nunca abrió sumaban 11. La fila las sumaba en «💬 11» sin decir dónde,
 * y los filtros solo miraban el unread propio.
 *
 *   pendientesDelÁrbol(g) = g.unread + Σ x.unread de lo que cuelga de g (hilos, ramas e internas, a cualquier
 *   profundidad) entre lo que trae el snapshot. Los sidechats cuentan en DMs. Menciones igual, con unreadMentions.
 *
 * Esa cifra manda en la sección y el filtro «No leídos» y en el menú de la fila. Los globos cuentan filas con algo
 * pendiente, no mensajes ([InboxCount]). Una conversación silenciada con no leídos cuenta como leída, salvo que me
 * mencionen ([HomeTree.pending]).
 */
object ReadTree {
    /** Una derivada del grupo (hilo, rama, interna o directiva, directa o de otra derivada; nunca un sidechat). */
    data class Child(val c: ConversationDTO, val pending: Int, val unread: Int, val mentions: Int) {
        /** Tiene algo sin leer (aunque esté silenciada: «Marcar como leído» también la limpia). */
        val hasUnread: Boolean get() = unread > 0 || mentions > 0
    }

    data class Pending(
        /** No leídos propios que cuentan (sin silenciadas). */
        val own: Int,
        /** No leídos de las derivadas que cuentan: el chip «⑂ N». */
        val threads: Int,
        val ownMentions: Int,
        val threadMentions: Int,
        /** No leídos propios aunque esté silenciada (para decidir el menú). */
        val ownRaw: Int,
        val children: List<Child>,
    ) {
        /** pendientesDelÁrbol. */
        val total: Int get() = own + threads
        val mentions: Int get() = ownMentions + threadMentions
        /** Derivadas con algo sin leer (la lista «Ver» del chat y los items de read-tree). */
        val pendingChildren: List<Child> get() = children.filter { it.hasUnread }
        /** Cuántas derivadas tienen no leídos que cuentan (la franja «en X conversaciones»). */
        val childrenWithPending: Int get() = children.count { it.pending > 0 || it.mentions > 0 }
        /** El menú ofrece «Marcar como leído» (si no, «Marcar como no leído»). */
        val markable: Boolean get() = total > 0 || mentions > 0 || ownRaw > 0 || children.any { it.hasUnread }
    }

    val EMPTY = Pending(0, 0, 0, 0, 0, emptyList())

    /** Derivada que cuenta en el árbol de su padre: tiene padre y no es sidechat. */
    fun isTreeChild(c: ConversationDTO): Boolean = c.parentId != null && c.deriveKind != "side"

    /** Tope de niveles, por si llegara un ciclo (el mismo de la web y del servidor). */
    const val MAX_DEPTH = 12

    /**
     * De quién cuelga cada conversación (CH125, la regla de la web): de su origen, si lo veo, no lo archivé y es del
     * mismo espacio. Un sidechat no cuelga de nadie: vive en DMs. Lo que no cuelga tiene fila propia en su lista: así
     * nada sin leer queda escondido. Lo archivado no está aquí.
     */
    private class Links(d: BootstrapDTO) {
        val shown = d.conversations.filter { !it.archived }
        private val byId = shown.associateBy { it.id }
        fun parentOf(c: ConversationDTO): ConversationDTO? =
            if (!isTreeChild(c)) null else byId[c.parentId]?.takeIf { it.id != c.id && it.workspaceId == c.workspaceId }
        /** De lo más cercano a la fila: su origen, el origen de su origen… */
        fun above(c: ConversationDTO): List<ConversationDTO> {
            var p = parentOf(c) ?: return emptyList()
            val out = ArrayList<ConversationDTO>(2)
            while (out.size < MAX_DEPTH) { out += p; p = parentOf(p) ?: break }
            return out
        }
    }

    /** Las filas de las listas: lo que no archivé y no cuelga de otro chat que veo. En el orden de /bootstrap. */
    fun rows(d: BootstrapDTO): List<ConversationDTO> = Links(d).let { l -> l.shown.filter { l.parentOf(it) == null } }

    /**
     * De quién habla la fila de [root] (la regla de la web y de iOS): del chat, o de su hilo si solo ahí hay algo por leer
     * (primero el que me menciona, luego el más nuevo). La fila muestra ese mensaje y su hora, y al tocarla abre ahí: lo
     * que ves es lo que se abre.
     */
    fun lead(root: ConversationDTO, p: Pending?, nowMs: Long = System.currentTimeMillis()): ConversationDTO =
        if (p == null || p.own > 0 || p.threads == 0) root
        else p.children.filter { it.pending > 0 }.map { it.c }.minWithOrNull(HomeTree.comparator(nowMs)) ?: root

    private fun pendingOf(root: ConversationDTO, kids: List<ConversationDTO>, nowMs: Long): Pending {
        val children = kids.map { Child(it, HomeTree.pending(it, nowMs), it.unread, it.unreadMentions) }
        return Pending(
            own = HomeTree.pending(root, nowMs), threads = children.sumOf { it.pending },
            ownMentions = root.unreadMentions, threadMentions = children.sumOf { it.mentions },
            ownRaw = root.unread, children = children,
        )
    }

    /** Solo lo del chat, sin sus hilos: para una fila suelta. */
    fun alone(c: ConversationDTO, nowMs: Long = System.currentTimeMillis()): Pending = pendingOf(c, emptyList(), nowMs)

    /** Pendientes del árbol de [root]: lo suyo y lo que cuelga de él, a cualquier profundidad. */
    fun of(d: BootstrapDTO, root: ConversationDTO, nowMs: Long = System.currentTimeMillis()): Pending {
        val l = Links(d)
        return pendingOf(root, l.shown.filter { c -> isTreeChild(c) && l.above(c).any { it.id == root.id } }, nowMs)
    }

    /** Todos de una vez (id → pendientes), para ordenar, filtrar y contar listas sin recorrer el snapshot por fila. */
    fun all(d: BootstrapDTO, nowMs: Long = System.currentTimeMillis()): Map<String, Pending> {
        val l = Links(d)
        val kids = HashMap<String, MutableList<ConversationDTO>>()
        for (c in l.shown) if (isTreeChild(c)) l.above(c).forEach { kids.getOrPut(it.id) { mutableListOf() } += c }
        return d.conversations.associate { it.id to pendingOf(it, kids[it.id].orEmpty(), nowMs) }
    }

    /**
     * Items de POST /conversations/:id/read-tree: el grupo y cada derivada suya con algo sin leer, cada uno hasta el
     * lastMessageSeq que el cliente CONOCE. Lo que llegue después (seq mayor) sigue sin leer: no hay carrera.
     * El grupo va siempre (el servidor exige al menos uno y no baja un cursor que ya está más adelante).
     */
    fun items(d: BootstrapDTO, root: ConversationDTO, nowMs: Long = System.currentTimeMillis()): List<ReadTreeItem> = batches(d, root, nowMs).first().second

    /**
     * Las llamadas a read-tree para dejar leída la fila completa. El servidor solo acepta el chat de la ruta y sus
     * derivadas directas: lo que cuelga de un hilo (una interna sacada de él) va en otra llamada, por ese hilo.
     */
    fun batches(d: BootstrapDTO, root: ConversationDTO, nowMs: Long = System.currentTimeMillis()): List<Pair<String, List<ReadTreeItem>>> {
        val pending = of(d, root, nowMs).pendingChildren.map { it.c }.groupBy { it.parentId!! }
        fun items(list: List<ConversationDTO>) = list.map { ReadTreeItem(it.id, it.lastMessageSeq) }
        return listOf(root.id to (listOf(ReadTreeItem(root.id, root.lastMessageSeq)) + items(pending[root.id].orEmpty())).take(MAX_ITEMS)) +
            pending.filterKeys { it != root.id }.map { (parent, list) -> parent to items(list).take(MAX_ITEMS) }
    }

    /** Tope del contrato (MarkTreeReadInput: 1..200). */
    const val MAX_ITEMS = 200

    /** Server revision orders deliberate unread, viewport ACKs and socket events together. */
    fun applyCursor(c: ConversationDTO, seq: Long, revision: Long?, legacyDecrease: Boolean = false, unreadMentions: Int? = null): ConversationDTO {
        if (revision != null) {
            if (revision <= (c.readRevision ?: -1)) return c
        } else if (c.readRevision != null) return c // A revision-less response cannot overwrite modern state.
        val read = if (revision != null || legacyDecrease) seq else maxOf(c.lastReadSeq, seq)
        return c.copy(lastReadSeq = read, readRevision = revision ?: c.readRevision,
            unread = maxOf(0L, c.lastMessageSeq - maxOf(read, c.historyFromSeq)).toInt(),
            unreadMentions = if (read >= c.lastMessageSeq) 0 else unreadMentions?.coerceAtLeast(0) ?: c.unreadMentions)
    }

    /** An older bootstrap can arrive after a socket update, even at the same read revision. */
    fun mergeSnapshot(existing: ConversationDTO?, incoming: ConversationDTO): ConversationDTO {
        if (existing == null || existing.historyFromSeq != incoming.historyFromSeq) return incoming
        val oldRev = existing.readRevision ?: -1L
        val newRev = incoming.readRevision ?: -1L
        val keepCursor = oldRev > newRev || (oldRev == newRev && existing.lastReadSeq > incoming.lastReadSeq)
        val keepTail = existing.lastMessageSeq > incoming.lastMessageSeq
        if (!keepCursor && !keepTail) return incoming
        val cursor = if (keepCursor) existing else incoming
        val tail = if (keepTail) existing else incoming
        val read = maxOf(cursor.lastReadSeq, incoming.historyFromSeq)
        return incoming.copy(lastReadSeq = cursor.lastReadSeq, readRevision = cursor.readRevision,
            lastMessageSeq = tail.lastMessageSeq, lastMessageAt = tail.lastMessageAt,
            lastMessagePreview = tail.lastMessagePreview, lastHumanPreview = tail.lastHumanPreview,
            unread = (tail.lastMessageSeq - read).coerceAtLeast(0).toInt(),
            unreadMentions = if (read >= tail.lastMessageSeq) 0 else existing.unreadMentions)
    }

    fun applyRead(c: ConversationDTO, seq: Long): ConversationDTO {
        val read = maxOf(c.lastReadSeq, seq)
        val unread = maxOf(0L, c.lastMessageSeq - maxOf(read, c.historyFromSeq)).toInt()
        return c.copy(lastReadSeq = read, unread = unread, unreadMentions = if (read >= c.lastMessageSeq) 0 else c.unreadMentions)
    }
}

@Serializable data class ReadTreeItem(val conversationId: String, val seq: Long)
@Serializable data class ReadTreeBody(val items: List<ReadTreeItem>)
@Serializable data class ReadTreeMarked(val conversationId: String = "", val lastReadSeq: Long = 0, val readRevision: Long? = null)
@Serializable data class ReadTreeResult(val marked: List<ReadTreeMarked> = emptyList())

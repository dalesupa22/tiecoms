package com.tiecoms.app.core

/**
 * Pestañas Grupos y DMs (docs/GRUPOS.md; misma regla en web e iOS).
 *
 * Grupos:
 *   Tu organización · X   una sección por empresa mía, con los grupos de todos sus espacios
 *   Relaciones            espacios compartidos, bajo la empresa contraparte (o su counterpartName, pendiente)
 *   Comunidades           cada comunidad con sus grupos (CH125): va aparte aunque tenga gente de muchas empresas
 *   Invitado en           espacios donde soy tercero (myRole guest), bajo la empresa anfitriona
 * Solo grupos y asuntos: ningún espacio se muestra como cabecera; los hilos (derivadas) viven en la barra del chat.
 * Bajo cada grupo, un chip «◆ N asuntos» (y «N vencidos») pliega sus asuntos activos, plegados por defecto
 * (26-sep-2026: con 7 grupos de 7 a 18 asuntos la lista era eterna). Desplegados: hasta 3 y «+N asuntos».
 * Buscar o el filtro Asuntos los muestran todos desplegados. Directos, chats y sidechats van a DMs.
 * El orden de siempre (compareConversations / sortHome de la web) se mantiene dentro de cada sección.
 */
object GroupsTree {
    enum class Kind { PINNED, ORG, RELATIONS, GUEST, WHATSAPP, COMMUNITY }

    /** Filtros de Grupos: los de Inicio sin Chats ni Laterales (esos viven en DMs). */
    enum class Tab { ALL, UNREAD, ISSUES }

    /** Asuntos visibles bajo cada grupo antes de la fila «+N asuntos». */
    const val MAX_ISSUES = 3

    sealed interface Row { val key: String }
    /** Cabecera de sección. En ORG lleva la empresa («Tu organización · X»). [unread]: chats con algo por leer (CH125), no mensajes. */
    data class Section(val kind: Kind, val org: OrganizationDTO?, val collapsed: Boolean, val unread: Int, override val key: String) : Row
    /** Empresa de una relación o anfitriona («Invitado en»). [pendingName]: relación cuya empresa aún no entra. */
    data class Company(val kind: Kind, val id: String, val org: OrganizationDTO?, val pendingName: String?, val workspaces: List<WorkspaceDTO>,
                       val collapsed: Boolean, val unread: Int, override val key: String) : Row {
        /** El de la empresa, el que alguien escribió o el de la comunidad; null si no la conozco. */
        val name: String? get() = org?.name ?: pendingName ?: workspaces.firstOrNull { it.community != null }?.name
    }
    /**
     * Grupo. [label]: «{espacio} · {grupo}» cuando dos grupos de la empresa se llaman igual; [threadUnread]: no leídos
     * de sus hilos (no se listan en el árbol, viven en la barra del chat).
     */
    data class Group(val c: ConversationDTO, val level: Int, val pinnedSection: Boolean = false, val label: String? = null, val threadUnread: Int = 0,
                     /** 1.7.1: empresa en una línea pequeña bajo el nombre (vista Lista y fijados del Árbol); null si no aplica. */
                     val company: String? = null,
                     /** Asuntos activos (open, in_progress, waiting), contados aquí: el openIssues del servidor puede ir atrasado. */
                     val issueCount: Int = 0, val overdueCount: Int = 0,
                     /** Sus asuntos están desplegados (clave [issuesKey] en los ajustes, o buscando). */
                     val issuesExpanded: Boolean = false,
                     /** Clave que alterna el chip: [issuesKey] normalmente; [issuesHiddenKey] cuando buscar o el filtro Asuntos los despliegan. */
                     val foldKey: String = "", override val key: String) : Row
    data class Issue(val issue: IssueDTO, val level: Int, override val key: String) : Row
    /** Separador discreto de la vista Lista: «Fijados», «Sin leer», «Recientes». */
    data class Divider(val block: HomeTree.Block, override val key: String = "b:" + block.name) : Row
    data class MoreIssues(val conversationId: String, val count: Int, val level: Int, override val key: String) : Row
    /** Sin nada que mostrar: [filtered] = por búsqueda o filtro (si no, es el estado vacío de Grupos). */
    data class Empty(val filtered: Boolean, override val key: String = "empty") : Row

    // ---------- Claves de plegado (se guardan en los ajustes) ----------
    fun sectionKey(kind: Kind, orgId: String? = null) = "gs:" + kind.name + (orgId?.let { ":$it" } ?: "")
    fun companyKey(kind: Kind, id: String) = "gc:" + kind.name + ":" + id
    /** Al revés que las demás: la clave presente significa asuntos DESPLEGADOS (plegados por defecto). */
    fun issuesKey(conversationId: String) = ISSUES_PREFIX + conversationId
    const val ISSUES_PREFIX = "iss:"
    /**
     * Buscar y el filtro Asuntos despliegan todos los asuntos; esta clave los contrae igual (antes el chip no hacía
     * nada ahí y parecía que no se podían contraer).
     */
    fun issuesHiddenKey(conversationId: String) = HIDDEN_PREFIX + conversationId
    const val HIDDEN_PREFIX = "issh:"

    /** Vista de Grupos (se recuerda por dispositivo: SharedPreferences `groupsView`). */
    enum class View(val id: String) { LIST("list"), TREE("tree"); companion object { fun of(id: String?) = entries.firstOrNull { it.id == id } ?: LIST } }

    // ---------- Regla del árbol ----------
    /** Dónde va un espacio: sección y empresa (id de la organización o, si está pendiente, el nombre escrito) o su [community]. */
    data class Placement(val kind: Kind, val orgId: String?, val pendingName: String?, val community: WorkspaceDTO? = null) {
        /** Clave de la empresa dentro de la sección (las pendientes con el mismo nombre se juntan), la misma de su tarjeta ([GroupBox]). */
        val companyId: String get() = community?.let { Companies.COMMUNITY + it.id } ?: orgId ?: ("pending:" + (pendingName ?: "").trim().lowercase())
        /** Cómo se llama ese lugar: la comunidad, lo que alguien escribió, la empresa o quien está a su nombre; null si no lo conozco. */
        fun name(d: BootstrapDTO): String? = (community?.name ?: pendingName ?: d.organization(orgId)?.name)?.trim()?.takeIf { it.isNotEmpty() }
    }

    fun myOrgIds(d: BootstrapDTO): Set<String> = d.organizations.filter { it.myRole != null }.map { it.id }.toSet()

    /**
     * La regla exacta de docs/GRUPOS.md:
     *  comunidad → «Comunidades»; guest → «Invitado en» bajo la dueña; si no, contraparte = primera empresa del espacio que
     *  no es mía → «Relaciones»; si no hay y trae counterpartName → «Relaciones» pendiente; si no → «Tu organización · dueña».
     */
    fun place(d: BootstrapDTO, w: WorkspaceDTO, mine: Set<String> = myOrgIds(d)): Placement = place(w, mine)
    fun place(w: WorkspaceDTO, mine: Set<String>): Placement {
        if (w.community != null) return Placement(Kind.COMMUNITY, null, null, w)
        if (w.myRole == "guest") return Placement(Kind.GUEST, w.owningOrgId, null)
        val other = w.organizationIds.firstOrNull { it !in mine }
        if (other != null) return Placement(Kind.RELATIONS, other, null)
        val pending = w.counterpartName?.trim()?.takeIf { it.isNotEmpty() }
        if (pending != null) return Placement(Kind.RELATIONS, null, pending)
        return Placement(Kind.ORG, w.owningOrgId, null)
    }

    /** Una relación (o empresa anfitriona) con sus espacios, en el orden de /bootstrap. */
    data class Relation(val kind: Kind, val id: String, val org: OrganizationDTO?, val pendingName: String?, val workspaces: List<WorkspaceDTO>) {
        val pending: Boolean get() = org == null && pendingName != null
    }

    /** Espacios agrupados por sección y empresa (sin ordenar por actividad). */
    fun relations(d: BootstrapDTO): List<Relation> {
        val mine = myOrgIds(d)
        val out = LinkedHashMap<String, Relation>()
        for (w in d.workspaces) {
            val p = place(d, w, mine)
            val k = p.kind.name + "|" + p.companyId
            val prev = out[k]
            out[k] = prev?.copy(workspaces = prev.workspaces + w) ?: Relation(p.kind, p.companyId, d.organization(p.orgId), p.pendingName, listOf(w))
        }
        return out.values.toList()
    }

    /** Relaciones con otra empresa donde puedo crear grupos (el selector «Empresa» de Nuevo grupo). */
    fun companyChoices(d: BootstrapDTO): List<Relation> = relations(d).filter { it.kind == Kind.RELATIONS }

    // ---------- Qué va en cada pestaña ----------
    /** Conversación de Grupos: tiene un espacio conocido y no es chat ni sidechat. */
    fun isGroup(d: BootstrapDTO, c: ConversationDTO): Boolean =
        c.workspaceId != null && !c.isChat && !c.isSide && d.workspaces.any { it.id == c.workspaceId }
    fun isGroup(spaces: Set<String>, c: ConversationDTO): Boolean = c.workspaceId in spaces && !c.isChat && !c.isSide

    /**
     * Filas de Grupos y de DMs (CH125): lo que no cuelga de otro chat que veo y no archivé ([ReadTree.rows]). Un hilo
     * cuyo grupo no veo, archivé o es de otro espacio sale con fila propia: antes no se veía en ninguna parte.
     */
    fun groupRows(d: BootstrapDTO): List<ConversationDTO> = d.workspaces.mapTo(HashSet()) { it.id }.let { spaces -> ReadTree.rows(d).filter { isGroup(spaces, it) } }
    fun dmRows(d: BootstrapDTO): List<ConversationDTO> = d.workspaces.mapTo(HashSet()) { it.id }.let { spaces -> ReadTree.rows(d).filter { !isGroup(spaces, it) } }

    /** Lo que archivé, para la fila «Archivados» al final de cada lista: lo más reciente primero. */
    fun archived(d: BootstrapDTO, groups: Boolean): List<ConversationDTO> =
        d.conversations.filter { it.archived && isGroup(d, it) == groups && (it.parentId == null || it.isSide) }.sortedWith(compareByDescending<ConversationDTO> { HomeTree.activity(it) }.thenBy { it.id })

    /**
     * DMs: directos y chats `multi`, incluidos los sidechats (y cualquier conversación sin espacio conocido).
     * Los hilos de un directo o chat grupal (derive same fuera de un espacio, 26-sep-2026) no: viven en la barra
     * de hilos de su chat, como los de los grupos; su no leído va como «💬 N» en el chat.
     */
    fun isDm(d: BootstrapDTO, c: ConversationDTO): Boolean = !isGroup(d, c) && !isChatThread(d, c)

    /** Hilo de un directo o chat grupal: tiene padre, no es sidechat y no es de un grupo. */
    fun isChatThread(d: BootstrapDTO, c: ConversationDTO): Boolean = c.parentId != null && !c.isSide && !isGroup(d, c)

    /** No leídos de las derivadas (no sidechats) de cada conversación: el chip «⑂ N» (antes «💬 N»). */
    fun threadUnread(d: BootstrapDTO, nowMs: Long = System.currentTimeMillis()): Map<String, Int> =
        ReadTree.all(d, nowMs).mapValues { it.value.threads }.filterValues { it > 0 }

    /** Globo de cada pestaña: chats con algo por leer, no mensajes ([InboxCount]). */
    fun groupsUnread(d: BootstrapDTO, nowMs: Long = System.currentTimeMillis()): Int = InboxCount.of(d, nowMs).groups
    fun dmsUnread(d: BootstrapDTO, nowMs: Long = System.currentTimeMillis()): Int = InboxCount.of(d, nowMs).dms

    /** DMs en el orden de Inicio (compareConversations), con búsqueda por título, vista previa o personas. */
    fun dms(d: BootstrapDTO, query: String, title: (ConversationDTO) -> String, nowMs: Long = System.currentTimeMillis(), unreadOnly: Boolean = false): List<ConversationDTO> {
        val q = query.trim().lowercase()
        // Los hilos de un directo o chat grupal cuentan en su fila (pendientes del árbol).
        val tree = ReadTree.all(d, nowMs)
        // WhatsApp en DMs (contrato 1-oct-2026): mismas reglas de orden; buscan por nombre, vista previa o cuenta.
        val wa = WaInbox.inPlace(d, WaInbox.DMS).filter { (!unreadOnly || it.unread > 0) && WaInbox.matches(d, it, q) }
        return HomeTree.order(dmRows(d)
            .filter { !unreadOnly || HomeTree.pendingOf(it, nowMs, tree) > 0 || HomeTree.mentionsOf(it, tree) > 0 }
            .filter { c -> q.isEmpty() || matchesText(d, c, q, title) } + wa, nowMs, tree)
    }

    /** Contador del filtro «No leídos» de DMs: con pendientes del árbol. */
    fun dmsUnreadCount(d: BootstrapDTO, nowMs: Long = System.currentTimeMillis()): Int {
        val tree = ReadTree.all(d, nowMs)
        return dmRows(d).count { HomeTree.pendingOf(it, nowMs, tree) > 0 || HomeTree.mentionsOf(it, tree) > 0 } + WaInbox.unreadIn(d, WaInbox.DMS)
    }

    /** Origen visible de un sidechat («desde #Grupo»); null si no lo puedo ver. */
    fun sideOrigin(d: BootstrapDTO, c: ConversationDTO): ConversationDTO? =
        if (c.isSide) d.conversations.firstOrNull { it.id == c.parentId } else null

    /** Estados activos: los únicos que se listan y cuentan bajo los grupos (ni done ni cancelled). */
    val ACTIVE_STATUSES = setOf("open", "in_progress", "waiting")
    fun isActive(i: IssueDTO) = i.status in ACTIVE_STATUSES

    /** Asuntos activos de un grupo: primero los que tienen fecha (la más cercana), luego los más nuevos. */
    fun openIssues(issues: Collection<IssueDTO>, conversationId: String): List<IssueDTO> =
        // Las tareas derivadas van dentro de su asunto (chapita ☑ 1/3), no como líneas sueltas bajo el grupo.
        issues.filter { it.conversationId == conversationId && isActive(it) && (it.parentIssueId == null || issues.none { p -> p.id == it.parentIssueId && p.conversationId == conversationId }) }
            .sortedWith(BY_DUE)
    private val BY_DUE: Comparator<IssueDTO> = compareBy<IssueDTO> { it.dueDate == null }.thenBy { it.dueDate ?: "" }.thenByDescending { it.createdAt }.thenBy { it.id }

    /** Las de todos los grupos de una sola pasada: con cientos, buscarlas grupo por grupo sería lento. null: todavía no llegan. */
    fun openByGroup(issues: Collection<IssueDTO>): Map<String, List<IssueDTO>>? {
        if (issues.isEmpty()) return null
        val home = issues.associate { it.id to it.conversationId }
        return issues.filter { it.conversationId != null && isActive(it) && (it.parentIssueId == null || home[it.parentIssueId] != it.conversationId) }.groupBy { it.conversationId!! }.mapValues { it.value.sortedWith(BY_DUE) }
    }

    /**
     * Título, vista previa o nombre de quien participa. Mi propio nombre no cuenta (estoy en todos los chats): con él,
     * «tú», «yo» o «notas» solo sale «Tú», mis notas (como en la web e iOS).
     */
    private fun matchesText(d: BootstrapDTO, c: ConversationDTO, q: String, title: (ConversationDTO) -> String): Boolean {
        if (title(c).lowercase().contains(q)) return true
        if (c.lastMessagePreview?.lowercase()?.contains(q) == true) return true
        if (Gg.isSelfChat(c, d)) return QuickSearch.matchesMe(d, QuickSearch.fold(q))
        return c.memberIds.any { id -> id != d.me.id && Names.person(d, id)?.name?.lowercase()?.contains(q) == true }
    }

    /** [tree]: pendientes del árbol (ReadTree.all); sin él, solo los no leídos propios. */
    fun inTab(tab: Tab, c: ConversationDTO, issues: Collection<IssueDTO>, nowMs: Long, tree: Map<String, ReadTree.Pending>? = null): Boolean = when (tab) {
        Tab.ALL -> true
        Tab.UNREAD -> HomeTree.pendingOf(c, nowMs, tree) > 0 || HomeTree.mentionsOf(c, tree) > 0
        Tab.ISSUES -> if (issues.isEmpty()) c.openIssues > 0 else issues.any { it.conversationId == c.id && isActive(it) }
    }

    /** Contador de cada filtro (Todo = todos los grupos). */
    fun counts(d: BootstrapDTO, issues: Collection<IssueDTO>, nowMs: Long = System.currentTimeMillis()): Map<Tab, Int> {
        // Solo las filas de la lista (sin derivadas): una derivada con no leídos cuenta en su grupo.
        val tree = ReadTree.all(d, nowMs)
        val groups = groupRows(d)
        // WhatsApp en Grupos: cuenta en Todo y en Sin leer; nunca en Tareas.
        val wa = WaInbox.inPlace(d, WaInbox.GROUPS)
        return Tab.entries.associateWith { t -> groups.count { inTab(t, it, issues, nowMs, tree) } + when (t) {
            Tab.ALL -> wa.size; Tab.UNREAD -> wa.count { it.unread > 0 }; Tab.ISSUES -> 0
        } }
    }

    /** Fila de un grupo y, si están desplegados, sus asuntos (hasta [MAX_ISSUES] y «+N asuntos»). Igual en Árbol y Lista. */
    private fun addGroup(rows: MutableList<Row>, c: ConversationDTO, level: Int, label: String?, threadUnread: Int, issues: Collection<IssueDTO>,
                         collapsed: Set<String>, showAllIssues: Boolean, today: String, company: String? = null) {
        val open = openIssues(issues, c.id)
        // Sin asuntos cargados todavía, el chip usa el openIssues del servidor.
        val count = if (open.isNotEmpty() || issues.isNotEmpty()) open.size else c.openIssues
        val foldKey = if (showAllIssues) issuesHiddenKey(c.id) else issuesKey(c.id)
        val expanded = count > 0 && (if (showAllIssues) foldKey !in collapsed else foldKey in collapsed)
        rows += Group(c, level, label = label, threadUnread = threadUnread, company = company,
            issueCount = count, overdueCount = open.count { it.dueDate != null && it.dueDate < today }, issuesExpanded = expanded, foldKey = foldKey, key = "c:" + c.id)
        if (!expanded) return
        open.take(MAX_ISSUES).forEach { rows += Issue(it, level + 1, key = "i:" + it.id) }
        if (count > MAX_ISSUES) rows += MoreIssues(c.id, count - minOf(open.size, MAX_ISSUES), level + 1, key = "mi:" + c.id)
    }

    /**
     * Empresa de un grupo para la vista Lista, la misma del árbol: Tu organización → mi empresa dueña;
     * Relaciones → la contraparte (o su counterpartName si está pendiente); Invitado en → la anfitriona; Comunidades → ella.
     */
    fun companyName(d: BootstrapDTO, c: ConversationDTO, mine: Set<String> = myOrgIds(d)): String? {
        val w = d.workspaces.firstOrNull { it.id == c.workspaceId } ?: return null
        val p = place(w, mine)
        // Si entré a mi nombre, mi casa no es una empresa.
        return if (p.kind == Kind.ORG && d.organization(p.orgId)?.personId != null) null else p.name(d)
    }

    /**
     * Empresa para la línea pequeña bajo el nombre del grupo (1.7.1): null si no hay o si el nombre del grupo ya
     * empieza por ella («Xertify - Xertiflow» no repite «Xertify»).
     */
    fun companyLine(company: String?, group: String): String? {
        val c = company?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return if (group.trim().lowercase().startsWith(c.lowercase())) null else c
    }

    /** «{Empresa} · {Grupo}» (texto de búsqueda); si el nombre del grupo ya empieza por la empresa, no se repite. */
    fun listLabel(company: String?, group: String): String {
        val g = group.trim()
        if (company.isNullOrBlank()) return g
        return if (g.lowercase().startsWith(company.trim().lowercase())) g else company.trim() + " · " + g
    }

    /**
     * Vista Lista (1.6.4): todas las filas de grupo del árbol (sin hilos derivados) en UNA lista con el orden único
     * (fijados, mención, no leídos, actividad), con separadores «Fijados», «Sin leer» y «Recientes» (los vacíos no salen).
     * Mismo chip y plegado de asuntos que en el árbol; la búsqueda y los filtros funcionan igual.
     */
    fun buildList(
        d: BootstrapDTO, issues: Collection<IssueDTO>, query: String, wsFilter: String?, collapsed: Set<String>,
        title: (ConversationDTO) -> String, nowMs: Long = System.currentTimeMillis(), tab: Tab = Tab.ALL,
        today: String = java.time.LocalDate.now().toString(),
    ): List<Row> {
        val q = query.trim().lowercase()
        val searching = q.isNotEmpty() || tab != Tab.ALL
        val showAllIssues = q.isNotEmpty() || tab == Tab.ISSUES
        val mine = myOrgIds(d)
        val tree = ReadTree.all(d, nowMs)
        val all = groupRows(d).filter { wsFilter == null || it.workspaceId == wsFilter }
        // WhatsApp movido a Grupos (contrato 1-oct-2026): filas mezcladas con el mismo orden; no en un espacio filtrado ni en Tareas.
        val wa = if (wsFilter != null || tab == Tab.ISSUES) emptyList()
            else WaInbox.inPlace(d, WaInbox.GROUPS).filter { (tab != Tab.UNREAD || it.unread > 0) && WaInbox.matches(d, it, q) }
        if (all.isEmpty() && wa.isEmpty()) return listOf(Empty(filtered = wsFilter != null))
        val companies = all.associate { it.id to companyName(d, it, mine) }
        // La búsqueda sigue encontrando por empresa; en pantalla, el nombre arriba y la empresa abajo (1.7.1).
        val labels = all.associate { it.id to listLabel(companies[it.id], title(it)) }
        val shown = all.filter { c -> (q.isEmpty() || labels[c.id]!!.lowercase().contains(q) || matchesText(d, c, q, title)) && inTab(tab, c, issues, nowMs, tree) } + wa
        if (shown.isEmpty()) return listOf(Empty(filtered = true))
        val rows = mutableListOf<Row>()
        var block: HomeTree.Block? = null
        for (c in HomeTree.order(shown, nowMs, tree)) {
            val b = HomeTree.blockOf(c, nowMs, tree)
            if (b != block && !searching) rows += Divider(b)
            block = b
            if (WaInbox.isWa(c.id)) { rows += Group(c, 0, key = "c:" + c.id); continue }
            addGroup(rows, c, 0, null, tree[c.id]?.threads ?: 0, issues, collapsed, showAllIssues, today, company = companyLine(companies[c.id], title(c)))
        }
        return rows
    }

    fun build(
        d: BootstrapDTO, issues: Collection<IssueDTO>, query: String, wsFilter: String?, collapsed: Set<String>,
        title: (ConversationDTO) -> String, nowMs: Long = System.currentTimeMillis(), tab: Tab = Tab.ALL,
        /** Hoy (AAAA-MM-DD) para contar los vencidos. */
        today: String = java.time.LocalDate.now().toString(),
    ): List<Row> {
        val q = query.trim().lowercase()
        val searching = q.isNotEmpty() || tab != Tab.ALL
        // Buscar y el filtro Asuntos muestran los asuntos desplegados; si no, cada grupo recuerda el suyo.
        val showAllIssues = q.isNotEmpty() || tab == Tab.ISSUES
        val tree = ReadTree.all(d, nowMs)
        fun matches(c: ConversationDTO) = (q.isEmpty() || matchesText(d, c, q, title)) && inTab(tab, c, issues, nowMs, tree)
        val groupsByWs = d.conversations.filter { !it.archived && isGroup(d, it) }.groupBy { it.workspaceId!! }
        fun convsOf(w: WorkspaceDTO) = groupsByWs[w.id].orEmpty()
        val rowsByWs = groupRows(d).groupBy { it.workspaceId!! }
        fun listed(w: WorkspaceDTO) = rowsByWs[w.id].orEmpty()
        /** Globo de una cabecera plegada: chats con algo por leer ahí dentro, como el de la pestaña. */
        fun unread(spaces: List<WorkspaceDTO>) = spaces.sumOf { w -> listed(w).count { HomeTree.pendingOf(it, nowMs, tree) > 0 } }
        // Los hilos (derivadas) no se listan: viven en la barra de su chat; su no leído va como «⑂ N» en el grupo.
        val threadUnread = tree.mapValues { it.value.threads }
        val rows = mutableListOf<Row>()

        /**
         * Solo grupos y asuntos (26-sep-2026): los grupos de todos los espacios de la empresa, sin cabecera de espacio.
         * Si dos se llaman igual, «{espacio} · {grupo}» (nunca en el espacio casa).
         */
        fun addGroups(spaces: List<WorkspaceDTO>, level: Int) {
            val byWs = spaces.associateBy { it.id }
            val all = spaces.flatMap { listed(it) }
            val dup = all.groupingBy { title(it).trim().lowercase() }.eachCount().filterValues { it > 1 }.keys
            HomeTree.order(all.filter { matches(it) }, nowMs, tree).forEach { c ->
                val ws = byWs[c.workspaceId]
                val label = if (ws != null && !ws.isOrgHome && title(c).trim().lowercase() in dup) ws.name + " · " + title(c) else null
                addGroup(rows, c, level, label, threadUnread[c.id] ?: 0, issues, collapsed, showAllIssues, today)
            }
        }
        fun hasVisible(r: Relation) = r.workspaces.any { w -> listed(w).any { matches(it) } }
        fun hasGroups(r: Relation) = r.workspaces.any { listed(it).isNotEmpty() }

        // 📌 Fijados (grupos), como Inicio.
        if (wsFilter == null && !searching) {
            // WhatsApp en Grupos: en el Árbol va en su bloque «WhatsApp» arriba (no es de ninguna empresa), con el mismo orden.
            val wa = HomeTree.order(WaInbox.inPlace(d, WaInbox.GROUPS), nowMs, tree)
            if (wa.isNotEmpty()) {
                rows += Section(Kind.WHATSAPP, null, false, 0, key = "s:WHATSAPP")
                wa.forEach { rows += Group(it, 0, pinnedSection = true, key = "wc:" + it.id) }
            }
            val pinned = HomeTree.order(groupRows(d).filter { it.pinnedAt != null }, nowMs, tree)
            if (pinned.isNotEmpty()) {
                rows += Section(Kind.PINNED, null, false, 0, key = "s:PINNED")
                // Los fijados van fuera de su empresa: llevan la empresa debajo, como en la Lista.
                pinned.forEach { rows += Group(it, 0, pinnedSection = true, threadUnread = threadUnread[it.id] ?: 0, company = companyLine(companyName(d, it), title(it)), key = "pc:" + it.id) }
            }
        }

        // Un espacio sin grupos no aparece; una relación pendiente sin grupos sí.
        val all = relations(d).map { r -> r.copy(workspaces = r.workspaces.filter { wsFilter == null || it.id == wsFilter }) }
            .filter { it.workspaces.isNotEmpty() && (hasGroups(it) || it.pending) }
        val primary = d.me.primaryOrgId
        val orgOrder = d.organizations.filter { it.myRole != null }.map { it.id }.sortedBy { if (it == primary) 0 else 1 }
        fun convs(r: Relation) = r.workspaces.flatMap { convsOf(it) }

        // Tu organización · X (una por cada empresa mía, la principal primero).
        val orgSections = all.filter { it.kind == Kind.ORG }.sortedBy { r -> orgOrder.indexOf(r.id).let { if (it < 0) Int.MAX_VALUE else it } }
        for (r in orgSections) {
            if (searching && !hasVisible(r)) continue
            val k = sectionKey(Kind.ORG, r.id)
            val folded = !searching && k in collapsed
            rows += Section(Kind.ORG, r.org, folded, unread(r.workspaces), key = "s:ORG:" + r.id)
            if (!folded) addGroups(r.workspaces, 0)
        }

        // Relaciones, Comunidades e Invitado en: por no leído agregado y actividad.
        for (kind in listOf(Kind.RELATIONS, Kind.COMMUNITY, Kind.GUEST)) {
            val list = all.filter { it.kind == kind }.filter { r -> !searching || hasVisible(r) }
                .sortedWith { a, b -> HomeTree.compareRank(HomeTree.rank(convs(a), nowMs), HomeTree.rank(convs(b), nowMs)).takeIf { it != 0 } ?: a.id.compareTo(b.id) }
            if (list.isEmpty()) continue
            val sk = sectionKey(kind)
            val sFolded = !searching && sk in collapsed
            rows += Section(kind, null, sFolded, unread(list.flatMap { it.workspaces }), key = "s:" + kind.name)
            if (sFolded) continue
            for (r in list) {
                val ck = companyKey(kind, r.id)
                val folded = !searching && ck in collapsed
                rows += Company(kind, r.id, r.org, r.pendingName, r.workspaces, folded, unread(r.workspaces), key = "o:" + kind.name + ":" + r.id)
                if (!folded) addGroups(r.workspaces, 1)
            }
        }

        if (rows.none { it is Group || it is Section && it.kind != Kind.PINNED && it.kind != Kind.WHATSAPP }) return listOf(Empty(filtered = searching || wsFilter != null))
        if (searching && rows.none { it is Group }) return listOf(Empty(filtered = true))
        return rows
    }

    /** Todas las claves plegables del árbol («Plegar todo»): empresas mías y empresas de Relaciones e Invitado en. */
    fun allFoldKeys(d: BootstrapDTO): Set<String> =
        relations(d).flatMap { r ->
            val base = if (r.kind == Kind.ORG) listOf(sectionKey(Kind.ORG, r.id)) else listOf(companyKey(r.kind, r.id))
            base
        }.toSet()

    /** Claves «asuntos desplegados» de todos los grupos con asuntos activos («Mostrar todos los asuntos»). */
    fun allIssueKeys(d: BootstrapDTO, issues: Collection<IssueDTO>): Set<String> =
        groupRows(d)
            .filter { c -> if (issues.isEmpty()) c.openIssues > 0 else issues.any { it.conversationId == c.id && isActive(it) } }
            .map { issuesKey(it.id) }.toSet()

    // ---------- Acciones de los menús (Plegar todo, Expandir todo, asuntos) ----------
    /** «Plegar todo»: pliega empresas y secciones y también los asuntos de cada grupo. */
    fun foldAll(collapsed: Set<String>, d: BootstrapDTO): Set<String> = (collapsed + allFoldKeys(d)).filterNot { it.startsWith(ISSUES_PREFIX) }.toSet() + allHiddenKeys(d)
    /** «Expandir todo»: despliega empresas, secciones y los asuntos de todos los grupos. */
    fun expandAll(collapsed: Set<String>, d: BootstrapDTO, issues: Collection<IssueDTO>): Set<String> =
        collapsed.filterNot { it.startsWith("gs:") || it.startsWith("gc:") || it.startsWith(HIDDEN_PREFIX) }.toSet() + allIssueKeys(d, issues)
    fun showAllIssues(collapsed: Set<String>, d: BootstrapDTO, issues: Collection<IssueDTO>): Set<String> =
        collapsed.filterNot { it.startsWith(HIDDEN_PREFIX) }.toSet() + allIssueKeys(d, issues)
    /** «Contraer todos los asuntos»: también los que buscar o el filtro Asuntos despliegan. */
    fun hideAllIssues(collapsed: Set<String>, d: BootstrapDTO? = null): Set<String> =
        collapsed.filterNot { it.startsWith(ISSUES_PREFIX) }.toSet() + (d?.let { allHiddenKeys(it) } ?: emptySet())
    private fun allHiddenKeys(d: BootstrapDTO): Set<String> =
        groupRows(d).map { issuesHiddenKey(it.id) }.toSet()
    /** ¿Hay asuntos desplegados? (con [forced], buscando o en el filtro Asuntos). */
    fun anyIssuesShown(collapsed: Set<String>, d: BootstrapDTO, issues: Collection<IssueDTO>, forced: Boolean): Boolean =
        if (forced) allIssueKeys(d, issues).any { issuesHiddenKey(it.removePrefix(ISSUES_PREFIX)) !in collapsed } else collapsed.any { it.startsWith(ISSUES_PREFIX) }
    /** ¿Está todo plegado? (para decidir si el menú ofrece «Expandir todo»). */
    fun allFolded(collapsed: Set<String>, d: BootstrapDTO): Boolean = allFoldKeys(d).let { it.isNotEmpty() && collapsed.containsAll(it) } && collapsed.none { it.startsWith(ISSUES_PREFIX) }
}

/** Código de invitación que escribe la persona (K7QM-4XPA): acepta minúsculas, espacios y sin guion. */
object InviteCodes {
    private const val ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

    /** «k7qm 4xpa» → «K7QM-4XPA»; null si no son 8 caracteres válidos. */
    fun normalize(raw: String): String? {
        val s = raw.uppercase().filter { it in 'A'..'Z' || it in '0'..'9' }
        if (s.length != 8 || s.any { it !in ALPHABET }) return null
        return s.take(4) + "-" + s.drop(4)
    }
}

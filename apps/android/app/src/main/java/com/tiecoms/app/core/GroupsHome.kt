package com.tiecoms.app.core

/*
 * CH125 · Grupos por empresa (docs/GRUPOS.md; groups-home.ts de la web, GroupsHome.swift y CompanyProfile.swift de iOS).
 *
 * Cada grupo tiene un solo lugar: la empresa con la que es, mi empresa, «Entre varias empresas» o su comunidad. Uno entre varias
 * no es «de» ninguna, así que además se llega a él desde cada una (`also`). Las tarjetas y el perfil de cada empresa leen de aquí:
 * el número de su tarjeta es el de lo que hay adentro.
 */

/** Un grupo en la lista, con lo de sus hilos sumado (los hilos no se listan: viven en la barra del chat) y con quién es. */
data class GroupRow(
    val c: ConversationDTO,
    val tree: ReadTree.Pending = ReadTree.EMPTY,
    val who: GroupWho = GroupWho(),
    /** «{espacio} · {grupo}» si otro grupo de la misma empresa se llama igual. */
    val label: String? = null,
) {
    val id: String get() = c.id
    val isPending: Boolean get() = tree.total > 0
}

/** Chats con algo por leer, y veces que me mencionaron. */
data class GroupNews(val chats: Int = 0, val mentions: Int = 0) {
    operator fun plus(o: GroupNews) = GroupNews(chats + o.chats, mentions + o.mentions)

    companion object {
        fun of(rows: List<GroupRow>) = GroupNews(rows.count { it.isPending }, rows.sumOf { it.tree.mentions })
        /** Chats por leer en Grupos, con los de WhatsApp que están aquí: lo que dice la pestaña ([InboxCount]) y lo que marca su ✓. */
        fun unread(d: BootstrapDTO, rows: List<GroupRow>): Int = of(rows).chats + WaInbox.unreadIn(d, WaInbox.GROUPS)
    }
}

/** Una empresa, una comunidad o «Entre varias empresas», con sus grupos. */
data class GroupBox(
    /** id de la empresa, «pending:<nombre>», «community:<id>» o «shared». */
    val id: String,
    val kind: Kind,
    /** La mía, la otra o la comunidad. null en «Entre varias empresas». */
    val company: Company? = null,
    /** Donde se crea un grupo nuevo con ella, o la comunidad. null: solo coincidimos en grupos con otras empresas. */
    val space: WorkspaceDTO? = null,
    /** Allá solo soy invitado: ni creo grupos ni invito. */
    val guest: Boolean = false,
    /** Los suyos, en el orden de la bandeja; los avisos de una comunidad, primero. */
    val rows: List<GroupRow> = emptyList(),
    /** Los que comparte con otras empresas (o, si es de fuera, los de mi casa donde hay alguien suyo). */
    val also: List<GroupRow> = emptyList(),
    /** Su gente, primero con quien más grupos tengo. */
    val people: List<PersonDTO> = emptyList(),
) {
    enum class Kind { OWN, COMPANY, SHARED, COMMUNITY }

    /** Cuántos grupos hay con ella, en total. */
    val count: Int get() = rows.size + also.size
    /** Los que muestra su tarjeta. Con «Sin leer» se esconden los leídos, pero la tarjeta sigue diciendo cuántos son. */
    fun shown(unreadOnly: Boolean): List<GroupRow> = if (unreadOnly) rows.filter { it.isPending } else rows
    val news: GroupNews get() = GroupNews.of(rows) + GroupNews.of(also)
    val pinned: Boolean get() = rows.any { it.c.pinnedAt != null } || also.any { it.c.pinnedAt != null }
    /** Lo que está a mi nombre: entré sin empresa y estos grupos son míos. No hay perfil que abrir ni equipo que invitar. */
    val atMyName: Boolean get() = kind == Kind.OWN && company?.personId != null
    val canCreate: Boolean get() = kind == Kind.OWN || kind == Kind.COMPANY && !guest
    /** Traer gente de ella a la relación o, si es la mía y la administro, a mi equipo. Quien está a su nombre no tiene equipo. */
    val canInvite: Boolean get() = company?.org?.personId == null && when (kind) {
        Kind.COMPANY -> space != null && !guest
        Kind.OWN -> company?.org?.myRole == "owner" || company?.org?.myRole == "admin"
        else -> false
    }
    /** Su perfil separa sus grupos de los que solo ve mi gente. */
    val own: List<GroupRow> get() = rows.filter { it.who.inside == null }
    val inside: List<GroupRow> get() = rows.filter { it.who.inside != null }
    /** Gente que pide entrar a un grupo que administro, y grupos de la comunidad donde no estoy. */
    val requests: Int get() = space?.community?.requests ?: 0
    val more: Int get() = space?.community?.more ?: 0

    // ---------- Lo que dice su tarjeta ----------
    /** «U. de los Andes»; el de una comunidad o el de una persona va completo. */
    val name: String get() = when {
        kind == Kind.SHARED || company == null -> Companies.labels.shared
        atMyName -> Companies.labels.myGroups
        kind == Kind.COMMUNITY || company.personId != null -> company.name
        else -> Companies.short(company.name)
    }
    /** Lo que la distingue de un cliente cualquiera. */
    val tag: String? get() = Companies.labels.let { l ->
        when (kind) {
            Kind.OWN -> l.mine.takeIf { !atMyName }
            Kind.COMMUNITY -> l.community
            Kind.SHARED -> null
            Kind.COMPANY -> if (guest) l.guest else if (company?.isPending == true) l.pending else null
        }
    }
    /** Lo que se ofrece al tocar su nombre. null: no hay a dónde ir, y su nombre pliega. */
    val viewLabel: String? get() = if (kind == Kind.SHARED || atMyName) null else if (kind == Kind.COMMUNITY) Companies.labels.openCommunity else Companies.say(Companies.labels.view, name)

    /** «5 grupos · James, Valentina, Tomás»: cuántos y con quién se habla allá. */
    fun summary(d: BootstrapDTO): String {
        val l = Companies.labels
        val n = if (kind == Kind.COMMUNITY || kind == Kind.SHARED) rows.size else count
        val what = when (kind) {
            Kind.SHARED -> GroupsHome.companies(rows).joinToString(", ") { Companies.brief(it.name) }
            Kind.COMMUNITY -> {
                val members = space?.memberIds.orEmpty().toSet()
                val firms = members.mapNotNullTo(HashSet()) { Names.org(d, Names.person(d, it)?.orgId)?.id }.size
                l.persons(members.size).let { if (firms > 1) Companies.say(l.peopleOf, it, l.companies(firms)) else it }
            }
            else -> if (company?.isPending == true) l.waiting else people.take(4).joinToString(", ") { CompanySetup.firstName(it.name) }
        }
        return listOf(if (n > 0) l.groups(n) else "", what).filter { it.isNotEmpty() }.joinToString(" · ")
    }

    /** Lo mismo para TalkBack, con el nombre completo y cuánto falta por leer. */
    fun spoken(parts: List<String?> = emptyList(), news: GroupNews = this.news): String = Companies.labels.let { l ->
        val full = if (atMyName) l.myGroups else company?.name ?: l.shared
        (listOf(full, tag) + parts + listOf(l.mentioned.takeIf { news.mentions > 0 }, if (news.chats > 0) l.unread(news.chats) else null))
            .filter { !it.isNullOrEmpty() }.joinToString(", ")
    }

    // ---------- Lo que tengo con ella: su perfil ----------
    /** Dónde agendar o dejar una tarea con ella: los grupos donde puedo escribir y no soy invitado. */
    fun places(d: BootstrapDTO): List<ConversationDTO> {
        val guestIn = d.workspaces.filter { it.myRole == "guest" }.mapTo(HashSet()) { it.id }
        return (own + also).map { it.c }.filter { it.canPost && it.workspaceId !in guestIn }
    }

    /**
     * De qué salen sus reuniones y sus tareas. De la mía, solo de sus grupos: las de mi gente en otros son de otras empresas.
     * [tasks]: también cuentan las de los grupos que solo ve mi gente.
     */
    fun reach(tasks: Boolean = false): AgendaRules.Reach {
        val from = own + (if (kind == Kind.OWN) also else emptyList()) + (if (tasks) inside else emptyList())
        return AgendaRules.Reach(if (kind == Kind.OWN) emptySet() else people.mapTo(HashSet()) { it.id }, from.flatMapTo(HashSet()) { r -> r.tree.children.map { it.c.id } + r.id })
    }

    /** Las comunidades donde también está su gente. De la mía, las que organiza. */
    fun communities(d: BootstrapDTO): List<WorkspaceDTO> {
        val theirs = people.mapTo(HashSet()) { it.id }
        return d.workspaces.filter { w -> w.community != null && (w.owningOrgId == id || kind != Kind.OWN && w.memberIds.any { it in theirs }) }
    }
    /** «La organiza», «3 personas de allá» o, si es de la mía, cuánta gente tiene. */
    fun role(w: WorkspaceDTO): String = Companies.labels.let { l ->
        when {
            kind == Kind.OWN -> l.persons(w.memberIds.size)
            w.owningOrgId == id -> l.runs
            else -> people.mapTo(HashSet()) { it.id }.let { theirs -> Companies.say(l.fromIt, l.persons(w.memberIds.count { it in theirs })) }
        }
    }
}

/** Qué se ve en Grupos: todo, solo lo que falta por leer o las veces que me mencionaron. Se recuerda en el teléfono. */
enum class GroupsFilter {
    ALL, UNREAD, MENTIONS;
    companion object {
        /** Lo guardado; «Tareas», que era de las versiones anteriores, muestra todo. */
        fun of(saved: String?): GroupsFilter = entries.firstOrNull { it.name == saved } ?: ALL
    }
}

/** Un renglón de una lista de grupos: el grupo o, si tiene sus tareas a la vista, cada una. */
sealed interface GroupLine {
    /** Única en toda la pantalla: lleva la caja donde va, porque uno compartido puede salir en dos tarjetas a la vez. */
    val key: String
    /** [tasks]: las abiertas, y de esas [overdue] ya vencieron: su chip. [open]: van debajo. */
    data class Group(val row: GroupRow, val tasks: Int, val overdue: Int, val open: Boolean, override val key: String) : GroupLine
    /** [last]: ahí termina la guía que las une. */
    data class Task(val issue: IssueDTO, val last: Boolean, override val key: String) : GroupLine
    data class MoreTasks(val conversationId: String, val n: Int, override val key: String) : GroupLine
    /** «Fijados», «Sin leer» o «Recientes». */
    data class Block(val block: HomeTree.Block) : GroupLine { override val key: String get() = "b:" + block.name }
    /** Un chat de WhatsApp o un correo fijado que la persona puso en esta lista. */
    data class Wa(val chat: WaChatDTO) : GroupLine { override val key: String get() = WaInbox.key(chat) }
    data class Mail(val pin: MailPinDTO) : GroupLine { override val key: String get() = "mp:" + pin.key }

    companion object {
        /**
         * «Recientes»: los grupos y los chats de WhatsApp de esta lista en el mismo orden, con sus separadores; los correos fijados van al
         * final de «Fijados». [split] false, al buscar o al filtrar: todo seguido.
         */
        fun recent(
            rows: List<GroupRow>, wa: List<WaChatDTO>, mail: List<MailPinDTO>, tasks: Map<String, List<IssueDTO>>?, folds: Set<String>,
            query: String = "", split: Boolean = true, nowMs: Long = System.currentTimeMillis(), today: String = java.time.LocalDate.now().toString(),
        ): List<GroupLine> {
            val tree = rows.associate { it.id to it.tree }
            val groups = rows.associateBy { it.id }
            val chats = wa.associateBy { WaInbox.key(it) }
            val order = if (wa.isEmpty()) rows.map { it.c } else HomeTree.order(rows.map { it.c } + wa.map { WaInbox.asConversation(it) }, nowMs, tree)
            val blocks = order.groupBy { HomeTree.blockOf(it, nowMs, tree) }
            return HomeTree.Block.entries.flatMap { b ->
                val lines = blocks[b].orEmpty().flatMap { c -> chats[c.id]?.let { listOf(Wa(it)) } ?: list(listOf(groups.getValue(c.id)), tasks, folds, query, today = today) } +
                    if (b == HomeTree.Block.PINNED) mail.map { Mail(it) } else emptyList()
                if (split && lines.isNotEmpty()) listOf(Block(b)) + lines else lines
            }
        }


        /**
         * Bajo cada grupo van hasta tres tareas y «+N». Al buscar se abre solo el que tiene una que coincide. [tasks]:
         * [GroupsTree.openByGroup]. [folds]: lo guardado en los ajustes. [box]: la tarjeta donde van.
         */
        fun list(rows: List<GroupRow>, tasks: Map<String, List<IssueDTO>>?, folds: Set<String>, query: String = "", box: String = "", today: String = java.time.LocalDate.now().toString()): List<GroupLine> = buildList {
            val q = QuickSearch.fold(query.trim())
            for (r in rows) {
                val all = tasks?.get(r.id).orEmpty()
                val hits = if (q.isEmpty()) emptyList() else all.filter { q in QuickSearch.fold(it.title) }
                val shown = hits.ifEmpty { if (GroupsTree.issuesKey(r.id) in folds) all else emptyList() }
                // Sin las tareas todavía, el chip usa la cuenta del servidor.
                add(Group(r, if (tasks == null) r.c.openIssues else all.size, all.count { it.dueDate != null && it.dueDate < today }, shown.isNotEmpty(), "$box|${r.id}"))
                shown.take(GroupsTree.MAX_ISSUES).forEachIndexed { i, t -> add(Task(t, i == shown.lastIndex, "$box|i:${t.id}")) }
                if (shown.size > GroupsTree.MAX_ISSUES) add(MoreTasks(r.id, shown.size - GroupsTree.MAX_ISSUES, "$box|more:${r.id}"))
            }
        }
    }
}

/** Un renglón de la tarjeta de una empresa: entre todos la dibujan. */
sealed interface CardPart {
    val key: String
    /** [news]: lo que falta por leer ahí. [foldable]: con «Sin leer» se ve todo lo que falta, así que no se pliega. */
    data class Head(val box: GroupBox, val news: GroupNews, val folded: Boolean, val foldable: Boolean) : CardPart { override val key: String get() = "card|" + box.id }
    /** [brief]: ya se sabe con quién es; en «Entre varias empresas», cada fila lo dice. */
    data class Line(val line: GroupLine, val company: Company?, val brief: Boolean) : CardPart { override val key: String get() = line.key }
    /** «2 personas piden entrar» y «Explorar 3 grupos más», en una comunidad. */
    data class Asks(val box: GroupBox) : CardPart { override val key: String get() = "asks|" + box.id }
    data class More(val box: GroupBox) : CardPart { override val key: String get() = "more|" + box.id }
    /** Sin grupos todavía: crear el primero. */
    data class First(val box: GroupBox) : CardPart { override val key: String get() = "first|" + box.id }
    /** «2 más con otras empresas»: tienen su tarjeta, pero desde aquí también se llega a ellos. */
    data class Also(val box: GroupBox, val open: Boolean) : CardPart { override val key: String get() = "also|" + box.id }

    companion object {
        /** La tarjeta de [box] con lo que está plegado y, con [unreadOnly], solo con lo que falta por leer. */
        fun of(box: GroupBox, tasks: Map<String, List<IssueDTO>>?, folds: Set<String>, unreadOnly: Boolean = false, today: String = java.time.LocalDate.now().toString()): List<CardPart> = buildList {
            val folded = !unreadOnly && CardFolds.card(box.id) in folds
            add(Head(box, if (unreadOnly) GroupNews.of(box.rows) else box.news, folded, !unreadOnly))
            if (folded) return@buildList
            val brief = box.kind != GroupBox.Kind.SHARED
            fun lines(rows: List<GroupRow>, where: String, brief: Boolean) = GroupLine.list(rows, tasks, folds, box = where, today = today).map { Line(it, if (brief) box.company else null, brief) }
            if (!unreadOnly && box.requests > 0) add(Asks(box))
            addAll(lines(box.shown(unreadOnly), box.id, brief))
            if (unreadOnly) return@buildList
            if (box.more > 0) add(More(box))
            if (box.count == 0 && box.canCreate) add(First(box))
            if (box.also.isNotEmpty()) {
                val open = CardFolds.also(box.id) in folds
                add(Also(box, open))
                if (open) addAll(lines(box.also, box.id, true))
            }
        }
    }
}

/**
 * Qué está plegado, con lo que ya se guarda en los ajustes: las tarjetas y las que muestran los grupos que comparten con otras
 * empresas. Las tareas de un grupo siguen con su clave ([GroupsTree.issuesKey]).
 */
object CardFolds {
    private const val CARD = "org:"
    private const val ALSO = "also:"
    fun card(box: String) = CARD + box
    fun also(box: String) = ALSO + box
    fun fold(keys: Set<String>, boxes: List<String>): Set<String> = keys + boxes.map { card(it) }
    /** También cierra lo que se abrió de más en cada tarjeta: quedan como al empezar. */
    fun unfold(keys: Set<String>): Set<String> = keys.filterNotTo(LinkedHashSet()) { it.startsWith(CARD) || it.startsWith(ALSO) }
}

data class GroupsHome(
    val own: List<GroupBox> = emptyList(),
    val companies: List<GroupBox> = emptyList(),
    /** «Entre varias empresas». */
    val several: GroupBox? = null,
    val communities: List<GroupBox> = emptyList(),
) {
    /** Todas, en el orden en que se ven. Mi empresa va primero, salvo que aún no tenga grupos: ahí solo invita a crear uno. */
    val all: List<GroupBox> get() = own.filter { it.count > 0 } + companies + listOfNotNull(several) + communities + own.filter { it.count == 0 }
    /** «4 empresas»: alguien a su nombre tiene su tarjeta, pero no es una empresa. */
    val companyCount: Int get() = companies.count { it.company?.personId == null }
    fun box(id: String): GroupBox? = own.firstOrNull { it.id == id } ?: companies.firstOrNull { it.id == id } ?: communities.firstOrNull { it.id == id } ?: several?.takeIf { it.id == id }

    /**
     * Las tarjetas de «Por empresa». Una empresa con la que solo coincido en grupos de varias no gasta tarjeta: se llega tocando su
     * nombre. [unreadOnly]: solo las que tienen algo por leer.
     */
    fun cards(unreadOnly: Boolean = false): List<GroupBox> =
        if (unreadOnly) all.filter { b -> b.rows.any { it.isPending } } else all.filter { it.kind != GroupBox.Kind.COMPANY || it.rows.isNotEmpty() || it.company?.isPending == true }

    /**
     * La caja con la que se arma el perfil de una empresa. Una con la que no comparto ningún grupo (solo un directo, o alguien de
     * una comunidad) también lo tiene, sin grupos. null: ya no la conozco, o no es una empresa (una comunidad tiene su página y
     * quien está a su nombre, su ficha).
     */
    fun company(d: BootstrapDTO, id: String): GroupBox? {
        val b = box(id) ?: d.organization(id)?.let { GroupBox(id, if (it.myRole != null) GroupBox.Kind.OWN else GroupBox.Kind.COMPANY, Company(it), people = people(d)[id].orEmpty()) }
        return b?.takeIf { (it.kind == GroupBox.Kind.OWN || it.kind == GroupBox.Kind.COMPANY) && it.company?.personId == null }
    }

    /** Una caja mientras se arma. */
    private class Draft(val id: String, val kind: GroupBox.Kind, val company: Company?, val people: List<PersonDTO> = emptyList()) {
        var space: WorkspaceDTO? = null
        var guest = false
        val rows = ArrayList<GroupRow>()
        val also = ArrayList<GroupRow>()
        fun done(): GroupBox {
            // Los avisos de una comunidad van primero.
            val news = space?.community?.announcementsId?.let { id -> rows.indexOfFirst { it.id == id } } ?: -1
            return GroupBox(id, kind, company, space, guest, if (news > 0) listOf(rows[news]) + rows.filterIndexed { i, _ -> i != news } else rows, also, people)
        }
    }

    companion object {
        const val SHARED = "shared"

        /** El lugar de un grupo y desde qué otras empresas también se llega a él. */
        fun spot(who: GroupWho): Pair<String, List<String>> {
            who.community?.let { return it.id to emptyList() }
            val others = who.others.map { it.id }
            if (others.size > 1) return SHARED to (if (who.own) listOf(who.place) + others else others)
            // Un grupo de mi casa con alguien de fuera sigue siendo de mi casa.
            if (who.own) return who.place to others
            return (if (who.inside != null) who.place else others.firstOrNull() ?: who.place) to emptyList()
        }

        /** La gente de cada empresa: primero con quien más grupos comparto. */
        fun people(d: BootstrapDTO): Map<String, List<PersonDTO>> {
            val together = HashMap<String, Int>()
            for (c in d.conversations) if (c.workspaceId != null) for (m in c.memberIds) together[m] = (together[m] ?: 0) + 1
            val by = Companies.byName()
            return d.people.filter { it.kind == "human" && it.id != d.me.id && it.orgId != null }.groupBy { it.orgId!! }
                .mapValues { (_, list) -> list.sortedWith(compareByDescending<PersonDTO> { together[it.id] ?: 0 }.thenComparing { a, b -> by.compare(a.name, b.name) }.thenBy { it.id }) }
        }

        /** Todos mis grupos en el orden de la bandeja, de cualquier espacio. [archived]: también los archivados, que solo se encuentran al buscar. */
        fun rows(d: BootstrapDTO, title: (ConversationDTO) -> String, nowMs: Long = System.currentTimeMillis(), archived: Boolean = false): List<GroupRow> {
            val tree = ReadTree.all(d, nowMs)
            val index = Companies.index(d)
            val spaces = d.workspaces.associateBy { it.id }
            val rows = HomeTree.order(GroupsTree.groupRows(d) + if (archived) GroupsTree.archived(d, groups = true) else emptyList(), nowMs, tree)
                .map { GroupRow(it, tree[it.id] ?: ReadTree.EMPTY, index.who(it)) }
            // Dos grupos de la misma empresa con el mismo nombre: «{espacio} · {grupo}» (nunca en el espacio casa).
            fun name(r: GroupRow) = r.who.place + "|" + title(r.c).trim().lowercase()
            val times = rows.groupingBy { name(it) }.eachCount()
            return rows.map { r -> spaces[r.c.workspaceId]?.takeIf { !it.isOrgHome && times.getValue(name(r)) > 1 }?.let { r.copy(label = "${it.name} · ${title(r.c)}") } ?: r }
        }

        /** Los que responden a lo escrito: por su nombre, su espacio, su empresa o alguien que esté adentro (yo no cuento: estoy en todos). */
        fun search(d: BootstrapDTO, rows: List<GroupRow>, query: String, title: (ConversationDTO) -> String): List<GroupRow> {
            val q = QuickSearch.fold(query.trim())
            if (q.isEmpty()) return rows
            fun hit(s: String?) = s != null && q in QuickSearch.fold(s)
            val people = d.people.filter { it.id != d.me.id && hit(it.name) }.mapTo(HashSet()) { it.id }
            val spaces = d.workspaces.filter { w -> hit(w.name) || hit(w.counterpartName) || w.community == null && hit(HomeTree.counterpartOrg(d, w)?.name) }.mapTo(HashSet()) { it.id }
            return rows.filter { r -> r.c.workspaceId in spaces || hit(title(r.c)) || r.who.others.any { hit(it.name) } || r.c.memberIds.any { it in people } }
        }

        /**
         * [rows]: todos mis grupos, ya ordenados. [before]: lo anterior. Una empresa donde no cambió nada conserva su objeto, y su
         * tarjeta no se vuelve a pintar.
         */
        fun build(d: BootstrapDTO, rows: List<GroupRow>, people: Map<String, List<PersonDTO>> = people(d), before: GroupsHome? = null): GroupsHome {
            val mine = GroupsTree.myOrgIds(d)
            val main = d.organizations.filter { it.id in mine }.let { l -> l.firstOrNull { it.id == d.me.primaryOrgId } ?: l.firstOrNull() }
            val boxes = LinkedHashMap<String, Draft>()
            fun company(id: String, name: String): Draft = boxes.getOrPut(id) {
                Draft(id, if (id in mine) GroupBox.Kind.OWN else GroupBox.Kind.COMPANY, d.organization(id)?.let { Company(it) } ?: Company(id, name), people[id].orEmpty())
            }
            // Mi empresa siempre está, aunque aún no tenga grupos; las demás mías, y lo que está a mi nombre, cuando los tengan.
            if (main != null && main.personId == null) company(main.id, main.name)
            for (r in rows) {
                val (home, also) = spot(r.who)
                val name = r.who.home?.name.orEmpty()
                when {
                    r.who.community != null -> boxes.getOrPut(home) { Draft(home, GroupBox.Kind.COMMUNITY, r.who.community) }
                    home == SHARED -> boxes.getOrPut(home) { Draft(home, GroupBox.Kind.SHARED, null) }
                    // Un grupo cuyo espacio no me llegó no se pierde: queda en mi empresa.
                    else -> company(home.ifEmpty { main?.id.orEmpty() }, name)
                }.rows += r
                for (id in also) company(id, name).also += r
            }
            // Dónde se crea un grupo con cada una, y lo que se ve aunque no tenga grupos: la relación que espera a la otra empresa y la comunidad.
            for (w in d.workspaces) {
                val p = GroupsTree.place(w, mine)
                val id = p.companyId
                when (p.kind) {
                    GroupsTree.Kind.COMMUNITY -> boxes.getOrPut(id) { Draft(id, GroupBox.Kind.COMMUNITY, Company(w)) }.space = w
                    GroupsTree.Kind.GUEST -> boxes[id]?.let { if (it.kind == GroupBox.Kind.COMPANY && it.space == null) { it.space = w; it.guest = true } }
                    else -> (if (p.pendingName != null) company(id, p.pendingName) else boxes[id])?.let { if (it.space == null || it.guest || w.isOrgHome) { it.space = w; it.guest = false } }
                }
            }

            // El orden no baila: con algo fijado, las que más grupos tienen y por nombre. Lo nuevo lo dicen los contadores.
            val done = boxes.values.map { draft -> draft.done().let { now -> before?.box(now.id)?.takeIf { it == now } ?: now } }
            val by = Companies.byName()
            fun sorted(kind: GroupBox.Kind, bySize: Boolean = true, first: (GroupBox) -> Boolean) = done.filter { it.kind == kind }
                .sortedWith(compareByDescending<GroupBox> { first(it) }.thenByDescending { if (bySize) it.count else 0 }.thenComparing { a, b -> by.compare(a.company?.name.orEmpty(), b.company?.name.orEmpty()) }.thenBy { it.id })
            return GroupsHome(sorted(GroupBox.Kind.OWN) { it.id == main?.id }, sorted(GroupBox.Kind.COMPANY) { it.pinned },
                done.firstOrNull { it.id == SHARED }, sorted(GroupBox.Kind.COMMUNITY, bySize = false) { it.pinned })
        }

        /** Las empresas que hay en unos grupos, sin repetir y en el orden en que aparecen. */
        fun companies(rows: List<GroupRow>, except: String? = null): List<Company> = rows.flatMap { it.who.others }.filter { it.id != except }.distinctBy { it.id }
        /** ¿En todos hay más de una empresa además de la mía? */
        fun allShared(rows: List<GroupRow>): Boolean = rows.all { it.who.others.size > 1 }
    }
}

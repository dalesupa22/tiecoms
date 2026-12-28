package com.tiecoms.app.core

import java.text.Collator
import java.text.Normalizer
import java.util.Locale

/** Nombres visibles, iguales en web, iOS y Android. */
object Names {
    /**
     * Textos que dependen del idioma y se usan desde código puro (títulos de chats grupales).
     * La app los fija al arrancar con los recursos; por defecto, español.
     */
    data class Labels(val groupChat: String = "Chat grupal", val andMore: String = "y %1\$d más", val sideName: String = "Sidechat · %1\$s",
                      /** El directo conmigo mismo (docs/GG-CHAT.md). */
                      val self: String = "Tú")

    /** Sidechats viejos se llamaban «Consulta · …»: se muestran como «Sidechat · …» (side.defaultName). */
    val OLD_SIDE_PREFIXES = listOf("Consulta · ", "Consulta lateral · ", "Side conversation · ")
    fun sideName(name: String, labels: Labels): String =
        OLD_SIDE_PREFIXES.firstOrNull { name.startsWith(it) }?.let { labels.sideName.replace("%1\$s", name.removePrefix(it)) } ?: name
    @Volatile var labels = Labels()

    /** CH035: índice de personas por id para la última lista vista (misma instancia); antes era una búsqueda lineal por burbuja. */
    @Volatile private var peopleIndex: Pair<List<PersonDTO>, Map<String, PersonDTO>>? = null
    private fun byId(people: List<PersonDTO>): Map<String, PersonDTO> {
        peopleIndex?.let { (list, map) -> if (list === people) return map }
        val map = HashMap<String, PersonDTO>(people.size * 2)
        for (p in people) if (p.id !in map) map[p.id] = p
        peopleIndex = people to map
        return map
    }

    fun person(data: BootstrapDTO?, id: String): PersonDTO? = data?.people?.let { byId(it)[id] }?.let { p ->
        // gg siempre se llama «gg» (docs/GG-CHAT.md).
        if (Gg.isGg(p.id, data)) p.copy(name = Gg.NAME, kind = "agent") else p
    } ?: if (Gg.isGg(id, data)) PersonDTO(id = id, name = Gg.NAME, kind = "agent") else null
    /** Una empresa. Quien entró a su nombre no tiene ninguna, aunque por dentro lleve un espacio propio ([BootstrapDTO.organization]). */
    fun org(data: BootstrapDTO?, id: String?): OrganizationDTO? = data?.organization(id)?.takeIf { it.personId == null }
    /** La que escribió en su perfil alguien que aquí no tiene ninguna: nadie la ha comprobado, así que su ficha dice que lo dice («Dice ser de…»). */
    fun saysFrom(data: BootstrapDTO?, p: PersonDTO): String? = p.company?.trim()?.takeIf { it.isNotEmpty() && org(data, p.orgId) == null }

    fun otherInDirect(c: ConversationDTO, data: BootstrapDTO?): PersonDTO? {
        val me = data?.me?.id
        return c.memberIds.firstOrNull { it != me }?.let { person(data, it) }
    }

    /** Personas del chat distintas de mí (caritas apiladas). */
    fun others(c: ConversationDTO, data: BootstrapDTO?): List<PersonDTO> {
        val me = data?.me?.id
        return c.memberIds.filter { it != me }.mapNotNull { person(data, it) }
    }

    /** group → name; internal → name (con candado en la interfaz); direct → la otra persona; multi → name o primeros nombres. */
    fun conversationTitle(c: ConversationDTO, data: BootstrapDTO?, internalFallback: String, directFallback: String, labels: Labels = this.labels): String {
        val t = when (c.kind) {
            "direct" -> if (Gg.isSelfChat(c, data)) labels.self else otherInDirect(c, data)?.name ?: c.name ?: directFallback
            "internal" -> c.name?.takeIf { it.isNotBlank() } ?: internalFallback
            "multi" -> c.name?.takeIf { it.isNotBlank() } ?: multiTitle(c, data, labels)
            else -> c.name?.takeIf { it.isNotBlank() } ?: directFallback
        }
        return if (c.isSide) sideName(t, labels) else t
    }

    /**
     * Título de las notificaciones: «Empresa - Grupo» (p. ej. «Xertify - General») para las conversaciones de un
     * espacio; directos y chats grupales (y sus sidechats) llevan su título de siempre. La empresa es la misma que
     * en el árbol de Grupos (GroupsTree.place / placeWorkspace de la web): tercero → la anfitriona; si no, una empresa
     * del espacio que no es mía; si no, la relación pendiente (counterpartName); si no, la dueña (la mía). Un grupo de una
     * comunidad se nombra con ella, igual que en el push.
     *
     * Con gente de fuera manda quién está adentro (CH125), como en la lista y en el push (groupLabels): «Los Andes + Rosario - Comité».
     */
    fun notificationTitle(c: ConversationDTO, data: BootstrapDTO?, internalFallback: String, directFallback: String, labels: Labels = this.labels): String {
        val title = conversationTitle(c, data, internalFallback, directFallback, labels)
        return (insideOf(c, data) ?: companyOf(c, data))?.let { "$it - $title" } ?: title
    }

    /** Las empresas de fuera que hay en un grupo, para el título de un aviso; una sola va completa. Quien está a su nombre no es una empresa: cuenta solo si el grupo es con esa persona. */
    private fun insideOf(c: ConversationDTO, data: BootstrapDTO?): String? {
        if (data == null || c.isChat || data.workspaces.none { it.id == c.workspaceId }) return null
        val who = Companies.who(data, c)
        if (who.community != null) return null
        val inside = who.others.filter { it.personId == null || it.id == who.home?.id }
        return if (inside.size > 1) Companies.plus(inside.map { it.name }) else inside.firstOrNull()?.name
    }

    /**
     * Dónde es una reunión, para sus avisos locales: «Empresa - Grupo» si la conversación es de un espacio;
     * null en directos y chats grupales (no se inventa un grupo).
     */
    fun meetingPlace(c: ConversationDTO?, data: BootstrapDTO?, internalFallback: String, directFallback: String): String? =
        c?.takeIf { !it.isChat && data?.workspaces?.any { w -> w.id == it.workspaceId } == true }?.let { notificationTitle(it, data, internalFallback, directFallback) }

    /** Empresa o comunidad que va delante del grupo en las notificaciones; null si no es de un espacio conocido o es de los que hice a mi nombre. */
    fun companyOf(c: ConversationDTO, data: BootstrapDTO?): String? {
        if (data == null || c.isChat || c.workspaceId == null) return null
        return GroupsTree.companyName(data, c)
    }

    /** 1.7.1: empresa de la otra persona en un directo 1:1 (línea pequeña bajo su nombre); null si no se sabe. */
    fun directCompany(c: ConversationDTO, data: BootstrapDTO?): String? =
        if (c.kind != "direct") null else org(data, otherInDirect(c, data)?.orgId)?.name?.trim()?.takeIf { it.isNotEmpty() }

    /** Línea de empresa bajo el título de una fila (búsqueda, encabezado): grupo → su empresa sin repetir; 1:1 → la de la persona. */
    fun rowCompany(c: ConversationDTO, data: BootstrapDTO?, internalFallback: String, directFallback: String): String? = when {
        c.isSide -> null
        c.kind == "direct" -> directCompany(c, data)
        c.kind == "multi" -> multiCompanies(c, data)
        c.isChat -> null
        else -> GroupsTree.companyLine(companyOf(c, data), conversationTitle(c, data, internalFallback, directFallback))
    }

    /**
     * Chat de varias personas (web quick-search companyOf): sus empresas sin repetir, primero las de los demás, unidas con
     * « · », y «+N» si son más de dos («Estudio Norte · Xertify»).
     */
    fun multiCompanies(c: ConversationDTO, data: BootstrapDTO?): String? {
        val me = data?.me?.id ?: return null
        val names = mutableListOf<String>()
        for (id in c.memberIds.filter { it != me } + me) {
            val orgId = if (id == me) person(data, me)?.orgId ?: data.me.primaryOrgId else person(data, id)?.orgId
            val n = org(data, orgId)?.name?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            if (n !in names) names += n
        }
        if (names.isEmpty()) return null
        return if (names.size > 2) names.take(2).joinToString(" · ") + " +${names.size - 2}" else names.joinToString(" · ")
    }

    /** Chat grupal sin nombre: primeros nombres de los demás («Mateo, Ana, Laura y 2 más»). */
    fun multiTitle(c: ConversationDTO, data: BootstrapDTO?, labels: Labels = this.labels): String {
        val names = others(c, data).mapNotNull { p -> p.name.trim().split(Regex("\\s+")).firstOrNull()?.takeIf { it.isNotEmpty() } }
        if (names.isEmpty()) return labels.groupChat
        if (names.size > 3) return names.take(3).joinToString(", ") + " " + String.format(Locale.getDefault(), labels.andMore, names.size - 3)
        return names.joinToString(", ")
    }

    /** Empresas de los participantes, en orden de aparición. */
    fun participantOrgs(c: ConversationDTO, data: BootstrapDTO?): List<OrganizationDTO> =
        c.memberIds.mapNotNull { person(data, it)?.orgId }.distinct().mapNotNull { org(data, it) }

    /** Subtítulo de un chat grupal: «Chat grupal · Acme, Beta» (hasta 3 empresas). */
    fun multiSubtitle(c: ConversationDTO, data: BootstrapDTO?, labels: Labels = this.labels): String =
        listOf(labels.groupChat, participantOrgs(c, data).take(3).joinToString(", ") { it.name }).filter { it.isNotBlank() }.joinToString(" · ")

    /** «cargo · área» de una persona (vacío si no tiene ninguno). */
    fun roleLine(p: PersonDTO): String = listOfNotNull(p.title, p.area).filter { it.isNotBlank() }.joinToString(" · ")

    /** Personas agrupadas por empresa para elegir en un chat nuevo. [key] = id de la empresa, [GUESTS] o [ALONE]. */
    data class OrgGroup(val key: String, val org: OrganizationDTO?, val isMine: Boolean, val people: List<PersonDTO>)
    const val GUESTS = "_guests"
    /** Personas que están a su nombre, sin empresa. */
    const val ALONE = "_alone"

    private fun fold(s: String): String =
        Normalizer.normalize(s, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase(Locale.ROOT)

    /**
     * Personas para un chat nuevo (PeoplePicker de la web): solo humanas, sin mí ni [exclude], filtradas por
     * nombre, cargo, área o empresa (sin tildes ni mayúsculas) y agrupadas: primero mi empresa, luego las demás
     * por nombre y al final los terceros (sin empresa conocida) y quienes están a su nombre.
     */
    fun peopleByOrg(data: BootstrapDTO, query: String, exclude: Set<String> = emptySet()): List<OrgGroup> {
        val q = fold(query.trim())
        val coll = Collator.getInstance(Locale.getDefault()).apply { strength = Collator.PRIMARY }
        val people = data.people
            .filter { it.kind == "human" && it.id != data.me.id && it.id !in exclude }
            .filter { p -> q.isEmpty() || listOfNotNull(p.name, p.title, p.area, org(data, p.orgId)?.name).any { fold(it).contains(q) } }
            .sortedWith { a, b -> coll.compare(a.name, b.name) }
        val groups = LinkedHashMap<String, MutableList<PersonDTO>>()
        for (p in people) {
            // Con una empresa que no conozco sigue siendo tercero; sin ninguna, está a su nombre.
            val k = p.orgId?.takeIf { org(data, it) != null } ?: if (p.guest || p.orgId != null && data.organization(p.orgId) == null) GUESTS else ALONE
            groups.getOrPut(k) { mutableListOf() }.add(p)
        }
        val mine = data.me.primaryOrgId
        fun last(g: OrgGroup) = when (g.key) { ALONE -> 2; GUESTS -> 1; else -> 0 }
        return groups.map { (k, list) -> OrgGroup(k, org(data, k), k == mine, list) }
            .sortedWith { a, b ->
                when {
                    a.isMine != b.isMine -> if (a.isMine) -1 else 1
                    last(a) != last(b) -> last(a) - last(b)
                    else -> coll.compare(a.org?.name ?: "", b.org?.name ?: "")
                }
            }
    }

    /** Empresas involucradas en un chat nuevo: la mía y las de las personas elegidas, sin repetir. */
    fun chatOrgs(data: BootstrapDTO, picked: List<String>): List<OrganizationDTO> =
        (listOf(data.me.primaryOrgId) + picked.map { person(data, it)?.orgId }).filterNotNull().distinct().mapNotNull { org(data, it) }

    fun initials(name: String): String =
        name.split(' ', '-', '.').filter { it.isNotBlank() }.take(2).joinToString("") { it.first().uppercase() }.ifEmpty { "?" }
}

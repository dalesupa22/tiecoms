package com.tiecoms.app.core

/** CH125 · Info del grupo: quién puede cambiar su nombre y su foto, y en qué orden salen los participantes. */
object GroupInfo {
    /** La regla del servidor (groupPhotoAccess): puedo escribir y, si no es un chat grupal, lo administro. Los directos no tienen foto propia. */
    fun canEditFace(c: ConversationDTO): Boolean = c.kind != "direct" && c.canPost && (c.kind == "multi" || c.canManage)

    /** Yo primero; luego quienes administran, el resto por nombre, los terceros y al final los bots. */
    fun people(d: BootstrapDTO, c: ConversationDTO): List<PersonDTO> = c.memberIds.distinct().mapNotNull { Names.person(d, it) }.sortedWith(
        compareBy<PersonDTO> { p -> when {
            p.id == d.me.id -> 0
            GroupAdmins.isBot(p) -> 4
            p.guest -> 3
            GroupAdmins.isAdmin(c, p.id) -> 1
            else -> 2
        } }.thenBy { QuickSearch.fold(it.name) }.thenBy { it.id })

    /** La gente de una empresa. [org]: null, quien no tiene o está a su nombre. */
    data class Side(val org: OrganizationDTO?, val people: List<PersonDTO>)
    /** Los participantes por empresa: la mía, las demás por nombre y al final quien no tiene. Cada una conserva el orden de [people]. */
    fun byCompany(d: BootstrapDTO, people: List<PersonDTO>): List<Side> = people.groupBy { Names.org(d, it.orgId)?.id }.map { (id, all) -> Side(id?.let { Names.org(d, it) }, all) }
        .sortedWith(compareBy({ when (it.org?.id) { null -> 2; d.me.primaryOrgId -> 0; else -> 1 } }, { QuickSearch.fold(it.org?.name.orEmpty()) }))
    /** Las primeras [n] personas de esa lista. */
    fun first(sides: List<Side>, n: Int): List<Side> { var room = n; return sides.mapNotNull { s -> s.people.take(room).takeIf { it.isNotEmpty() }?.let { room -= it.size; Side(s.org, it) } } }

    /** Con más gente que esta sale el buscador. */
    const val SEARCH_FROM = 9
    /** Por nombre, rol en el grupo, cargo, área o empresa; sin importar tildes ni mayúsculas. */
    fun find(d: BootstrapDTO, c: ConversationDTO, people: List<PersonDTO>, query: String): List<PersonDTO> {
        val q = QuickSearch.fold(query.trim())
        if (q.isEmpty()) return people
        return people.filter { p -> listOfNotNull(p.name, MemberTags.of(c, p.id), p.title, p.area, p.company, Names.org(d, p.orgId)?.name).any { QuickSearch.fold(it).contains(q) } }
    }
}

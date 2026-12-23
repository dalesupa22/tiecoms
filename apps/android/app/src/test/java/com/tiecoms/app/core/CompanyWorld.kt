package com.tiecoms.app.core

import org.junit.rules.ExternalResource
import java.io.File
import java.lang.reflect.Modifier
import java.util.Locale

/**
 * CH125 · El mundo de las pruebas de Grupos por empresa (el mismo de apps/web/test/groups-home.test.ts y GroupsHomeTests.swift):
 * Xertify con grupos propios, con Los Andes, entre varias empresas y en una comunidad.
 */
internal object CompanyWorld {
    fun org(id: String, name: String, mine: Boolean = false) = OrganizationDTO(id = id, name = name, colorBg = "#dcd0f2", colorFg = "#3b2a5a", myRole = if (mine) "owner" else null)
    fun person(id: String, org: String?, kind: String = "human", name: String = id) = PersonDTO(id = id, name = name, kind = kind, orgId = org)
    fun space(id: String, vararg orgs: String, people: List<String> = emptyList(), role: String = "member", home: Boolean = false, pending: String? = null, community: CommunityInfoDTO? = null) =
        WorkspaceDTO(id = id, name = id, owningOrgId = orgs[0], organizationIds = orgs.toList(), memberIds = people, myRole = role, isOrgHome = home, counterpartName = pending, community = community)
    /** [who]: quiénes están adentro, separados por espacios. */
    fun chat(id: String, space: String?, who: String, kind: String = "group", unread: Int = 0, at: String = "2026-12-20T10:00:00Z", pinned: String? = null, access: String? = null, mentions: Int = 0) =
        ConversationDTO(id = id, workspaceId = space, kind = kind, name = id, memberIds = who.split(" "), lastMessageSeq = 5, lastReadSeq = 5, unread = unread, unreadMentions = mentions, lastMessageAt = at,
            pinnedAt = pinned, communityAccess = access, internalOrgId = if (kind == "internal") "x" else null)

    fun spaces(community: CommunityInfoDTO = CommunityInfoDTO(), people: List<String> = emptyList()) = listOf(
        space("casa", "x", home = true), space("rel", "x", "andes"), space("rel-2", "x", "andes"), space("rel-ros", "x", "ros"), space("espera", "x", pending = "Nestlé"),
        space("red", "x", "andes", "ros", people = people, community = community))
    val organizations = listOf(org("x", "Xertify"), org("andes", "Universidad de los Andes"), org("ros", "Universidad del Rosario"), org("kig", "Kiggu"))
    val people = listOf(person("danny", "x"), person("ana", "x"), person("james", "andes"), person("vale", "andes"), person("camila", "ros"), person("moni", "kig"))
    /** [me] y [mine]: quién mira, y desde qué empresa. */
    fun world(vararg chats: ConversationDTO, spaces: List<WorkspaceDTO> = spaces(), me: String = "danny", mine: String = "x") = BootstrapDTO(
        me = UserDTO(id = me, name = me, primaryOrgId = mine), organizations = organizations.map { if (it.id == mine) it.copy(myRole = "owner") else it }, people = people, workspaces = spaces, conversations = chats.toList())

    fun title(d: BootstrapDTO): (ConversationDTO) -> String = { Names.conversationTitle(it, d, "Interno", "Chat") }
    fun rows(d: BootstrapDTO) = GroupsHome.rows(d, title(d), NOW)
    fun build(d: BootstrapDTO, before: GroupsHome? = null) = GroupsHome.build(d, rows(d), before = before)
    fun ids(rows: List<GroupRow>?) = rows.orEmpty().joinToString(", ") { it.id }
    fun name(b: GroupBox) = b.company?.name ?: "varias"
    /** «empresa [sus grupos] +[los que comparte con otras]» de cada tarjeta, en orden. */
    fun draw(d: BootstrapDTO, unreadOnly: Boolean = false) = build(d).cards(unreadOnly).map { "${name(it)} [${ids(it.shown(unreadOnly))}]" + if (it.also.isEmpty()) "" else " +[${ids(it.also)}]" }

    val NOW: Long = java.time.Instant.parse("2026-12-22T15:00:00Z").toEpochMilli()
}

/** Las pruebas de textos corren en español sin importar el idioma del equipo; [inEnglish] las pasa un momento a inglés, con los textos de los recursos. */
class InSpanish : ExternalResource() {
    private lateinit var was: Locale
    override fun before() { was = Locale.getDefault(); Locale.setDefault(Locale.forLanguageTag("es-CO")); Companies.labels = Companies.Labels() }
    override fun after() { Locale.setDefault(was); Companies.labels = Companies.Labels() }
}

internal fun <T> inEnglish(body: () -> T): T {
    val locale = Locale.getDefault(); val labels = Companies.labels
    Locale.setDefault(Locale.US); Companies.labels = ResLabels.load("values")
    try { return body() } finally { Locale.setDefault(locale); Companies.labels = labels }
}

/** Las etiquetas de core como las arma `platform/CoreLabels`, leídas de los recursos de verdad: si una no se carga, aquí se cae. */
internal object ResLabels {
    private val source = File("src/main/java/com/tiecoms/app/platform/CoreLabels.kt").readText().substringAfter("Companies.Labels(")
    fun texts(dir: String): Map<String, String> = File("src/main/res/$dir").listFiles { f -> f.name.endsWith(".xml") }!!
        .flatMap { f -> Regex("<string name=\"([^\"]+)\"[^>]*>(.*?)</string>", RegexOption.DOT_MATCHES_ALL).findAll(f.readText()).map { it.groupValues[1] to it.groupValues[2] }.toList() }.toMap()

    fun load(dir: String): Companies.Labels {
        val t = texts(dir)
        val id = "s\\(R\\.string\\.(\\w+)\\)"
        fun find(pattern: String) = Regex(pattern).findAll(source).map { it.groupValues }
        val one = find("(\\w+) = $id").associate { it[1] to t.getValue(it[2]) }
        val words = find("(\\w+) = Companies\\.Words\\($id, $id\\)").associate { it[1] to Companies.Words(t.getValue(it[2]), t.getValue(it[3])) }
        val papers = find("\"(\\w+)\" to $id").associate { it[1] to t.getValue(it[2]) }
        val fields = Companies.Labels::class.java.declaredFields.filter { !Modifier.isStatic(it.modifiers) }.map { it.name }
        val args = fields.map { f -> if (f == "papers") papers else one[f] ?: words[f] ?: error("CoreLabels no carga «$f»") }
        return Companies.Labels::class.java.declaredConstructors.first { it.parameterCount == fields.size }.newInstance(*args.toTypedArray()) as Companies.Labels
    }
}

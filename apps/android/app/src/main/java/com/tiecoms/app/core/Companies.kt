package com.tiecoms.app.core

import java.text.Collator
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.roundToLong

/*
 * CH125 · Con quién es cada chat (docs/GRUPOS.md; companies.ts y places.ts de la web, Companies.swift de iOS).
 *
 * Sale de quiénes están adentro, no de en qué espacio se creó: si a un grupo con Los Andes entra alguien de Rosario, es un
 * grupo con las dos. Mi empresa no se cuenta (se da por hecha) ni los agentes. Si de la otra empresa aún no entra nadie, vale la
 * de la relación, con `people` en 0.
 */

/** Con quién es un chat: una empresa de fuera, alguien que está a su nombre o, si el grupo es de una comunidad, la comunidad. */
data class Company(
    /** id de la empresa, «pending:<nombre>» si aún no entra o «community:<id>»: la misma clave de su tarjeta en Grupos. */
    val id: String,
    val name: String,
    /** null: una comunidad, o solo se conoce el nombre que alguien escribió. */
    val org: OrganizationDTO? = null,
    /** Cuánta gente suya está en el chat. */
    val people: Int = 0,
    /** Es una comunidad: de aquí salen su emoji, su color y su foto. */
    val community: CommunityInfoDTO? = null,
) {
    constructor(org: OrganizationDTO, people: Int = 0) : this(org.id, org.name, org, people)
    constructor(community: WorkspaceDTO) : this(Companies.COMMUNITY + community.id, community.name, community = community.community ?: CommunityInfoDTO())

    val isCommunity: Boolean get() = community != null
    /** No es una empresa: es esta persona, que está a su nombre. Se ve como persona y tocarla abre su ficha. */
    val personId: String? get() = org?.personId
    /** Alguien escribió su nombre y todavía no entra nadie de allá. */
    val isPending: Boolean get() = org == null && community == null
    /** Su color, si es una comunidad: el que le pusieron o uno fijo según su id. */
    val communityColor: String? get() = community?.let { Companies.communityColor(id.removePrefix(Companies.COMMUNITY), it.color) }
    /** Lo que se lee al ofrecer abrirla: «Ver el perfil de U. de los Andes» o «Ver la comunidad Red de Registro». */
    val viewLabel: String get() = Companies.labels.let { if (isCommunity) Companies.say(it.viewCommunity, name) else Companies.say(it.view, if (personId != null) name else Companies.short(name)) }
}

/** Un pedazo de la línea que dice con quién es un chat: texto, o una empresa que se puede abrir y cómo se escribe ahí. */
sealed interface WhoPiece {
    val text: String
    data class Plain(override val text: String) : WhoPiece
    data class Of(val company: Company, override val text: String) : WhoPiece
}

/** Lo que una fila escribe de con quién es, antes de lo último que se dijo. */
data class WithWho(
    /** Cada empresa, con su color; tocar su nombre abre su perfil. */
    val parts: List<Company> = emptyList(),
    /** «+ 2»: las que no van por su nombre. */
    val more: Int = 0,
    /** Empieza con «+»: además de la empresa de la tarjeta donde está la fila. */
    val plus: Boolean = false,
    /** Habla de esa empresa, pero ella no lo ve: su nombre en gris, con candado y «· interno». */
    val lock: Boolean = false,
) {
    /** Con varias, cada nombre va más corto para que se lean todos. */
    val several: Boolean get() = parts.size + more > 1
    /** Cuánto del renglón puede tomar si el mensaje también es largo: varios nombres, o uno con «· interno», piden más. */
    val share: Float get() = if (lock) .9f else if (several) .76f else .54f
    /** Como se escribe. Al recortar, primero ceden los nombres: que son más de una, o que ella no lo ve, es lo que hay que ver. */
    val pieces: List<WhoPiece> get() = buildList {
        if (plus) add(WhoPiece.Plain("+ "))
        parts.forEachIndexed { i, co ->
            if (i > 0) add(WhoPiece.Plain(" + "))
            add(WhoPiece.Of(co, if (several) Companies.brief(co.name) else if (co.isCommunity) co.name else Companies.short(co.name)))
        }
        if (more > 0) add(WhoPiece.Plain(" + $more"))
        if (lock) add(WhoPiece.Plain(" · " + Companies.labels.inside))
    }
    val text: String get() = pieces.joinToString("") { it.text }

    companion object {
        /** Hasta dos van por su nombre; con más, la primera y cuántas faltan. */
        fun of(list: List<Company>, plus: Boolean = false): WithWho = if (list.size > 2) WithWho(list.take(1), list.size - 1, plus) else WithWho(list, plus = plus)
    }
}

/** Qué clase de grupo es cuando ya se sabe de quién: avisos, privado (o solo de mi gente) o uno cualquiera. */
enum class Sign { ANNOUNCEMENTS, LOCK, GROUP }

/** Lo que hace las veces de cara de un grupo sin foto. Lo cuadrado es de una empresa y lo redondo, de una comunidad o de una persona. */
sealed interface Face {
    /** El logo de esa empresa, la cara de la comunidad o la de la persona. */
    data class Mark(val company: Company) : Face
    /** Los logos de varias, juntos. */
    data class Stack(val list: List<Company>) : Face
    /** Un grupo de mi gente: «#» en el color del grupo ([GroupColors]). */
    data object Own : Face
    /** Una seña pequeña y gris, donde el nombre de la empresa ya está arriba. */
    data class Plain(val sign: Sign) : Face
}

/** Lo que va en la esquina de esa cara. */
sealed interface Corner {
    data class Signed(val sign: Sign) : Corner
    data class Mark(val company: Company) : Corner
    /** Una foto de un grupo con varias empresas: «+3». */
    data class More(val n: Int) : Corner
}

/** La ficha de un chat: con quién es y bajo quién vive. De aquí salen su cara, su segunda línea y lo que dice TalkBack. */
data class GroupWho(
    /** Las empresas de fuera que están adentro, la de la relación primero. Vacío: solo hay gente mía. */
    val others: List<Company> = emptyList(),
    /** La otra empresa del espacio donde vive: la de la relación o la anfitriona. null en mi organización, en una comunidad y en un directo. */
    val home: Company? = null,
    /** Vive en mi empresa. */
    val own: Boolean = false,
    /** La clave de la empresa de su espacio: la otra parte de la relación, o la mía si es de mi casa. */
    val place: String = "",
    /** Canal propio de una relación: habla de la otra empresa, pero ella no lo ve. Lleva el nombre de la mía. */
    val inside: String? = null,
    /** La comunidad, si el grupo es de una: manda sobre las empresas de quienes estén adentro. */
    val community: Company? = null,
) {
    /** Las empresas (o la comunidad) que se pueden abrir desde este chat. */
    val places: List<Company> get() = community?.let { listOf(it) } ?: if (inside != null) listOfNotNull(home) else others

    /**
     * No repite lo que el nombre ya trae («Uniandes - Finanzas»); en una comunidad manda la comunidad. [within]: la fila va en la
     * tarjeta o en el perfil de esa empresa, así que solo dice quién más está.
     */
    fun line(title: String, within: String? = null): WithWho? {
        if (within != null) {
            if (community != null || inside != null) return null
            val rest = others.filter { it.id != within }
            return if (rest.isEmpty()) null else WithWho.of(rest, plus = rest.size < others.size)
        }
        if (community != null) return if (Companies.named(community.name, title)) null else WithWho(listOf(community))
        if (inside != null) return WithWho(listOfNotNull(home), lock = true)
        val first = others.firstOrNull() ?: return null
        return if (others.size == 1 && Companies.named(first.name, title)) null else WithWho.of(others)
    }

    /** Lo mismo para TalkBack, con los nombres completos y también dentro de su tarjeta: «con Universidad de los Andes». */
    val spoken: String? get() = when {
        community != null -> community.name
        inside != null -> listOfNotNull(home?.name, Companies.labels.inside).joinToString(" · ")
        others.isEmpty() -> null
        else -> Companies.say(Companies.labels.withNames, Companies.list(others.map { it.name }))
    }

    // ---------- Su cara ----------
    fun isAnnouncements(c: ConversationDTO): Boolean = community != null && c.id == community.community?.announcementsId
    fun sign(c: ConversationDTO): Sign = if (isAnnouncements(c)) Sign.ANNOUNCEMENTS else if (inside != null || c.isPrivateHere) Sign.LOCK else Sign.GROUP

    /** La cara de un grupo sin foto según con quién es. Uno de mi casa con alguien de fuera sigue siendo de mi casa. */
    val face: Face get() = (community ?: home.takeIf { inside != null })?.let { Face.Mark(it) }
        ?: if (others.size > 1) Face.Stack(others) else if (own || others.isEmpty()) Face.Own else Face.Mark(others[0])

    /** Lo que la esquina aclara: que es de avisos o que ellos no lo ven; con foto, o en uno de mi casa, de quién es. */
    fun corner(c: ConversationDTO): Corner? = when {
        inside != null || c.avatarUrl == null && isAnnouncements(c) -> Corner.Signed(sign(c))
        c.avatarUrl == null && !own -> null
        else -> (community ?: others.singleOrNull())?.let { Corner.Mark(it) } ?: if (others.size > 1 && c.avatarUrl != null) Corner.More(others.size) else null
    }

    /** En la tarjeta de la empresa [within] no se repite su logo: la seña del grupo o, si hay alguien más adentro, el suyo. */
    fun glyph(c: ConversationDTO, within: String): Face {
        val rest = if (community != null || inside != null) emptyList() else others.filter { it.id != within }
        return if (rest.size > 1) Face.Stack(rest) else rest.firstOrNull()?.let { Face.Mark(it) } ?: Face.Plain(sign(c))
    }
}

object Companies {
    /** Con lo que empieza la clave de una comunidad; lo que sigue es su id. */
    const val COMMUNITY = "community:"

    // ---------- Textos ----------
    /** Un número con su palabra: «1 grupo», «3 grupos». */
    data class Words(val one: String, val many: String) { operator fun invoke(n: Int): String = "$n " + if (n == 1) one else many }

    /** Lo que estas reglas escriben, en el idioma de la app. Se fija al arrancar con los recursos (strings_companies); por defecto, español. */
    data class Labels(
        val shared: String = "Entre varias empresas",
        val inside: String = "interno",
        val withNames: String = "con %1\$s",
        val mine: String = "Tu empresa",
        val myGroups: String = "Mis grupos",
        val guest: String = "Invitado",
        val thirdParty: String = "Tercero invitado",
        val pending: String = "Pendiente",
        val waiting: String = "aún no entra",
        val community: String = "Comunidad",
        val peopleOf: String = "%1\$s de %2\$s",
        val view: String = "Ver el perfil de %1\$s",
        val viewCommunity: String = "Ver la comunidad %1\$s",
        val openCommunity: String = "Abrir comunidad",
        val runs: String = "La organiza",
        val fromIt: String = "%1\$s de allá",
        val since: String = "Desde %1\$s",
        val mentioned: String = "Te mencionaron",
        val announcements: String = "Avisos",
        val announceHint: String = "Lo leen todas las personas. Escribe quien administra.",
        val askWho: String = "administra %1\$s",
        /** La red y de quién es. */
        val netOf: String = "%1\$s de %2\$s",
        val today: String = "De hoy",
        val yesterday: String = "De ayer",
        val daysAgo: String = "De hace %1\$d días",
        val monthsAgo: String = "De hace %1\$d meses",
        val yearsAgo: String = "De hace más de un año",
        val persons: Words = Words("persona", "personas"),
        val groups: Words = Words("grupo", "grupos"),
        val companies: Words = Words("empresa", "empresas"),
        val unread: Words = Words("chat sin leer", "chats sin leer"),
        /** Por tipo de papel ([OrgDocumentDTO.kind]). */
        val papers: Map<String, String> = mapOf("rut" to "RUT", "existence" to "Cámara de comercio", "bank" to "Certificación bancaria", "brochure" to "Portafolio", "other" to "Otro documento"),
    )
    @Volatile var labels = Labels()

    fun say(template: String, vararg args: Any): String = String.format(Locale.ROOT, template, *args)

    /** Para ordenar nombres sin que cuenten tildes ni mayúsculas. */
    fun byName(): Collator = Collator.getInstance(Locale.getDefault()).apply { strength = Collator.PRIMARY }

    /** «Andes, Rosario y Kiggu»; «e» si lo que sigue suena a i («Andes e Icesi»). */
    fun list(names: List<String>): String {
        if (names.size < 2) return names.joinToString()
        val and = if (Locale.getDefault().language != "es") "and" else if (E_SOUND.containsMatchIn(names.last())) "e" else "y"
        return names.dropLast(1).joinToString(", ") + " $and " + names.last()
    }
    /** Varias en un título: «Los Andes + Rosario», «Los Andes + 2». La misma regla de los avisos del servidor (companyNames en packages/contracts). */
    fun plus(names: List<String>): String = if (names.size > 2) brief(names[0]) + " + ${names.size - 1}" else names.joinToString(" + ") { brief(it) }
    private val E_SOUND = Regex("^h?[ií](?![aeoáéó])", RegexOption.IGNORE_CASE)

    // ---------- Con quién es ----------
    /** Las mismas respuestas mientras no cambien personas, empresas ni espacios: un mensaje nuevo no las rehace. */
    class Index internal constructor(d: BootstrapDTO) {
        private val people = d.people
        private val organizations = d.organizations
        private val workspaces = d.workspaces
        private val primary = d.me.primaryOrgId
        private val assistant = d.assistantId
        internal fun fits(d: BootstrapDTO) = people === d.people && organizations === d.organizations && workspaces === d.workspaces && primary == d.me.primaryOrgId && assistant == d.assistantId

        val mine: Set<String> = GroupsTree.myOrgIds(d)
        private val orgs = organizations.associateBy { it.id }
        private val spaces = workspaces.associateBy { it.id }
        private val orgOf = HashMap<String, String>().also { for (p in people) if (p.orgId != null && p.kind != "agent" && !Gg.isGg(p.id, d)) it[p.id] = p.orgId }
        /** El turno de cada empresa por su nombre: comparar los nombres en cada grupo sería lento. */
        private val turn = byName().let { by -> organizations.sortedWith { a, b -> by.compare(a.name, b.name) } }.withIndex().associate { (i, o) -> o.id to i }

        /** Quien está a su nombre es una persona, y ya está; de una empresa se dice cuánta gente suya hay. */
        private fun company(id: String?, people: Int): Company? = orgs[id]?.let { Company(it, if (it.personId != null) 1 else people) }

        /** La otra parte de un espacio y si es la única: entonces sus grupos son con ella aunque aún no haya entrado nadie. */
        private fun relation(w: WorkspaceDTO): Pair<Company?, Boolean> {
            val p = GroupsTree.place(w, mine)
            return when {
                p.kind == GroupsTree.Kind.GUEST -> company(p.orgId.takeIf { it !in mine }, 0) to true
                p.kind != GroupsTree.Kind.RELATIONS -> null to false
                p.orgId != null -> company(p.orgId, 0) to (w.organizationIds.count { it !in mine } == 1)
                else -> Company(p.companyId, p.pendingName.orEmpty()) to false
            }
        }

        /** Las empresas de fuera que están en el chat, la de la relación primero. Vacío: solo hay gente mía. */
        fun of(c: ConversationDTO): List<Company> {
            // El canal propio de una relación habla de la otra empresa, pero nadie de ella está adentro.
            if (c.kind == "internal") return emptyList()
            val count = LinkedHashMap<String, Int>()
            for (m in c.memberIds) orgOf[m]?.let { if (it !in mine) count[it] = (count[it] ?: 0) + 1 }
            val list = count.mapNotNullTo(ArrayList()) { (id, n) -> company(id, n) }
            val (first, only) = spaces[c.workspaceId]?.let { relation(it) } ?: (null to false)
            // Una relación pendiente se queda con el nombre que alguien escribió: solo vale mientras no haya nadie de fuera.
            if (first != null && (list.isEmpty() || only && list.none { it.id == first.id })) list += first
            return list.sortedWith(compareByDescending<Company> { it.id == first?.id }.thenByDescending { it.people }.thenBy { turn[it.id] ?: Int.MAX_VALUE })
        }

        fun who(c: ConversationDTO): GroupWho {
            val others = of(c)
            val w = spaces[c.workspaceId]
            if (w == null || c.isChat) return GroupWho(others)
            val p = GroupsTree.place(w, mine)
            val home = if (p.kind == GroupsTree.Kind.RELATIONS || p.kind == GroupsTree.Kind.GUEST) company(p.orgId, 0) ?: Company(p.companyId, p.pendingName ?: w.name) else null
            return GroupWho(others, home, own = p.kind == GroupsTree.Kind.ORG, place = p.companyId,
                inside = if (c.kind == "internal" && home != null) orgs[c.internalOrgId ?: primary]?.name.orEmpty() else null, community = p.community?.let { Company(it) })
        }
    }
    @Volatile private var last: Index? = null
    fun index(d: BootstrapDTO): Index = last?.takeIf { it.fits(d) } ?: Index(d).also { last = it }
    fun who(d: BootstrapDTO, c: ConversationDTO): GroupWho = index(d).who(c)

    /**
     * Bajo el nombre del chat abierto: en un grupo, con quién es (como su fila, con una sola empresa completa); en un directo,
     * «cargo · empresa», y en un chat de varias personas, sus empresas. Vacío si el nombre ya lo dice. [wide]: hasta tres empresas
     * por su nombre, si caben; si no, la primera y cuántas más.
     */
    fun headerPieces(d: BootstrapDTO, c: ConversationDTO, title: String, wide: Boolean = false): List<WhoPiece> {
        fun list(all: List<Company>, sep: String, name: (Company) -> String): List<WhoPiece> = all.flatMapIndexed { i, co -> (if (i > 0) listOf(WhoPiece.Plain(sep)) else emptyList()) + WhoPiece.Of(co, name(co)) }
        fun inside() = Names.participantOrgs(c, d).map { Company(it) }
        if (c.kind == "direct") {
            val p = Names.otherInDirect(c, d) ?: return emptyList()
            val role = p.title?.takeIf { it.isNotBlank() }?.let { WhoPiece.Plain(it) }
            val from = Names.org(d, p.orgId)?.let { WhoPiece.Of(Company(it), it.name) } ?: if (p.guest) WhoPiece.Plain(labels.thirdParty) else null
            return listOfNotNull(role, if (role != null && from != null) WhoPiece.Plain(" · ") else null, from)
        }
        if (c.kind == "multi") return inside().take(3).let { all -> listOf(WhoPiece.Plain(Names.labels.groupChat + if (all.isEmpty()) "" else " · ")) + list(all, ", ") { it.name } }
        if (c.isSide) return list(inside(), " · ") { it.name }
        if (d.workspaces.none { it.id == c.workspaceId }) return emptyList()
        val who = who(d, c)
        if (who.community == null && who.others.size > 1) {
            val n = who.others.size
            val shown = if (wide) (if (n > 3) 2 else n) else if (n > 2) 1 else n
            return list(who.others.take(shown), " + ") { brief(it.name) } + if (n > shown) listOf(WhoPiece.Plain(" + ${n - shown}")) else emptyList()
        }
        if (who.inside != null) return who.home?.let { listOf(WhoPiece.Of(it, it.name), WhoPiece.Plain(" · " + labels.inside)) } ?: emptyList()
        // En uno de mi gente, mi empresa.
        val one = who.community ?: who.others.firstOrNull() ?: Names.org(d, who.place)?.let { Company(it) }
        return one?.let { co -> GroupsTree.companyLine(co.name, title)?.let { listOf(WhoPiece.Of(co, it)) } } ?: emptyList()
    }

    // ---------- Cómo se escribe ----------
    private val LEGAL = Regex("""[\s,]+(?:s\.?\s?a\.?\s?s|s\.?\s?a|s\.?\s?de\s?r\.?\s?l|ltda|e\.?\s?s\.?\s?p|inc|llc|corp|gmbh)\.?$""", RegexOption.IGNORE_CASE)
    private val UNIVERSITY = Regex("""^(?:pontificia\s+)?universidad\s+""", RegexOption.IGNORE_CASE)
    private val U_OF = Regex("""^U\.\s+(?:de\s+(?=los?\s|las?\s)|del?\s+)?""", RegexOption.IGNORE_CASE)
    private val shorts = ConcurrentHashMap<String, String>()

    /** El nombre como se dice en una lista: «U. de los Andes» por «Universidad de los Andes», y sin el «S.A.S.». */
    fun short(name: String): String = shorts.getOrPut(name) {
        val whole = name.trim()
        var x = whole
        repeat(2) { x = x.replace(LEGAL, "").trim().ifEmpty { x } }
        x.replace(UNIVERSITY, "U. ").takeIf { it.length >= 3 } ?: whole
    }

    /** Cuando van varias en el mismo renglón: «Los Andes», «Rosario». Con el «U. de los» de ambas no se alcanza a leer ninguna. */
    fun brief(name: String): String = short(name).replace(U_OF, "").takeIf { it.length >= 3 }?.replaceFirstChar { it.uppercase() } ?: short(name)

    /** ¿El nombre del grupo ya empieza por la empresa, completa o corta? */
    fun named(company: String, title: String): Boolean = GroupsTree.companyLine(company, title) == null || GroupsTree.companyLine(short(company), title) == null

    /**
     * La empresa y lo último que se dijo, en un renglón de [total]. La empresa usa lo que mida ([who]) mientras el mensaje ([said])
     * conserve su parte; si el mensaje es corto, le cede lo que le sobra.
     */
    fun widths(total: Float, who: Float, said: Float, share: Float, gap: Float = 4f): Pair<Float, Float> {
        val room = maxOf(0f, total - gap)
        val first = minOf(who, maxOf(room * share, room - said))
        return first to minOf(said, room - first)
    }

    /** Varios nombres en [total]: al que mide menos que su parte le sobra, y eso es de los otros. Así se leen todos y no solo el primero. */
    fun fit(total: Float, wants: List<Float>): List<Float> {
        val out = FloatArray(wants.size)
        var room = maxOf(0f, total)
        wants.indices.sortedBy { wants[it] }.forEachIndexed { done, i -> out[i] = minOf(wants[i], room / (wants.size - done)); room -= out[i] }
        return out.toList()
    }

    // ---------- Su color ----------
    /** Los colores entre los que elige quien crea una comunidad; sin elegir, uno fijo según su id. */
    val COLORS = listOf("#2F6FDB", "#1A7F51", "#7C4DDB", "#0A7C87", "#B83280", "#C2410C", "#4C51BF", "#C53030")
    fun communityColor(id: String, chosen: String?): String = chosen?.takeIf { Contrast.parse(it) != null } ?: COLORS[GroupColors.index(id) % COLORS.size]

    /** ¿Sobre ese color se lee el blanco (≥ 4,5)? Si no, va el negro, que entonces siempre se lee. */
    fun lightInk(css: String): Boolean = Contrast.parse(css)?.let { Contrast.ratio(it, WHITE) >= 4.5 } ?: false

    /** Un color para el tema claro y otro para el oscuro. */
    data class Ink(val light: Long, val dark: Long)
    private const val WHITE = 0xFFFFFFFF
    private const val BLACK = 0xFF000000
    /** Los fondos donde se escribe: el más oscuro del tema claro (el de la web, que cubre los de aquí) y el más claro del oscuro. */
    val ON = Ink(light = 0xFFE0DACE, dark = 0xFF2A2933)
    /** La tarjeta en cada tema (surfaceContainerLow), que es sobre lo que se pinta el tono. */
    val CARD = Ink(light = 0xFFFAF6F2, dark = 0xFF1B1A23)

    private fun mix(a: Long, b: Long, k: Double): Long {
        fun ch(shift: Int): Long { val x = (a shr shift) and 0xFF; val y = (b shr shift) and 0xFF; return (x + (y - x) * k).roundToLong() shl shift }
        return BLACK or ch(16) or ch(8) or ch(0)
    }
    /** Un blanco, un gris o un negro no dicen de quién es. */
    private fun vivid(c: Long): Boolean { val ch = listOf((c shr 16) and 0xFF, (c shr 8) and 0xFF, c and 0xFF); return ch.max() - ch.min() >= 20 }
    /** Los dos colores de una empresa, el más claro primero; null si alguno está mal escrito. */
    private fun ends(bg: String, fg: String): Pair<Long, Long>? {
        val a = Contrast.parse(bg) ?: return null
        val b = Contrast.parse(fg) ?: return null
        return if (Contrast.luminance(a) >= Contrast.luminance(b)) a to b else b to a
    }

    private val inks = ConcurrentHashMap<String, Ink>()
    private val tints = ConcurrentHashMap<String, Ink>()
    /**
     * El tono de la empresa que se deja leer (≥ 4,5) en claro y en oscuro: entre su fondo y su letra, el más vivo que cumpla. Los
     * colores de una empresa son un fondo suave con letra casi negra; su letra sola parecería gris.
     */
    fun ink(bg: String, fg: String): Ink? = inks["$bg|$fg"] ?: ends(bg, fg)?.let { (soft, deep) ->
        fun pick(from: Long, to: Long, on: Long, limit: Long): Long {
            // Si ni su tono más oscuro (o más claro) alcanza, se sigue hacia el negro o el blanco.
            for ((x, y) in listOf(from to to, to to limit)) for (s in 0..20) mix(x, y, s / 20.0).let { if (Contrast.ratio(it, on) >= 4.6) return it }
            return limit
        }
        Ink(pick(soft, deep, ON.light, BLACK), pick(deep, soft, ON.dark, WHITE)).also { inks["$bg|$fg"] = it }
    }

    /**
     * Su color como fondo del encabezado de su tarjeta: suave, y siempre con la misma claridad para que encima se lean los dos
     * textos de la app (≥ 4,5 también con el gris). Una marca de color fuerte se aclara más que una de tono pastel.
     */
    fun tint(bg: String, fg: String): Ink? = tints["$bg|$fg"] ?: ends(bg, fg)?.let { (soft, deep) ->
        fun pick(from: Long, card: Long, top: Double, fits: (Double) -> Boolean): Long {
            var p = top
            while (p > .04) { mix(card, from, p).let { if (fits(Contrast.luminance(it))) return it }; p -= .02 }
            return card
        }
        Ink(pick(if (vivid(soft)) soft else deep, CARD.light, .72) { it >= .66 }, pick(if (vivid(deep)) deep else soft, CARD.dark, .8) { it <= .055 }).also { tints["$bg|$fg"] = it }
    }
}

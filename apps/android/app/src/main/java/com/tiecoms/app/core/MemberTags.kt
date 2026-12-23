package com.tiecoms.app.core

import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonTransformingSerializer
import java.text.Normalizer

/**
 * CH125 · El rol de cada persona en un grupo, con sus propias palabras («Líder de proyecto», «Cuentas por pagar»), como la
 * etiqueta de miembro de WhatsApp. Lo ve todo el grupo. No da permisos: para eso está el administrador.
 *
 * Llega con la conversación ([ConversationDTO.memberTags]) y cambia en vivo con `members.changed`. Si el servidor no lo
 * manda (uno anterior, o un directo), la app no muestra ni ofrece nada de esto.
 */
object MemberTags {
    /** Largo máximo en letras, no en bytes: el del servidor (MEMBER_TAG_MAX). */
    const val MAX = 40

    fun supported(c: ConversationDTO?): Boolean = c != null && c.kind != "direct" && c.memberTags != null
    /** El rol de una persona en el grupo; null si no tiene. */
    fun of(c: ConversationDTO?, userId: String?): String? = if (!supported(c)) null else c?.memberTags?.get(userId)?.takeIf { it.isNotBlank() }
    /**
     * Lo que va junto al nombre de cada persona en los mensajes, después de su institución: el rol que escogió en el grupo y,
     * si no puso ninguno y hay gente de varias empresas, su cargo. Entre colegas solo el que alguien escogió: ya se conocen.
     */
    fun shown(d: BootstrapDTO, c: ConversationDTO?): Map<String, String> {
        if (c == null || c.kind == "direct") return emptyMap()
        val own = c.memberTags.orEmpty().filterValues { it.isNotBlank() }
        val ids = c.memberIds.toHashSet()
        val here = d.people.filter { it.id in ids && !GroupAdmins.isBot(it) }
        if (here.distinctBy { it.orgId.orEmpty() }.size < 2) return own
        return own + here.filter { it.id !in own }.mapNotNull { p -> clean(p.title)?.let { p.id to it } }
    }
    /** El mío siempre; el de otra persona del grupo, quien lo administra. */
    fun canEdit(c: ConversationDTO?, userId: String, meId: String): Boolean =
        c != null && supported(c) && userId in c.memberIds && (userId == meId || c.canManage)

    private val BREAKS = Regex("[\\p{Cc}\\u2028\\u2029]+")
    /** Marcas invisibles y de dirección: con ellas un rol podría verse al revés o parecer vacío. */
    private val HIDDEN = Regex("[\\u200B\\u200E\\u200F\\u202A-\\u202E\\u2060\\u2066-\\u2069\\uFEFF]")
    private val SPACES = Regex("[\\s\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000]+")

    /** Lo mismo que guarda el servidor (cleanMemberTag): una línea, sin caracteres invisibles y a lo sumo [MAX] letras. Vacío = sin rol. */
    fun clean(raw: String?): String? {
        val t = Normalizer.normalize(raw ?: "", Normalizer.Form.NFC).replace(BREAKS, " ").replace(HIDDEN, "").replace(SPACES, " ").trim()
        return firstLetters(t, MAX).trim().ifEmpty { null }
    }

    fun length(s: String): Int = s.codePointCount(0, s.length)
    private fun firstLetters(s: String, n: Int): String = if (length(s) <= n) s else s.substring(0, s.offsetByCodePoints(0, n))
    /** Lo que se deja en el campo mientras se escribe: una sola línea y sin pasarse del tope. */
    fun typed(raw: String): String = firstLetters(raw.replace(BREAKS, " "), MAX)

    /** Ideas de un toque: su cargo, su área y unas de siempre; sin repetir ni ofrecer la que ya está puesta. */
    fun ideas(person: PersonDTO?, usual: List<String>, current: String?, max: Int = 5): List<String> =
        (listOf(person?.title, person?.area) + usual).mapNotNull { it?.trim()?.takeIf { x -> x.isNotEmpty() && length(x) <= MAX && x != current } }.distinct().take(max)

    /** De un evento: null si no trae roles (servidor anterior). */
    fun decode(el: JsonElement?): Map<String, String>? =
        (el as? JsonObject)?.let { o -> o.mapNotNull { (id, v) -> (v as? JsonPrimitive)?.takeIf { it.isString }?.let { id to it.content } }.toMap() }

    /** Solo entran los textos: un valor raro en un rol no puede tumbar la lista de chats. */
    object Tolerant : JsonTransformingSerializer<Map<String, String>>(MapSerializer(String.serializer(), String.serializer())) {
        override fun transformDeserialize(element: JsonElement): JsonElement = JsonObject(decode(element).orEmpty().mapValues { JsonPrimitive(it.value) })
    }
}

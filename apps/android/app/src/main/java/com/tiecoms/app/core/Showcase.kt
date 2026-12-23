package com.tiecoms.app.core

import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.IDN
import java.time.LocalDate
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToInt

/**
 * CH125 · La vitrina (docs/GRUPOS.md; packages/contracts/src/showcase.ts y showcase.ts de la web, Showcase.swift de iOS): con
 * qué se presenta una empresa o una comunidad. Portada, página web y redes, lo que ofrece, fotos, a quién escribirle y los
 * papeles para contratar. Todo es opcional: un servidor anterior no manda nada de esto y cada pantalla sale con lo que ya se
 * sabía.
 */
interface Showcase {
    val cover: ShowPhotoDTO?
    val website: String?
    val links: List<String>
    val offers: List<OrgOfferDTO>
    val gallery: List<ShowPhotoDTO>

    /** Su página web, si es una dirección de internet. */
    val site: WebLink? get() = WebLink.of(website)
    /** Sus redes, sin repetir y sin lo que no es una dirección de internet. */
    val nets: List<WebLink> get() = links.mapNotNull { WebLink.of(it) }.distinct()

    companion object {
        private val SALES = Regex("venta|comerc|sale|negoci|client")
        /** A quién le llega «Me interesa»: quien atiende ventas, si lo dice su tema; si no, el primero de la lista. */
        fun sellerOf(contacts: List<OrgContactDTO>): OrgContactDTO? = contacts.firstOrNull { SALES.containsMatchIn(QuickSearch.fold(it.topic)) } ?: contacts.firstOrNull()

        /** Lo que le falta al perfil de una empresa. */
        fun gapsOf(p: OrgProfileDTO): List<Gap> = Gap.entries.filter { !it.has(p) }

        /** El directorio de una comunidad: por nombre, por a qué se dedica o por lo que ofrece. Quien ofrece lo buscado va primero. */
        fun findFirms(all: List<OrgProfileDTO>, query: String): List<Firm> {
            val words = QuickSearch.fold(query).split(Regex("\\s+")).filter { it.isNotEmpty() }
            fun has(parts: List<String?>): Boolean = QuickSearch.fold(parts.filterNotNull().joinToString(" ")).let { s -> words.all { it in s } }
            val byName = Companies.byName().let { coll -> Comparator<Firm> { a, b -> coll.compare(a.company.name, b.company.name) } }
            if (words.isEmpty()) return all.map { Firm(it) }.sortedWith(byName)
            return all.mapNotNull { c ->
                val hits = c.offers.filter { has(listOf(it.name, it.desc, it.tag)) }
                if (hits.isEmpty() && !has(listOf(c.name, c.tagline, c.industry, c.city) + c.offers.map { it.name })) null else Firm(c, hits)
            }.sortedWith(compareByDescending<Firm> { it.hits.isNotEmpty() }.then(byName))
        }
    }
}

/** Lo que muestra un perfil de empresa, en el orden en que más ayuda. */
enum class Gap(internal val has: (OrgProfileDTO) -> Boolean) {
    COVER({ it.cover != null }), LOGO({ it.logoUrl != null }), ABOUT({ it.tagline != null && it.description != null }), WEBSITE({ it.website != null }),
    OFFERS({ it.offers.isNotEmpty() }), CONTACTS({ it.contacts.isNotEmpty() }), PAPERS({ it.documents.isNotEmpty() }),
}

/** Una empresa del directorio. [hits]: lo que ofrece y calza con lo buscado. */
data class Firm(val company: OrgProfileDTO, val hits: List<OrgOfferDTO> = emptyList())

/** Una foto ya subida. Su dirección es relativa al servidor, como la de los logos (/api/v1/avatars/<id>). */
@Serializable
data class ShowPhotoDTO(val id: String = "", val url: String = "", @Serializable(with = Filled::class) val caption: String? = null) {
    object Many : LossyList<ShowPhotoDTO>(serializer(), { it.url.isNotBlank() })
}

/** Un producto, un servicio o un beneficio. */
@Serializable
data class OrgOfferDTO(
    @Serializable(with = Filled::class) val icon: String? = null,
    val name: String = "",
    @Serializable(with = Filled::class) val desc: String? = null,
    @Serializable(with = Filled::class) val tag: String? = null,
    /** Dónde leer más. */
    @Serializable(with = Filled::class) val url: String? = null,
    val photo: ShowPhotoDTO? = null,
) {
    /** Lo que se pinta si no tiene foto. */
    val emoji: String get() = icon ?: "•"
    object Many : LossyList<OrgOfferDTO>(serializer(), { it.name.isNotBlank() })
}

/** A quién escribirle según el tema: «Soporte», «Pagos». Se le puede escribir aunque no compartamos un grupo. */
@Serializable
data class OrgContactDTO(
    val userId: String = "",
    val name: String = "",
    @Serializable(with = Filled::class) val avatarUrl: String? = null,
    @Serializable(with = Filled::class) val title: String? = null,
    val topic: String = "",
) {
    /** La misma persona puede atender dos temas. */
    val key: String get() = "$userId|$topic"
    object Many : LossyList<OrgContactDTO>(serializer(), { it.userId.isNotBlank() })
}

// ---------- Papeles para contratar ----------

@Serializable
data class OrgDocumentDTO(
    val id: String = "",
    /** rut · existence (cámara de comercio) · bank (certificación bancaria) · brochure (portafolio) · other. */
    val kind: String = "other",
    val name: String = "",
    val type: String = "",
    val size: Long = 0,
    /** De cuándo es, «AAAA-MM-DD»; null si nadie lo dijo. */
    @Serializable(with = Filled::class) val issuedOn: String? = null,
) {
    /** Cuántos días tiene, contados por fecha; null si no se sabe de cuándo es. */
    fun days(today: LocalDate = LocalDate.now()): Int? = issuedOn?.let { runCatching { ChronoUnit.DAYS.between(LocalDate.parse(it), today).toInt().coerceAtLeast(0) }.getOrNull() }
    /** Una cámara de comercio de hace más de un mes: «Pide una nueva». Los demás papeles no vencen. */
    fun isOld(today: LocalDate = LocalDate.now()): Boolean = kind == "existence" && (days(today) ?: 0) > FRESH_DAYS
    /** «Certificación bancaria · De hace 19 días». El tipo sobra si el nombre ya lo dice; null si no queda nada que decir. */
    fun about(today: LocalDate = LocalDate.now()): String? {
        val what = Companies.labels.papers[kind] ?: Companies.labels.papers["other"]
        return listOfNotNull(what?.takeIf { QuickSearch.fold(it) !in QuickSearch.fold(name) }, days(today)?.let { age(it) }).joinToString(" · ").ifEmpty { null }
    }

    companion object {
        /** Muchas empresas piden una cámara de comercio de menos de 30 días para contratar. */
        const val FRESH_DAYS = 30
        fun age(days: Int): String = Companies.labels.let { l ->
            when {
                days == 0 -> l.today
                days == 1 -> l.yesterday
                days < 60 -> Companies.say(l.daysAgo, days)
                days < 366 -> Companies.say(l.monthsAgo, (days / 30.4).roundToInt())
                else -> l.yearsAgo
            }
        }
    }
    object Many : LossyList<OrgDocumentDTO>(serializer(), { it.id.isNotBlank() })
}

/** GET /organizations/:id/documents/:documentId. El enlace dura cinco minutos. */
@Serializable
data class OrgDocumentLinkDTO(val url: String = "", val name: String = "", val type: String = "") {
    /** Con qué nombre se guarda o se comparte: el suyo, sin nada que lo saque de su carpeta. */
    val fileName: String get() = name.replace(Regex("[/\\\\]"), "-").trim().takeUnless { it.isEmpty() || it == "." || it == ".." } ?: "documento"
}

// ---------- Página web y redes ----------

enum class SocialNet(val label: String, private vararg val hosts: String) {
    LINKEDIN("LinkedIn", "linkedin.com"), INSTAGRAM("Instagram", "instagram.com"), FACEBOOK("Facebook", "facebook.com", "fb.com", "fb.me"),
    X("X", "x.com", "twitter.com"), YOUTUBE("YouTube", "youtube.com", "youtu.be"), TIKTOK("TikTok", "tiktok.com"), WHATSAPP("WhatsApp", "wa.me", "whatsapp.com"), WEB("");

    companion object {
        /** De qué red es una dirección, por su dominio. */
        fun of(host: String): SocialNet = host.lowercase(Locale.ROOT).let { h -> entries.firstOrNull { n -> n.hosts.any { h == it || h.endsWith(".$it") } } ?: WEB }
    }
}

/** Una dirección que alguien escribió, con o sin https. Lo que no es de internet no se abre. */
data class WebLink(val url: String, val net: SocialNet, /** «empresa.com/carreras»: sin https, sin www y sin la barra del final. */ val label: String) {
    /** Cómo se dice el botón de una red: «LinkedIn de Los Andes». Cualquier otro enlace, por su dirección. */
    fun spoken(name: String): String = if (net == SocialNet.WEB) label else Companies.say(Companies.labels.netOf, net.label, name)

    companion object {
        private val SCHEME = Regex("^[a-z][a-z\\d+.-]*:", RegexOption.IGNORE_CASE)
        private val WWW = Regex("^www\\.", RegexOption.IGNORE_CASE)
        fun of(text: String?): WebLink? {
            val t = text?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val url: HttpUrl = (if (SCHEME.containsMatchIn(t)) t else "https://$t").toHttpUrlOrNull() ?: return null
            val path = url.pathSegments.joinToString("") { "/$it" }.removeSuffix("/")
            return WebLink(url.toString(), SocialNet.of(url.host), IDN.toUnicode(url.host).replace(WWW, "") + path)
        }
    }
}

// ---------- Una empresa y una comunidad ----------

/**
 * Lo que una empresa cuenta de sí misma: GET /organizations/:id/profile y, con [people], cada una de GET /communities/:id/companies
 * (que llega sin su descripción, sus fotos, sus contactos ni sus papeles).
 */
@Serializable
data class OrgProfileDTO(
    val id: String = "",
    /** Cómo se llama y cómo se ve, para cuando solo llega el perfil. */
    val name: String = "",
    val mark: String = "",
    val colorBg: String = "#FF7A00",
    val colorFg: String = "#FFFFFF",
    @Serializable(with = Filled::class) val logoUrl: String? = null,
    /** Su color, si escogió uno; si no, el de su cuadro. */
    @Serializable(with = Filled::class) val color: String? = null,
    @Serializable(with = Filled::class) val tagline: String? = null,
    @Serializable(with = Filled::class) override val website: String? = null,
    @Serializable(with = Filled::class) val description: String? = null,
    @Serializable(with = Filled::class) val industry: String? = null,
    @Serializable(with = Filled::class) val city: String? = null,
    @Serializable(with = Filled::class) val size: String? = null,
    val founded: Int? = null,
    override val cover: ShowPhotoDTO? = null,
    override val links: List<String> = emptyList(),
    @Serializable(with = OrgOfferDTO.Many::class) override val offers: List<OrgOfferDTO> = emptyList(),
    @Serializable(with = ShowPhotoDTO.Many::class) override val gallery: List<ShowPhotoDTO> = emptyList(),
    @Serializable(with = OrgContactDTO.Many::class) val contacts: List<OrgContactDTO> = emptyList(),
    /** El servidor decide quién ve cada papel: lo que no llega, no se nombra. */
    @Serializable(with = OrgDocumentDTO.Many::class) val documents: List<OrgDocumentDTO> = emptyList(),
    /** Solo en el directorio de una comunidad: cuánta gente suya está ahí. */
    val people: Int = 0,
) : Showcase {
    /** Para pintar su logo o sus letras aunque no la tenga entre mis empresas conocidas. */
    val org: OrganizationDTO get() = OrganizationDTO(id = id, name = name, mark = mark, colorBg = colorBg, colorFg = colorFg, logoUrl = logoUrl)
    /** «Educación · Bogotá · 201–1.000 personas · Desde 1948». */
    val facts: String get() = listOfNotNull(industry, city, sizeText(size), founded?.let { Companies.say(Companies.labels.since, "$it") }).joinToString(" · ")

    object Many : LossyList<OrgProfileDTO>(serializer(), { it.id.isNotBlank() })

    companion object {
        /** El tamaño se guarda con estas palabras; quien tiene la app en inglés lo lee en inglés. */
        private val SIZES = mapOf("1–10 personas" to "1–10 people", "11–50 personas" to "11–50 people", "51–200 personas" to "51–200 people",
            "201–1.000 personas" to "201–1,000 people", "Más de 1.000" to "Over 1,000 people")
        fun sizeText(size: String?): String? = if (Locale.getDefault().language == "es") size else SIZES[size] ?: size
    }
}

/** `show` de GET /communities/:id: con qué se presenta, además de su nombre, su descripción y su cara. */
@Serializable
data class CommunityShowDTO(
    override val cover: ShowPhotoDTO? = null,
    @Serializable(with = Filled::class) override val website: String? = null,
    override val links: List<String> = emptyList(),
    @Serializable(with = OrgOfferDTO.Many::class) override val offers: List<OrgOfferDTO> = emptyList(),
    @Serializable(with = ShowPhotoDTO.Many::class) override val gallery: List<ShowPhotoDTO> = emptyList(),
) : Showcase

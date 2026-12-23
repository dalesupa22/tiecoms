package com.tiecoms.app.core

import kotlinx.serialization.Serializable

/**
 * CH125 · La página de una comunidad (docs/GRUPOS.md; packages/contracts/src/social.ts, Community.tsx de la web y
 * Communities.swift de iOS): sus grupos, a cuáles entro de una y a cuáles les pido entrar, y quién espera mi respuesta. Crear y
 * cambiar una comunidad se hace en la web.
 *
 * Un grupo de una comunidad: los míos, los que puedo abrir y los privados que aparecen con candado.
 */
@Serializable
data class CommunityGroupDTO(
    val conversationId: String = "",
    val name: String = "",
    val description: String = "",
    /** announcements · everyone · open · private · hidden. */
    val access: String = "private",
    val memberCount: Int = 0,
    val joined: Boolean = false,
    @Serializable(with = Filled::class) val avatarUrl: String? = null,
    /** Ya pedí entrar y me falta la respuesta. */
    val requested: Boolean = false,
    /** Es público, pero de él me sacaron: para volver hay que pedirlo. */
    val mustAsk: Boolean = false,
    /** Quiénes piden entrar (solo lo recibe quien administra el grupo). */
    @Serializable(with = Ask.Many::class) val requests: List<Ask> = emptyList(),
    /** Hasta tres personas que administran un grupo privado: a quién le llega mi solicitud. */
    val hosts: List<String> = emptyList(),
) {
    @Serializable
    data class Ask(val userId: String = "", val at: String = "") {
        object Many : LossyList<Ask>(serializer(), { it.userId.isNotBlank() })
    }
    object Many : LossyList<CommunityGroupDTO>(serializer(), { it.conversationId.isNotBlank() })
    companion object { internal val OPEN = setOf("announcements", "everyone", "open") }

    val isAnnouncements: Boolean get() = access == "announcements"
    /** Se entra sin pedirle permiso a nadie. Un tipo que no se conoce se trata como privado. */
    val isOpen: Boolean get() = access in OPEN
    /** Para entrar tienen que aceptarme: un grupo privado, o uno público del que me sacaron. */
    val asksToEnter: Boolean get() = !isOpen || mustAsk

    /** Solo «Avisos» se traduce: es el nombre que pone el servidor. Si lo cambiaron, va el suyo. */
    fun title(conv: ConversationDTO?): String =
        if (isAnnouncements && (name == "Avisos" || name == "Announcements")) Companies.labels.announcements else conv?.name ?: name

    /** Lo que se sabe de él antes de entrar: de qué es y cuánta gente hay o, si se pide entrar, a quién le llega. */
    fun about(d: BootstrapDTO): String {
        val l = Companies.labels
        val run = if (joined || isOpen) emptyList() else hosts.mapNotNull { Names.person(d, it)?.name }.map { CompanySetup.firstName(it) }
        val who = when { run.isNotEmpty() -> Companies.say(l.askWho, Companies.list(run)); isAnnouncements -> ""; else -> l.persons(memberCount) }
        return listOf(if (isAnnouncements && description.isBlank()) l.announceHint else description, who).filter { it.isNotBlank() }.joinToString(" · ")
    }
}

/** GET /communities/:id: lo de [CommunityInfoDTO] y su gente, sus grupos y su vitrina. Los grupos ocultos donde no estoy no vienen, salvo que la administre. */
@Serializable
data class CommunityDTO(
    val id: String = "",
    val name: String = "",
    val description: String = "",
    @Serializable(with = Filled::class) val icon: String? = null,
    @Serializable(with = Filled::class) val color: String? = null,
    @Serializable(with = Filled::class) val photoUrl: String? = null,
    @Serializable(with = Filled::class) val coverUrl: String? = null,
    val announcementsId: String? = null,
    val requests: Int = 0,
    val more: Int = 0,
    val canManage: Boolean = false,
    /** Quiénes la administran: a uno de ellos le llega «Me interesa». */
    val adminIds: List<String> = emptyList(),
    val memberIds: List<String> = emptyList(),
    @Serializable(with = CommunityGroupDTO.Many::class) val groups: List<CommunityGroupDTO> = emptyList(),
    /** Con qué se presenta, además de su nombre, su descripción y su cara. */
    val show: CommunityShowDTO? = null,
) {
    /** Lo que de ella se ve en Grupos. */
    val info: CommunityInfoDTO get() = CommunityInfoDTO(announcementsId, description, icon, color, photoUrl, coverUrl, requests, more)

    /** Los avisos, los míos, los que puedo abrir y los que piden permiso, cada uno en su lugar. */
    val news: List<CommunityGroupDTO> get() = groups.filter { it.isAnnouncements }
    val yours: List<CommunityGroupDTO> get() = groups.filter { !it.isAnnouncements && it.joined }
    val open: List<CommunityGroupDTO> get() = groups.filter { !it.isAnnouncements && !it.joined && it.isOpen }
    val closed: List<CommunityGroupDTO> get() = groups.filter { !it.joined && !it.isOpen }

    data class Waiting(val group: CommunityGroupDTO, val ask: CommunityGroupDTO.Ask) { val id: String get() = group.conversationId + "|" + ask.userId }
    /** Quiénes esperan mi respuesta, primero quien lleva más tiempo. */
    val waiting: List<Waiting> get() = groups.flatMap { g -> g.requests.map { Waiting(g, it) } }.sortedBy { it.ask.at }

    /** Los grupos donde entré desde la última vez que miré, si los había pedido: «Ya estás en Compras». */
    fun accepted(before: CommunityDTO?): List<CommunityGroupDTO> {
        val asked = before?.groups.orEmpty().filter { it.requested && !it.joined }.mapTo(HashSet()) { it.conversationId }
        return groups.filter { it.joined && it.conversationId in asked }
    }

    companion object {
        /** De qué empresas es su gente: la mía primero y luego las que más tienen. Quien está a su nombre no suma una. */
        fun companies(d: BootstrapDTO, memberIds: List<String>): List<Company> {
            val count = memberIds.mapNotNull { Names.person(d, it)?.orgId }.groupingBy { it }.eachCount(); val mine = d.me.primaryOrgId; val byName = Companies.byName()
            return d.organizations.filter { it.id in count && it.personId == null }.map { Company(it, count.getValue(it.id)) }
                .sortedWith(compareByDescending<Company> { it.id == mine }.thenByDescending { it.people }.thenComparing { a, b -> byName.compare(a.name, b.name) })
        }
    }
}

/** Respuesta de entrar, pedir entrar, retirar la solicitud y contestarla. */
@Serializable
data class CommunityEntryDTO(val conversationId: String = "", val joined: Boolean = false, val requested: Boolean = false)

/** GET /communities/:id/companies. */
@Serializable
data class CommunityCompaniesDTO(@Serializable(with = OrgProfileDTO.Many::class) val companies: List<OrgProfileDTO> = emptyList())

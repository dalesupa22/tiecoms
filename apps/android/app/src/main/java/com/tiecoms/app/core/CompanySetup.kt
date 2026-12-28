package com.tiecoms.app.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Viralidad entre empresas (CH102, docs/VIRALIDAD-EMPRESAS.md): guía «Configura tu empresa» y los avisos que se ven
 * como tarjeta de bienvenida. Reglas puras, sin Android, iguales a `apps/web/src/company-setup.ts` para probarlas en la JVM.
 *
 * Cuando la empresa A invita a alguien de la empresa B a un grupo, esa persona entra como la primera de B en la
 * relación. Desde ahí B debe poder, sin pedirle nada a A: sumar a su equipo, armar más grupos con A y llevar Chaggu
 * a otra empresa. La guía sale para cada relación que **otra** empresa abrió con la mía, mientras falte algún paso.
 */
object CompanySetup {
    enum class Step(val key: String) { TEAM("team"), GROUP("group"), COMPANY("company") }

    data class StepState(val step: Step, val done: Boolean)

    data class Setup(
        val workspaceId: String,
        /** Mi empresa dentro de la relación. */
        val orgId: String,
        val orgName: String,
        /** La empresa que me invitó (la dueña del espacio). */
        val hostOrgId: String,
        val hostName: String,
        /** El grupo por donde entré (el primero de la relación donde estoy), para invitar a mi gente ahí. */
        val conversationId: String?,
        /** Puedo renombrar mi empresa (owner/admin de la empresa). */
        val canRename: Boolean,
        val steps: List<StepState>,
        val doneCount: Int,
    ) {
        /** El siguiente paso pendiente (el que lleva el botón principal). */
        val next: Step? get() = steps.firstOrNull { !it.done }?.step
    }

    private fun mine(d: BootstrapDTO): Set<String> = d.organizations.filter { it.myRole != null }.map { it.id }.toSet()

    /** Mi empresa dentro de un espacio: la mía entre las del espacio (la principal si hay dos). Tercero: ninguna. */
    fun myOrgIn(d: BootstrapDTO, ws: WorkspaceDTO): String? {
        if (ws.myRole == "guest") return null
        val mine = mine(d)
        val here = (ws.organizationIds + ws.owningOrgId).filter { it in mine }
        return here.firstOrNull { it == d.me.primaryOrgId } ?: here.firstOrNull()
    }

    /**
     * Las dos partes de un grupo entre empresas: la dueña del espacio y la que llega. Son las mismas sin importar de cuál sea quien mira; sin
     * la segunda, todavía no entra nadie de allá.
     */
    fun parts(d: BootstrapDTO, ws: WorkspaceDTO?): Pair<OrganizationDTO?, OrganizationDTO?> =
        d.organization(ws?.owningOrgId) to d.organization(ws?.organizationIds?.firstOrNull { it != ws.owningOrgId })

    fun setups(d: BootstrapDTO): List<Setup> {
        val mine = mine(d)
        // Empresa de cada persona (los terceros no cuentan); la mía se resuelve por espacio.
        val peopleOrg = HashMap<String, String?>()
        d.people.forEach { p -> peopleOrg[p.id] = if (p.guest) null else p.orgId }
        peopleOrg[d.me.id] = null
        val out = mutableListOf<Setup>()
        for (w in d.workspaces) {
            // Solo relaciones que abrió otra empresa (ni casas, ni comunidades, ni espacios donde soy tercero).
            if (w.isOrgHome || w.community != null || w.myRole == "guest" || w.owningOrgId in mine) continue
            val orgId = myOrgIn(d, w) ?: continue
            val org = d.organizations.firstOrNull { it.id == orgId }
            // Entré a mi nombre: no hay empresa que configurar.
            if (org?.personId != null) continue
            val host = d.organizations.firstOrNull { it.id == w.owningOrgId }
            fun orgOf(id: String?): String? = when {
                id == null -> null
                id == d.me.id -> orgId
                else -> peopleOrg[id]
            }
            // 1. Mi equipo: alguien más de mi empresa ya está en la relación.
            val team = w.memberIds.any { it != d.me.id && peopleOrg[it] == orgId }
            // 2. Un grupo que armó alguien de mi empresa (yo cuento) en esta relación.
            val convs = d.conversations.filter { it.workspaceId == w.id && (it.kind == "group" || it.kind == "internal") }
            val group = convs.any { orgOf(it.createdBy) == orgId }
            // 3. Otra empresa: mi empresa ya abrió una relación propia (con alguien más).
            val company = d.workspaces.any { x ->
                x.owningOrgId == orgId && !x.isOrgHome && x.community == null && (!x.counterpartName.isNullOrEmpty() || x.organizationIds.any { it != orgId })
            }
            val steps = listOf(StepState(Step.TEAM, team), StepState(Step.GROUP, group), StepState(Step.COMPANY, company))
            val doneCount = steps.count { it.done }
            if (doneCount == steps.size) continue
            val entry = convs.firstOrNull { it.kind == "group" && d.me.id in it.memberIds }
            out += Setup(
                workspaceId = w.id, orgId = orgId, orgName = org?.name ?: "", hostOrgId = w.owningOrgId, hostName = host?.name ?: w.name,
                conversationId = entry?.id, canRename = org?.myRole == "owner" || org?.myRole == "admin",
                steps = steps, doneCount = doneCount,
            )
        }
        return out
    }

    /** La guía de una relación concreta (para la tarjeta dentro del grupo). */
    fun setupFor(d: BootstrapDTO, workspaceId: String?): Setup? =
        workspaceId?.let { id -> setups(d).firstOrNull { it.workspaceId == id } }

    // ---------- «Ahora no»: oculta por espacio en este dispositivo ----------
    const val HIDDEN_KEY = "setupHidden"

    /** Lista guardada (ids separados por coma) → conjunto. */
    fun parseHidden(raw: String?): Set<String> = raw.orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }.toSet()

    /** Agrega [workspaceId] a la lista oculta; guarda como mucho las últimas 50 (como la web). */
    fun hide(raw: String?, workspaceId: String): String =
        (parseHidden(raw).filter { it != workspaceId } + workspaceId).takeLast(50).joinToString(",")

    // ---------- Avisos con tarjeta (compatibles hacia atrás) ----------
    /** `member.joined` con `company`: llegó la primera persona de otra empresa al grupo. */
    data class CompanyJoined(val name: String, val company: String, val companyId: String?, val host: String?)

    /** `group.created` con `with`: grupo nuevo con otra empresa. */
    data class GroupWith(val name: String, val with: String)

    private fun JsonObject.s(k: String): String? = (this[k] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }

    fun companyJoined(o: JsonObject?): CompanyJoined? {
        if (o == null || o.s("k") != "member.joined") return null
        val company = o.s("company") ?: return null
        return CompanyJoined(o.s("name") ?: "", company, o.s("companyId"), o.s("host"))
    }

    fun groupWith(o: JsonObject?): GroupWith? {
        if (o == null || o.s("k") != "group.created") return null
        val with = o.s("with") ?: return null
        return GroupWith(o.s("name") ?: "", with)
    }

    /** Payload JSON de un mensaje de sistema; null si no es JSON. */
    fun payload(m: MessageDTO): JsonObject? =
        if (m.kind == "system" && m.body.length <= 32_768 && m.body.startsWith("{")) runCatching { TcJson.parseToJsonElement(m.body) as JsonObject }.getOrNull() else null

    /** Soy de la empresa que llegó: `companyId` es una de mis empresas. */
    fun iAmCompany(d: BootstrapDTO, companyId: String?): Boolean = companyId != null && companyId in mine(d)

    /** Primer nombre para el saludo. */
    fun firstName(name: String): String = name.trim().split(' ').firstOrNull().orEmpty()
}

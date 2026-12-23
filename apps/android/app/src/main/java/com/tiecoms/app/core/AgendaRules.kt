package com.tiecoms.app.core

import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * CH125 · Reglas de la agenda, las mismas de la web (apps/web/src/agenda.ts): qué sigue, cuánto falta, qué espera mi
 * respuesta y qué tengo en común con alguien. Sin interfaz, con pruebas.
 */
object AgendaRules {
    private const val MIN = 60_000L
    private const val HOUR = 60 * MIN
    private const val DAY = 24 * HOUR

    private fun ms(iso: String): Long? = runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
    fun start(e: CalendarEventDTO): Long = ms(e.startsAt) ?: 0L
    fun end(e: CalendarEventDTO): Long = ms(e.endsAt) ?: start(e)
    val byStart: Comparator<CalendarEventDTO> = compareBy<CalendarEventDTO> { start(it) }.thenBy { it.title }.thenBy { it.id }
    fun rsvpOf(e: CalendarEventDTO, userId: String): String? = e.invitees.firstOrNull { it.userId == userId }?.rsvp

    /** SOON: empieza en la próxima hora. */
    enum class Moment { CANCELLED, PAST, LIVE, SOON, AHEAD }
    fun momentOf(e: CalendarEventDTO, now: Long): Moment = when {
        e.cancelledAt != null -> Moment.CANCELLED
        end(e) <= now -> Moment.PAST
        start(e) <= now -> Moment.LIVE
        start(e) - now <= HOUR -> Moment.SOON
        else -> Moment.AHEAD
    }
    private fun open(e: CalendarEventDTO, now: Long) = momentOf(e, now).let { it != Moment.CANCELLED && it != Moment.PAST }

    /** Desde 10 minutos antes y hasta que termina se ofrece entrar. */
    fun canJoin(e: CalendarEventDTO, now: Long): Boolean = open(e, now) && start(e) - now <= 10 * MIN

    enum class Scale { NOW, MIN, HOUR, DAY }
    /** Lo que falta en la medida que sirve: minutos, horas o días de calendario (NOW: minutos para que termine). null si ya pasó o se canceló. */
    data class Left(val scale: Scale, val n: Int)
    fun countdown(e: CalendarEventDTO, now: Long, zone: ZoneId = ZoneId.systemDefault()): Left? {
        if (!open(e, now)) return null
        if (momentOf(e, now) == Moment.LIVE) return Left(Scale.NOW, maxOf(1, Math.ceil((end(e) - now) / MIN.toDouble()).toInt()))
        val left = start(e) - now
        if (left < HOUR) return Left(Scale.MIN, maxOf(1, Math.round(left / MIN.toDouble()).toInt()))
        fun day(t: Long) = Instant.ofEpochMilli(t).atZone(zone).toLocalDate()
        val days = ChronoUnit.DAYS.between(day(now), day(start(e))).toInt()
        return if (days < 1) Left(Scale.HOUR, Math.round(left / HOUR.toDouble()).toInt()) else Left(Scale.DAY, days)
    }

    /** La reunión que sigue: la que está pasando y, si no, la más cercana de aquí a [within]. No cuentan las que dije que no ni las de todo el día. */
    fun nextUp(events: Collection<CalendarEventDTO>, me: String, now: Long, within: Long = DAY): CalendarEventDTO? = events.filter { e ->
        when (momentOf(e, now)) {
            Moment.LIVE, Moment.SOON -> true
            Moment.AHEAD -> start(e) - now <= within
            else -> false
        } && rsvpOf(e, me) != "no" && end(e) - start(e) < DAY
    }.sortedWith(compareByDescending<CalendarEventDTO> { momentOf(it, now) == Moment.LIVE }.then(byStart)).firstOrNull()

    /** Cuánto antes de empezar sale la reunión arriba de su chat. */
    const val STRIP_BEFORE = 45 * MIN
    /** La reunión que va arriba del chat: en curso o por empezar en 45 minutos o menos. */
    fun strip(events: Collection<CalendarEventDTO>, conversationId: String, me: String, now: Long): CalendarEventDTO? =
        nextUp(events.filter { it.conversationId == conversationId }, me, now, 0)?.takeIf { start(it) - now <= STRIP_BEFORE }

    /** Invitaciones que siguen sin mi respuesta, la más próxima primero. */
    fun unanswered(events: Collection<CalendarEventDTO>, me: String, now: Long): List<CalendarEventDTO> =
        events.filter { rsvpOf(it, me) == "pending" && open(it, now) }.sortedWith(byStart)

    // ---------- En común con una persona ----------
    data class Meetings(val next: List<CalendarEventDTO>, val past: List<CalendarEventDTO>)
    /** Reuniones donde estamos los dos (organiza o está invitado): las que vienen, de la más próxima a la más lejana, y las últimas que pasaron. */
    fun meetingsWith(events: Collection<CalendarEventDTO>, me: String, other: String, now: Long): Meetings {
        fun inIt(e: CalendarEventDTO, id: String) = e.organizerId == id || e.invitees.any { it.userId == id && (it.rsvp != "no" || end(e) > now) }
        val both = events.filter { it.cancelledAt == null && inIt(it, me) && inIt(it, other) }
        val (next, past) = both.partition { end(it) > now }
        return Meetings(next.sortedWith(byStart), past.sortedWith(byStart.reversed()))
    }

    /** [mine]: me toca a mí y me lo pidió o lo creó esa persona. [theirs]: lo que tiene ella. */
    data class Tasks(val theirs: List<IssueDTO>, val mine: List<IssueDTO>)
    private fun assignees(i: IssueDTO): List<String> = i.assigneeIds.ifEmpty { listOfNotNull(i.ownerId) }
    private fun isOpen(i: IssueDTO) = !i.closed && i.conversationId != null
    private val byDue: Comparator<IssueDTO> = compareBy<IssueDTO> { it.dueDate ?: "9" }.thenByDescending { it.updatedAt }.thenBy { it.id }
    fun tasksWith(issues: Collection<IssueDTO>, me: String, other: String): Tasks {
        val open = issues.filter { isOpen(it) }.sortedWith(byDue)
        return Tasks(
            theirs = open.filter { other in assignees(it) },
            mine = open.filter { val who = assignees(it); me in who && other !in who && (it.createdBy == other || it.requestedBy == other) },
        )
    }
    // ---------- En común con una empresa ----------
    /** Su gente y los grupos que son de ella ([GroupBox.reach]). En uno de varias empresas cuenta solo aquello donde está su gente. */
    data class Reach(val people: Set<String> = emptySet(), val groups: Set<String> = emptySet())

    /** Reuniones con una empresa: las de sus grupos y las que organiza o a las que va alguien de allá. */
    fun meetingsWith(events: Collection<CalendarEventDTO>, reach: Reach, now: Long): Meetings {
        val (next, past) = events.filter { e ->
            e.cancelledAt == null && (e.conversationId in reach.groups || e.organizerId in reach.people || e.invitees.any { it.rsvp != "no" && it.userId in reach.people })
        }.partition { end(it) > now }
        return Meetings(next.sortedWith(byStart), past.sortedWith(byStart.reversed()))
    }

    /** [mine]: lo que me toca. [theirs]: lo que le toca a su gente. [rest]: lo demás de sus grupos. */
    data class CompanyTasks(val mine: List<IssueDTO>, val theirs: List<IssueDTO>, val rest: List<IssueDTO>)
    /** Tareas abiertas con una empresa. Una derivada sale solo si la principal no está. */
    fun tasksWith(issues: Collection<IssueDTO>, me: String, reach: Reach): CompanyTasks {
        val open = issues.filter { i -> isOpen(i) && (i.conversationId in reach.groups || (assignees(i) + i.createdBy + i.requestedBy).any { it in reach.people }) }
        val here = open.mapTo(HashSet()) { it.id }
        val list = open.filter { it.parentIssueId == null || it.parentIssueId !in here }.sortedWith(byDue)
        return CompanyTasks(list.filter { me in assignees(it) }, list.filter { val who = assignees(it); me !in who && who.any { p -> p in reach.people } },
            list.filter { i -> assignees(i).none { it == me || it in reach.people } })
    }

    /** Grupos donde estamos los dos (sin hilos ni sidechats), el más activo primero. */
    fun groupsWith(d: BootstrapDTO, other: String): List<ConversationDTO> =
        d.conversations.filter { it.kind != "direct" && it.parentId == null && other in it.memberIds && d.me.id in it.memberIds }
            .sortedByDescending { it.lastMessageAt ?: "" }
}

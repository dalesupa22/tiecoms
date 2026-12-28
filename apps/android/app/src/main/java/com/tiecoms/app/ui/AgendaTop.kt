package com.tiecoms.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tiecoms.app.R
import com.tiecoms.app.core.AgendaRules
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.CalendarEventDTO
import com.tiecoms.app.core.CalendarGrid
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.ZoneId

// CH125 · Lo que sigue: la reunión arriba del chat y lo primero de la agenda.

private const val DAY_MS = 24 * 3600_000L
private fun lastsAllDay(ev: CalendarEventDTO) = AgendaRules.end(ev) - AgendaRules.start(ev) >= DAY_MS

/** «En curso · termina en 20 min», «En 12 min», «En 3 h», «Mañana»; null si ya pasó o no dice nada (todo el día en curso). */
@Composable
internal fun leftText(ev: CalendarEventDTO, now: Long): String? {
    val left = AgendaRules.countdown(ev, now) ?: return null
    return when (left.scale) {
        AgendaRules.Scale.NOW -> if (lastsAllDay(ev)) null else stringResource(R.string.cal_now) + if (left.n < 60) " · " + stringResource(R.string.cal_ends_in, left.n) else ""
        AgendaRules.Scale.MIN -> stringResource(R.string.cal_in_min, left.n)
        AgendaRules.Scale.HOUR -> stringResource(R.string.cal_in_hour, left.n)
        AgendaRules.Scale.DAY -> if (left.n == 1) stringResource(R.string.cal_tomorrow) else stringResource(R.string.cal_in_days, left.n)
    }
}

@Composable
private fun JoinButton(ev: CalendarEventDTO, tag: String) {
    val ctx = LocalContext.current
    Button(onClick = { ev.location?.let { openJoinUrl(ctx, it.trim()) } }, contentPadding = PaddingValues(horizontal = 14.dp), modifier = Modifier.heightIn(min = 40.dp).testTag(tag)) {
        Text(stringResource(R.string.cal_join))
    }
}

// ---------- Arriba del chat ----------
/** Las que cerré: no vuelven a salir mientras la app siga abierta. */
private val closedStrips = mutableStateListOf<String>()

/** La reunión de este chat que está pasando o empieza en 45 minutos o menos: entrar, verla o cerrar el aviso. */
@Composable
fun MeetingStrip(conversationId: String, data: BootstrapDTO, onOpenEvent: (String) -> Unit) {
    val client = LocalClient.current
    val events by client.selectRef { it.events }
    val now = rememberMinute()
    val ev = remember(events, conversationId, data.me.id, now) { AgendaRules.strip(events.values, conversationId, data.me.id, now) } ?: return
    if (ev.id in closedStrips) return
    val live = AgendaRules.momentOf(ev, now) == AgendaRules.Moment.LIVE
    Surface(
        color = if (live) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.secondaryContainer,
        contentColor = if (live) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = Modifier.fillMaxWidth().testTag("meetingStrip"),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).clickable(role = Role.Button) { onOpenEvent(ev.id) }.heightIn(min = 52.dp).padding(start = 14.dp, end = 8.dp, top = 6.dp, bottom = 6.dp)
                .semantics(mergeDescendants = true) {}.testTag("meetingStripOpen"), verticalArrangement = Arrangement.Center) {
                Text(ev.title, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(leftText(ev, now) ?: fmtTime(ev.startsAt), style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (isUrl(ev.location)) JoinButton(ev, "meetingStripJoin")
            IconButton(onClick = { closedStrips += ev.id }, modifier = Modifier.testTag("meetingStripClose")) { Icon(Icons.Filled.Close, stringResource(R.string.close), Modifier.size(20.dp)) }
        }
    }
}

// ---------- Arriba de la agenda ----------
/**
 * Lo primero de la agenda, aunque abajo se esté mirando otra fecha: la reunión en curso o la que sigue (con «Unirse») y
 * las invitaciones que esperan mi respuesta, que se contestan aquí mismo. No ocupa nada si no hay ninguna de las dos.
 */
@Composable
fun AgendaTop(data: BootstrapDTO, onOpenEvent: (String) -> Unit, modifier: Modifier = Modifier, compact: Boolean = false) {
    val client = LocalClient.current
    val events by client.selectRef { it.events }
    val now = rememberMinute()
    val zone = ZoneId.systemDefault()
    val week = CalendarGrid.weekStart(LocalDate.now(zone))
    LaunchedEffect(client, week) {
        try { client.loadEvents(week.minusDays(7).atStartOfDay(zone).toInstant(), week.plusDays(49).atStartOfDay(zone).toInstant()) }
        catch (e: CancellationException) { throw e } catch (_: Exception) { /* el calendario de abajo ya avisa si no carga */ }
    }
    val visible = remember(data.conversations) { data.conversations.mapTo(HashSet()) { it.id } }
    val mine = remember(events, visible) { events.values.filter { it.conversationId in visible } }
    val next = remember(mine, now) { AgendaRules.nextUp(mine, data.me.id, now) }
    val waiting = remember(mine, now) { AgendaRules.unanswered(mine, data.me.id, now) }
    if (next == null && waiting.isEmpty()) return
    var every by rememberSaveable { mutableStateOf(false) }
    // En Día y Mes solo la línea «Por responder · N»: se abre al tocar y no empuja el calendario.
    val shown = if (compact) 0 else WAITING_SHOWN
    Column(modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (next != null) NextCard(next, data, now, onOpenEvent)
        if (waiting.isNotEmpty()) Column(Modifier.fillMaxWidth().testTag("agendaToAnswer")) {
            Row(Modifier.fillMaxWidth().heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
                SectionHeader("${stringResource(R.string.cal_to_answer)} · ${waiting.size}", Modifier.weight(1f).semantics { heading() })
                if (waiting.size > shown) TextButton(onClick = { every = !every }, modifier = Modifier.testTag("agendaToAnswerAll")) { Text(stringResource(if (every) R.string.info_less else R.string.cal_see_all)) }
            }
            (if (every) waiting else waiting.take(shown)).forEach { ev -> key(ev.id) { WaitingRow(ev, data, onOpenEvent) } }
        }
    }
}
private const val WAITING_SHOWN = 2

@Composable
private fun NextCard(ev: CalendarEventDTO, data: BootstrapDTO, now: Long, onOpen: (String) -> Unit) {
    val ctx = LocalContext.current
    val moment = AgendaRules.momentOf(ev, now)
    val live = moment == AgendaRules.Moment.LIVE
    val conv = data.conversations.firstOrNull { it.id == ev.conversationId }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(if (live) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable(role = Role.Button) { onOpen(ev.id) }.heightIn(min = 64.dp).padding(start = 14.dp, end = 10.dp, top = 8.dp, bottom = 8.dp).testTag("agendaNext"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val fg = if (live) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface
        Column(Modifier.weight(1f)) {
            // «En curso · termina en 20 min» ya dice qué es; si no, «Lo que sigue · En 3 h».
            Text(if (live) leftText(ev, now) ?: stringResource(R.string.cal_now) else listOfNotNull(stringResource(R.string.cal_next_up), leftText(ev, now)).joinToString(" · "),
                style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = if (live) fg else MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(ev.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, color = fg, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(listOfNotNull("${fmtTime(ev.startsAt)}–${fmtTime(ev.endsAt)}", conv?.let { titleOf(ctx, it, data) }).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall, color = if (live) fg else MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (isUrl(ev.location) && (moment == AgendaRules.Moment.SOON || AgendaRules.canJoin(ev, now))) { Spacer(Modifier.width(8.dp)); JoinButton(ev, "agendaNextJoin") }
    }
}

/** Una invitación sin contestar, con Voy / Tal vez / No voy. */
@Composable
private fun WaitingRow(ev: CalendarEventDTO, data: BootstrapDTO, onOpen: (String) -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val scope = rememberCoroutineScope()
    val conv = data.conversations.firstOrNull { it.id == ev.conversationId }
    var busy by remember { mutableStateOf(false) }
    fun answer(r: String) {
        if (busy) return
        busy = true
        scope.launch {
            try { client.rsvp(ev.id, r) } catch (e: CancellationException) { throw e } catch (e: Exception) { container.toast(errorText(ctx, e)) } finally { busy = false }
        }
    }
    Column(Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("toAnswer-${ev.id}")) {
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).clickable(role = Role.Button) { onOpen(ev.id) }.heightIn(min = 44.dp).padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            val (bg, _) = eventColors(data, ev)
            Box(Modifier.size(10.dp).background(bg, CircleShape))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(ev.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(listOfNotNull(fmtWhen(ev), conv?.let { titleOf(ctx, it, data) }).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("yes" to R.string.cal_ans_yes, "maybe" to R.string.cal_ans_maybe, "no" to R.string.cal_ans_no).forEach { (r, label) ->
                FilledTonalButton(onClick = { answer(r) }, enabled = !busy, contentPadding = PaddingValues(horizontal = 6.dp), modifier = Modifier.weight(1f).heightIn(min = 40.dp).testTag("answer-$r-${ev.id}")) {
                    Text(stringResource(label), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

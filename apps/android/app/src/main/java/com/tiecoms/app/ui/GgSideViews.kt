package com.tiecoms.app.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.draw.clip

import androidx.lifecycle.compose.collectAsStateWithLifecycle

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tiecoms.app.R
import com.tiecoms.app.core.ApiException
import com.tiecoms.app.core.GgDraft
import com.tiecoms.app.core.GgQuotedDTO
import com.tiecoms.app.core.GgSide
import com.tiecoms.app.core.GgSideMessageDTO
import com.tiecoms.app.core.GgSuggestion
import com.tiecoms.app.core.TieComsClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/*
 * gg dentro del chat (docs/CONTRATO-GG-CHAT-WA-INBOX.md, parte B). Píldora gg abajo (1.7.13), hoja «gg de este chat»,
 * «Responder por mí» (3 borradores + tonos), citar, «Seguir con gg» y sugerencias de varios mensajes.
 * Nada se envía ni se ejecuta solo: los borradores caen al compositor y las acciones abren los diálogos de siempre.
 */

private val GgInk = Color(0xFF17161F)
private val GgSpark = Color(0xFFFF5A36)

/** «Abrir en gg»: el asistente general (lo pone AppRoot). */
val LocalOpenGeneralGg = staticCompositionLocalOf<() -> Unit> { {} }

/** Borradores de gg que esperan a su compositor (por conversación). El compositor los toma al verlos; nunca se envían solos. */
object GgDrafts {
    val pending = MutableStateFlow<Map<String, String>>(emptyMap())
    fun put(conversationId: String, text: String) { if (text.isNotBlank()) pending.value = pending.value + (conversationId to text) }
    fun take(conversationId: String): String? = pending.value[conversationId]?.also { pending.value = pending.value - conversationId }
}

/** Only a small UI summary is retained. Private WhatsApp sources never enter this cache. */
private object GgKnownSummary {
    private var owner: String? = null
    private val values = linkedMapOf<String, Pair<Int, Boolean>>()
    fun get(account: String, source: String): Pair<Int, Boolean>? {
        if (owner != account) { values.clear(); owner = account }
        return if (GgSide.isWhatsApp(source)) null else values[source]
    }
    fun put(account: String, source: String, pending: Int, history: Boolean) {
        get(account, source)
        if (GgSide.isWhatsApp(source)) return
        values[source] = pending to history
        if (values.size > 128) values.remove(values.keys.first())
    }
}

/** Estado de «gg de este chat» para una fuente (`c:<id>` o `wa:<cuenta>:<jid>`). */
@Stable
class GgSideModel(private val client: TieComsClient, val source: String, private val scope: CoroutineScope) {
    private var purged = false
    private val generation = client.sessionGeneration
    private val owner = client.myId
    private val summaryOwner = "${client.baseUrl}|$owner|$generation"
    private val known = GgKnownSummary.get(summaryOwner, source)
    private fun requireOwner() {
        if (purged || client.sessionGeneration != generation || client.myId != owner) throw kotlinx.coroutines.CancellationException("Session changed")
    }
    val messages = mutableStateListOf<GgSideMessageDTO>()
    var pending by mutableStateOf(known?.first ?: 0)
    var hasConversation by mutableStateOf(known?.second ?: false)
    private fun saveSummary() {
        requireOwner()
        hasConversation = messages.any { it.role == "user" }
        GgKnownSummary.put(summaryOwner, source, pending, hasConversation)
    }
    /** null = no se sabe; false = el servidor no lo tiene (404) o no hay acceso: se oculta el botón. */
    var available by mutableStateOf<Boolean?>(null)
    var open by mutableStateOf(false)
    /** Se cerró la hoja con historial: «Seguir con gg» sobre el compositor. */
    var closedWithHistory by mutableStateOf(false)
    var busy by mutableStateOf(false)
    var error by mutableStateOf(false)
    val quoted = mutableStateListOf<GgQuotedDTO>()
    /** Las 3 burbujitas sobre la caja (se piden al tocar ✨, nunca solas). */
    var quick by mutableStateOf<List<GgDraft>?>(null)
    var quickBusy by mutableStateOf(false)
    /** CH125: no se pudieron pedir; antes no se veía nada. */
    var quickError by mutableStateOf(false)
    /** CH125: el mensaje para el que se redactaron: si llega otro, ya no responden a lo último ([GgSide.draftState]). */
    var quickFor by mutableStateOf<GgSide.Target?>(null)
        private set
    /** El mensaje que ahora espera mi respuesta (lo pone el chat). */
    var target by mutableStateOf<GgSide.Target?>(null)
    private var quickJob: kotlinx.coroutines.Job? = null
    /** Lo que falló, para «Reintentar». */
    private var failed: (suspend () -> Unit)? = null
    /** Pedido que espera el permiso de IA (403 ai_consent_required). */
    var consentFor by mutableStateOf<(suspend () -> Unit)?>(null)
    private var opened = false

    fun purgePrivacy() {
        purged = true
        messages.clear(); quoted.clear(); closeQuick(); pending = 0; open = false; opened = false; failed = null; target = null
        closedWithHistory = false; hasConversation = false; consentFor = null; available = false
    }

    suspend fun loadSummary() {
        try {
            requireOwner()
            val counts = client.ggPending(listOf(source))
            requireOwner()
            pending = counts[source] ?: 0
            GgKnownSummary.put(summaryOwner, source, pending, hasConversation)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            // A summary failure must not prevent a direct open or load the complete history.
            if (client.ggSideMissing) available = false
        }
    }

    suspend fun load() {
        if (client.ggSideMissing) { available = false; return }
        try {
            requireOwner()
            val t = client.ggSide(source)
            requireOwner()
            messages.clear(); messages.addAll(t.messages); pending = t.pending; available = true
            saveSummary()

        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            // 404/403 de acceso: sin botón para esta fuente. Red caída: se deja visible (null) y se reintenta al abrir.
            if (e is ApiException && (e.status == 404 || (e.status == 403 && e.code != "ai_consent_required"))) { available = false; open = false }
            else throw e
        }
    }

    private fun run(block: suspend () -> Unit) {
        scope.launch {
            busy = true; error = false; failed = null
            try { requireOwner(); block(); requireOwner(); saveSummary() } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                opened = false
                if (e is ApiException && e.status == 403 && e.code == "ai_consent_required") consentFor = block else { failed = block; error = true }
            } finally { busy = false }
        }
    }
    /** Repite lo que falló (abrir, la pregunta o los borradores), sin volver a escribirlo. */
    fun retry() { val again = failed ?: return; if (!busy) run(again) }

    fun allowConsent() {
        val again = consentFor ?: return
        consentFor = null
        scope.launch {
            busy = true
            error = false; failed = null
            try { requireOwner(); client.setAiConsent(true); requireOwner(); again(); saveSummary() } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                failed = again; error = true
            } finally { busy = false }
        }
    }

    /** Abre la hoja; sin mensajes, gg saluda con lo que vio (POST /open). */
    fun show() {
        open = true; closedWithHistory = false
        if (opened) return
        opened = true
        if (messages.isNotEmpty() && available == true) return
        run {
            if (messages.isEmpty() && available != true) load()
            if (available == false) return@run
            if (messages.isEmpty()) { val m = client.ggSideOpen(source); requireOwner(); messages.add(m); pending = m.extra?.pending?.size ?: pending }
        }
    }

    fun hide() { quoted.clear(); open = false; closedWithHistory = messages.isNotEmpty() }

    fun quote(q: GgQuotedDTO) { if (quoted.none { it.id == q.id }) quoted.add(q) }

    fun ask(text: String, quotedIds: List<String> = quoted.map { it.id }) {
        val t = text.trim()
        if (t.isEmpty() || busy) return
        val q = quoted.toList().filter { it.id in quotedIds }
        val local = GgSideMessageDTO(id = "local-" + System.nanoTime(), role = "user", body = t, quoted = q.ifEmpty { null })
        messages.add(local)
        quoted.clear()
        run {
            val r = client.ggSideAsk(source, t, quotedIds)
            requireOwner()
            r.question?.takeIf { it.id.isNotEmpty() }?.let { saved -> val i = messages.indexOfFirst { it.id == local.id }; if (i >= 0) messages[i] = saved }
            messages.add(r.message)
        }
    }

    /** «Responder por mí»: 3 borradores; quedan guardados también en el hilo de gg. */
    fun replyForMe(tone: String? = null, quotedIds: List<String> = quoted.map { it.id }) {
        if (busy) return
        run {
            val drafts = client.ggReplyForMe(source, tone, quotedIds)
            // El servidor lo guarda como mensaje de gg: se vuelve a pedir el hilo; si falla, se muestra igual.
            val t = try { client.ggSide(source) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; null }
            requireOwner()
            if (t != null && t.messages.lastOrNull()?.extra?.drafts?.isNotEmpty() == true) { messages.clear(); messages.addAll(t.messages) }
            else if (runCatching { client.requireWaSource(source) }.isSuccess) messages.add(GgSideMessageDTO(id = "local-" + System.nanoTime(), role = "gg", body = "", extra = com.tiecoms.app.core.GgExtraDTO(drafts = drafts)))
        }
    }

    /** Las burbujitas sobre la caja (atajo de «Responder por mí»): son para el último mensaje que hay AL PEDIRLAS. */
    fun loadQuick() {
        if (quickBusy) return
        quickJob = scope.launch {
            quickBusy = true; quickError = false; quick = null
            val asked = target
            val ask: suspend () -> Unit = {
                requireOwner()
                val result = client.ggReplyForMe(source, null, emptyList()).filter { it.text.isNotBlank() }.take(3)
                requireOwner()
                quickFor = asked; quick = result.ifEmpty { null }; quickError = result.isEmpty()
            }
            try { ask() } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                if (e is ApiException && e.status == 403 && e.code == "ai_consent_required") consentFor = ask else quickError = true
            } finally { quickBusy = false }
        }
    }
    /** ✕ de las burbujitas: también deja de esperar si gg todavía estaba pensando. */
    fun closeQuick() { quickJob?.cancel(); quickJob = null; quick = null; quickError = false; quickFor = null }

    fun newSession() { run { client.ggSideNew(source); requireOwner(); val greeting = client.ggSideOpen(source); requireOwner(); messages.clear(); quoted.clear(); messages.add(greeting) } }

    suspend fun suggest(ids: List<String>): List<GgSuggestion> = GgSide.dedupe(client.ggSuggest(source, ids))
}

@Composable
fun rememberGgSide(source: String, enabled: Boolean): GgSideModel? {
    val client = LocalClient.current
    val scope = rememberCoroutineScope()
    if (!enabled) return null
    // CH035: solo la privacidad de WhatsApp; esta función devuelve un valor, así que lo que lea recompone a quien la llama (el chat entero).
    val privacy = client.selectRef { it.waPrivacy }.value
    val model = remember(source, client, client.sessionGeneration) { GgSideModel(client, source, scope) }
    val epoch = remember(source, client, client.sessionGeneration) { privacy.token(source) }
    val permitted = privacy.allows(source) && privacy.token(source) == epoch
    // Opening a chat (including one with a hidden pill) never downloads the assistant history.
    LaunchedEffect(model, permitted) { if (!permitted) model.purgePrivacy() else model.loadSummary() }
    androidx.compose.runtime.DisposableEffect(model) { onDispose { if (com.tiecoms.app.core.WaInbox.isWa(source)) model.purgePrivacy() } }
    if (!permitted) return null
    return model
}

/** Diálogo de permiso de IA (el mismo banner de siempre, con el alcance de esta hoja). */
@Composable
fun GgConsentDialog(model: GgSideModel) {
    if (model.consentFor == null) return
    AlertDialog(
        onDismissRequest = { model.consentFor = null },
        title = { Text(stringResource(R.string.ggs_consent_title)) },
        text = { Text(stringResource(R.string.ggs_consent_body)) },
        confirmButton = { TextButton(onClick = { model.allowConsent() }, modifier = Modifier.testTag("ggsConsentAllow")) { Text(stringResource(R.string.ggs_consent_allow)) } },
        dismissButton = { TextButton(onClick = { model.consentFor = null }) { Text(stringResource(R.string.cancel)) } },
        modifier = Modifier.testTag("ggsConsentDialog"),
    )
}

@Composable
private fun styleName(s: String) = stringResource(when (s) { "warm" -> R.string.ggs_style_warm; "action" -> R.string.ggs_style_action; else -> R.string.ggs_style_short })

@Composable
private fun toneName(t: String) = stringResource(when (t) { "me" -> R.string.ggs_tone_me; "shorter" -> R.string.ggs_tone_shorter; "formal" -> R.string.ggs_tone_formal; else -> R.string.ggs_tone_more })

@Composable
private fun Chip(text: String, tag: String? = null, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.heightIn(min = 36.dp).then(if (tag != null) Modifier.testTag(tag) else Modifier)) {
        Text(text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
    }
}

/**
 * Hoja «gg de este chat». [onUseDraft]: el texto va al compositor como «Borrador de gg» (o al portapapeles en
 * WhatsApp sin envío). [onAction]: «Crear tarea» / «Recordatorio» de un borrador «Con acción», con su diálogo prellenado.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun GgSideSheet(
    model: GgSideModel, onUseDraft: (String) -> Unit, onAction: (com.tiecoms.app.core.GgActionDTO) -> Unit, onJump: (String) -> Unit,
) {
    val ggFocus = androidx.compose.ui.platform.LocalFocusManager.current
    val ggKeyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    androidx.compose.runtime.DisposableEffect(model) { onDispose { ggFocus.clearFocus(force = true); ggKeyboard?.hide() } }
    if (!model.open) return
    val openGeneral = LocalOpenGeneralGg.current
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var input by remember { mutableStateOf("") }
    var menu by remember { mutableStateOf(false) }
    var calendar by remember { mutableStateOf(false) }
    var mail by remember { mutableStateOf(false) }
    if (calendar) GgCalendarSheet(model.source, model.quoted.map { it.id }, onConsent = { model.consentFor = it }) { calendar = false }
    if (mail) GgMailSheet(model.source, model.quoted.map { it.id }, onConsent = { model.consentFor = it }) { mail = false }
    val list = rememberLazyListState()
    LaunchedEffect(model.messages.size, model.busy) { if (model.messages.isNotEmpty()) list.animateScrollToItem(model.messages.size) }
    val summarize = stringResource(R.string.ggs_summarize)
    val missing = stringResource(R.string.ggs_what_missing)
    val agreed = stringResource(R.string.ggs_what_agreed)
    ModalBottomSheet(onDismissRequest = { model.hide() }, sheetState = sheet, modifier = Modifier.testTag("ggSideSheet")) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.88f).navigationBarsPadding().imePadding()) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(30.dp).background(GgInk, CircleShape), contentAlignment = Alignment.Center) { Text("gg", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 13.sp) }
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f).semantics(mergeDescendants = true) { heading() }) {
                    Text(stringResource(R.string.ggs_title), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Text(stringResource(R.string.ggs_privacy), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag("ggSidePrivacy"))
                }
                Box {
                    IconButton(onClick = { menu = true }, modifier = Modifier.testTag("ggSideMenu")) { Icon(Icons.Filled.MoreVert, stringResource(R.string.menu_more)) }
                    AnchoredMenu(menu, listOf(
                        SheetItem(stringResource(R.string.calendar_find_slots), "📅", tag = "ggCalendarFind") { calendar = true },
                        SheetItem(stringResource(R.string.ggmail_compose).removePrefix("✉ "), "✉", tag = "ggMailCompose") { mail = true },
                        SheetItem(stringResource(R.string.ggs_new), "↺", tag = "ggSideNew") { model.newSession() },
                        SheetItem(stringResource(R.string.ggs_open_general), "↗", tag = "ggSideGeneral") { model.hide(); openGeneral() },
                    ), { menu = false })
                }
                IconButton(onClick = { model.hide() }) { Icon(Icons.Filled.Close, stringResource(R.string.close)) }
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(model.messages, key = { it.id.ifEmpty { it.createdAt + it.body.hashCode() } }) { m ->
                    val last = m === model.messages.lastOrNull()
                    GgSideBubble(m, last = last, onUseDraft = { t -> model.hide(); onUseDraft(t) }, onAction = { a -> model.hide(); onAction(a) },
                        onTone = { tone -> model.replyForMe(tone) }, onJump = { mid -> model.hide(); onJump(mid) },
                        // CH125: después de estos borradores llegó otro mensaje.
                        onNewer = if (last && !model.busy && GgSide.writtenBefore(m.createdAt, model.target)) ({ model.replyForMe() }) else null)
                }
                if (model.busy) item(key = "busy") {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp); Spacer(Modifier.width(8.dp))
                        Text(stringResource(if (rememberSlow(model.busy)) R.string.ggs_slow else R.string.ggs_thinking), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                if (model.error && !model.busy) item(key = "error") { GgFailed(onRetry = { model.retry() }) }
            }
            // Chips de arranque y «siguientes preguntas» (2 a 4) del último mensaje de gg.
            val follow = GgSide.followUps(model.messages)
            LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(vertical = 4.dp).testTag("ggSideChips")) {
                item { Chip("✨ " + stringResource(R.string.ggs_reply_for_me), "ggChipReply") { model.replyForMe() } }
                // gg propone, la persona confirma: nada se agenda ni se envía sin «Confirmar».
                item { Chip(stringResource(R.string.ggm_schedule), "ggMeetingChip") { calendar = true } }
                item { Chip(stringResource(R.string.ggmail_compose), "ggMailChip") { mail = true } }
                items(follow) { f -> Chip(f) { model.ask(f) } }
                if (follow.isEmpty()) {
                    item { Chip(summarize) { model.ask(summarize) } }
                    item { Chip(missing) { model.ask(missing) } }
                    item { Chip(agreed) { model.ask(agreed) } }
                }
            }
            if (model.quoted.isNotEmpty()) Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp).testTag("ggSideQuoted")) {
                model.quoted.toList().forEach { q ->
                    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp)).padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("❝ " + (if (q.author.isNotBlank()) q.author + ": " else "") + q.text, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        IconButton(onClick = { model.quoted.remove(q) }) { Icon(Icons.Filled.Close, stringResource(R.string.cancel), Modifier.size(16.dp)) }
                    }
                    Spacer(Modifier.size(4.dp))
                }
            }
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(input, { input = it.take(2000) }, placeholder = { Text(stringResource(R.string.ggs_ask_placeholder), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    maxLines = 4, shape = RoundedCornerShape(24.dp), modifier = Modifier.weight(1f).testTag("ggSideInput"))
                IconButton(onClick = { model.ask(input); input = "" }, enabled = input.isNotBlank() && !model.busy, modifier = Modifier.testTag("ggSideSend")) {
                    Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.send))
                }
            }
        }
    }
    GgConsentDialog(model)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GgSideBubble(m: GgSideMessageDTO, last: Boolean, onUseDraft: (String) -> Unit, onAction: (com.tiecoms.app.core.GgActionDTO) -> Unit, onTone: (String) -> Unit, onJump: (String) -> Unit,
                         onNewer: (() -> Unit)? = null) {
    val mine = m.role == "user"
    val data = LocalClient.current.state.value.data
    var reading by remember(m.id) { mutableStateOf(false) }
    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
    if (reading && data != null) LongMessageReader(m.body, emptyList(), data, {}, { reading = false })
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        m.quoted.orEmpty().forEach { q ->
            Text("❝ " + (if (q.author.isNotBlank()) q.author + ": " else "") + q.text, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 300.dp))
        }
        if (m.body.isNotBlank()) Surface(
            shape = RoundedCornerShape(14.dp),
            color = if (mine) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier.widthIn(max = 320.dp),
        ) { Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            val long = m.body.length > 3000 || m.body.count { it == '\n' } > 30
            if (long || data == null) Text(m.body, style = MaterialTheme.typography.bodyMedium, maxLines = if (long) 30 else Int.MAX_VALUE, overflow = TextOverflow.Ellipsis)
            else MessageText(m.body, emptyList(), MaterialTheme.colorScheme.onSurface, data, {})
            if (long && data != null) TextButton(onClick = { keyboard?.hide(); reading = true }, modifier = Modifier.testTag("ggReadWhole-${m.id}")) { Text(stringResource(R.string.msg_see_more)) }
        } }
        val ex = m.extra
        if (!mine && ex != null) {
            if (ex.pending.isNotEmpty()) Column(Modifier.padding(top = 6.dp).fillMaxWidth().testTag("ggSidePending")) {
                Text(stringResource(R.string.ggs_pending_title).uppercase(), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                ex.pending.forEach { p ->
                    Text("• " + p.text, style = MaterialTheme.typography.bodySmall, color = if (p.messageId != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.fillMaxWidth().then(if (p.messageId != null) Modifier.clickable { onJump(p.messageId) } else Modifier).padding(vertical = 4.dp))
                }
            }
            if (ex.drafts.isNotEmpty()) {
                Column(Modifier.padding(top = 6.dp).fillMaxWidth().testTag("ggSideDrafts"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (onNewer != null) GgNewer(onNewer)
                    ex.drafts.forEach { d -> DraftCard(d, onUseDraft, onAction) }
                }
                if (last) FlowRow(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    GgSide.TONES.forEach { t -> Chip(toneName(t), "ggTone-$t") { onTone(t) } }
                }
            }
        }
    }
}

@Composable
private fun DraftCard(d: GgDraft, onUseDraft: (String) -> Unit, onAction: (com.tiecoms.app.core.GgActionDTO) -> Unit) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surface,
        modifier = Modifier.fillMaxWidth().border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp)).testTag("ggDraft-${d.style}")) {
        Column(Modifier.padding(10.dp)) {
            Text(styleName(d.style).uppercase(), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = GgSpark)
            Text(d.text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(vertical = 4.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedButton(onClick = { onUseDraft(d.text) }, modifier = Modifier.testTag("ggUseDraft-${d.style}")) { Text(stringResource(R.string.ggs_use_draft)) }
                d.action?.let { a ->
                    TextButton(onClick = { onAction(a) }) {
                        Text((if (a.kind == "reminder") "⏰ " + stringResource(R.string.ggs_create_reminder) else "◆ " + stringResource(R.string.ggs_create_task)) + " · " + a.title,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

/**
 * 1.7.13: chats donde escondí la píldora de gg (con su ✕), por fuente (`c:<id>` o `wa:<cuenta>:<jid>`). Vive en el
 * teléfono (SharedPreferences): es una preferencia de pantalla, no un dato del servidor. Se vuelve a mostrar desde ⋯.
 */
object GgPillPrefs {
    private const val FILE = "gg_pill"
    private const val KEY = "hidden"
    private val state = MutableStateFlow<Set<String>?>(null)
    private fun prefs(ctx: android.content.Context) = ctx.applicationContext.getSharedPreferences(FILE, android.content.Context.MODE_PRIVATE)
    fun flow(ctx: android.content.Context): kotlinx.coroutines.flow.StateFlow<Set<String>?> {
        if (state.value == null) state.value = prefs(ctx).getStringSet(KEY, emptySet())?.toSet() ?: emptySet()
        return state
    }
    fun setHidden(ctx: android.content.Context, source: String, hidden: Boolean) {
        val now = (flow(ctx).value ?: emptySet()).let { if (hidden) it + source else it - source }
        state.value = now
        prefs(ctx).edit().putStringSet(KEY, now).apply()
    }
}

/** ¿Escondí gg en este chat? (reactivo: el ⋯ lo vuelve a mostrar sin recomponer a mano). */
@Composable
fun ggPillHidden(source: String): Boolean {
    val ctx = LocalContext.current
    val set by remember { GgPillPrefs.flow(ctx) }.collectAsStateWithLifecycle()
    return set?.contains(source) == true
}

/**
 * 1.7.13: la entrada a gg va ABAJO, encima de la caja de texto, en todos los chats (chaggu y WhatsApp): una píldora
 * pequeña «✨ Preguntar a gg» (o «✨ Continuar con gg» si ya hay conversación con gg aquí) con el número de
 * pendientes. La ✕ la esconde en ESTE chat (persistido); cerrar la hoja de gg no la vuelve a forzar. Ocupa su propia
 * fila (no flota), así no tapa mensajes ni el aviso de «está descansando». La disponibilidad no cambia: se muestra
 * con la misma regla que tenía el botón de la cabecera (`available != false`).
 */
@Composable
fun GgAskPill(model: GgSideModel?, modifier: Modifier = Modifier, trailing: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {}) {
    if (model == null || model.available == false) return
    val ctx = LocalContext.current
    val hidden = ggPillHidden(model.source)
    if (hidden) {
        // Escondida: solo queda lo de al lado (p. ej. «Responder por mí» en WhatsApp), si hay.
        Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, content = trailing)
        return
    }
    val label = stringResource(if (model.hasConversation || model.messages.any { it.role == "user" }) R.string.ggp_continue else R.string.ggp_ask)
    val pending = model.pending
    val pendingCd = if (pending > 0) stringResource(R.string.ggp_pending_cd, pending) else null
    Row(modifier.fillMaxWidth().padding(start = 12.dp, end = 4.dp, top = 2.dp, bottom = 2.dp).testTag("ggPill"), verticalAlignment = Alignment.CenterVertically) {
        Surface(
            onClick = { model.show() }, shape = RoundedCornerShape(50), enabled = !model.open,
            color = MaterialTheme.colorScheme.surfaceContainerHigh, contentColor = MaterialTheme.colorScheme.onSurface,
            border = androidx.compose.foundation.BorderStroke(1.dp, GgSpark.copy(alpha = 0.35f)),
            modifier = Modifier.heightIn(min = 40.dp).semantics { contentDescription = listOfNotNull(label.removePrefix("✨ "), pendingCd).joinToString(", ") }.testTag("ggPillOpen"),
        ) {
            Row(Modifier.padding(start = 12.dp, end = if (pending > 0) 6.dp else 12.dp, top = 5.dp, bottom = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(22.dp).background(GgSpark.copy(alpha = 0.12f), CircleShape), contentAlignment = Alignment.Center) {
                    Text("gg", color = GgSpark, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.width(7.dp))
                Text(label.removePrefix("✨ "), style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
                if (pending > 0) {
                    Spacer(Modifier.width(6.dp))
                    Box(Modifier.widthIn(min = 20.dp).background(GgSpark, CircleShape).padding(horizontal = 6.dp, vertical = 1.dp).testTag("ggPillCount"), contentAlignment = Alignment.Center) {
                        Text(if (pending > 99) "99+" else pending.toString(), color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
        val snackbar = LocalSnackbar.current
        val container = LocalContainer.current
        IconButton(onClick = {
            GgPillPrefs.setHidden(ctx, model.source, true)
            // 1.7.14: «gg quedó oculto… · Deshacer», y dice dónde recuperarlo (⋯ › Preguntar a gg).
            container.scope.launch {
                snackbar.currentSnackbarData?.dismiss()
                val r = snackbar.showSnackbar(ctx.getString(R.string.ggp_hidden_undo), actionLabel = ctx.getString(R.string.ggp_undo),
                    duration = androidx.compose.material3.SnackbarDuration.Long)
                if (r == androidx.compose.material3.SnackbarResult.ActionPerformed) GgPillPrefs.setHidden(ctx, model.source, false)
            }
        }, modifier = Modifier.size(36.dp).testTag("ggPillHide")) {
            Icon(Icons.Filled.Close, stringResource(R.string.ggp_hide), Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.weight(1f))
        trailing()
    }
}

/** «Preguntar a gg» desde ⋯: vuelve a mostrar la píldora en este chat y abre la hoja. */
fun GgSideModel.reopenFromMenu(ctx: android.content.Context) {
    GgPillPrefs.setHidden(ctx, source, false)
    show()
}

/** El servidor espera a gg hasta 60 s: pasado este rato se avisa, para que no parezca dañado. */
private const val SLOW_MS = 12_000L
@Composable
private fun rememberSlow(busy: Boolean): Boolean {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(busy) { slow = false; if (busy) { kotlinx.coroutines.delay(SLOW_MS); slow = true } }
    return slow && busy
}

/** «gg no pudo responder…» con Reintentar. */
@Composable
private fun GgFailed(onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite }.testTag("ggFailed"), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.ggs_error), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        TextButton(onClick = onRetry, modifier = Modifier.testTag("ggRetry")) { Text(stringResource(R.string.ai_retry), fontWeight = FontWeight.SemiBold) }
    }
}

/** «Llegó otro mensaje: redactar para ese»: lo de abajo respondía al anterior. */
@Composable
private fun GgNewer(onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(12.dp), color = GgSpark.copy(alpha = 0.12f), contentColor = MaterialTheme.colorScheme.onSurface, modifier = Modifier.heightIn(min = 40.dp).testTag("ggNewer")) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("↻", color = GgSpark, fontWeight = FontWeight.Bold); Spacer(Modifier.width(8.dp))
            Text(stringResource(R.string.ggs_reply_newer), style = MaterialTheme.typography.labelLarge)
        }
    }
}

/**
 * Las 3 burbujitas de respuesta sobre la caja (cargadas al tocar ✨). Tocar una = borrador en la caja. CH125: dicen si
 * gg tarda o falla (con Reintentar), avisan si ya llegó otro mensaje y se van solas cuando contesto.
 */
@Composable
fun GgQuickReplies(model: GgSideModel?, onUse: (String) -> Unit) {
    if (model == null) return
    val q = model.quick
    val state = if (q == null) GgSide.DraftState.FRESH else GgSide.draftState(model.quickFor, model.target)
    LaunchedEffect(state) { if (state == GgSide.DraftState.ANSWERED) model.closeQuick() }
    if ((q == null && !model.quickBusy && !model.quickError) || state == GgSide.DraftState.ANSWERED) return
    val cd = stringResource(R.string.ggs_quick_cd)
    val close: @Composable () -> Unit = { IconButton(onClick = { model.closeQuick() }, modifier = Modifier.size(40.dp).testTag("ggQuickClose")) { Icon(Icons.Filled.Close, stringResource(R.string.close), Modifier.size(16.dp)) } }
    Column(Modifier.fillMaxWidth().semantics { contentDescription = cd }.testTag("ggQuick")) {
        if (model.quickBusy) Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp); Spacer(Modifier.width(10.dp))
            Text(stringResource(if (rememberSlow(true)) R.string.ggs_slow else R.string.ggs_thinking), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f).semantics { liveRegion = androidx.compose.ui.semantics.LiveRegionMode.Polite })
            close()
        }
        else if (model.quickError) Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            GgFailed(onRetry = { model.loadQuick() }, Modifier.weight(1f)); close()
        }
        else {
            if (state == GgSide.DraftState.NEWER) Box(Modifier.padding(start = 12.dp, top = 4.dp)) { GgNewer { model.loadQuick() } }
            LazyRow(Modifier.fillMaxWidth(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                items(q.orEmpty()) { d ->
                    Surface(onClick = { model.closeQuick(); onUse(d.text) }, shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.secondaryContainer,
                        modifier = Modifier.widthIn(max = 240.dp).testTag("ggQuick-${d.style}")) {
                        Text(d.text, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
                    }
                }
                item { close() }
            }
        }
    }
}

/**
 * CH125 · Un borrador de gg nunca borra lo que la persona llevaba escrito: se cambia, se avisa y se puede deshacer.
 * [undo] recupera lo de antes.
 */
suspend fun offerUndoReplaced(ctx: android.content.Context, snackbar: androidx.compose.material3.SnackbarHostState, undo: () -> Unit) {
    snackbar.currentSnackbarData?.dismiss()
    val r = snackbar.showSnackbar(ctx.getString(R.string.ggs_replaced), actionLabel = ctx.getString(R.string.undo), duration = androidx.compose.material3.SnackbarDuration.Long)
    if (r == androidx.compose.material3.SnackbarResult.ActionPerformed) undo()
}

/**
 * Barra de la selección: «Cancelar», «✨ Pedir a gg (N)» (si gg está) y, en WhatsApp, «Llevar a un chat (N)» como acción principal.
 * Con las tres juntas hace scroll horizontal para no cortarse en pantallas angostas.
 */
@Composable
fun GgSelectionBar(count: Int, onAsk: (() -> Unit)?, onCancel: () -> Unit, modifier: Modifier = Modifier, onBring: (() -> Unit)? = null) {
    Row(modifier.horizontalScroll(rememberScrollState()).testTag("ggSelectionBar"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Surface(onClick = onCancel, shape = RoundedCornerShape(50), color = MaterialTheme.colorScheme.surfaceContainerHighest, shadowElevation = 3.dp, modifier = Modifier.testTag("selectionCancel")) {
            Text(stringResource(R.string.ggs_cancel_select), style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
        }
        if (onAsk != null) Surface(onClick = onAsk, enabled = count > 0, shape = RoundedCornerShape(50), color = if (onBring != null) MaterialTheme.colorScheme.surfaceContainerHighest else GgInk,
            contentColor = if (onBring != null) MaterialTheme.colorScheme.onSurface else Color.White, shadowElevation = if (onBring != null) 3.dp else 4.dp, modifier = Modifier.testTag("ggAskSelected")) {
            Text(stringResource(R.string.ggs_ask_n, count), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
        }
        if (onBring != null) Surface(onClick = onBring, enabled = count > 0, shape = RoundedCornerShape(50), color = Color(0xFF075E54), contentColor = Color.White, shadowElevation = 4.dp, modifier = Modifier.testTag("waBringSelected")) {
            Text(stringResource(R.string.wa_bring_n, count), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp))
        }
    }
}

/** Marca de selección sobre un mensaje: en modo «Seleccionar», tocar alterna (no abre nada). */
@Composable
fun GgSelectable(selecting: Boolean, selected: Boolean, onToggle: () -> Unit, content: @Composable () -> Unit) {
    if (!selecting) { content(); return }
    Box(Modifier.fillMaxWidth()) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.padding(end = 6.dp).size(22.dp).border(2.dp, if (selected) GgSpark else MaterialTheme.colorScheme.outline, CircleShape)
                .background(if (selected) GgSpark else Color.Transparent, CircleShape), contentAlignment = Alignment.Center) {
                if (selected) Text("✓", color = Color.White, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
            Box(Modifier.weight(1f)) { content() }
        }
        Box(Modifier.matchParentSize().background(if (selected) GgSpark.copy(alpha = 0.08f) else Color.Transparent).clickable(onClick = onToggle))
    }
}

/**
 * Sugerencias de gg para los mensajes elegidos: cada una con casilla y «Hacer estas N».
 * Nada se ejecuta aquí: [onRun] abre los diálogos de siempre ya llenos. «O pide lo que quieras…» va a la hoja.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GgSuggestSheet(model: GgSideModel, messageIds: List<String>, onRun: (List<GgSuggestion>) -> Unit, onFreeAsk: (String) -> Unit, onClose: () -> Unit) {
    var list by remember(messageIds) { mutableStateOf<List<GgSuggestion>?>(null) }
    var failed by remember(messageIds) { mutableStateOf(false) }
    val picked = remember(messageIds) { mutableStateListOf<String>() }
    var calendar by remember { mutableStateOf(false) }
    var mail by remember { mutableStateOf(false) }
    if (calendar) GgCalendarSheet(model.source, messageIds, onConsent = { model.consentFor = it }) { calendar = false }
    if (mail) GgMailSheet(model.source, messageIds, onConsent = { model.consentFor = it }) { mail = false }
    var free by remember { mutableStateOf("") }
    LaunchedEffect(messageIds) {
        try { list = model.suggest(messageIds).also { l -> picked.clear(); l.firstOrNull()?.let { picked.add(it.id) } } }
        catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            if (e is ApiException && e.status == 403 && e.code == "ai_consent_required") model.consentFor = { list = model.suggest(messageIds) } else failed = true
            if (list == null) list = emptyList()
        }
    }
    FormSheet(stringResource(R.string.ggs_suggest_title), onClose, tag = "ggSuggestSheet") {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { calendar = true }, modifier = Modifier.testTag("selectionFindSlots")) { Text(stringResource(R.string.ggm_schedule)) }
            OutlinedButton(onClick = { mail = true }, modifier = Modifier.testTag("selectionMail")) { Text(stringResource(R.string.ggmail_compose)) }
        }
        when {
            list == null -> CircularProgressIndicator()
            failed -> Text(stringResource(R.string.ggs_error), color = MaterialTheme.colorScheme.error)
            list!!.isEmpty() -> Text(stringResource(R.string.ggs_none), color = MaterialTheme.colorScheme.onSurfaceVariant)
            else -> list!!.forEach { s ->
                val on = s.id in picked
                Row(Modifier.fillMaxWidth().clickable { if (on) picked.remove(s.id) else picked.add(s.id) }.padding(vertical = 4.dp).testTag("ggSuggest-${s.id}"), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(on, null)
                    Spacer(Modifier.width(6.dp))
                    Column(Modifier.weight(1f)) {
                        Text(glyphOf(s.kind) + " " + s.title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                        (s.detail ?: s.draft)?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis) }
                    }
                }
            }
        }
        val chosen = list.orEmpty().filter { it.id in picked }
        if (chosen.isNotEmpty()) androidx.compose.material3.Button(onClick = { onClose(); onRun(chosen) }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("ggDoSelected")) {
            Text(if (chosen.size == 1) stringResource(R.string.ggs_do_one) else stringResource(R.string.ggs_do_n, chosen.size))
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(free, { free = it.take(2000) }, placeholder = { Text(stringResource(R.string.ggs_free_ask)) }, maxLines = 3, modifier = Modifier.weight(1f).testTag("ggFreeAsk"))
            IconButton(onClick = { val t = free; free = ""; onClose(); onFreeAsk(t) }, enabled = free.isNotBlank()) { Icon(Icons.AutoMirrored.Filled.Send, stringResource(R.string.send)) }
        }
    }
    GgConsentDialog(model)
}

private fun glyphOf(kind: String) = when (kind) { "task" -> "◆"; "reminder" -> "⏰"; "message_person" -> "✉"; "summary" -> "≡"; else -> "↩" }

/** Orden de ejecución: lo que abre otra pantalla (escribirle a alguien) va al final para no cortar los diálogos. */
fun ggRunOrder(list: List<GgSuggestion>): List<GgSuggestion> = list.sortedBy { if (it.kind == "message_person") 1 else 0 }

package com.tiecoms.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tiecoms.app.R
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.GroupAdmins
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.PersonDTO
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Grupos en común (CH102): grupos e internos donde estamos los dos. */
internal fun commonGroups(data: BootstrapDTO, personId: String): List<ConversationDTO> =
    data.conversations.filter { (it.kind == "group" || it.kind == "internal") && personId in it.memberIds && data.me.id in it.memberIds }

/** Hora local de la persona (people[].sleep.tz); null si no la comparte o la zona no es válida. */
internal fun personLocalTime(tz: String?, locale: java.util.Locale = java.util.Locale.getDefault()): String? = tz?.takeIf { it.isNotBlank() }?.let { z ->
    runCatching {
        java.time.ZonedDateTime.now(java.time.ZoneId.of(z))
            .format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT).withLocale(locale))
    }.getOrNull()
}

/**
 * CH102 Ficha de persona (web: PersonProfileDialog): foto grande, nombre, cargo, empresa con su logo, etiquetas
 * (admin del grupo, invitado externo, bot), hora local, Mensaje / Llamar / Video, datos y «Grupos en común · N».
 * Sin acciones para mí ni para los bots.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PersonProfileSheet(person: PersonDTO, conversationId: String?, onDismiss: () -> Unit, onOpenConversation: (String) -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val state by client.state.collectAsStateWithLifecycle()
    val data = state.data ?: return
    val p = Names.person(data, person.id) ?: person
    val org = Names.org(data, p.orgId)
    val conv = conversationId?.let { c -> data.conversations.firstOrNull { it.id == c } }
    val isMe = p.id == data.me.id
    val isBot = GroupAdmins.isBot(p)
    val common = remember(data, p.id) { commonGroups(data, p.id) }
    val localTime = remember(p.sleep?.tz) { personLocalTime(p.sleep?.tz) }
    val fields = listOf(R.string.person_phone to p.phone, R.string.person_area to p.area, R.string.person_bio to p.bio)
        .filter { !it.second.isNullOrBlank() }
    val launcher = rememberCallLauncher()
    var busy by remember { mutableStateOf(false) }
    val internalDefault = stringResource(R.string.internal_default)
    val conversationLabel = stringResource(R.string.conversation)

    /** Abre (o crea) el directo con la persona, navega y, si se pidió, llama con el flujo de siempre. */
    fun direct(kind: String?) {
        if (busy) return
        val go: suspend (Boolean) -> Unit = { cam ->
            busy = true
            try {
                val cid = client.openDirect(p.id)
                withContext(Dispatchers.Main) { onDismiss(); onOpenConversation(cid) }
                if (kind != null) container.calls.start(cid, if (kind == "video" && cam) "video" else "audio")
            } finally { busy = false }
        }
        if (kind == null) container.scope.launch {
            try { go(false) } catch (e: CancellationException) { throw e } catch (e: Exception) { container.toast(errorText(ctx, e)) }
        } else launcher.launch(kind == "video", go)
    }

    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, modifier = Modifier.testTag("personProfile")) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 20.dp)) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                PersonAvatar(p, data, size = 96.dp)
                Spacer(Modifier.height(12.dp))
                Text(p.name + if (isMe) " " + stringResource(R.string.you) else "", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() }.testTag("personName"))
                p.title?.takeIf { it.isNotBlank() }?.let {
                    Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                }
                Spacer(Modifier.height(8.dp))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (org != null) Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(50), modifier = Modifier.testTag("personOrg")) {
                        Row(Modifier.padding(start = 4.dp, end = 10.dp, top = 3.dp, bottom = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                            OrgMark(org, size = 18.dp)
                            Spacer(Modifier.width(6.dp))
                            Text(p.company?.takeIf { it.isNotBlank() } ?: org.name, style = MaterialTheme.typography.labelLarge)
                        }
                    }
                    if (conv != null && GroupAdmins.isAdmin(conv, p.id)) ProfileTag(stringResource(R.string.person_admin), "personAdmin")
                    if (p.guest) ProfileTag(stringResource(R.string.person_guest), "personGuest")
                    if (isBot) ProfileTag(stringResource(R.string.bot_tag), "personBot")
                }
                localTime?.let {
                    Text("🕒 " + stringResource(R.string.person_local, it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 8.dp).testTag("personLocalTime"))
                }
            }
            if (!isMe && !isBot) {
                Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { direct(null) }, enabled = !busy, modifier = Modifier.weight(1f).testTag("personMessage")) {
                        Text("✉ " + stringResource(R.string.person_message), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (data.callsEnabled) {
                        OutlinedButton(onClick = { direct("audio") }, enabled = !busy, modifier = Modifier.weight(1f).testTag("personCall")) {
                            Text("📞 " + stringResource(R.string.person_call), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        OutlinedButton(onClick = { direct("video") }, enabled = !busy, modifier = Modifier.weight(1f).testTag("personVideo")) {
                            Text("🎥 " + stringResource(R.string.person_video), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
            if (fields.isNotEmpty()) Column(Modifier.fillMaxWidth().padding(top = 16.dp)) {
                fields.forEach { (label, value) ->
                    Text(stringResource(label), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(value.orEmpty(), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(bottom = 10.dp))
                }
            } else if (p.title.isNullOrBlank() && !isBot) {
                Text(stringResource(R.string.person_no_profile), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 16.dp))
            }
            if (common.isNotEmpty() && !isMe) {
                SectionHeader(stringResource(R.string.person_in_groups, common.size), Modifier.padding(top = 16.dp, bottom = 4.dp).semantics { heading() })
                common.forEach { c ->
                    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable { onDismiss(); onOpenConversation(c.id) }.padding(vertical = 6.dp).testTag("commonGroup-${c.id}"),
                        verticalAlignment = Alignment.CenterVertically) {
                        ConversationIcon(c, data, 28.dp)
                        Spacer(Modifier.width(10.dp))
                        Text(Names.conversationTitle(c, data, internalDefault, conversationLabel), Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            // Seguridad (CH102): owner/admin de la empresa de la persona puede cerrarle la sesión en todos sus dispositivos.
            val signOutOrg = org?.takeIf { !isMe && !isBot && !p.guest && it.myRole in setOf("owner", "admin") }
            if (signOutOrg != null) SignOutSection(signOutOrg.id, p.id)
        }
    }
}

@Composable
private fun ProfileTag(text: String, tag: String) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(6.dp), modifier = Modifier.testTag(tag)) {
        Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSecondaryContainer, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
    }
}

/** CH102 «✎ Cambiar nombre» del grupo: PUT /conversations/:id/name (2–120) y recarga el bootstrap. */
@Composable
fun RenameGroupDialog(conversationId: String, current: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    var name by rememberSaveable { mutableStateOf(current) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val trimmed = name.trim()
    val valid = trimmed.length in 2..120
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text(stringResource(R.string.group_rename)) },
        text = {
            OutlinedTextField(
                value = name, onValueChange = { if (it.length <= 120) name = it; error = null }, singleLine = true,
                label = { Text(stringResource(R.string.group_name_label)) }, isError = error != null,
                supportingText = error?.let { e -> { Text(e) } },
                modifier = Modifier.fillMaxWidth().testTag("groupRenameField"),
            )
        },
        confirmButton = {
            TextButton(enabled = valid && !busy, onClick = {
                if (trimmed == current) { onClose(); return@TextButton }
                busy = true
                container.scope.launch {
                    try {
                        client.renameConversation(conversationId, trimmed)
                        container.toast(ctx.getString(R.string.group_renamed))
                        withContext(Dispatchers.Main) { onClose() }
                    } catch (e: CancellationException) { throw e } catch (e: Exception) { error = errorText(ctx, e) } finally { busy = false }
                }
            }, modifier = Modifier.testTag("groupRenameSave")) { Text(stringResource(R.string.save)) }
        },
        dismissButton = { TextButton(onClick = onClose, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
    )
}

/** «Cerrar su sesión en todos sus dispositivos»: POST /organizations/:org/members/:user/sign-out; el servidor valida el rol. */
@Composable
private fun SignOutSection(orgId: String, userId: String) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    var open by rememberSaveable(userId) { mutableStateOf(false) }
    var reason by rememberSaveable(userId) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val danger = MaterialTheme.colorScheme.error
    SectionHeader(stringResource(R.string.person_security), Modifier.padding(top = 20.dp, bottom = 8.dp).semantics { heading() })
    if (!open) {
        OutlinedButton(onClick = { open = true; error = null }, border = androidx.compose.foundation.BorderStroke(1.dp, danger),
            colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = danger),
            modifier = Modifier.fillMaxWidth().testTag("personSignOut")) { Text(stringResource(R.string.person_signout)) }
        return
    }
    Column(Modifier.fillMaxWidth().testTag("personSignOutConfirm")) {
        Text(stringResource(R.string.person_signout_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(
            value = reason, onValueChange = { if (it.length <= 300) reason = it }, enabled = !busy,
            label = { Text(stringResource(R.string.person_signout_reason)) },
            placeholder = { Text(stringResource(R.string.person_signout_reason_ph)) },
            modifier = Modifier.fillMaxWidth().padding(top = 10.dp).testTag("personSignOutReason"),
        )
        error?.let { Text(it, color = danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp).testTag("personSignOutError")) }
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { open = false; error = null }, enabled = !busy) { Text(stringResource(R.string.cancel)) }
            Button(onClick = {
                busy = true; error = null
                container.scope.launch {
                    try {
                        val n = client.signOutMember(orgId, userId, reason.takeIf { it.isNotBlank() })
                        container.toast(ctx.getString(R.string.person_signout_done, n))
                        withContext(Dispatchers.Main) { open = false; reason = "" }
                    } catch (e: CancellationException) { throw e } catch (e: Exception) {
                        error = (e as? com.tiecoms.app.core.ApiException)?.message?.takeIf { it.isNotBlank() && !it.startsWith("HTTP ") } ?: errorText(ctx, e)
                    } finally { busy = false }
                }
            }, enabled = !busy, colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = danger, contentColor = MaterialTheme.colorScheme.onError),
                modifier = Modifier.testTag("personSignOutNow")) { Text(stringResource(R.string.person_signout_now)) }
        }
    }
}

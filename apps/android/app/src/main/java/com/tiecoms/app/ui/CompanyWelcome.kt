package com.tiecoms.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.Stable
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tiecoms.app.R
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.CompanySetup
import com.tiecoms.app.core.MessageDTO
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.OrganizationDTO
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * CH102 Viralidad entre empresas (docs/VIRALIDAD-EMPRESAS.md), igual que `apps/web/src/screens/Welcome.tsx`:
 *  - [CompanyWelcomeCard]: llegó la primera persona de otra empresa al grupo («member.joined» con `company`).
 *  - [GroupWelcomeCard]: el grupo recién creado con otra empresa («group.created» con `with`).
 *  - [CompanySetupCard]: «Configura tu empresa» para la empresa invitada (su equipo, más grupos, otra empresa).
 * Los avisos son compatibles hacia atrás: sin los campos nuevos se ve la línea de siempre.
 */

/** Flujos nativos que abren los botones de las tarjetas; los pone la pantalla (chat o Grupos). null = sin botones. */
data class CompanyActions(
    /** «Agregar al grupo» con «De mi empresa» ya elegido. */
    val inviteTeam: (conversationId: String) -> Unit,
    /** «Nuevo grupo» ya puesto en ese espacio. */
    val newGroupIn: (workspaceId: String) -> Unit,
    /** «Nuevo grupo» con una empresa nueva. */
    val newGroupWithCompany: () -> Unit,
    /** «Invitar a {grupo}» (persona de otra empresa, por correo o enlace). */
    val inviteToGroup: (conversationId: String) -> Unit,
)

/** Hoja abierta desde una tarjeta (nuevo grupo, invitar al grupo o compartir el enlace del grupo nuevo). */
internal sealed interface CompanySheet {
    data class NewGroup(val preset: NewGroupPreset) : CompanySheet
    data class Invite(val conversationId: String) : CompanySheet
    data class Share(val groupName: String, val url: String, val code: String?, val conversationId: String) : CompanySheet
}

/** Estado de las hojas que abren las tarjetas; [actions] va a las tarjetas y [CompanyFlowSheets] las pinta. */
@Stable
class CompanyFlows internal constructor(onAddMembers: (String) -> Unit) {
    internal var sheet by mutableStateOf<CompanySheet?>(null)
    val actions = CompanyActions(
        inviteTeam = onAddMembers,
        newGroupIn = { ws -> sheet = CompanySheet.NewGroup(NewGroupPreset(workspaceId = ws)) },
        newGroupWithCompany = { sheet = CompanySheet.NewGroup(NewGroupPreset(company = true, newCompany = true)) },
        inviteToGroup = { c -> sheet = CompanySheet.Invite(c) },
    )
}

@Composable
fun rememberCompanyFlows(onAddMembers: (String) -> Unit): CompanyFlows {
    val add by rememberUpdatedState(onAddMembers)
    return remember { CompanyFlows { c -> add(c) } }
}

/** Las hojas nativas que reutilizan las tarjetas: Nuevo grupo (y su enlace para compartir) e Invitar al grupo. */
@Composable
fun CompanyFlowSheets(flows: CompanyFlows, data: BootstrapDTO, onOpen: (String) -> Unit) {
    when (val s = flows.sheet) {
        null -> Unit
        is CompanySheet.NewGroup -> NewGroupSheet(s.preset, onClose = { flows.sheet = null }, onCreated = { r, name ->
            val url = r.inviteUrl
            flows.sheet = if (url != null) CompanySheet.Share(name, url, r.inviteCode, r.conversationId) else null
            if (url == null) onOpen(r.conversationId)
        })
        is CompanySheet.Share -> ShareInviteSheet(s.groupName, s.url, s.code, null, onDone = { flows.sheet = null; onOpen(s.conversationId) })
        is CompanySheet.Invite -> {
            val conv = data.conversations.firstOrNull { it.id == s.conversationId }
            val ws = data.workspaces.firstOrNull { it.id == conv?.workspaceId }
            if (conv == null || ws == null) flows.sheet = null
            else InviteSheet(InviteTarget.Group(ws, conv), onClose = { flows.sheet = null })
        }
    }
}

/** Marca de una empresa que aún no entra (solo su nombre): inicial con borde punteado. */
@Composable
private fun PendingOrgMark(name: String, size: Dp) {
    val color = MaterialTheme.colorScheme.outline
    Box(
        Modifier.size(size).drawBehind {
            val r = size.toPx() * 0.28f
            drawRoundRect(color, cornerRadius = CornerRadius(r, r),
                style = Stroke(width = 1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(5.dp.toPx(), 4.dp.toPx()))))
        },
        contentAlignment = Alignment.Center,
    ) {
        Text(name.trim().take(1).uppercase(), color = MaterialTheme.colorScheme.onSurfaceVariant, fontWeight = FontWeight.Bold,
            style = MaterialTheme.typography.titleMedium)
    }
}

/** Las dos marcas con 🤝 (o ＋ en un grupo nuevo) en medio. */
@Composable
private fun Marks(left: OrganizationDTO?, right: OrganizationDTO?, rightName: String, size: Dp, join: String) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        OrgMark(left, size = size)
        Text(join, style = MaterialTheme.typography.titleMedium)
        if (right != null) OrgMark(right, size = size) else PendingOrgMark(rightName, size)
    }
}

/** Contenedor común: tarjeta redondeada centrada, con borde suave, como las de evento y tarea. */
@Composable
private fun WelcomeSurface(tag: String, label: String, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().padding(vertical = 6.dp), contentAlignment = Alignment.Center) {
        Surface(
            shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surfaceContainerLow,
            border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.widthIn(max = 420.dp).fillMaxWidth().semantics { contentDescription = label }.testTag(tag),
        ) {
            Column(Modifier.padding(horizontal = 18.dp, vertical = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) { content() }
        }
    }
}

@Composable
private fun Chip(text: String) {
    Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
        modifier = Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 10.dp, vertical = 5.dp))
}

/** Tarjeta de bienvenida: la otra empresa llegó al grupo. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CompanyWelcomeCard(m: MessageDTO, p: CompanySetup.CompanyJoined, data: BootstrapDTO, canPost: Boolean, actions: CompanyActions?) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val conv = data.conversations.firstOrNull { it.id == m.conversationId }
    val ws = data.workspaces.firstOrNull { it.id == conv?.workspaceId }
    val newcomer = Names.person(data, m.authorId)
    val company = p.companyId?.let { Names.org(data, it) }
    val host = ws?.let { Names.org(data, it.owningOrgId) }
    val companyName = company?.name ?: p.company
    val hostName = host?.name ?: p.host ?: ""
    val iAmCompany = CompanySetup.iAmCompany(data, p.companyId)
    val isMe = m.authorId == data.me.id
    val fullName = newcomer?.name ?: p.name
    val first = CompanySetup.firstName(fullName)
    var waved by rememberSaveable(m.id) { mutableStateOf(false) }
    val title = if (isMe) stringResource(R.string.welcome_title_me) else stringResource(R.string.welcome_title, companyName)
    WelcomeSurface("companyWelcome-${m.seq}", title) {
        Marks(host, company, companyName, 40.dp, "🤝")
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 10.dp))
        Text(
            if (isMe) stringResource(R.string.welcome_body_me, companyName, hostName) else stringResource(R.string.welcome_body, fullName, companyName, hostName),
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 4.dp),
        )
        val featsLabel = stringResource(R.string.welcome_feats_label)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(top = 12.dp).semantics { contentDescription = featsLabel }) {
            Chip("💬 " + stringResource(R.string.welcome_feat_chat))
            Chip("◆ " + stringResource(R.string.welcome_feat_tasks))
            Chip("📎 " + stringResource(R.string.welcome_feat_files))
            Chip("📞 " + stringResource(R.string.welcome_feat_calls))
        }
        val showTeam = iAmCompany && conv != null && actions != null
        val showGroup = iAmCompany && ws != null && actions != null
        val showWave = !iAmCompany && !isMe && canPost && first.isNotBlank()
        if (showTeam || showGroup || showWave) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(top = 12.dp)) {
                if (showTeam) Button(onClick = { actions.inviteTeam(conv.id) }, modifier = Modifier.testTag("welcomeInviteTeam")) {
                    Text("＋ " + stringResource(R.string.setup_team_btn))
                }
                if (showGroup) OutlinedButton(onClick = { actions.newGroupIn(ws.id) }, modifier = Modifier.testTag("welcomeNewGroup")) {
                    Text("# " + stringResource(R.string.setup_group_btn))
                }
                if (showWave) Button(
                    onClick = {
                        waved = true
                        if (client.send(m.conversationId, ctx.getString(R.string.welcome_wave_text, first, companyName)) == null) waved = false
                    },
                    enabled = !waved, modifier = Modifier.testTag("welcomeWave"),
                ) { Text(if (waved) "✓ " + stringResource(R.string.welcome_waved) else "👋 " + stringResource(R.string.welcome_wave, first)) }
            }
        }
    }
}

/** El grupo recién creado con otra empresa: qué es, quién llega y cómo invitarla. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun GroupWelcomeCard(m: MessageDTO, p: CompanySetup.GroupWith, data: BootstrapDTO, actions: CompanyActions?) {
    val conv = data.conversations.firstOrNull { it.id == m.conversationId }
    val ws = data.workspaces.firstOrNull { it.id == conv?.workspaceId }
    val mine = data.organizations.filter { it.myRole != null }.map { it.id }.toSet()
    val host = ws?.let { Names.org(data, it.owningOrgId) }
    val other = ws?.organizationIds?.firstOrNull { it !in mine }?.let { Names.org(data, it) }
    val withName = other?.name ?: p.with
    val hostName = host?.name ?: ""
    val creator = CompanySetup.firstName(Names.person(data, m.authorId)?.name ?: "")
    val canInvite = conv != null && conv.kind == "group" && ws?.myRole != "guest" && actions != null
    WelcomeSurface("groupWelcome-${m.seq}", "#" + p.name) {
        Marks(host, other, p.with, 34.dp, "＋")
        Text("#" + p.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
            maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 10.dp))
        Text(stringResource(R.string.gwelcome_body, creator, hostName, withName), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.padding(top = 4.dp))
        Column(Modifier.fillMaxWidth().padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Tip("👀", stringResource(R.string.gwelcome_tip_history, withName))
            Tip("🔒", stringResource(R.string.gwelcome_tip_internal, hostName))
            Tip("◆", stringResource(R.string.gwelcome_tip_tasks))
        }
        if (other == null && canInvite) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(top = 12.dp)) {
                Text(stringResource(R.string.gwelcome_waiting, p.with), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.align(Alignment.CenterVertically).clip(RoundedCornerShape(50))
                        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 5.dp))
                Button(onClick = { actions.inviteToGroup(conv.id) }, modifier = Modifier.testTag("groupWelcomeInvite")) {
                    Text("＋ " + stringResource(R.string.gwelcome_invite, p.with), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun Tip(icon: String, text: String) {
    Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(icon, style = MaterialTheme.typography.bodySmall)
        Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** «Configura tu empresa» de un espacio (arriba del grupo), si falta algún paso y no se ocultó en este dispositivo. */
@Composable
fun CompanySetupBanner(data: BootstrapDTO, workspaceId: String?, actions: CompanyActions?, modifier: Modifier = Modifier, compact: Boolean = false) {
    val container = LocalContainer.current
    val setup = remember(data, workspaceId) { CompanySetup.setupFor(data, workspaceId) } ?: return
    if (setup.workspaceId in container.settings.setupHidden) return
    CompanySetupCard(setup, data, actions, onHide = { container.settings.hideSetup(setup.workspaceId) }, modifier = modifier, compact = compact)
}

/** Las guías pendientes de todas mis relaciones (para Grupos). */
@Composable
fun CompanySetupList(data: BootstrapDTO, actions: CompanyActions?, modifier: Modifier = Modifier) {
    val container = LocalContainer.current
    val all = remember(data) { CompanySetup.setups(data) }
    val hidden = container.settings.setupHidden
    val shown = all.filter { it.workspaceId !in hidden }
    if (shown.isEmpty()) return
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        shown.forEach { s -> CompanySetupCard(s, data, actions, onHide = { container.settings.hideSetup(s.workspaceId) }) }
    }
}

@Composable
fun CompanySetupCard(
    setup: CompanySetup.Setup, data: BootstrapDTO, actions: CompanyActions?, onHide: () -> Unit, modifier: Modifier = Modifier,
    /** Arriba del chat: plegada (solo el siguiente paso) para no robarle espacio a los mensajes; se despliega con n/3. */
    compact: Boolean = false,
) {
    val org = Names.org(data, setup.orgId)
    val total = setup.steps.size
    val next = setup.next
    var renaming by remember { mutableStateOf(false) }
    var expanded by rememberSaveable(setup.workspaceId) { mutableStateOf(!compact) }
    val title = stringResource(R.string.setup_title, setup.orgName)
    Surface(
        shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = modifier.fillMaxWidth().semantics { contentDescription = title }.testTag("companySetup-${setup.workspaceId}"),
    ) {
        Column(Modifier.padding(start = 14.dp, end = 4.dp, top = 12.dp, bottom = 12.dp)) {
            Row(verticalAlignment = Alignment.Top) {
                OrgMark(org, size = 34.dp, modifier = Modifier.padding(top = 2.dp))
                Column(Modifier.weight(1f).padding(start = 10.dp)) {
                    Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (setup.canRename) Text("✎ " + stringResource(R.string.setup_rename), style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.clip(RoundedCornerShape(6.dp)).clickable(role = androidx.compose.ui.semantics.Role.Button) { renaming = true }.padding(vertical = 2.dp).testTag("setupRename"))
                    Text(stringResource(R.string.setup_sub, setup.hostName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                val progress = stringResource(R.string.setup_progress, setup.doneCount, total)
                // Contador n/3; plegada, también despliega los tres pasos.
                Text("${setup.doneCount}/$total" + if (compact) (if (expanded) " ▴" else " ▾") else "", style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onPrimaryContainer, maxLines = 1,
                    modifier = Modifier.padding(start = 6.dp, top = 6.dp).clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.primaryContainer)
                        .then(if (compact) Modifier.clickable(role = androidx.compose.ui.semantics.Role.Button) { expanded = !expanded } else Modifier)
                        .padding(horizontal = 8.dp, vertical = 2.dp).semantics { contentDescription = progress }.testTag("setupCount"))
                // «Ahora no»: se oculta en este dispositivo para este espacio.
                val hideLabel = stringResource(R.string.setup_hide)
                IconButton(onClick = onHide, modifier = Modifier.size(36.dp).semantics { contentDescription = hideLabel }.testTag("setupHide")) {
                    Text("×", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.clearAndSetSemantics {})
                }
            }
            LinearProgressIndicator(
                progress = { setup.doneCount.toFloat() / total },
                modifier = Modifier.fillMaxWidth().padding(top = 10.dp, end = 10.dp).height(6.dp).clip(RoundedCornerShape(50)),
                color = MaterialTheme.colorScheme.primary, trackColor = MaterialTheme.colorScheme.surfaceVariant,
                drawStopIndicator = {},
            )
            Column(Modifier.padding(top = 8.dp, end = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                setup.steps.filter { expanded || it.step == next }.forEach { s -> SetupStepRow(setup, s, isNext = s.step == next, actions) }
            }
        }
    }
    if (renaming) RenameOrgDialog(setup, onClose = { renaming = false })
}

@Composable
private fun SetupStepRow(setup: CompanySetup.Setup, s: CompanySetup.StepState, isNext: Boolean, actions: CompanyActions?) {
    val (titleRes, hintRes, btnRes) = when (s.step) {
        CompanySetup.Step.TEAM -> Triple(R.string.setup_team, R.string.setup_team_hint, R.string.setup_team_btn)
        CompanySetup.Step.GROUP -> Triple(R.string.setup_group, R.string.setup_group_hint, R.string.setup_group_btn)
        CompanySetup.Step.COMPANY -> Triple(R.string.setup_company, R.string.setup_company_hint, R.string.setup_company_btn)
    }
    val arg = if (s.step == CompanySetup.Step.GROUP) setup.hostName else setup.orgName
    val onClick: (() -> Unit)? = if (s.done || actions == null) null else when (s.step) {
        CompanySetup.Step.TEAM -> setup.conversationId?.let { c -> { actions.inviteTeam(c) } }
        CompanySetup.Step.GROUP -> ({ actions.newGroupIn(setup.workspaceId) })
        CompanySetup.Step.COMPANY -> ({ actions.newGroupWithCompany() })
    }
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp))
            .background(if (isNext) MaterialTheme.colorScheme.surfaceContainerHigh else androidx.compose.ui.graphics.Color.Transparent)
            .padding(horizontal = 8.dp, vertical = 8.dp).testTag("setupStep-${s.step.key}"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Casilla: ✓ en color si está hecho; círculo vacío si falta.
        Box(
            Modifier.size(22.dp).clip(CircleShape)
                .then(if (s.done) Modifier.background(MaterialTheme.colorScheme.primary) else Modifier.border(1.5.dp, MaterialTheme.colorScheme.outline, CircleShape)),
            contentAlignment = Alignment.Center,
        ) { if (s.done) Text("✓", color = MaterialTheme.colorScheme.onPrimary, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold) }
        Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
            Text(stringResource(titleRes, arg), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                color = if (s.done) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                textDecoration = if (s.done) androidx.compose.ui.text.style.TextDecoration.LineThrough else null)
            if (!s.done) Text(stringResource(hintRes), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (onClick != null) {
            val pad = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 4.dp)
            if (isNext) Button(onClick = onClick, contentPadding = pad, modifier = Modifier.height(36.dp).testTag("setupBtn-${s.step.key}")) {
                Text(stringResource(btnRes), style = MaterialTheme.typography.labelLarge, maxLines = 1)
            } else OutlinedButton(onClick = onClick, contentPadding = pad, modifier = Modifier.height(36.dp).testTag("setupBtn-${s.step.key}")) {
                Text(stringResource(btnRes), style = MaterialTheme.typography.labelLarge, maxLines = 1)
            }
        }
    }
}

/** «✎ Cambiar nombre»: PUT /organizations/:id/name (2–120) y recarga el bootstrap. */
@Composable
private fun RenameOrgDialog(setup: CompanySetup.Setup, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    var name by rememberSaveable { mutableStateOf(setup.orgName) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val trimmed = name.trim()
    val valid = trimmed.length in 2..120
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text(stringResource(R.string.setup_rename)) },
        text = {
            OutlinedTextField(
                value = name, onValueChange = { if (it.length <= 120) name = it; error = null }, singleLine = true,
                label = { Text(stringResource(R.string.setup_name_label)) }, isError = error != null,
                supportingText = error?.let { e -> { Text(e) } },
                modifier = Modifier.fillMaxWidth().testTag("setupRenameField"),
            )
        },
        confirmButton = {
            TextButton(enabled = valid && !busy, onClick = {
                if (trimmed == setup.orgName) { onClose(); return@TextButton }
                busy = true
                container.scope.launch {
                    try {
                        client.renameOrganization(setup.orgId, trimmed)
                        container.toast(ctx.getString(R.string.setup_renamed))
                        onClose()
                    } catch (e: CancellationException) { throw e } catch (e: Exception) { error = errorText(ctx, e) } finally { busy = false }
                }
            }, modifier = Modifier.testTag("setupRenameSave")) { Text(stringResource(R.string.save)) }
        },
        dismissButton = { TextButton(onClick = onClose, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
    )
}

package com.tiecoms.app.ui

import android.content.Context
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Forum
import androidx.compose.material.icons.filled.NotificationsOff
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tiecoms.app.R
import com.tiecoms.app.core.Alias
import com.tiecoms.app.core.Attachments
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.Gg
import com.tiecoms.app.core.GroupWho
import com.tiecoms.app.core.GroupsTree
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.PersonDTO
import com.tiecoms.app.core.ReadTree
import com.tiecoms.app.core.ViewOnce
import com.tiecoms.app.platform.Perf
import com.tiecoms.app.ui.theme.LocalSideColors

/*
 * La fila de un chat en Grupos, en DMs y al buscar (CH125, la misma de la web y del iPhone): dos renglones y una sola cifra. Arriba el
 * nombre y la hora; abajo con qué empresa es, lo último que se dijo y cuánto falta. Si lo pendiente está en un hilo, la fila muestra ese
 * mensaje y al tocarla abre ahí.
 */

/** La cara de una fila, y la seña pequeña que la reemplaza en la tarjeta de su empresa. */
internal val ROW_ICON = 44.dp
internal val ROW_GLYPH = 26.dp
/** Donde arranca el nombre, contado desde el borde de la cara: ahí se alinea lo que va debajo. */
internal fun rowTextInset(brief: Boolean): Dp = if (brief) ROW_GLYPH + 11.dp else ROW_ICON + 10.dp
/** Con la letra así de grande la empresa y el mensaje no caben en un renglón. */
internal const val BIG_LETTERS = 1.5f

// ---------- Cuánto falta por leer ----------
internal enum class CountLevel { QUIET, MUTED, UNREAD, MENTION }
internal val ReadTree.Pending.level: CountLevel get() = if (mentions > 0) CountLevel.MENTION else if (total > 0) CountLevel.UNREAD else if (ownRaw > 0) CountLevel.MUTED else CountLevel.QUIET

/** Con «@» y el color de la marca si me mencionaron; en tinta si hay algo nuevo; en gris y sin fondo si está silenciado: se ve, pero no llama. */
@Composable
internal fun ChatCount(n: Int, level: CountLevel, modifier: Modifier = Modifier) {
    if (level == CountLevel.QUIET || n <= 0 && level != CountLevel.MENTION) return
    val shown = if (n > 99) "99+" else n.toString()
    val style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold, lineHeight = 14.sp)
    if (level == CountLevel.MUTED) { Text(shown, style = style, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, softWrap = false, modifier = modifier); return }
    val mine = level == CountLevel.MENTION
    Box(modifier.widthIn(min = 20.dp).heightIn(min = 20.dp).background(if (mine) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface, CircleShape).padding(horizontal = 6.dp), contentAlignment = Alignment.Center) {
        Text(if (!mine) shown else stringResource(R.string.mention_badge) + if (n > 1) shown else "", style = style, maxLines = 1, softWrap = false,
            color = if (mine) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.background)
    }
}

// ---------- Las tareas de un grupo ----------
/** El chip «◆ 18 · 2!»: cuántas tareas abiertas, cuántas vencidas y si están a la vista. */
internal data class IssuesFold(val count: Int, val overdue: Int, val expanded: Boolean, val onToggle: () -> Unit)

/** Pliega o despliega las tareas del grupo sin abrir el chat; la flecha gira. TalkBack lee «18 tareas, 2 vencidas». */
@Composable
private fun IssuesFoldChip(f: IssuesFold, conversationId: String) {
    val turn by androidx.compose.animation.core.animateFloatAsState(if (f.expanded) 90f else 0f, label = "issuesChevron")
    val count = pluralStringResource(R.plurals.grp_issues_chip, f.count, f.count)
    val overdue = if (f.overdue > 0) pluralStringResource(R.plurals.grp_overdue_chip, f.overdue, f.overdue) else null
    val action = stringResource(if (f.expanded) R.string.grp_issues_hide else R.string.grp_issues_show)
    val style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold, lineHeight = 14.sp)
    Row(
        Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.primary.copy(alpha = if (f.expanded) .22f else .12f))
            .clickable(onClickLabel = action, onClick = f.onToggle).heightIn(min = 22.dp).padding(start = 7.dp, end = 1.dp)
            .semantics(mergeDescendants = true) { contentDescription = listOfNotNull(count.removePrefix("◆ "), overdue).joinToString(", "); stateDescription = action }
            .testTag("issuesFold-$conversationId"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("◆ ${f.count}", style = style, color = MaterialTheme.colorScheme.primary, maxLines = 1, softWrap = false)
        if (f.overdue > 0) Text(" · ${f.overdue}!", style = style, color = MaterialTheme.colorScheme.error, maxLines = 1, softWrap = false, modifier = Modifier.testTag("issuesOverdue-$conversationId"))
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(16.dp).rotate(turn), tint = MaterialTheme.colorScheme.primary)
    }
}

/** El mismo dato donde las tareas no se despliegan: abre su lista. */
@Composable
private fun IssuesChip(n: Int, conversationId: String, onClick: () -> Unit) {
    val cd = pluralStringResource(R.plurals.grp_issues_chip, n, n).removePrefix("◆ ")
    Text("◆ $n", style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold), color = MaterialTheme.colorScheme.primary, maxLines = 1, softWrap = false,
        modifier = Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.primary.copy(alpha = .12f)).clickable(onClick = onClick)
            .padding(horizontal = 7.dp, vertical = 3.dp).semantics { contentDescription = cd }.testTag("issuesChip-$conversationId"))
}

// ---------- La fila ----------
/** Con quién es un chat; no se vuelve a mirar mientras no cambien su gente ni las empresas. */
@Composable
internal fun rememberWho(c: ConversationDTO, data: BootstrapDTO): GroupWho =
    remember(c.id, c.memberIds, c.workspaceId, c.kind, data.people, data.organizations, data.workspaces) { Companies.who(data, c) }

/** Lo último que se dijo y, si no es un directo, quién lo dijo. Se prefiere el mensaje de una persona a los del sistema (SPEC-v4 §C). */
private fun lastSaid(ctx: Context, data: BootstrapDTO, c: ConversationDTO): String {
    if (c.lastDeleted) return ctx.getString(R.string.deleted)
    val human = c.lastHumanPreview?.let { h ->
        val text = if (h.viewOnce) ViewOnce.preview(h.attachments, ctx.getString(R.string.vo_photo), ctx.getString(R.string.vo_voice), ctx.getString(R.string.vo_message))
            else Attachments.preview(h.attachments, h.body, attLabels(ctx))
        val author = if (c.kind == "direct" || h.authorId.isBlank()) null else if (h.authorId == data.me.id) ctx.getString(R.string.common_you_short) else Alias.authorShort(data, h)
        text.takeIf { it.isNotBlank() }?.let { if (author.isNullOrBlank()) it else "$author: $it" }
    }
    return (human ?: c.lastMessagePreview)?.takeIf { it.isNotEmpty() }?.let { if (it.startsWith("{")) systemText(ctx, it) else it } ?: ctx.getString(R.string.no_messages)
}

/**
 * La fila es un solo botón y abre el chat, salvo que el dedo haya caído claramente en el nombre de una empresa ([NameTouch]): entonces,
 * [onCompany]. En un solo renglón, con el teclado y con TalkBack siempre abre el chat; la empresa va aparte, como acción.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ConversationRow(
    c: ConversationDTO, data: BootstrapDTO,
    menuOpen: Boolean, menuItems: () -> List<SheetItem?>, onDismissMenu: () -> Unit, onLongPress: () -> Unit,
    /** Lo que falta por leer en el chat y en sus hilos. null: solo se mira el chat. */
    tree: ReadTree.Pending? = null,
    /** De quién son el mensaje y la hora: del chat, o de su hilo si solo ahí hay algo por leer ([ReadTree.lead]). */
    lead: ConversationDTO = c,
    /** Grupos ya lo sabe al armar la lista; en las demás sale de aquí mismo. */
    who: GroupWho = rememberWho(c, data),
    /** La empresa o la comunidad de su tarjeta o su perfil: su nombre ya está arriba, solo se dice quién más está. */
    within: Company? = null,
    /** En una tarjeta de «Por empresa»: una seña pequeña y, si no hay nada por leer, un solo renglón. */
    brief: Boolean = false,
    /** «{espacio} · {grupo}» si dos grupos de la misma empresa se llaman igual. */
    titleOverride: String? = null,
    tasks: IssuesFold? = null,
    /** Abre la lista de sus tareas. null, o con [tasks]: sin ese chip. */
    onIssues: (() -> Unit)? = null,
    indent: Dp = 16.dp,
    onCompany: ((Company) -> Unit)? = null,
    onClick: () -> Unit,
) {
    Perf.composed("row")
    val ctx = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val gray = MaterialTheme.colorScheme.onSurfaceVariant
    val big = LocalDensity.current.fontScale >= BIG_LETTERS
    val sum = tree ?: ReadTree.alone(c)
    val level = sum.level
    val count = if (level == CountLevel.MUTED) sum.ownRaw else sum.total
    val loud = level == CountLevel.MENTION || level == CountLevel.UNREAD
    val short = brief && !big && !loud
    val title = titleOverride ?: titleOf(ctx, c, data)
    // De qué grupo salió un sidechat, o que la otra persona viene sin empresa.
    val plain = when {
        c.isSide -> GroupsTree.sideOrigin(data, c)?.let { stringResource(R.string.row_side_of, titleOf(ctx, it, data)) } ?: stringResource(R.string.dm_sidechat)
        c.kind == "direct" -> Names.otherInDirect(c, data)?.takeIf { it.guest && Names.org(data, it.orgId) == null }?.let { stringResource(R.string.common_guest) }
        else -> null
    }
    val line = if (plain == null) who.line(title, within?.id) else null
    val touch = if (onCompany != null && line != null && !short) remember(line) { NameTouch() } else null
    val preview = lastSaid(ctx, data, lead)
    val time = relativeTime(ctx, lead.lastMessageAt)
    val muted = c.mutedAt(System.currentTimeMillis())
    val spoken = listOfNotNull(
        title, plain ?: who.spoken, if (c.isPrivateHere) stringResource(if (c.communityAccess == "hidden") R.string.cm_hidden else R.string.cm_private) else null,
        if (c.pinnedAt != null) stringResource(R.string.side_pinned) else null, if (muted) stringResource(R.string.side_muted) else null,
        if (level == CountLevel.MENTION) stringResource(R.string.mention_you_mentioned) else null, if (count > 0) pluralStringResource(R.plurals.unread_count, count, count) else null,
        if (lead.id != c.id) stringResource(R.string.row_in_thread, titleOf(ctx, lead, data)) else null, preview, time,
    ).filter { it.isNotBlank() }.joinToString(". ")
    // Quien usa TalkBack no puede tocar solo las letras: cada empresa es una acción de la fila.
    val actions = if (onCompany == null) emptyList() else who.places.take(4).map { co -> CustomAccessibilityAction(co.viewLabel) { onCompany(co); true } }

    val withText: @Composable (NameTouch?) -> Unit = { t ->
        if (plain != null) Text(plain, style = secondLine, fontWeight = FontWeight.SemiBold, color = if (c.isSide) LocalSideColors.current.fg else gray, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.testTag((if (c.isSide) "sideTag-" else "company-") + c.id))
        else if (line != null) WithWhoText(line, t, Modifier.testTag("company-" + c.id))
    }
    val hasWith = plain != null || line != null
    val marks: @Composable RowScope.() -> Unit = {
        if (tasks != null) IssuesFoldChip(tasks, c.id) else if (onIssues != null && c.openIssues > 0) IssuesChip(c.openIssues, c.id, onIssues)
        if (muted) Icon(Icons.Filled.NotificationsOff, null, Modifier.size(14.dp).testTag("muted-" + c.id), tint = gray)
        ChatCount(count, level, Modifier.testTag((if (level == CountLevel.MENTION) "mentionBadge-" else "count-") + c.id))
    }
    val name: @Composable () -> Unit = {
        Text(title, style = MaterialTheme.typography.bodyLarge.copy(fontSize = if (brief) 15.sp else 16.sp, lineHeight = 21.sp), fontWeight = if (loud) FontWeight.Bold else FontWeight.Medium,
            maxLines = if (big) 2 else 1, overflow = TextOverflow.Ellipsis)
    }

    Box {
        Row(
            Modifier.fillMaxWidth().background(if (menuOpen) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
                .then(if (touch == null) Modifier else remember(touch) { touch.row() })
                .combinedClickable(
                    onClick = { val co = touch?.company(); if (co != null && onCompany != null) onCompany(co) else onClick() },
                    onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onLongPress() }, onLongClickLabel = stringResource(R.string.menu_more),
                )
                .heightIn(min = if (brief) 48.dp else 60.dp).padding(start = indent, end = if (brief) 12.dp else 16.dp, top = 6.dp, bottom = 6.dp)
                .semantics(mergeDescendants = true) { contentDescription = spoken; if (actions.isNotEmpty()) customActions = actions }.testTag("conv-${c.id}"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RowFace(c, data, who, within, brief)
            Spacer(Modifier.width(rowTextInset(brief) - if (brief) ROW_GLYPH else ROW_ICON))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    // En un renglón va también quién más está, sin comerse el nombre del grupo.
                    if (short) WhoLine(.54f, Modifier.weight(1f)) { name(); if (hasWith) withText(null) } else Box(Modifier.weight(1f)) { name() }
                    if (short) marks()
                    if (c.pinnedAt != null) Icon(Icons.Filled.PushPin, null, Modifier.size(13.dp).testTag("pinMark-" + c.id), tint = gray)
                    if (time.isNotEmpty()) Text(time, style = MaterialTheme.typography.labelMedium, fontWeight = if (loud) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (loud) MaterialTheme.colorScheme.onSurface else gray, maxLines = 1, softWrap = false)
                }
                if (big && hasWith) withText(touch)
                if (!short) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    WhoLine(line?.share ?: .54f, Modifier.weight(1f)) {
                        if (!big && hasWith) withText(touch)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            if (!big && hasWith) Text("·", style = secondLine, color = gray)
                            if (lead.id != c.id) Icon(Icons.Filled.Forum, null, Modifier.size(13.dp).testTag("inThread-" + c.id), tint = MaterialTheme.colorScheme.primary)
                            Text(preview, style = secondLine, color = if (loud) MaterialTheme.colorScheme.onSurface.copy(alpha = .78f) else gray, maxLines = if (big) 2 else 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    marks()
                }
            }
        }
        AnchoredMenu(menuOpen, if (menuOpen) menuItems() else emptyList(), onDismissMenu)
    }
}

/** La cara de la fila según dónde está: suelta, con la de su chat; en la tarjeta o el perfil de su empresa, sin repetir el logo de arriba. */
@Composable
private fun RowFace(c: ConversationDTO, data: BootstrapDTO, who: GroupWho, within: Company?, brief: Boolean) {
    if (within == null || c.parentId != null) ConversationIcon(c, data, if (brief) ROW_GLYPH else ROW_ICON, who)
    else if (brief) RowGlyph(c, who, within.id, ROW_GLYPH)
    else if (who.others.size > 1 && who.community == null) GroupFace(c, who, ROW_ICON)
    else InsideFace(c, who, within, ROW_ICON)
}

/**
 * La cara de una conversación. Un grupo lleva la de con quién es ([GroupFace]): su foto, el logo de la empresa, los de varias o el «#» de
 * color. Un directo, la de la persona; un chat de varias, sus caras; un hilo y un sidechat, su seña. [badge]: lo que aclara la esquina.
 */
@Composable
fun ConversationIcon(c: ConversationDTO, data: BootstrapDTO, size: Dp, who: GroupWho = rememberWho(c, data), badge: Boolean = true) {
    when {
        c.workspaceId != null && !c.isChat && !c.isSide && c.parentId == null -> GroupFace(c, who, size, badge = badge)
        c.avatarUrl != null -> Avatar(Names.conversationTitle(c, data, "", ""), MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.colorScheme.onSurfaceVariant, size = size, square = c.kind != "multi", photo = c.avatarUrl)
        // «Tú» (el directo conmigo mismo): mi propia foto.
        c.kind == "direct" -> PersonAvatar(Names.otherInDirect(c, data) ?: if (Gg.isSelfChat(c, data))
            Names.person(data, data.me.id) ?: PersonDTO(id = data.me.id, name = data.me.name, avatarUrl = data.me.avatarUrl, orgId = data.me.primaryOrgId) else null, data, size)
        c.isSide -> LocalSideColors.current.let { GlyphBox("💬", size, it.bg, it.fg) }
        c.kind == "multi" -> StackedAvatars(c, data, size)
        c.parentId != null -> GlyphBox("⑂", size)
        c.kind == "internal" -> GlyphBox("🔒", size)
        c.level == "directivo" -> GlyphBox("◆", size)
        else -> GlyphBox("#", size)
    }
}

@Composable
internal fun GlyphBox(g: String, size: Dp, bg: Color = MaterialTheme.colorScheme.primaryContainer, fg: Color = MaterialTheme.colorScheme.primary) {
    Box(Modifier.size(size).background(bg, RoundedCornerShape(size * .24f)).clearAndSetSemantics {}, contentAlignment = Alignment.Center) { FaceText(g, size * .5f, fg) }
}

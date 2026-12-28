package com.tiecoms.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Tag
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tiecoms.app.R
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.CardFolds
import com.tiecoms.app.core.CardPart
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.GroupBox
import com.tiecoms.app.core.GroupLine
import com.tiecoms.app.core.GroupNews
import com.tiecoms.app.core.GroupsFilter
import com.tiecoms.app.core.GroupsHome
import com.tiecoms.app.core.GroupsTree
import com.tiecoms.app.core.IssueDTO
import com.tiecoms.app.core.IssueTasks
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.ReadTree
import com.tiecoms.app.core.WaChatDTO
import com.tiecoms.app.core.WaInbox

/*
 * CH125 · La pestaña Grupos (docs/GRUPOS.md; GroupsHome.tsx de la web, GroupsHomeViews.swift de iOS): cómo se escoge qué ver, sus
 * renglones y la tarjeta de cada empresa. Qué va en cada renglón lo dice core/GroupsHome.kt; aquí solo se pinta.
 */

// ---------- Qué ver ----------
/**
 * «Recientes | Por empresa» y dos que se prenden y se apagan: «Sin leer» y «@». Si no caben en un renglón primero se aprietan, y con la
 * letra muy grande se parten en dos.
 */
@Composable
internal fun GroupsTools(view: GroupsTree.View, filter: GroupsFilter, unread: Int, mentions: Int, onView: (GroupsTree.View) -> Unit, onFilter: (GroupsFilter) -> Unit, modifier: Modifier = Modifier) {
    val segments: @Composable (Dp, Boolean) -> Unit = { pad, stacked -> ViewSegments(view.takeIf { filter != GroupsFilter.MENTIONS }, pad, stacked, onView) }
    val flags: @Composable (Dp) -> Unit = { pad ->
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            fun flip(f: GroupsFilter) = onFilter(if (filter == f) GroupsFilter.ALL else f)
            Flag(stringResource(R.string.block_unread), stringResource(R.string.block_unread), unread, filter == GroupsFilter.UNREAD, false, pad, "tab-UNREAD") { flip(GroupsFilter.UNREAD) }
            Flag(stringResource(R.string.mention_badge), stringResource(R.string.mention_tab), mentions, filter == GroupsFilter.MENTIONS, true, pad, "tab-MENTIONS") { flip(GroupsFilter.MENTIONS) }
        }
    }
    FirstThatFits(4, modifier.fillMaxWidth().testTag("homeTabs")) { i ->
        if (i < 2) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            val pad = if (i == 0) 12.dp else 8.dp
            segments(pad, false); Spacer(Modifier.width(6.dp)); flags(pad)
        } else Column(verticalArrangement = Arrangement.spacedBy(8.dp)) { segments(if (i == 2) 12.dp else 8.dp, i == 3); flags(12.dp) }
    }
}

@Composable
private fun ViewSegments(selected: GroupsTree.View?, pad: Dp, stacked: Boolean, onView: (GroupsTree.View) -> Unit) {
    val label = stringResource(R.string.gh_view)
    // En oscuro, lo elegido va más claro que su riel; en claro, del color de la pantalla.
    val picked = MaterialTheme.colorScheme.run { if (background.luminance() < .5f) outlineVariant else background }
    val options: @Composable () -> Unit = {
        GroupsTree.View.entries.forEach { v ->
            val on = v == selected
            Box(Modifier.clip(RoundedCornerShape(9.dp)).background(if (on) picked else Color.Transparent).selectable(on, role = Role.Tab) { onView(v) }
                .heightIn(min = 38.dp).padding(horizontal = pad).testTag("view-" + v.id), contentAlignment = Alignment.Center) {
                Text(stringResource(if (v == GroupsTree.View.LIST) R.string.gh_recent else R.string.gh_by_company), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold,
                    color = if (on) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, softWrap = false)
            }
        }
    }
    val rail = Modifier.background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp)).padding(3.dp).selectableGroup().semantics { contentDescription = label }
    if (stacked) Column(rail, verticalArrangement = Arrangement.spacedBy(2.dp)) { options() } else Row(rail, horizontalArrangement = Arrangement.spacedBy(2.dp)) { options() }
}

/** Prendida se pinta en tinta. La cifra de las menciones va con el color de la marca: es la que más importa. */
@Composable
private fun Flag(text: String, spoken: String, n: Int, on: Boolean, mention: Boolean, pad: Dp, tag: String, onClick: () -> Unit) {
    val c = MaterialTheme.colorScheme
    val style = MaterialTheme.typography.labelLarge
    Row(
        Modifier.clip(CircleShape).background(if (on) c.onSurface else c.surfaceContainerLow).then(if (on) Modifier else Modifier.border(1.dp, c.outlineVariant, CircleShape))
            .toggleable(on, role = Role.Switch) { onClick() }.heightIn(min = 40.dp).padding(horizontal = pad).semantics(mergeDescendants = true) { contentDescription = "$spoken, $n" }.testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Text(text, style = style, fontWeight = FontWeight.SemiBold, color = if (on) c.background else c.onSurface, maxLines = 1, softWrap = false)
        if (n > 0) Box(Modifier.widthIn(min = 20.dp).heightIn(min = 20.dp).background(if (mention) c.primary else if (on) c.background.copy(alpha = .22f) else c.onSurface.copy(alpha = .1f), CircleShape).padding(horizontal = 6.dp),
            contentAlignment = Alignment.Center) {
            Text(if (n > 99) "99+" else n.toString(), style = MaterialTheme.typography.labelSmall.copy(lineHeight = 14.sp), fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false,
                color = if (mention) c.onPrimary else if (on) c.background else c.onSurface)
        }
    }
}

/** «4 empresas · 2 comunidades», y plegar o desplegar todas las tarjetas. */
@Composable
internal fun CardsLine(home: GroupsHome, cards: List<String>, folds: GroupFolds, modifier: Modifier = Modifier) {
    val shut = cards.all { CardFolds.card(it) in folds.keys }
    val communities = home.communities.size
    val text = listOfNotNull(home.companyCount.takeIf { it > 0 }?.let { Companies.labels.companies(it) }, communities.takeIf { it > 0 }?.let { pluralStringResource(R.plurals.gh_communities, it, it) }).joinToString(" · ")
    Row(modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
        Text(stringResource(if (shut) R.string.menu_expand_all else R.string.menu_fold_all), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.clip(CircleShape).clickable(role = Role.Button) { folds.change { if (shut) CardFolds.unfold(it) else CardFolds.fold(it, cards) } }
                .heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 11.dp).testTag("home.cards.foldAll"))
    }
}

/** ✓ «Marcar todo como leído». Solo sale si hay algo por leer, y antes de hacerlo muestra qué va a marcar. */
@Composable
internal fun ReadAllButton(pending: Boolean, items: () -> List<SheetItem>) {
    if (!pending) return
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag("read.menu")) { Icon(Icons.Outlined.CheckCircle, stringResource(R.string.read_all)) }
        AnchoredMenu(open, if (open) items() else emptyList(), { open = false })
    }
}

// ---------- Los renglones de una lista de grupos ----------
/**
 * Un grupo, una de sus tareas, un chat de WhatsApp o un correo fijado, en Grupos y en el perfil de una empresa. Tocar un grupo abre lo que
 * muestra: si lo nuevo está en un hilo, ese hilo. [within] y [brief]: los de [ConversationRow].
 */
@Composable
internal fun GroupLineView(line: GroupLine, data: BootstrapDTO, desk: GroupsDesk, within: Company? = null, brief: Boolean = false) {
    val ctx = LocalContext.current
    // Solo se vuelve a pintar el renglón cuyo menú se abre o se cierra.
    val menuOpen by remember(desk, line.key) { derivedStateOf { desk.menu == line.key } }
    val indent = if (brief) 14.dp else 16.dp
    when (line) {
        is GroupLine.Block -> BlockHeader(line.block)
        is GroupLine.Mail -> MailPinRow(line.pin, indent, ROW_ICON)
        is GroupLine.Group -> {
            val c = line.row.c
            val companies = LocalCompanyDesk.current
            val lead = ReadTree.lead(c, line.row.tree)
            SwipePin(c.pinnedAt != null, { desk.pin(c) }, "swipe-" + c.id) {
                ConversationRow(c, data, menuOpen, { desk.rowMenu(c) }, desk::closeMenu, { desk.menu = line.key }, tree = line.row.tree, lead = lead, who = line.row.who, within = within, brief = brief,
                    titleOverride = line.row.label, tasks = if (line.tasks > 0) IssuesFold(line.tasks, line.overdue, line.open) { desk.toggleTasks(c.id) } else null, indent = indent,
                    onCompany = companies?.let { d -> { co -> d.open(co, c.id) } }) { desk.nav.open(lead.id) }
            }
        }
        is GroupLine.Wa -> SwipePin(line.chat.inboxPinnedAt != null, { waInboxAct(ctx, line.chat, pinned = line.chat.inboxPinnedAt == null) }, "swipe-" + line.key) {
            WaInboxRow(line.chat, indent, ROW_ICON, menuOpen, { waInboxRowMenu(ctx, line.chat) { desk.nav.open(line.key) } }, desk::closeMenu, { desk.menu = line.key }) { desk.nav.open(line.key) }
        }
        is GroupLine.Task -> {
            val i = line.issue
            val setStatus = rememberIssueStatusSetter()
            val dialogs = LocalTaskDialogs.current
            Unfold(i.conversationId == desk.unfolding) {
                TaskLine(i, data, indent + rowTextInset(brief) - GUIDE, line.last, menuOpen, onLongPress = { desk.menu = line.key }, onDismissMenu = desk::closeMenu,
                    menuItems = { issueQuickMenu(ctx, i, onOpen = { desk.nav.openIssue(i.id) }, onStatus = { setStatus(i, it) }, onAddTask = { dialogs.openTasks(i.id) }, onSide = { dialogs.openSide(i) }) }) { desk.nav.openIssue(i.id) }
            }
        }
        is GroupLine.MoreTasks -> Unfold(line.conversationId == desk.unfolding) {
            Guided(indent + rowTextInset(brief) - GUIDE, last = true) {
                Text(pluralStringResource(R.plurals.grp_more_issues, line.n, line.n), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.fillMaxWidth().clickable { desk.nav.issuesOf(line.conversationId) }.heightIn(min = 40.dp).padding(start = GUIDE, end = 16.dp, top = 10.dp, bottom = 10.dp).testTag("moreIssues-" + line.conversationId))
            }
        }
    }
}

/** De la guía vertical al texto que une. */
private val GUIDE = 12.dp

/** Las tareas que se acaban de desplegar entran con animación; las demás (al desplazar o recargar) aparecen tal cual. */
@Composable
private fun Unfold(animate: Boolean, content: @Composable () -> Unit) {
    val visible = remember { MutableTransitionState(!animate).apply { targetState = true } }
    AnimatedVisibility(visible, enter = expandVertically() + fadeIn()) { content() }
}

/** Lo que va bajo un grupo: alineado con su nombre y con un tramo de guía, para que se lea como parte de él. */
@Composable
private fun Guided(start: Dp, last: Boolean, content: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = start).height(IntrinsicSize.Min)) {
        Box(Modifier.padding(bottom = if (last) 8.dp else 0.dp).width(2.dp).fillMaxHeight().background(MaterialTheme.colorScheme.primary.copy(alpha = .28f)))
        Box(Modifier.weight(1f)) { content() }
    }
}

/**
 * Una tarea abierta bajo su grupo: el círculo la completa sin entrar; a la derecha, quién la tiene si no soy yo y su fecha (en rojo si ya
 * venció) o en qué va. Mantener presionada: completar, en curso, en espera, abrir.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TaskLine(i: IssueDTO, data: BootstrapDTO, start: Dp, last: Boolean, menuOpen: Boolean, onLongPress: () -> Unit, onDismissMenu: () -> Unit, menuItems: () -> List<SheetItem?>, onOpen: () -> Unit) {
    val ctx = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val toggle = rememberIssueToggle()
    val f = issueFlags(i)
    val gray = MaterialTheme.colorScheme.onSurfaceVariant
    Guided(start, last) {
        Box {
            Row(
                Modifier.fillMaxWidth().background(if (menuOpen) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
                    .combinedClickable(onClick = onOpen, onLongClick = { haptic.performHapticFeedback(HapticFeedbackType.LongPress); onLongPress() }, onLongClickLabel = stringResource(R.string.menu_more))
                    .heightIn(min = 40.dp).padding(end = 16.dp).testTag("groupIssue-${i.id}"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IssueCheck(i, { toggle(i) }, size = 16.dp, box = 40.dp)
                Text((if (i.restricted) "🔒 " else "") + i.title, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                val kids = IssueTasks.childrenOf(LocalClient.current.selectRef { it.issues }.value.values, i.id)
                if (kids.isNotEmpty()) { Spacer(Modifier.width(6.dp)); IssueTasks.progress(kids).let { KidsBadge(it.done, it.total, Modifier.testTag("groupKids-${i.id}")) } }
                val owner = i.ownerId?.takeIf { it != data.me.id }?.let { IssueTasks.firstName(Names.person(data, it)?.name) }?.takeIf { it.isNotEmpty() }
                if (owner != null) {
                    Spacer(Modifier.width(8.dp))
                    Text(owner, style = MaterialTheme.typography.labelSmall, color = gray, maxLines = 1, modifier = Modifier.testTag("groupIssueOwner-${i.id}"))
                }
                val side = when {
                    i.dueDate != null -> if (f.overdue) stringResource(R.string.issue_overdue) + " " + dueLabel(ctx, i) else if (f.dueToday) stringResource(R.string.issue_today) else dueLabel(ctx, i)
                    i.status == "in_progress" || i.status == "waiting" -> statusText(ctx, i.status)
                    else -> null
                }
                if (side != null) {
                    Spacer(Modifier.width(8.dp))
                    Text(side, style = MaterialTheme.typography.labelSmall, maxLines = 1, fontWeight = if (f.overdue) FontWeight.SemiBold else FontWeight.Normal, color = if (f.overdue) MaterialTheme.colorScheme.error else gray)
                }
            }
            AnchoredMenu(menuOpen, if (menuOpen) menuItems() else emptyList(), onDismissMenu)
        }
    }
}

// ---------- La tarjeta de una empresa ----------
private val CARD_RADIUS = 16.dp

/** Un pedazo de una tarjeta. La lista es perezosa, así que cada renglón pinta el suyo y entre todos se ven como una sola. */
@Composable
internal fun CardPiece(first: Boolean, last: Boolean, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val top = if (first) CARD_RADIUS else 0.dp
    val bottom = if (last) CARD_RADIUS else 0.dp
    val paper = MaterialTheme.colorScheme.surfaceContainerLow
    val edge = MaterialTheme.colorScheme.outlineVariant
    Box(
        modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = if (last) 12.dp else 0.dp).clip(RoundedCornerShape(top, top, bottom, bottom)).background(paper).drawWithContent {
            drawContent()
            // El borde sigue por fuera del pedazo: así no hay una raya entre uno y el siguiente.
            val w = 1.dp.toPx(); val r = CARD_RADIUS.toPx(); val from = if (first) 0f else -2 * r; val to = if (last) size.height else size.height + 2 * r
            drawRoundRect(edge, Offset(w / 2, from + w / 2), Size(size.width - w, to - from - w), CornerRadius(r - w / 2), style = Stroke(w))
        },
    ) { CompositionLocalProvider(LocalGround provides paper) { content() } }
}

/** Las tarjetas de «Por empresa». [cards]: lo que hay en cada una ([CardPart.of]). */
internal fun LazyListScope.groupCards(cards: List<List<CardPart>>, data: BootstrapDTO, desk: GroupsDesk) = cards.forEach { parts ->
    itemsIndexed(parts, key = { _, p -> p.key }, contentType = { _, p -> if (p is CardPart.Line) p.line::class else p::class }) { i, p ->
        CardPiece(i == 0, i == parts.lastIndex, Modifier.animateItem()) { CardPartView(p, data, desk) }
    }
}

@Composable
private fun CardPartView(p: CardPart, data: BootstrapDTO, desk: GroupsDesk) {
    val companies = LocalCompanyDesk.current
    val primary = MaterialTheme.colorScheme.primary
    when (p) {
        is CardPart.Head -> CardHead(p, data, desk) { companies?.open(p.box.id) }
        is CardPart.Line -> GroupLineView(p.line, data, desk, p.company, p.brief)
        is CardPart.First -> CardLine(if (p.box.kind == GroupBox.Kind.OWN) stringResource(R.string.gh_first_own) else stringResource(R.string.gh_new_with, p.box.name), "home.card.first." + p.box.id, ink = primary,
            glyph = { Glyph(Icons.Filled.Add, primary) }) { desk.create(p.box) }
        is CardPart.Asks -> CardLine(pluralStringResource(R.plurals.gh_requests, p.box.requests, p.box.requests), "home.card.asks." + p.box.id, ink = primary,
            glyph = { Glyph(Icons.Filled.Person, p.box.company?.ink ?: primary, p.box.company?.tint) }, trailing = { Chevron() }) { companies?.open(p.box.id) }
        is CardPart.More -> CardLine(pluralStringResource(R.plurals.gh_explore, p.box.more, p.box.more), "home.card.more." + p.box.id,
            glyph = { Glyph(Icons.Filled.Search) }, trailing = { Chevron() }) { companies?.open(p.box.id) }
        is CardPart.Also -> AlsoLine(p) { desk.folds.toggle(CardFolds.also(p.box.id)) }
    }
}

/** Con su color. Tocarla abre el perfil de la empresa o la comunidad; la flecha la pliega, y si no hay a dónde ir, toda ella. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CardHead(p: CardPart.Head, data: BootstrapDTO, desk: GroupsDesk, onEnter: () -> Unit) {
    val b = p.box
    val haptic = LocalHapticFeedback.current
    val big = LocalDensity.current.fontScale >= BIG_LETTERS
    val menuOpen by remember(desk, p.key) { derivedStateOf { desk.menu == p.key } }
    val view = b.viewLabel
    val summary = b.summary(data)
    val foldLabel = stringResource(if (p.folded) R.string.gh_unfold else R.string.gh_fold, b.name)
    val fold = { desk.folds.toggle(CardFolds.card(b.id)) }
    val waiting = b.company?.isPending == true && b.canInvite
    val hold = if (view == null && !b.canCreate && b.news.chats == 0) null else ({ haptic.performHapticFeedback(HapticFeedbackType.LongPress); desk.menu = p.key })
    com.tiecoms.app.platform.Perf.composed("card")
    Box {
        Row(Modifier.fillMaxWidth().background(b.company?.tint ?: MaterialTheme.colorScheme.surfaceVariant), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.weight(1f).combinedClickable(onClickLabel = view ?: foldLabel, role = Role.Button, onLongClickLabel = stringResource(R.string.menu_more), onLongClick = hold) { if (view != null) onEnter() else if (p.foldable) fold() }
                    .heightIn(min = 60.dp).padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 6.dp)
                    .semantics(mergeDescendants = true) { heading(); contentDescription = b.spoken(listOf(summary), p.news) }.testTag("home.card." + b.id),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                b.company?.let { CompanyMark(it, 42.dp) } ?: CompanyStack(GroupsHome.companies(b.rows), 42.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    val name: @Composable (Modifier) -> Unit = { m -> Text(b.name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = if (big) 3 else 1, overflow = TextOverflow.Ellipsis, modifier = m) }
                    if (big) { name(Modifier); b.tag?.let { BoxTag(it) } }
                    else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) { name(Modifier.weight(1f, fill = false)); b.tag?.let { BoxTag(it) } }
                    if (summary.isNotEmpty()) Text(summary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = if (big) 3 else 1, overflow = TextOverflow.Ellipsis)
                }
                NewsCount(p.news, Modifier.padding(start = 6.dp))
            }
            if (waiting) {
                val invite = stringResource(R.string.gh_invite_to, b.name)
                Text(stringResource(R.string.menu_invite), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false,
                    modifier = Modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surface).clickable(role = Role.Button) { desk.invite(b) }.padding(horizontal = 14.dp, vertical = 9.dp)
                        .semantics { contentDescription = invite }.testTag("home.pending"))
            }
            if (p.foldable) IconButton(onClick = fold, modifier = Modifier.testTag("home.card.fold." + b.id)) { Turning(!p.folded, foldLabel) } else Spacer(Modifier.width(8.dp))
        }
        AnchoredMenu(menuOpen, if (menuOpen) desk.boxMenu(b, onEnter) else emptyList(), desk::closeMenu)
    }
}

/** Cuántos chats tienen algo por leer, con «@» si me mencionaron. */
@Composable
internal fun NewsCount(news: GroupNews, modifier: Modifier = Modifier) =
    ChatCount(news.chats, if (news.mentions > 0) CountLevel.MENTION else if (news.chats > 0) CountLevel.UNREAD else CountLevel.QUIET, modifier)

/** Lo que distingue a una empresa («Tu empresa», «Pendiente»), junto a su nombre. */
@Composable
internal fun BoxTag(text: String, modifier: Modifier = Modifier) {
    val ink = MaterialTheme.colorScheme.onSurface
    Text(text, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = ink, maxLines = 1, softWrap = false, modifier = modifier.background(ink.copy(alpha = .09f), CircleShape).padding(horizontal = 7.dp, vertical = 2.dp))
}

/** La flecha de lo que se pliega: hacia abajo si está abierto. */
@Composable
private fun Turning(open: Boolean, label: String?) {
    val turn by animateFloatAsState(if (open) 0f else -90f, label = "fold")
    Icon(Icons.Filled.KeyboardArrowDown, label, Modifier.rotate(turn), tint = MaterialTheme.colorScheme.onSurfaceVariant)
}
@Composable
internal fun Chevron() = Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)

/** La seña de un renglón que no es un grupo, donde los grupos llevan la suya. */
@Composable
private fun Glyph(icon: ImageVector, ink: Color = MaterialTheme.colorScheme.onSurfaceVariant, fill: Color? = null) {
    Box(Modifier.size(ROW_GLYPH).then(if (fill == null) Modifier else Modifier.background(fill, CircleShape)), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(ROW_GLYPH * .7f), tint = ink) }
}

@Composable
private fun CardLine(
    text: String, tag: String, ink: Color = MaterialTheme.colorScheme.onSurfaceVariant, spoken: String = text, label: String? = null,
    glyph: @Composable () -> Unit, trailing: @Composable RowScope.() -> Unit = {}, onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClickLabel = label, role = Role.Button, onClick = onClick).heightIn(min = 48.dp).padding(start = 14.dp, end = 12.dp, top = 6.dp, bottom = 6.dp)
            .semantics(mergeDescendants = true) { contentDescription = spoken }.testTag(tag),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        glyph()
        Text(text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = ink, maxLines = if (LocalDensity.current.fontScale >= BIG_LETTERS) 3 else 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(start = 5.dp).weight(1f))
        trailing()
    }
}

/** «2 más con otras empresas»: tienen su propia tarjeta, pero desde aquí también se llega a ellos. */
@Composable
private fun AlsoLine(p: CardPart.Also, onToggle: () -> Unit) {
    val rows = p.box.also
    val others = GroupsHome.companies(rows, except = p.box.id)
    val news = GroupNews.of(rows)
    val text = pluralStringResource(if (GroupsHome.allShared(rows)) R.plurals.gh_shared else R.plurals.gh_extra, rows.size, rows.size)
    Column {
        if (p.box.rows.isNotEmpty()) HorizontalDivider(Modifier.padding(start = 14.dp + rowTextInset(true)), color = MaterialTheme.colorScheme.outlineVariant)
        CardLine(text, "home.card.also." + p.box.id, spoken = listOfNotNull(text, Companies.list(others.map { it.name }), if (p.open || news.chats == 0) null else Companies.labels.unread(news.chats)).joinToString(", "),
            label = stringResource(if (p.open) R.string.collapse else R.string.expand),
            glyph = { if (others.size > 1) CompanyStack(others, ROW_GLYPH) else others.firstOrNull()?.let { CompanyMark(it, ROW_GLYPH) } ?: Glyph(Icons.Filled.Tag) },
            trailing = { if (!p.open) NewsCount(news); Turning(p.open, null) }, onClick = onToggle)
    }
}

// ---------- WhatsApp y lo que va suelto ----------
/** Los chats de WhatsApp que la persona puso aquí no son de ninguna empresa: van en su propia tarjeta. */
internal fun LazyListScope.waCard(chats: List<WaChatDTO>, data: BootstrapDTO, desk: GroupsDesk) {
    if (chats.isEmpty()) return
    item(key = "card|whatsapp", contentType = "waHead") {
        CardPiece(first = true, last = false, Modifier.animateItem()) {
            Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).heightIn(min = 60.dp).padding(horizontal = 12.dp, vertical = 8.dp).semantics(mergeDescendants = true) { heading() }.testTag("section-WHATSAPP"),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(42.dp), contentAlignment = Alignment.Center) { WaIcon(26.dp) }
                Spacer(Modifier.width(12.dp))
                Column {
                    Text("WhatsApp", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    Text(pluralStringResource(R.plurals.gh_chats, chats.size, chats.size), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
    itemsIndexed(chats, key = { _, c -> WaInbox.key(c) }, contentType = { _, _ -> GroupLine.Wa::class }) { i, c ->
        CardPiece(first = false, last = i == chats.lastIndex, Modifier.animateItem()) { GroupLineView(GroupLine.Wa(c), data, desk, brief = true) }
    }
}

/** Solo hay grupos de mi equipo: para qué sirve traer a otra empresa. */
@Composable
internal fun MeetCard(onNew: () -> Unit) = CardPiece(first = true, last = true) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(stringResource(R.string.gh_meet), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() })
        Text(stringResource(R.string.gh_meet_how), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = onNew, modifier = Modifier.heightIn(min = 48.dp).testTag("home.meet")) { Text(stringResource(R.string.gh_with_company)) }
    }
}

/** Al buscar, la empresa que se llama así: tocarla abre su perfil. */
internal fun LazyListScope.companyHits(found: List<Company>, onOpen: (Company) -> Unit) {
    if (found.isEmpty()) return
    item(key = "qs:companies") { QuickHeader(R.string.search_companies) }
    items(found.take(3), key = { "qs:co:" + it.id }) { co ->
        Row(Modifier.fillMaxWidth().clickable(onClickLabel = co.viewLabel, role = Role.Button) { onOpen(co) }.heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp).semantics(mergeDescendants = true) {}.testTag("search.company." + co.id),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            CompanyMark(co, 40.dp)
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Text(co.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (co.isPending) BoxTag(Companies.labels.pending) else if (co.org?.myRole != null) BoxTag(Companies.labels.mine)
            }
            Chevron()
        }
    }
}

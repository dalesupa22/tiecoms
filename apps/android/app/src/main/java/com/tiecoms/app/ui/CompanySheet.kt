package com.tiecoms.app.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material.icons.outlined.TaskAlt
import androidx.compose.material3.AssistChip
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import com.tiecoms.app.R
import com.tiecoms.app.core.AgendaRules
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.ClientState
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.CompanySetup
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.Gap
import com.tiecoms.app.core.GroupBox
import com.tiecoms.app.core.GroupLine
import com.tiecoms.app.core.GroupRow
import com.tiecoms.app.core.GroupsHome
import com.tiecoms.app.core.GroupsTree
import com.tiecoms.app.core.Media
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.OrgContactDTO
import com.tiecoms.app.core.OrgDocumentDTO
import com.tiecoms.app.core.OrgOfferDTO
import com.tiecoms.app.core.OrgProfileDTO
import com.tiecoms.app.core.OrganizationDTO
import com.tiecoms.app.core.PersonDTO
import com.tiecoms.app.core.Prefills
import com.tiecoms.app.core.ShowPhotoDTO
import com.tiecoms.app.core.Showcase
import com.tiecoms.app.core.Signing
import com.tiecoms.app.core.TieComsClient
import com.tiecoms.app.platform.PaperFiles
import com.tiecoms.app.platform.ShareIntake
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/*
 * CH125 · El perfil de una empresa (docs/GRUPOS.md, «El perfil de una empresa»; Company.tsx de la web, CompanyProfileView.swift de iOS): con
 * qué se presenta y todo lo que tengo con ella. Se abre al tocar su nombre o su logo en cualquier parte, y de ahí se llega a sus grupos, su
 * gente, las reuniones y las tareas. La mía es la misma pantalla, con los grupos de mi equipo.
 */

/** La hoja llega hasta arriba y la portada va de borde a borde; al bajar, el nombre queda fijo. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CompanySheet(card: InfoCard, desk: CompanyDesk) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val (data, state) = visibleData() ?: return
    val box = remember(data, card.id) { GroupsHome.build(data, GroupsHome.rows(data, { titleOf(ctx, it, data) })).company(data, card.id) }
    val company = box?.company
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val list = rememberLazyListState()
    val past by remember { derivedStateOf { list.firstVisibleItemIndex > 0 } }
    ModalBottomSheet(
        onDismissRequest = { desk.close(card) }, modifier = Modifier.statusBarsPadding().testTag("company.card"), sheetState = sheet,
        dragHandle = null, contentWindowInsets = { WindowInsets(0, 0, 0, 0) },
    ) {
        CompositionLocalProvider(LocalGround provides BottomSheetDefaults.ContainerColor) {
            Box(Modifier.fillMaxSize()) {
                if (box == null || company == null) Text(stringResource(R.string.co_gone), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
                    modifier = Modifier.align(Alignment.Center).padding(32.dp).testTag("company.gone"))
                else CompanyInfo(card, data, state, box, company, desk, list)
                SheetTop(company?.name.orEmpty(), past, onCover = !past && company != null) { scope.launch { sheet.hide() }.invokeOnCompletion { desk.close(card) } }
                SheetToasts()
            }
        }
    }
}

/** Encima de todo: por dónde se arrastra, cerrar y, al bajar ([past]), el nombre. [onCover]: van sobre la portada, clara u oscura. */
@Composable
private fun BoxScope.SheetTop(name: String, past: Boolean, onCover: Boolean, onClose: () -> Unit) {
    AnimatedVisibility(past, Modifier.align(Alignment.TopCenter), enter = fadeIn(), exit = fadeOut()) {
        Column(Modifier.fillMaxWidth().background(ground)) {
            Text(name, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 16.dp, end = 64.dp, top = 18.dp, bottom = 14.dp))
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
    Box(Modifier.align(Alignment.TopCenter).padding(top = 7.dp).size(34.dp, 5.dp).background(if (onCover) NIGHT.copy(alpha = .3f) else Color.Transparent, CircleShape).padding(.5.dp)
        .background(if (onCover) Color.White.copy(alpha = .85f) else MaterialTheme.colorScheme.outlineVariant, CircleShape))
    IconButton(onClose, Modifier.align(Alignment.TopEnd).padding(8.dp).size(40.dp).testTag("company.close"),
        colors = if (onCover) IconButtonDefaults.iconButtonColors(containerColor = NIGHT.copy(alpha = .42f), contentColor = Color.White) else IconButtonDefaults.iconButtonColors(),
    ) { Icon(Icons.Filled.Close, stringResource(R.string.close), Modifier.size(20.dp)) }
}

/** Algo que se hace en un chat con ella: si son varios, primero se escoge. Lo recibe con quién es, si es un directo. */
private class Where(val ask: Int, val then: (String, PersonDTO?) -> Unit)

@Composable
private fun BoxScope.CompanyInfo(card: InfoCard, data: BootstrapDTO, state: ClientState, box: GroupBox, company: Company, desk: CompanyDesk, list: LazyListState) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val directs = rememberDirects()
    val me = data.me.id
    val org = company.org
    val isOwn = box.kind == GroupBox.Kind.OWN
    val isAdmin = org?.myRole == "owner" || org?.myRole == "admin"
    val loaded by client.selectRef(org?.id) { st -> org?.let { st.orgProfiles[it.id] } }
    val p = loaded
    // Con cada cambio en los grupos que compartimos se vuelve a pedir: sus papeles son solo para quien trabaja con ella.
    val shared = remember(box) { (box.rows + box.also).mapTo(HashSet()) { it.c.id to it.c.memberIds } }
    LaunchedEffect(org?.id, shared) { org?.let { client.loadOrgProfile(it.id) } }
    val color = parseColor(p?.color ?: org?.colorBg, Color(0xFF5B6B8C))

    /** Las partes que se pidieron ver completas. */
    var whole by rememberSaveable { mutableStateOf(setOf<String>()) }
    var offer by rememberSaveable { mutableStateOf<Int?>(null) }
    var meetingIn by rememberSaveable { mutableStateOf<String?>(null) }
    var taskIn by rememberSaveable { mutableStateOf<String?>(null) }
    var where by remember { mutableStateOf<Where?>(null) }
    var photos by remember { mutableStateOf<Pair<List<ShowPhotoDTO>, Int>?>(null) }
    var paper by remember { mutableStateOf<OrgDocumentDTO?>(null) }
    // Si ya no me dejan verlo, tampoco el que estaba abierto.
    LaunchedEffect(p?.documents) { if (paper != null && p?.documents.orEmpty().none { it.id == paper?.id }) paper = null }

    val chat: (String) -> Unit = { id -> desk.leave { desk.nav.chat(id) } }
    val groups = rememberGroupsDesk(GroupsNav(open = chat, issuesOf = { id -> desk.leave { desk.nav.issuesOf(id) } }, openIssue = { id -> desk.leave { desk.nav.issue(id) } },
        details = { id -> desk.leave { desk.nav.details(id) } }, joinCode = { code -> desk.leave { desk.nav.joinCode(code) } }, company = { co, from -> desk.open(co, from) }))
    fun write(userId: String) = directs.with(userId) { chat(it) }

    // ---------- Dónde se hace algo con ella ----------
    fun canWrite(x: PersonDTO) = x.kind == "human" && x.id != me && x.id !in state.blockedUserIds
    val places = remember(box, data.workspaces) { box.places(data) }
    val someone = if (isOwn) null else box.people.firstOrNull { canWrite(it) }
    val canMeet = places.isNotEmpty() || someone != null
    /** En un grupo con ella o, si no hay ninguno, en el chat con alguien de allá. */
    fun here(ask: Int = R.string.co_where, then: (String, PersonDTO?) -> Unit) {
        if (places.size > 1) where = Where(ask, then) else if (places.size == 1) then(places[0].id, null) else if (someone != null) directs.with(someone.id) { then(it, someone) }
    }
    val meet = { here { id, _ -> meetingIn = id } }

    /**
     * «Me interesa» y «Agendar». La pregunta le llega a quien la empresa puso para eso; si no hay nadie, va a un grupo que ya compartimos o a
     * alguien de allá. Queda escrita: enviarla es de cada quien.
     */
    fun interest(o: OrgOfferDTO): List<QuickAction> {
        if (isOwn) return emptyList()
        fun hello(name: String) = ctx.getString(R.string.sw_ask_text, CompanySetup.firstName(name), o.name)
        fun leave(cid: String, text: String) { Prefills.put(cid, text); chat(cid) }
        val seller = p?.let { Showcase.sellerOf(it.contacts) }?.takeIf { it.userId != me && it.userId !in state.blockedUserIds }
        return listOfNotNull(
            QuickAction(ctx.getString(R.string.sw_interested), Icons.AutoMirrored.Outlined.Chat, "offer.ask") {
                if (seller != null) directs.with(seller.userId) { leave(it, hello(seller.name)) }
                else if (canMeet) here(R.string.sw_ask_where) { id, who -> leave(id, who?.let { hello(it.name) } ?: ctx.getString(R.string.sw_ask_group, o.name)) }
                else container.toast(ctx.getString(R.string.sw_ask_nobody))
            },
            if (canMeet) QuickAction(ctx.getString(R.string.sw_schedule), Icons.Outlined.Event, "offer.schedule") { offer = null; meet() } else null,
        )
    }

    // ---------- Lo que hay ----------
    val names = rememberNames(data)
    val folds = groups.folds.keys
    val tasks = remember(state.issues) { GroupsTree.openByGroup(state.issues.values) }
    val parts = remember(box, tasks, folds, whole) {
        listOf("groups" to box.own, "also" to box.also, "inside" to box.inside).associate { (part, rows) -> part to GroupLine.list(if (part in whole) rows else rows.take(TOP_GROUPS), tasks, folds, box = part) }
    }
    val waiting = remember(box) { (box.rows + box.also).filter { it.isPending } }
    val communities = remember(box, data.workspaces) { box.communities(data) }
    val reach = remember(box) { box.reach() }
    val taskReach = remember(box) { box.reach(tasks = true) }
    val mine = Names.org(data, box.inside.firstOrNull()?.c?.internalOrgId ?: data.me.primaryOrgId)?.name ?: stringResource(R.string.co_mine)

    fun LazyListScope.more(count: Int, top: Int, part: String) {
        if (count > top) item(key = "more|$part") {
            MoreButton(if (part in whole) stringResource(R.string.info_less) else stringResource(R.string.info_see_all, count), "company.more.$part", Modifier.padding(horizontal = 4.dp)) { whole = if (part in whole) whole - part else whole + part }
        }
    }
    fun LazyListScope.groupsPart(rows: List<GroupRow>, part: String, title: String, lock: Boolean = false, hint: String? = null) {
        if (rows.isEmpty()) return
        item(key = "head|$part") { PartHeader(title, "company.$part", rows.size, lock, hint) }
        items(parts.getValue(part), key = { it.key }, contentType = { it::class }) { GroupLineView(it, names, groups, within = company) }
        more(rows.size, TOP_GROUPS, part)
    }

    val tGroups = stringResource(R.string.nav_groups)
    val tAlso = stringResource(if (GroupsHome.allShared(box.also)) R.string.gh_also_with else R.string.gh_also_in)
    val tInside = stringResource(R.string.co_only_mine, Companies.short(mine))
    val tUnseen = stringResource(R.string.gh_unseen, box.name)
    val end = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + 24.dp

    LazyColumn(Modifier.fillMaxWidth().testTag("company.list"), list, contentPadding = PaddingValues(bottom = end)) {
        item(key = "hero") {
            CompanyHero(box, company, p, color, isOwn, onCover = { p?.cover?.let { photos = listOf(it) to 0 } }) {
                // El chat desde el que se abrió: lo primero que se ofrece, por si lo que se quería era entrar. Si ya se está en él, sobra.
                val from = card.from?.takeIf { it != container.openConversationId }?.let { id -> data.conversations.firstOrNull { it.id == id } }
                if (isAdmin) EditButton(short = from != null) { openCompanyEditor(ctx, client, org.id) }
                if (from != null) {
                    val cd = stringResource(R.string.co_open_chat, titleOf(ctx, from, data))
                    QuietButton(stringResource(R.string.chat_open_direct), Icons.AutoMirrored.Outlined.Chat, "company.openChat", Modifier.semantics { contentDescription = cd }) { chat(from.id) }
                }
            }
        }
        if (company.isPending) item(key = "waiting") {
            Text(stringResource(R.string.co_waiting_how, box.name), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp).testTag("company.waiting"))
        }
        item(key = "todo") {
            QuickActionsRow(listOfNotNull(
                if (box.canInvite) QuickAction(stringResource(R.string.menu_invite), Icons.Outlined.PersonAdd, "company.invite") { groups.invite(box) } else null,
                if (box.canCreate) QuickAction(stringResource(R.string.gh_group), Icons.Outlined.Tag, "company.newGroup") { groups.create(box) } else null,
                if (canMeet) QuickAction(stringResource(R.string.info_meeting), Icons.Outlined.Event, "company.meeting", !directs.busy, meet) else null,
                if (canMeet) QuickAction(stringResource(R.string.info_task), Icons.Outlined.TaskAlt, "company.task", !directs.busy) { here { id, _ -> taskIn = id } } else null,
            ), Modifier.padding(start = 16.dp, end = 16.dp, top = 16.dp))
        }
        if (p != null) {
            val gaps = Showcase.gapsOf(p)
            if (isAdmin && gaps.isNotEmpty()) item(key = "progress") { Progress(gaps) { openCompanyEditor(ctx, client, p.id, it) } }
            p.description?.let { text -> item(key = "about") { PartHeader(stringResource(R.string.co_about, box.name), "company.about"); ShowText(text, Modifier.padding(horizontal = 16.dp)) } }
            if (p.offers.isNotEmpty()) item(key = "offers") {
                PartHeader(stringResource(if (isOwn) R.string.sw_gap_offers else R.string.sw_offers), "company.offers", if (p.offers.size > 4) p.offers.size else 0)
                OfferCards(p.offers, color, Modifier.padding(horizontal = 16.dp)) { offer = it }
            }
        }
        if (waiting.isNotEmpty()) item(key = "read") { ReadAll { groups.readMenu(waiting) } }
        groupsPart(box.own, "groups", tGroups)
        if (box.count == 0) item(key = "none") {
            Text(if (isOwn) stringResource(R.string.gh_none_own) else stringResource(R.string.gh_none, box.name), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp).testTag("company.none"))
        }
        groupsPart(box.also, "also", tAlso)
        groupsPart(box.inside, "inside", tInside, lock = true, hint = tUnseen)
        if (p != null && p.gallery.isNotEmpty()) item(key = "photos") {
            PartHeader(stringResource(R.string.sw_photos), "company.photos")
            ShowGallery(p.gallery, Modifier.padding(horizontal = 16.dp)) { photos = p.gallery to it }
        }
        if (p != null && p.contacts.isNotEmpty()) {
            item(key = "head|contacts") { PartHeader(stringResource(R.string.sw_contacts), "company.contacts") }
            items(p.contacts, key = { "contact|" + it.key }) { c -> ContactRow(c, data, isOwn, blocked = c.userId in state.blockedUserIds, onSee = { desk.person(it) }, onWrite = ::write) }
        }
        if (box.people.isNotEmpty()) {
            item(key = "head|people") { PartHeader(stringResource(R.string.search_people), "company.people", box.people.size) }
            items(if ("people" in whole) box.people else box.people.take(TOP_PEOPLE), key = { "person|" + it.id }) { x ->
                PersonLine(x, data, x.name, Names.roleLine(x), "company.person." + x.id, stringResource(R.string.person_view), { desk.person(x.id) }, "company.write." + x.id, if (canWrite(x)) ({ write(x.id) }) else null)
            }
            more(box.people.size, TOP_PEOPLE, "people")
        }
        item(key = "meetings") {
            Column(Modifier.padding(horizontal = 16.dp)) {
                MeetingsTogether(box.id, stringResource(R.string.info_meetings), stringResource(R.string.info_no_meetings), "company.meetings", reach, data, { id -> desk.leave { desk.nav.event(id) } }) { all, now -> AgendaRules.meetingsWith(all, reach, now) }
            }
        }
        item(key = "tasks") {
            val yours = stringResource(R.string.info_your_turn); val theirs = stringResource(R.string.info_their_turn, box.name)
            val others = stringResource(R.string.co_others); val open = stringResource(R.string.co_open)
            Column(Modifier.padding(horizontal = 16.dp)) {
                TasksTogether(box.id, stringResource(R.string.nav_issues), stringResource(R.string.info_no_tasks), "company.tasks", taskReach, data, { id -> desk.leave { desk.nav.issue(id) } }) { all ->
                    val t = AgendaRules.tasksWith(all, me, taskReach)
                    listOf(TaskShare(yours, t.mine), TaskShare(theirs, t.theirs, owner = true), TaskShare(if (t.mine.isEmpty() && t.theirs.isEmpty()) open else others, t.rest, owner = true))
                }
            }
        }
        if (communities.isNotEmpty()) {
            item(key = "head|communities") { PartHeader(stringResource(if (isOwn) R.string.co_hosts else R.string.co_in_common), "company.communities", communities.size) }
            items(if ("communities" in whole) communities else communities.take(TOP_COMMUNITIES), key = { "community|" + it.id }) { w ->
                val co = remember(w) { Company(w) }
                LinkRow("company.community." + w.id, w.name, box.role(w), { desk.open(co) }) { CommunityFace(co, 40.dp) }
            }
            more(communities.size, TOP_COMMUNITIES, "communities")
        }
        if (p != null && p.documents.isNotEmpty()) {
            // El portafolio lo ve cualquiera; lo demás, solo quien trabaja con ella.
            val lock = !isOwn && p.documents.any { it.kind != "brochure" }
            item(key = "head|papers") { PartHeader(stringResource(R.string.sw_papers), "company.papers", lock = lock, hint = if (lock) stringResource(R.string.sw_papers_seen) else null) }
            items(p.documents, key = { "paper|" + it.id }) { doc -> PaperRow(doc) { paper = doc } }
        }
    }

    GroupsDeskHost(groups, data)
    offer?.let { i -> p?.offers?.getOrNull(i) }?.let { o -> OfferSheet(o, color, interest(o), directs.busy) { offer = null } }
    where?.let { w -> ActionSheet(stringResource(w.ask), places.take(12).map { c -> SheetItem(titleOf(ctx, c, data), "#", tag = "company.where." + c.id) { w.then(c.id, null) } }) { where = null } }
    meetingIn?.let { EventDialog(it, onClose = { meetingIn = null }) }
    taskIn?.let { NewIssueDialog(it, null, "", onClose = { taskIn = null }, onCreated = {}) }
    photos?.let { (all, at) -> ShowViewer(all, at) { photos = null } }
    paper?.let { doc -> if (org != null) PaperViewer(org.id, doc) { paper = null } }
}

private const val TOP_GROUPS = 6
private const val TOP_PEOPLE = 5
private const val TOP_COMMUNITIES = 4

// ---------- Quién es ----------
/** Con qué correo se sabe que es ella: el nombre lo escribe cada empresa; el dominio no se puede inventar. */
private class Handle(val text: String, val spoken: String, val checked: Boolean)
@Composable
private fun handleOf(org: OrganizationDTO?, own: Boolean): Handle? {
    if (org == null) return null
    val domain = org.verifiedDomain ?: org.mailDomain
    val verified = stringResource(R.string.co_verified)
    return if (org.verification != "none") Handle(domain?.let { "@$it" } ?: verified, listOfNotNull(verified, domain).joinToString(" "), true)
    else if (domain != null) Handle("@$domain", stringResource(R.string.sw_proven_how, domain), false)
    else if (own) null else Handle(stringResource(R.string.sw_unproven), stringResource(R.string.sw_unproven_how), false)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CompanyHero(box: GroupBox, company: Company, p: OrgProfileDTO?, color: Color, own: Boolean, onCover: () -> Unit, side: @Composable () -> Unit) {
    val handle = handleOf(company.org, own)
    val counts = listOfNotNull(if (box.count > 0) Companies.labels.groups(box.count) else null, if (box.people.isNotEmpty()) Companies.labels.persons(box.people.size) else null).joinToString(" · ")
    val spoken = listOf(company.name, handle?.spoken, p?.tagline, p?.facts, box.tag, counts).filter { !it.isNullOrEmpty() }.joinToString(", ")
    val gray = MaterialTheme.colorScheme.onSurfaceVariant
    ShowHead({ ShowCover(p?.cover, color, company.org?.logoUrl, company.org?.mark?.ifBlank { null } ?: company.name.take(1).uppercase(), onOpen = onCover) }, { CompanyMark(company, 80.dp, Modifier.clearAndSetSemantics {}) }) { side() }
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = spoken; heading(); testTag = "company.hero" }, verticalArrangement = Arrangement.spacedBy(5.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(company.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                if (handle != null) {
                    val ink = if (handle.checked) CHECKED.now() else gray
                    Row(Modifier.align(Alignment.CenterVertically).background(if (handle.checked) CHECKED_BACK else MaterialTheme.colorScheme.surfaceVariant, CircleShape).padding(horizontal = 9.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        if (handle.checked) Icon(Icons.Filled.Check, null, Modifier.size(13.dp), tint = ink)
                        Text(handle.text, style = MaterialTheme.typography.labelMedium, color = ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    }
                }
            }
            p?.tagline?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            p?.facts?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = gray) }
            if (box.tag != null || counts.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                box.tag?.let { BoxTag(it, Modifier.align(Alignment.CenterVertically)) }
                if (counts.isNotEmpty()) Text(counts, style = MaterialTheme.typography.bodySmall, color = gray, modifier = Modifier.align(Alignment.CenterVertically))
            }
        }
        if (p != null) ShowSites(p, box.name)
    }
}

/** El verde de un dominio comprobado. */
private val CHECKED = Companies.Ink(light = 0xFF14653F, dark = 0xFF7FD6A6)
private val CHECKED_BACK = Color(0xFF1A7F51).copy(alpha = .16f)

@Composable
private fun EditButton(short: Boolean, onClick: () -> Unit) {
    val text = stringResource(R.string.sw_edit)
    if (short) FilledTonalIconButton(onClick, Modifier.size(44.dp).testTag("company.edit"), colors = IconButtonDefaults.filledTonalIconButtonColors(containerColor = MaterialTheme.colorScheme.surfaceVariant, contentColor = MaterialTheme.colorScheme.onSurface)) { Icon(Icons.Outlined.Edit, text, Modifier.size(20.dp)) }
    else QuietButton(text, Icons.Outlined.Edit, "company.edit", onClick = onClick)
}

/** El perfil se edita en la web: `campo` deja la pantalla en lo que falta. */
private fun openCompanyEditor(ctx: Context, client: TieComsClient, orgId: String, gap: Gap? = null) {
    client.mediaUrl("/empresa/$orgId?tab=profile" + gap?.let { "&campo=" + it.name.lowercase() }.orEmpty())?.let { openUrl(ctx, it) }
}

/** Para quien la administra: qué le falta. Cada cosa lleva derecho a ponerla. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Progress(gaps: List<Gap>, onEdit: (Gap) -> Unit) {
    val all = Gap.entries.size; val done = all - gaps.size
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 20.dp).background(MaterialTheme.colorScheme.surfaceContainerHigh, MaterialTheme.shapes.large).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.semantics(mergeDescendants = true) {}.testTag("company.progress")) {
            Text(stringResource(R.string.sw_progress, done, all), style = MaterialTheme.typography.titleSmall)
            Text(stringResource(R.string.sw_progress_how), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        LinearProgressIndicator({ done / all.toFloat() }, Modifier.fillMaxWidth().clearAndSetSemantics {})
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            gaps.forEach { g -> AssistChip({ onEdit(g) }, { Text(stringResource(g.label)) }, Modifier.testTag("company.gap." + g.name.lowercase()), leadingIcon = { Icon(Icons.Outlined.Add, null, Modifier.size(18.dp)) }) }
        }
    }
}
private val Gap.label: Int get() = when (this) {
    Gap.COVER -> R.string.sw_gap_cover; Gap.LOGO -> R.string.sw_gap_logo; Gap.ABOUT -> R.string.sw_gap_about; Gap.WEBSITE -> R.string.sw_gap_website
    Gap.OFFERS -> R.string.sw_gap_offers; Gap.CONTACTS -> R.string.sw_gap_contacts; Gap.PAPERS -> R.string.sw_gap_papers
}

/** Ponerse al día con ella. Si también hay menciones, primero pregunta si las dejo. */
@Composable
private fun ReadAll(items: () -> List<SheetItem>) {
    var open by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth().padding(top = 12.dp), contentAlignment = Alignment.Center) {
        TextButton({ items().singleOrNull()?.onClick?.invoke() ?: run { open = true } }, Modifier.testTag("company.read")) {
            Icon(Icons.Outlined.CheckCircle, null, Modifier.size(18.dp)); Text(stringResource(R.string.read_all), Modifier.padding(start = 8.dp))
        }
        AnchoredMenu(open, if (open) items() else emptyList(), { open = false })
    }
}

// ---------- Las partes ----------
/** El título de una parte: cuántos son y lo que hay que saber. «🔒 SOLO XERTIFY · 1  Los Andes no los ve». */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PartHeader(title: String, tag: String, count: Int = 0, lock: Boolean = false, hint: String? = null) {
    val spoken = listOfNotNull(title, if (count > 0) "$count" else null, hint).joinToString(", ")
    FlowRow(Modifier.fillMaxWidth().clearAndSetSemantics { contentDescription = spoken; heading(); testTag = tag }.padding(start = 16.dp, end = 16.dp, top = 22.dp, bottom = 6.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (lock) Icon(Icons.Filled.Lock, null, Modifier.padding(end = 4.dp).size(13.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            SectionHeader(title + if (count > 0) " · $count" else "")
        }
        if (hint != null) Text(hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Alguien de allá: tocarlo hace una cosa y el globo le escribe. */
@Composable
private fun PersonLine(p: PersonDTO, data: BootstrapDTO, title: String, sub: String, tag: String, opens: String, onOpen: () -> Unit, writeTag: String, onWrite: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).clickable(onClickLabel = opens, role = Role.Button, onClick = onOpen).heightIn(min = 56.dp).padding(start = 16.dp, end = 8.dp, top = 6.dp, bottom = 6.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically) {
            PersonAvatar(p, data, size = 40.dp)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (sub.isNotBlank()) Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
        if (onWrite != null) IconButton(onWrite, Modifier.padding(end = 6.dp).testTag(writeTag)) {
            Icon(Icons.AutoMirrored.Outlined.Chat, stringResource(R.string.co_write, CompanySetup.firstName(p.name)), tint = MaterialTheme.colorScheme.primary)
        }
    }
}

/** Quién atiende un tema. Tocarlo abre el chat, aunque todavía no compartamos un grupo; si es de mi gente, su ficha. */
@Composable
private fun ContactRow(c: OrgContactDTO, data: BootstrapDTO, own: Boolean, blocked: Boolean, onSee: (String) -> Unit, onWrite: (String) -> Unit) {
    val known = Names.person(data, c.userId)
    val self = c.userId == data.me.id
    val see = known != null && (own || self)
    PersonLine(known ?: PersonDTO(id = c.userId, name = c.name, kind = "human", avatarUrl = c.avatarUrl), data, c.topic.ifBlank { c.name }, listOfNotNull(c.name.takeIf { c.topic.isNotBlank() }, c.title).joinToString(" · "),
        "company.contact." + c.userId, if (see) stringResource(R.string.person_view) else stringResource(R.string.co_write, CompanySetup.firstName(c.name)), { if (see) onSee(c.userId) else onWrite(c.userId) },
        "company.contact.write." + c.userId, if (self || blocked) null else ({ onWrite(c.userId) }))
}

@Composable
private fun LinkRow(tag: String, title: String, sub: String, onOpen: () -> Unit, face: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 6.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        face()
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (sub.isNotBlank()) Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Chevron()
    }
}

// ---------- Papeles ----------
/** RUT, cámara de comercio, certificación bancaria, portafolio. El servidor manda solo los que puedo abrir. Una cámara vieja lo dice. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PaperRow(doc: OrgDocumentDTO, onOpen: () -> Unit) {
    val old = doc.isOld()
    val how = if (old) stringResource(R.string.sw_paper_old_how, OrgDocumentDTO.FRESH_DAYS) else null
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen).heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 8.dp).testTag("company.paper." + doc.kind), verticalAlignment = Alignment.CenterVertically) {
        Icon(if (doc.kind == "brochure") Icons.AutoMirrored.Outlined.MenuBook else Icons.Outlined.Description, null, Modifier.padding(horizontal = 8.dp).size(24.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(doc.name, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (old) Text(stringResource(R.string.sw_paper_old), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onPrimaryContainer,
                    modifier = Modifier.align(Alignment.CenterVertically).background(MaterialTheme.colorScheme.primaryContainer, CircleShape).padding(horizontal = 8.dp, vertical = 2.dp))
            }
            listOfNotNull(doc.about(), how).takeIf { it.isNotEmpty() }?.let { Text(it.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Chevron()
    }
}

/**
 * Un papel, sin salir de la app. Se baja cada vez (el servidor anota quién lo pidió) y no queda copia: el enlace dura cinco minutos y puede
 * ser una certificación bancaria. Solo «Abrir con…» deja el archivo donde la otra app lo pueda leer.
 */
@Composable
private fun PaperViewer(orgId: String, doc: OrgDocumentDTO, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val scope = rememberCoroutineScope()
    val outside: () -> Unit = { scope.launch { openPaperOutside(ctx, client, orgId, doc) } }
    if (Signing.isPdf(doc.name, doc.type)) { NativePdf(doc.name, onClose, { client.downloadOrgDocument(orgId, doc.id, it) }, onExternal = outside); return }
    var image by remember { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(doc.id) {
        val f = PaperFiles.here(ctx.cacheDir)
        try {
            client.downloadOrgDocument(orgId, doc.id, f)
            image = withContext(Dispatchers.IO) { readPicture(f, 2048) }
            if (image == null) failed = ctx.getString(R.string.sig_cant_open)
        } catch (e: CancellationException) { throw e } catch (e: Exception) { failed = errorText(ctx, e) } finally { f.delete() }
    }
    Dialog(onClose, DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black).testTag("paperViewer"), contentAlignment = Alignment.Center) {
            val img = image
            if (img != null) ZoomBox(doc.id) { Image(img, doc.name, it.testTag("paperImage"), contentScale = ContentScale.Fit) }
            else failed?.let { Text(it, color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.padding(32.dp)) } ?: CircularProgressIndicator(color = Color.White)
            Row(Modifier.align(Alignment.TopCenter).fillMaxWidth().safeDrawingPadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClose, Modifier.testTag("paperClose")) { Icon(Icons.Filled.Close, stringResource(R.string.close), tint = Color.White) }
                Text(doc.name, color = Color.White, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                IconButton(outside) { Icon(Icons.AutoMirrored.Outlined.OpenInNew, stringResource(R.string.att_open_with), tint = Color.White) }
            }
        }
    }
}

private fun readPicture(f: File, px: Int): ImageBitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(f.path, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    return BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = Media.sampleSize(bounds.outWidth, bounds.outHeight, px) })?.asImageBitmap()
}

private suspend fun openPaperOutside(ctx: Context, client: TieComsClient, orgId: String, doc: OrgDocumentDTO) {
    try {
        val dir = withContext(Dispatchers.IO) { PaperFiles.outside(ctx.cacheDir, doc.id) }
        val raw = File(dir, "download")
        val link = client.downloadOrgDocument(orgId, doc.id, raw)
        val type = link.type.ifBlank { doc.type }.ifBlank { "*/*" }
        val f = File(dir, ShareIntake.safeName(link.fileName, type, 0)).also { raw.renameTo(it) }
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f), type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        ctx.startActivity(Intent.createChooser(view, ctx.getString(R.string.att_open_with)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (e: CancellationException) { throw e
    } catch (_: ActivityNotFoundException) { attachmentToast(ctx, ctx.getString(R.string.att_no_app))
    } catch (e: Exception) { attachmentToast(ctx, errorText(ctx, e)) }
}

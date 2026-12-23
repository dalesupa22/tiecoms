package com.tiecoms.app.ui

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.tiecoms.app.R
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.CardPart
import com.tiecoms.app.core.ConnectionStatus
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.GroupLine
import com.tiecoms.app.core.GroupNews
import com.tiecoms.app.core.GroupRow
import com.tiecoms.app.core.GroupsFilter
import com.tiecoms.app.core.GroupsHome
import com.tiecoms.app.core.GroupsTree
import com.tiecoms.app.core.HomeTree
import com.tiecoms.app.core.InboxCount
import com.tiecoms.app.core.MailPins
import com.tiecoms.app.core.QuickSearch
import com.tiecoms.app.core.ReadTree
import com.tiecoms.app.core.WaInbox
import kotlinx.coroutines.launch

/** Snapshot con las vistas previas ocultas en chats con alguien bloqueado (el snapshot no trae el autor). */
@Composable
internal fun visibleData(): Pair<BootstrapDTO, com.tiecoms.app.core.ClientState>? {
    // CH035 (tanda 2): solo lo que leen las listas; «escribiendo…» y los mensajes de cada chat ya no las recomponen.
    val state by LocalClient.current.listsState()
    val originalData = state.data ?: return null
    val workOnly = WaWorkOnly.value
    val data = remember(originalData, state.blockedUserIds, workOnly) {
        originalData.copy(conversations = originalData.conversations.map { c ->
            if (c.memberIds.any { it in state.blockedUserIds }) c.copy(lastMessagePreview = null, lastHumanPreview = null) else c
        }, waInbox = com.tiecoms.app.core.WaView.inboxFilter(originalData.waInbox, workOnly))
    }
    return data to state
}

/**
 * Los nombres cambian muy de vez en cuando. A las filas les llega siempre esta misma copia: un mensaje nuevo pinta su fila, no todas.
 */
@Composable
internal fun rememberNames(data: BootstrapDTO): BootstrapDTO = remember(data.people, data.organizations, data.workspaces, data.me, java.time.LocalDate.now()) { data }

// ---------- Pestaña Grupos ----------
/**
 * Grupos (docs/GRUPOS.md): «Recientes», lo último de cualquier empresa, o «Por empresa», una tarjeta para cada una. «Sin leer» deja solo
 * lo que falta por leer y «@», las veces que me mencionaron. Los directos y los chats de varias personas viven en DMs.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GroupsScreen(
    workspaceFilter: String?, onClearFilter: () -> Unit, onOpen: (String) -> Unit,
    onIssuesOf: (String) -> Unit, onOpenIssue: (String) -> Unit, onDetails: (String) -> Unit, onMention: (String, Long) -> Unit, onJoinCode: (String) -> Unit,
    onReminders: () -> Unit, quick: QuickNav,
    /** CH102 «Configura tu empresa» › «Invitar a mi equipo»: «Agregar al grupo» con «De mi empresa» elegido. */
    onAddMyTeam: (String) -> Unit = {},
) {
    val client = LocalClient.current
    val ctx = LocalContext.current
    val snackbar = LocalSnackbar.current
    val settings = LocalContainer.current.settings
    val companies = LocalCompanyDesk.current
    val scope = rememberCoroutineScope()
    val (data, state) = visibleData() ?: return
    // Velocidad (1.7.0): primer fotograma con la lista → reportFullyDrawn y marca TcPerf.
    val perfActivity = LocalContext.current as? android.app.Activity
    androidx.compose.runtime.LaunchedEffect(Unit) { androidx.compose.runtime.withFrameNanos { }; com.tiecoms.app.platform.Perf.listDrawn(perfActivity, client.paintedFromCache) }
    var query by rememberSaveable { mutableStateOf("") }
    var refreshing by remember { mutableStateOf(false) }
    var showArchived by rememberSaveable { mutableStateOf(false) }
    // La vista y lo prendido se recuerdan en el teléfono.
    var view by remember { mutableStateOf(GroupsTree.View.of(settings.groupsView)) }
    var picked by remember { mutableStateOf(GroupsFilter.of(settings.homeTab)) }
    fun pick(f: GroupsFilter) { picked = f; settings.homeTab = f.name }

    val searching = query.isNotBlank()
    // Al buscar se busca en todo: ni lo prendido ni la vista esconden resultados.
    val filter = if (searching) GroupsFilter.ALL else picked
    val unreadOnly = filter == GroupsFilter.UNREAD
    val space = workspaceFilter?.let { id -> data.workspaces.firstOrNull { it.id == id } }
    val calm = !searching && filter == GroupsFilter.ALL && space == null
    val byCompany = view == GroupsTree.View.TREE && !searching && space == null && filter != GroupsFilter.MENTIONS

    val title: (ConversationDTO) -> String = { titleOf(ctx, it, data) }
    val names = rememberNames(data)
    val rows = remember(data) { GroupsHome.rows(data, title) }
    val everything = if (searching) remember(data) { GroupsHome.rows(data, title, archived = true) } else rows
    val shown = remember(everything, data, query, space?.id, unreadOnly) {
        GroupsHome.search(data, everything, query, title).filter { (space == null || it.c.workspaceId == space.id) && (!unreadOnly || it.isPending) }
    }
    val waAll = remember(data) { WaInbox.inPlace(data, WaInbox.GROUPS) }
    val wa = remember(waAll, query, space?.id, unreadOnly) {
        waAll.filter { space == null && (!unreadOnly || it.unread > 0) && WaInbox.matches(data, it, query) }.mapNotNull { WaInbox.chat(data, it.id) }
    }
    val mailPins = remember(data.mailPins, calm) { if (calm) MailPins.main(data.mailPins) else emptyList() }
    // Aparte de «Mi empresa», que siempre está: solo se arma si se va a ver o si no hay ningún grupo.
    val last = remember { arrayOfNulls<GroupsHome>(1) }
    val home = if (!byCompany && rows.isNotEmpty()) null else {
        val crew = remember(data.people, data.conversations.map { it.memberIds }) { GroupsHome.people(data) }
        remember(data, rows, crew) { GroupsHome.build(data, rows, crew, last[0]).also { last[0] = it } }
    }
    val nothing = rows.isEmpty() && wa.isEmpty() && home != null && home.companies.isEmpty() && home.communities.isEmpty()

    val desk = rememberGroupsDesk(GroupsNav(onOpen, onIssuesOf, onOpenIssue, onDetails, onJoinCode, company = { co, from -> companies?.open(co, from) }))
    val folds = desk.folds.keys
    val tasks = remember(state.issues) { GroupsTree.openByGroup(state.issues.values) }
    val cards = if (home == null || !byCompany) emptyList() else remember(home, tasks, folds, unreadOnly) { home.cards(unreadOnly).map { CardPart.of(it, tasks, folds, unreadOnly) } }
    val lines = if (byCompany || filter == GroupsFilter.MENTIONS) emptyList() else remember(shown, wa, mailPins, tasks, folds, query, unreadOnly) {
        GroupLine.recent(shown, wa, mailPins, tasks, folds, query, split = !searching && !unreadOnly)
    }
    val archived = remember(data) { GroupsTree.archived(data, groups = true) }
    // Al buscar: también la empresa que se llama así, personas (tocar = escribirle) y chats.
    val found = remember(data, query) {
        if (!searching) QuickSearch.Results()
        else QuickSearch.Results(people = QuickSearch.people(data, query), chats = QuickSearch.chats(data, query, title), companies = QuickSearch.companies(data, query))
    }
    val openPerson = rememberOpenPerson(data, onOpen)
    // Recordatorios vencidos: «🔔 N» junto a los accesos (1.7.7).
    val due = state.reminders.count { r -> parseInstant(r.remindAt)?.let { !it.isAfter(java.time.Instant.now()) } == true }
    val access = rememberAccessChips()
    // CH102 (docs/VIRALIDAD-EMPRESAS.md): guías «Configura tu empresa» pendientes, arriba de la lista.
    val companyFlows = rememberCompanyFlows(onAddMyTeam)
    val unread = GroupNews.unread(data, rows)

    // Lo de arriba va dentro de la lista: al bajar deja su lugar a los grupos.
    val head: LazyListScope.() -> Unit = {
        if (!searching) item(key = "tools", contentType = "tools") {
            Column(Modifier.padding(top = 6.dp, bottom = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                GroupsTools(view, filter, unread, GroupNews.of(rows).mentions, onView = {
                    view = it; settings.groupsView = it.id
                    if (filter == GroupsFilter.MENTIONS) pick(GroupsFilter.ALL)
                }, onFilter = ::pick, Modifier.padding(horizontal = 12.dp))
                AccessLine(access, due, onReminders)
            }
        }
        if (space != null) item(key = "space") {
            InputChip(
                selected = true, onClick = onClearFilter,
                label = { Text(stringResource(R.string.filter_space, space.name), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                trailingIcon = { Icon(Icons.Filled.Close, contentDescription = stringResource(R.string.show_all), Modifier.size(18.dp)) },
                modifier = Modifier.padding(horizontal = 16.dp),
            )
        }
        if (calm) {
            // Correo (docs/CORREO.md; en la web va en Hoy): «Comenta tus correos con el equipo · Conectar», solo sin cuenta conectada.
            item(key = "mailNudge") { val mailNav = LocalMailNav.current; MailConnectNudge(onOpen = { mailNav.openList(null) }) }
            // CH102: «Configura tu empresa» de cada relación que abrió otra empresa.
            item(key = "companySetup") { CompanySetupList(data, companyFlows.actions, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.nav_groups), fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() }) },
                // Sin «⋮»: Archivos, Recordatorios, Trazo y WhatsApp viven en «Tú».
                actions = {
                    ReadAllButton(unread > 0) { desk.readMenu(rows.filter { it.isPending }, waAll.filter { it.unread > 0 }.mapNotNull { WaInbox.chat(data, it.id) }) }
                    QuickActions(quick)
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0, 0, 0, 0),
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            ConnectionBanner(state.connection)
            DndBanner()
            PushHealthBanner()
            SearchField(query, placeholder = stringResource(R.string.gh_search)) { query = it }
            PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = {
                    scope.launch {
                        refreshing = true
                        try { client.loadBootstrap(); runCatching { client.loadOpenIssues() } } catch (e: Exception) { snackbar.showSnackbar(errorText(ctx, e)) } finally { refreshing = false }
                    }
                },
                modifier = Modifier.fillMaxSize(),
            ) {
                if (filter == GroupsFilter.MENTIONS) MentionsInbox(onMention, searchable = false, head = head)
                else LazyColumn(Modifier.fillMaxSize().testTag("conversationList"), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = AssistantListInset)) {
                    head()
                    if (calm && nothing) item(key = "empty") {
                        GroupsEmpty(onNew = { desk.dialog = GroupsDialog.NewGroup(NewGroupPreset(company = false)) }, onJoin = { desk.dialog = GroupsDialog.JoinCode })
                    } else if (byCompany && home != null) {
                        if (!unreadOnly && cards.size > 1) item(key = "cardsLine") { CardsLine(home, cards.map { (it.first() as CardPart.Head).box.id }, desk.folds) }
                        if (mailPins.isNotEmpty()) {
                            item(key = "b:PINNED", contentType = GroupLine.Block::class) { BlockHeader(HomeTree.Block.PINNED) }
                            items(mailPins.map { GroupLine.Mail(it) }, key = { it.key }, contentType = { it::class }) { Box(Modifier.animateItem()) { GroupLineView(it, names, desk) } }
                        }
                        waCard(wa, names, desk)
                        groupCards(cards, names, desk)
                        if (!unreadOnly && home.companies.isEmpty()) item(key = "meet") { MeetCard { desk.dialog = GroupsDialog.NewGroup(NewGroupPreset(company = true)) } }
                    } else {
                        if (searching) {
                            companyHits(found.companies) { companies?.open(it) }
                            if (lines.isNotEmpty()) item(key = "qs:mine") { QuickHeader(R.string.search_groups) }
                        }
                        // contentType (CH035): al desplazar se reutilizan filas del mismo tipo. Al cambiar el orden, la fila se desliza a su lugar.
                        items(lines, key = { it.key }, contentType = { it::class }) { Box(Modifier.animateItem()) { GroupLineView(it, names, desk) } }
                        if (searching) quickSearchSections(data, found.copy(companies = emptyList()), hidePeople = emptySet(), onCompany = companies?.let { d -> { co, from -> d.open(co, from) } }, onPerson = openPerson, onConv = onOpen)
                    }
                    if (!calm && shown.isEmpty() && wa.isEmpty() && found.isEmpty) item(key = "none") {
                        Text(
                            stringResource(if (unreadOnly) R.string.home_tab_caught_up else R.string.grp_empty_filter),
                            textAlign = TextAlign.Center, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 48.dp).testTag("tabEmpty"),
                        )
                    }
                    if (calm) archivedRows(archived, showArchived, { showArchived = !showArchived }) { c -> ArchivedRow(c, names, desk) }
                    item { Spacer(Modifier.heightIn(min = 24.dp)) }
                }
            }
        }
    }
    GroupsDeskHost(desk, data)
    CompanyFlowSheets(companyFlows, data, onOpen = onOpen)
}

/** Los accesos con logo a lo conectado y «🔔 N», si los hay. */
@Composable
private fun AccessLine(access: List<AccessItem>, due: Int, onReminders: () -> Unit) {
    if (access.isEmpty() && due == 0) return
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        access.forEach { a -> AccessChip(a.tag, a.cd, a.count, a.onClick, a.onLongClick, a.logo) }
        if (due > 0) {
            val cd = stringResource(R.string.reminders_chip_cd, due)
            Surface(onClick = onReminders, shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.heightIn(min = 44.dp).semantics { contentDescription = cd }.testTag("home.dueReminders")) {
                Text("🔔 $due", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
            }
        }
    }
}

/** Un chat que archivé para mí. Al fijar o deslizar volvería solo: su menú no ofrece lo que ya no aplica. */
@Composable
private fun ArchivedRow(c: ConversationDTO, data: BootstrapDTO, desk: GroupsDesk) {
    val key = "ar:" + c.id
    val companies = LocalCompanyDesk.current
    ConversationRow(c, data, desk.menu == key, { desk.rowMenu(c, archived = true) }, desk::closeMenu, { desk.menu = key }, onCompany = companies?.let { d -> { co -> d.open(co, c.id) } }) { desk.nav.open(c.id) }
}

@Composable
private fun GroupsEmpty(onNew: () -> Unit, onJoin: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 40.dp).testTag("groupsEmpty"), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.grp_empty_title), style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
        Text(stringResource(R.string.grp_empty_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        Button(onClick = onNew, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("emptyNewGroup")) { Text(stringResource(R.string.grp_new)) }
        OutlinedButton(onClick = onJoin, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("emptyJoinCode")) { Text(stringResource(R.string.join_title)) }
    }
}

// ---------- Pestaña DMs ----------
/** DMs: directos y chats `multi`, incluidos los sidechats (dicen de qué grupo salieron). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DmsScreen(onOpen: (String) -> Unit, onNewMessage: () -> Unit, onDetails: (String) -> Unit, onMentions: () -> Unit, quick: QuickNav, onIssuesOf: ((String) -> Unit)? = null) {
    val client = LocalClient.current
    val ctx = LocalContext.current
    val snackbar = LocalSnackbar.current
    val companies = LocalCompanyDesk.current
    val scope = rememberCoroutineScope()
    val (data, state) = visibleData() ?: return
    var query by rememberSaveable { mutableStateOf("") }
    var unreadOnly by rememberSaveable { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val title: (ConversationDTO) -> String = { titleOf(ctx, it, data) }
    val list = remember(data, query, unreadOnly) { GroupsTree.dms(data, query, title, unreadOnly = unreadOnly) }
    val tree = remember(data) { ReadTree.all(data) }
    val archived = remember(data) { GroupsTree.archived(data, groups = false) }
    var showArchived by rememberSaveable { mutableStateOf(false) }
    val desk = rememberGroupsDesk(GroupsNav(open = onOpen, details = onDetails, company = { co, from -> companies?.open(co, from) }))
    val searching = query.isNotBlank()
    // Al buscar: la empresa que se llama así, personas con las que aún no hay directo en la lista (tocar = escribirle) y grupos; los chats ya son la lista.
    val found = remember(data, query) {
        if (!searching) QuickSearch.Results()
        else QuickSearch.Results(people = QuickSearch.people(data, query), groups = QuickSearch.groups(data, query, title), companies = QuickSearch.companies(data, query))
    }
    val openPerson = rememberOpenPerson(data, onOpen)
    val access = rememberAccessChips()
    // CH125: filas de la lista (un hilo no es otro chat); lo archivado no cuenta.
    val all = remember(data) { GroupsTree.dmRows(data) }
    val waAll = remember(data) { WaInbox.inPlace(data, WaInbox.DMS) }
    val unread = GroupsTree.dmsUnreadCount(data)
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.nav_dms), fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() }) },
                actions = {
                    ReadAllButton(unread > 0) {
                        desk.readMenu(all.map { GroupRow(it, tree[it.id] ?: ReadTree.EMPTY) }.filter { it.isPending }, waAll.filter { it.unread > 0 }.mapNotNull { WaInbox.chat(data, it.id) })
                    }
                    QuickActions(quick)
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0, 0, 0, 0),
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            ConnectionBanner(state.connection)
            DndBanner()
            PushHealthBanner()
            SearchField(query, placeholder = stringResource(R.string.dm_search)) { query = it }
            FilterPills(listOf("ALL" to R.string.home_tab_all, "UNREAD" to R.string.home_tab_unread), if (unreadOnly) "UNREAD" else "ALL",
                mapOf("ALL" to all.size + waAll.size, "UNREAD" to unread), mentions = InboxCount.mentions(data), onMentions = onMentions, access = access) { unreadOnly = it == "UNREAD" }
            PullToRefreshBox(
                isRefreshing = refreshing,
                onRefresh = { scope.launch { refreshing = true; try { client.loadBootstrap() } catch (e: Exception) { snackbar.showSnackbar(errorText(ctx, e)) } finally { refreshing = false } } },
                modifier = Modifier.fillMaxSize(),
            ) {
                LazyColumn(Modifier.fillMaxSize().testTag("dmList"), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = AssistantListInset)) {
                    if (list.isEmpty() && (!searching || found.isEmpty)) item {
                        Column(Modifier.fillMaxWidth().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(stringResource(if (query.isNotBlank() || unreadOnly) R.string.home_empty_filter else R.string.dm_empty), textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            if (query.isBlank() && !unreadOnly) Button(onClick = onNewMessage) { Text(stringResource(R.string.dm_new)) }
                        }
                    }
                    if (searching) companyHits(found.companies) { companies?.open(it) }
                    if (searching && list.isNotEmpty()) item(key = "chatsHeader") { QuickHeader(R.string.search_chats) }
                    val nowMs = System.currentTimeMillis()
                    // Correos fijados en la pantalla principal: en «Fijados», después de los chats fijados.
                    val mainPins = if (!searching && !unreadOnly) MailPins.main(data.mailPins) else emptyList()
                    fun mail() = items(mainPins, key = { "mp:" + it.key }, contentType = { "mp" }) { p -> Box(Modifier.animateItem()) { MailPinRow(p, indent = 16.dp, iconSize = ROW_ICON) } }
                    val lastPinned = list.indexOfLast { HomeTree.blockOf(it, nowMs, tree) == HomeTree.Block.PINNED }
                    if (mainPins.isNotEmpty() && lastPinned < 0) {
                        item(key = "b:PINNED", contentType = "block") { Box(Modifier.animateItem()) { BlockHeader(HomeTree.Block.PINNED) } }
                        mail()
                    }
                    list.forEachIndexed { i, c ->
                        // Separadores «Fijados · Sin leer · Recientes» (orden único 1.6.4); buscando no hacen falta.
                        if (lastPinned >= 0 && i == lastPinned + 1) mail()
                        val block = HomeTree.blockOf(c, nowMs, tree)
                        if (!searching && (i == 0 || HomeTree.blockOf(list[i - 1], nowMs, tree) != block))
                            item(key = "b:" + block.name, contentType = "block") { Box(Modifier.animateItem()) { BlockHeader(block) } }
                        item(key = c.id, contentType = "dm") {
                            val wa = waChatOf(data, c)
                            Box(Modifier.animateItem()) {
                                // WhatsApp en DMs: su fila, su menú y deslizar para fijar.
                                if (wa != null) GroupLineView(GroupLine.Wa(wa), data, desk)
                                else SwipePin(c.pinnedAt != null, { desk.pin(c) }, "swipe-${c.id}") {
                                    val lead = ReadTree.lead(c, tree[c.id])
                                    ConversationRow(c, data, desk.menu == c.id, { desk.rowMenu(c) }, desk::closeMenu, { desk.menu = c.id }, tree = tree[c.id], lead = lead,
                                        onIssues = onIssuesOf?.let { go -> { go(c.id) } }, onCompany = companies?.let { d -> { co -> d.open(co, c.id) } }) { onOpen(lead.id) }
                                }
                            }
                        }
                    }
                    if (lastPinned >= 0 && lastPinned == list.lastIndex) mail()
                    if (searching) quickSearchSections(data, found.copy(companies = emptyList()), hidePeople = QuickSearch.directPeople(data, list), onCompany = companies?.let { d -> { co, from -> d.open(co, from) } }, onPerson = openPerson, onConv = onOpen)
                    if (!searching && !unreadOnly) archivedRows(archived, showArchived, { showArchived = !showArchived }) { c -> ArchivedRow(c, data, desk) }
                    item { Spacer(Modifier.heightIn(min = 24.dp)) }
                }
            }
        }
    }
    GroupsDeskHost(desk, data)
}

// ---------- Piezas compartidas ----------
/** CH125: los chats que archivé para mí, plegados al final. No cuentan en los globos; la fila no sale si no hay. */
private fun LazyListScope.archivedRows(list: List<ConversationDTO>, open: Boolean, onToggle: () -> Unit, row: @Composable (ConversationDTO) -> Unit) {
    if (list.isEmpty()) return
    item(key = "archivedHead", contentType = "block") {
        TextButton(onClick = onToggle, modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp).testTag("archivedChats")) {
            Text("🗄  " + stringResource(R.string.archived_n, list.size) + if (open) "  ⌃" else "  ⌄", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (open) items(list, key = { "ar:" + it.id }, contentType = { "archived" }) { c -> row(c) }
}

/** Tocar a una persona en la búsqueda: su directo (el que existe o uno nuevo, POST /chats). */
@Composable
private fun rememberOpenPerson(data: BootstrapDTO, onOpen: (String) -> Unit): (com.tiecoms.app.core.PersonDTO) -> Unit {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val scope = rememberCoroutineScope()
    return { p ->
        scope.launch {
            try { val cid = openDirect(client, data, p.id); kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { onOpen(cid) } }
            catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) { container.toast(errorText(ctx, e)) }
        }
    }
}
/** Buscador fijo arriba de la lista (fuera del LazyColumn: no se esconde al desplazar ni tapa el contenido). */
@Composable
internal fun SearchField(query: String, placeholder: String? = null, tag: String = "search", onChange: (String) -> Unit) {
    val searchFocus = androidx.compose.ui.platform.LocalFocusManager.current
    OutlinedTextField(
        value = query, onValueChange = onChange,
        placeholder = { Text(placeholder ?: stringResource(R.string.search), maxLines = 1, overflow = TextOverflow.Ellipsis) },
        leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
        trailingIcon = if (query.isNotEmpty()) { { IconButton(onClick = { onChange("") }) { Icon(Icons.Filled.Close, stringResource(R.string.clear_search)) } } } else null,
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        // La tecla «buscar» no tiene acción por defecto: sin esto el teclado se quedaría abierto.
        keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { searchFocus.clearFocus() }),
        shape = MaterialTheme.shapes.extraLarge,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag(tag),
    )
}

/** Separador discreto de las listas planas: «Fijados», «Sin leer», «Recientes». */
@Composable
internal fun BlockHeader(block: com.tiecoms.app.core.HomeTree.Block) {
    val label = stringResource(when (block) {
        com.tiecoms.app.core.HomeTree.Block.PINNED -> R.string.block_pinned
        com.tiecoms.app.core.HomeTree.Block.UNREAD -> R.string.block_unread
        com.tiecoms.app.core.HomeTree.Block.RECENT -> R.string.block_recent
    })
    Text(label.uppercase(), style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 2.dp).semantics { heading() }.testTag("block-" + block.name))
}

@Composable
internal fun NewSpaceDialog(onClose: () -> Unit, onCreated: (String) -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val scope = rememberCoroutineScope()
    var name by rememberSaveable { mutableStateOf("") }
    var dept by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    FormSheet(stringResource(R.string.dlg_new_space), onClose, tag = "newSpaceDialog") {
        Text(stringResource(R.string.dlg_new_space_body), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        OutlinedTextField(name, { name = it.take(120) }, label = { Text(stringResource(R.string.dlg_space_name)) }, placeholder = { Text(stringResource(R.string.dlg_space_name_ph)) }, singleLine = true, keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Next), modifier = Modifier.fillMaxWidth().testTag("spaceName"))
        OutlinedTextField(dept, { dept = it.take(160) }, label = { Text(stringResource(R.string.dlg_department)) }, placeholder = { Text(stringResource(R.string.dlg_department_ph)) }, singleLine = true, keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(imeAction = androidx.compose.ui.text.input.ImeAction.Done), modifier = Modifier.fillMaxWidth())
        ErrorText(error)
        DialogButtons(onClose, stringResource(R.string.dlg_create_space), enabled = !busy && name.trim().length >= 2, confirmTag = "createSpace") {
            busy = true; error = null
            scope.launch {
                try { val r = client.createWorkspace(name, dept); onClose(); onCreated(r.id) } catch (e: Exception) { error = errorText(ctx, e) } finally { busy = false }
            }
        }
    }
}

@Composable
fun ConnectionBanner(status: ConnectionStatus) {
    if (status == ConnectionStatus.ONLINE) return
    Surface(color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
        Text(
            stringResource(if (status == ConnectionStatus.CONNECTING) R.string.conn_connecting else R.string.conn_offline),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp).testTag("connBanner"),
        )
    }
}

/** Pestañas grandes tipo «pill» bajo el buscador, con contador, y la pastilla «@ Menciones» que abre la bandeja. */
@Composable
private fun FilterPills(
    options: List<Pair<String, Int>>, selected: String, counts: Map<String, Int>, mentions: Int = 0, onMentions: () -> Unit = {},
    /** 1.7.7: accesos con logo (WhatsApp, Gmail/Outlook) al INICIO de la fila, solo lo conectado. */
    access: List<AccessItem> = emptyList(),
    onPick: (String) -> Unit,
) {
    androidx.compose.foundation.lazy.LazyRow(
        horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 16.dp),
        modifier = Modifier.padding(vertical = 6.dp).testTag("homeTabs"),
    ) {
        items(access, key = { "acc-" + it.tag }) { a -> AccessChip(a.tag, a.cd, a.count, a.onClick, a.onLongClick, a.logo) }
        items(options, key = { it.first }) { (t, labelRes) ->
            val on = t == selected
            val n = counts[t] ?: 0
            val label = stringResource(labelRes)
            androidx.compose.material3.Surface(
                onClick = { onPick(t) },
                shape = CircleShape,
                color = if (on) MaterialTheme.colorScheme.inverseSurface else MaterialTheme.colorScheme.surfaceContainerHigh,
                contentColor = if (on) MaterialTheme.colorScheme.inverseOnSurface else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.heightIn(min = 44.dp).semantics { this.selected = on; contentDescription = "$label, $n" }.testTag("tab-$t"),
            ) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (t != "ALL" && n > 0) {
                        Spacer(Modifier.width(8.dp))
                        Text(n.toString(), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold,
                            color = if (on) MaterialTheme.colorScheme.inverseOnSurface.copy(alpha = 0.8f) else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        item(key = "mentions") {
            // «@ Menciones» abre la bandeja (GET /mentions).
            val label = stringResource(R.string.mention_tab)
            androidx.compose.material3.Surface(onClick = onMentions, shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.heightIn(min = 44.dp).semantics { contentDescription = "$label, $mentions" }.testTag("tab-MENTIONS")) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("@ $label", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (mentions > 0) { Spacer(Modifier.width(8.dp)); Text(mentions.toString(), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold, color = Color(com.tiecoms.app.core.Contrast.SOBER_ORANGE)) }
                }
            }
        }
    }
}

/** Un acceso con logo de la fila de chips. */
internal class AccessItem(val tag: String, val cd: String, val count: Int, val onClick: () -> Unit, val onLongClick: (() -> Unit)?, val logo: @Composable () -> Unit)

/**
 * Accesos con logo (contrato 1-oct-2026): [WhatsApp N] abre la lista de WhatsApp en 1 toque; [Gmail|Outlook N] la
 * bandeja de correo (la última usada; pulsación larga elige la cuenta). Solo salen los conectados.
 */
@Composable
private fun rememberAccessChips(): List<AccessItem> {
    val ctx = LocalContext.current
    val nav = LocalMailNav.current
    val settings = LocalContainer.current.settings
    val counts = rememberAccessCounts()
    var pick by remember { mutableStateOf(false) }
    val out = mutableListOf<AccessItem>()
    counts.wa?.let { n -> out += AccessItem("access-wa", stringResource(R.string.access_whatsapp_cd, n), n, onClick = nav.openWhatsApp, onLongClick = null) { WaIcon(20.dp) } }
    if (counts.mail != null && counts.providers.isNotEmpty()) {
        val prov = counts.providers.firstOrNull { it == settings.mailProvider } ?: counts.providers.first()
        val n = counts.mail
        out += AccessItem("access-mail", stringResource(R.string.access_mail_cd, com.tiecoms.app.core.Mail.label(prov), n), n,
            onClick = { settings.mailProvider = prov; nav.openList(null) },
            onLongClick = if (counts.providers.size > 1) ({ pick = true }) else null) { ProviderIcon(prov, 20.dp) }
    }
    if (pick) ActionSheet(ctx.getString(R.string.access_pick_account), counts.providers.map { p ->
        SheetItem(com.tiecoms.app.core.Mail.label(p), "✉", tag = "accessPick-$p") { settings.mailProvider = p; nav.openList(null) }
    }) { pick = false }
    return out
}

/** Fila de un correo fijado en la pantalla principal: logo de Gmail/Outlook, asunto y remitente. Tocar = abrir ese correo. */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun MailPinRow(p: com.tiecoms.app.core.MailPinDTO, indent: androidx.compose.ui.unit.Dp, iconSize: androidx.compose.ui.unit.Dp) {
    val ctx = LocalContext.current
    val nav = LocalMailNav.current
    var menu by remember { mutableStateOf(false) }
    val subject = p.subject.ifBlank { stringResource(R.string.web_mail_noSubject) }
    val who = p.from?.let { it.name?.takeIf { n -> n.isNotBlank() } ?: it.email } ?: ""
    val cd = stringResource(R.string.mail_pin_row_cd, subject, who)
    Box {
        Row(Modifier.fillMaxWidth().combinedClickable(onClick = { nav.openPin(p) }, onLongClick = { menu = true }, onLongClickLabel = stringResource(R.string.menu_more))
            .heightIn(min = 56.dp).padding(start = indent, end = 16.dp, top = 6.dp, bottom = 6.dp)
            .semantics(mergeDescendants = true) { contentDescription = cd }.testTag("mailPin-${p.threadKey}"), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(iconSize), contentAlignment = Alignment.Center) { ProviderIcon(p.provider, (iconSize.value * 0.6f).dp) }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(subject, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    Text(" 📌", style = MaterialTheme.typography.labelSmall)
                }
                if (who.isNotEmpty()) Text(who, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Text(mailDate(p.date), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        AnchoredMenu(menu, if (!menu) emptyList() else listOf(
            SheetItem(ctx.getString(R.string.web_mail_open), "↗", tag = "mailPinOpen") { nav.openPin(p) },
            SheetItem(ctx.getString(R.string.unpin_main), "", tag = "mailPinUnmain") { mailPinAct(ctx, p, main = false) },
        ), { menu = false })
    }
}

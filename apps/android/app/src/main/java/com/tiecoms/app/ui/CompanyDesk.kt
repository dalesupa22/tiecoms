package com.tiecoms.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.toMutableStateList
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.TieComsClient

/*
 * CH125 · Lo que se abre al tocar una empresa o una persona, esté donde esté su nombre: en una fila, en su tarjeta, junto a un mensaje, en
 * el encabezado de un chat o dentro de otra ficha. Son hojas sobre la pantalla en la que uno está: al cerrarlas se sigue donde se iba.
 */

/** A dónde llevan las fichas. Al irse a otra pantalla se cierran todas. */
internal class CardsNav(
    val chat: (String) -> Unit = {}, val issue: (String) -> Unit = {}, val event: (String) -> Unit = {}, val issuesOf: (String) -> Unit = {},
    val details: (String) -> Unit = {}, val joinCode: (String) -> Unit = {}, val community: (String) -> Unit = {},
)

/** Una ficha abierta. [from]: el chat desde el que se abrió, si fue desde uno. */
internal data class InfoCard(val kind: Kind, val id: String, val from: String? = null) {
    enum class Kind { COMPANY, PERSON }
    fun save(): String = listOf(kind.name, from.orEmpty(), id).joinToString("|")

    companion object {
        fun read(text: String): InfoCard? = text.split("|", limit = 3).takeIf { it.size == 3 }
            ?.let { (kind, from, id) -> Kind.entries.firstOrNull { it.name == kind }?.let { InfoCard(it, id, from.ifEmpty { null }) } }
        /** Abrir una ficha que ya está abierta vuelve a ella: ir de una persona a su empresa y de vuelta no apila copias. */
        fun show(open: List<InfoCard>, card: InfoCard): List<InfoCard> =
            open.indexOfFirst { it.kind == card.kind && it.id == card.id }.let { i -> if (i < 0) open + card else open.take(i + 1) }
    }
}

@Stable
internal class CompanyDesk(private val client: TieComsClient, val folds: GroupFolds, val cards: SnapshotStateList<InfoCard>) {
    var nav = CardsNav()

    fun open(co: Company, from: String? = null) = open(co.id, from)
    /** [id]: el de [Company.id]. Una comunidad tiene su propia pantalla, y quien está a su nombre no es una empresa: es una persona. */
    fun open(id: String, from: String? = null) {
        val someone = client.state.value.data?.organization(id)?.personId
        if (id.startsWith(Companies.COMMUNITY)) leave { nav.community(id.removePrefix(Companies.COMMUNITY)) }
        else if (someone != null) person(someone, from)
        else show(InfoCard(InfoCard.Kind.COMPANY, id, from))
    }
    fun person(id: String, from: String? = null) = show(InfoCard(InfoCard.Kind.PERSON, id, from))

    private fun show(card: InfoCard) { val next = InfoCard.show(cards, card); if (next.size > cards.size) cards.add(card) else while (cards.size > next.size) cards.removeAt(cards.lastIndex) }
    fun close(card: InfoCard) { cards.remove(card) }
    /** Cierra todo y se va a otra pantalla. */
    fun leave(go: () -> Unit) { cards.clear(); go() }
}

/** null fuera de la app con sesión (una prueba suelta, por ejemplo): los nombres se leen, pero no abren nada. */
internal val LocalCompanyDesk = staticCompositionLocalOf<CompanyDesk?> { null }

@Composable
internal fun rememberCompanyDesk(nav: CardsNav): CompanyDesk {
    val client = LocalClient.current
    val settings = LocalContainer.current.settings
    // Lo abierto aguanta girar el teléfono.
    val cards = rememberSaveable(client, saver = listSaver(save = { l -> l.map { it.save() } }, restore = { l -> l.mapNotNull { InfoCard.read(it) }.toMutableStateList() })) { SnapshotStateList<InfoCard>() }
    return remember(client, settings, cards) { CompanyDesk(client, GroupFolds(settings), cards) }.also { it.nav = nav }
}

/** Pinta las fichas abiertas, una encima de otra. */
@Composable
internal fun CompanyDeskHost(desk: CompanyDesk) {
    val data by LocalClient.current.selectRef { it.data }
    val d = data ?: return
    desk.cards.forEach { card ->
        key(card.kind, card.id) {
            when (card.kind) {
                InfoCard.Kind.COMPANY -> CompanySheet(card, desk)
                InfoCard.Kind.PERSON -> {
                    val p = Names.person(d, card.id)
                    // Ya no comparto nada con ella: sin esto quedaría una ficha que no se ve y habría que darle atrás dos veces.
                    if (p == null) LaunchedEffect(Unit) { desk.close(card) }
                    else PersonProfileSheet(p, card.from, onDismiss = { desk.close(card) }, onOpenConversation = { c -> desk.leave { desk.nav.chat(c) } },
                        onOpenEvent = { e -> desk.leave { desk.nav.event(e) } }, onOpenIssue = { i -> desk.leave { desk.nav.issue(i) } })
                }
            }
        }
    }
}

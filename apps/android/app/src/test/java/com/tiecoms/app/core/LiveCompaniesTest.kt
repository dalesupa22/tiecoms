package com.tiecoms.app.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import java.io.File

/**
 * CH125 contra un API local de pruebas: empresas, comunidades, alias y sus avisos en vivo, con el servidor de verdad. Los datos son
 * los del iPhone (apps/ios/tools/fixtures/empresas-fixture.mjs), uno nuevo por corrida. Se omite sin ellos:
 *   TIECOMS_FIXTURE_EMPRESAS=/ruta/fx.json ./gradlew :app:testDebugUnitTest --tests '*LiveCompanies*'
 */
class LiveCompaniesTest {
    @get:Rule val spanish = InSpanish()
    private val path = System.getenv("TIECOMS_FIXTURE_EMPRESAS").orEmpty()

    private suspend fun until(what: String, ms: Long = 10_000, cond: () -> Boolean) {
        try { withTimeout(ms) { while (!cond()) delay(20) } } catch (e: Exception) { throw AssertionError("No ocurrió en $ms ms: $what") }
    }

    @Test fun empresasComunidadesYAliasEnVivo() = runBlocking {
        assumeTrue("Sin TIECOMS_FIXTURE_EMPRESAS: se omite", path.isNotBlank() && File(path).exists())
        val fx = TcJson.parseToJsonElement(File(path).readText()).jsonObject
        fun id(k: String) = fx.getValue(k).jsonPrimitive.content
        fun person(k: String, field: String = "id") = fx.getValue(k).jsonObject.getValue(field).jsonPrimitive.content
        assertTrue("Solo contra un API local", Regex("http://(localhost|127\\.0\\.0\\.1)(:\\d+)?").matches(id("apiUrl")))
        fun client(name: String) = TieComsClient(id("apiUrl"), name, MemoryStorage(), MemorySecretStore(), OkHttpClient(), pause = { _, _ -> 50 })
        val ana = client("JVM Ana"); val bruno = client("JVM Bruno")
        fun data(c: TieComsClient) = c.state.value.data!!
        fun home(c: TieComsClient) = data(c).let { d -> GroupsHome.build(d, GroupsHome.rows(d, { Names.conversationTitle(it, d, "Interno", "Chat") })) }
        fun GroupsHome.where(chat: String) = all.filter { b -> b.rows.any { it.id == id(chat) } }.map { it.id }
        fun page(c: TieComsClient, community: String) = c.state.value.communities.getValue(id(community))
        try {
            ana.login(person("a", "email"), id("password")); bruno.login(person("b", "email"), id("password"))
            until("los dos en vivo") { listOf(ana, bruno).all { it.state.value.connection == ConnectionStatus.ONLINE && it.state.value.data != null } }

            // Cada grupo con quien es, visto desde los dos lados.
            val a = home(ana); val b = home(bruno); val red = "community:" + id("redId")
            assertEquals(listOf(listOf(id("orgA")), listOf(id("orgB")), listOf(id("orgB")), listOf(GroupsHome.SHARED), listOf(red)), listOf("ownId", "relationId", "insideId", "sharedId", "doubtsId").map { a.where(it) })
            assertEquals("Bruno ve la empresa de Ana, y no lo que ella guarda sobre la suya", listOf(listOf(id("orgA")), emptyList(), listOf(GroupsHome.SHARED), listOf(red)), listOf("relationId", "insideId", "sharedId", "doubtsId").map { b.where(it) })
            assertTrue("la que invité y no ha entrado", a.box(a.where("pendingId").single())!!.company!!.isPending)
            assertEquals("ninguno se cuenta dos veces", GroupsTree.groupRows(data(ana)).size, a.all.sumOf { it.rows.size })
            assertEquals("quienes piden entrar", 2, a.box(red)?.requests); assertEquals("Cierre de año no es de ella: no está y lo puede pedir", 2, a.box("community:" + id("clubId"))?.more)

            // Lo que Ongoing cuenta de sí misma, y el directorio.
            ana.loadOrgProfile(id("orgB")); val p = ana.state.value.orgProfiles.getValue(id("orgB"))
            assertEquals("Soporte que contesta", p.tagline); assertEquals("example.com/ongoing", p.site?.label); assertEquals(listOf(SocialNet.LINKEDIN), p.nets.map { it.net })
            assertEquals(listOf("Mesa de ayuda", "Impresión de diplomas"), p.offers.map { it.name }); assertEquals(person("e"), Showcase.sellerOf(p.contacts)?.userId)
            assertEquals(listOf(Gap.COVER, Gap.LOGO, Gap.ABOUT, Gap.PAPERS), Showcase.gapsOf(p))
            val firms = ana.loadDirectory(id("redId")); assertEquals(mapOf(id("orgA") to 2, id("orgB") to 2, id("orgG") to 1), firms.associate { it.id to it.people })
            assertEquals(listOf(id("orgB") to listOf("Impresión de diplomas")), Showcase.findFirms(firms, "diplómas").map { f -> f.company.id to f.hits.map { it.name } })

            // Contestarle a quien pide entrar: «Ahora no», deshacerlo y aceptar. Bruno se entera solo.
            val before = bruno.loadCommunity(id("redId")); assertTrue(before.closed.single { it.conversationId == id("boardId") }.requested)
            assertEquals(listOf(person("b"), person("g")), ana.loadCommunity(id("redId")).waiting.map { it.ask.userId })
            suspend fun answer(yes: Boolean?): List<String> { ana.answerCommunityRequest(id("redId"), id("boardId"), person("b"), yes); return page(ana, "redId").waiting.map { it.ask.userId } }
            assertEquals(listOf(person("g")), answer(false)); assertEquals(listOf(person("b"), person("g")), answer(null)); assertEquals(listOf(person("g")), answer(true))
            until("Bruno ya está en la Junta") { data(bruno).conversations.any { it.id == id("boardId") } && page(bruno, "redId").accepted(before).any { it.conversationId == id("boardId") } }

            // La comunidad de Bruno, donde Ana es una más: entra al público y pide entrar al privado.
            bruno.loadCommunity(id("clubId")); ana.joinCommunityGroup(id("clubId"), id("readingId")); assertTrue(data(ana).conversations.any { it.id == id("readingId") })
            assertFalse("uno privado se pide", ana.requestCommunityGroup(id("clubId"), id("plansId"))); assertTrue(page(ana, "clubId").closed.single().requested)
            until("a Bruno le llega la solicitud") { page(bruno, "clubId").waiting.map { it.ask.userId } == listOf(person("a")) && data(bruno).workspaces.single { it.id == id("clubId") }.community?.requests == 1 }
            ana.cancelCommunityRequest(id("clubId"), id("plansId")); until("y se va cuando la retira") { page(bruno, "clubId").waiting.isEmpty() }

            // Dos personas escribieron con alias; una soy yo.
            ana.openConversation(id("everyoneId")); until("mis alias") { ana.state.value.anonMine[id("everyoneId")]?.isNotEmpty() == true }
            val said = ana.state.value.conversations.getValue(id("everyoneId")).messages.filter { it.anon != null }
            assertEquals(listOf("Me preocupa el parqueadero" to false, "A mí también" to true), said.map { it.body to ana.isOwnAlias(it) }); assertTrue(said.all { it.isAnonymous && it.authorId == Alias.USER_ID })
            assertEquals("son dos personas", 2, said.map { Alias.author(data(ana), it) }.toSet().size); assertNotNull(Contrast.parse(said[0].anon!!.color))
            val row = data(ana).conversations.single { it.id == id("everyoneId") }; assertTrue(row.anonAllowed); assertEquals(said[1].anon!!.shown, Alias.authorShort(data(ana), row.lastHumanPreview!!))
            assertNull("nadie detrás", Names.org(data(ana), Names.person(data(ana), Alias.USER_ID)?.orgId))
        } finally { ana.close(); bruno.close() }
    }
}

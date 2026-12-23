package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.lang.reflect.Modifier

/** CH125: los textos que escriben las reglas de core salen de los recursos (platform/CoreLabels). Aquí se ve que ninguno falte ni se cruce. */
class CoreLabelsTest {
    private val es = ResLabels.texts("values-es"); private val en = ResLabels.texts("values")
    private fun fields(l: Companies.Labels) = Companies.Labels::class.java.declaredFields.filter { !Modifier.isStatic(it.modifiers) }.onEach { it.isAccessible = true }.associate { it.name to it.get(l) }

    /** Lo que trae el código por defecto (con lo que corren las demás pruebas) es lo que dice la app en español. */
    @Test fun `en espanol cada etiqueta dice lo mismo que el recurso`() {
        val app = fields(ResLabels.load("values-es"))
        for ((name, text) in fields(Companies.Labels())) assertEquals(name, text, app[name])
    }

    @Test fun `los dos idiomas tienen los mismos textos y los mismos huecos`() {
        val mine = es.filterKeys { it.startsWith("co_") }
        assertTrue(mine.size > 40); assertEquals(mine.keys, en.filterKeys { it.startsWith("co_") }.keys)
        fun holes(s: String) = Regex("%\\d\\$[sd]").findAll(s).map { it.value }.sorted().toList()
        for ((key, text) in mine) assertEquals(key, holes(text), holes(en.getValue(key)))
        val same = mine.filter { (key, text) -> text == en[key] }
        assertTrue("sin traducir: $same", same.isEmpty())
    }

    @Test fun `no sobra ninguno`() {
        val code = File("src/main/java").walkTopDown().filter { it.extension == "kt" }.joinToString("\n") { it.readText() }
        assertEquals(emptyList<String>(), es.keys.filter { it.startsWith("co_") && !code.contains(Regex("R\\.string\\.$it\\b")) })
    }

    /** El servidor escribe estos dos avisos en español y aquí se reconocen por su texto: si cambian, dejan de traducirse. */
    @Test fun `los avisos de anonimo se reconocen y se traducen`() {
        assertEquals(listOf(Alias.NOTICE_ON, Alias.NOTICE_OFF), listOf(es["co_anon_on"], es["co_anon_off"]))
        // El contrato del mismo repositorio, si ya trae los grupos anónimos.
        val server = File("../../../packages/contracts/src/social.ts").takeIf { it.isFile }?.readText()?.takeIf { "ANON_NOTICE" in it } ?: return
        for (t in listOf(Alias.NOTICE_ON, Alias.NOTICE_OFF, Alias.USER_ID)) assertTrue(t, t in server)
    }
}

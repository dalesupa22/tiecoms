package com.tiecoms.app.core

import com.tiecoms.app.platform.PaperFiles
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** CH125 · Los papeles que se abren de una empresa no se quedan en el teléfono, aunque la app se cierre con uno abierto. */
class PaperFilesTest {
    @get:Rule val folder = TemporaryFolder()
    private fun left() = folder.root.walkTopDown().filter { it.isFile }.map { it.relativeTo(folder.root).path }.sorted().toList()

    @Test fun `no queda ninguno y lo demas sigue`() {
        val cache = folder.root
        File(cache, "att/otro").mkdirs(); File(cache, "att/otro/Foto.png").writeText("de un chat"); File(cache, "voz.m4a").writeText("audio")
        PaperFiles.here(cache).writeText("abierto en la app"); File(PaperFiles.outside(cache, "rut"), "RUT.pdf").writeText("el RUT")
        assertEquals("abrir uno con otra app se lleva el anterior", listOf("att/doc-rut/RUT.pdf", "att/otro/Foto.png", "voz.m4a"), left())
        File(PaperFiles.outside(cache, "camara"), "Cámara.pdf").writeText("la cámara"); PaperFiles.here(cache).writeText("otro")
        assertTrue(left().any { it.startsWith("att/doc-camara") } && left().none { "doc-rut" in it })
        PaperFiles.forget(cache); assertEquals(listOf("att/otro/Foto.png", "voz.m4a"), left())
        PaperFiles.forget(File(cache, "no-existe"))
    }
}

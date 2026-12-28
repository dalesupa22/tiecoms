package com.tiecoms.app.platform

import java.io.File
import java.util.UUID

/** CH125 · Los papeles de una empresa que se bajan para verlos (RUT, cámara de comercio, certificación del banco): en el teléfono no se queda ninguno. */
object PaperFiles {
    /** Para verlo en la app; se borra apenas se lee. */
    fun here(cache: File) = File(cache, "paper-" + UUID.randomUUID())
    /** Para abrirlo con otra app, en la carpeta que se le puede prestar. De los que ya se abrieron no queda copia. */
    fun outside(cache: File, id: String): File { forget(cache); return File(cache, "att/doc-$id").apply { mkdirs() } }
    /** Al arrancar y al cerrar sesión: la app se pudo cerrar con uno abierto. */
    fun forget(cache: File) {
        cache.listFiles { f -> f.name.startsWith("paper-") }?.forEach { it.delete() }
        File(cache, "att").listFiles { f -> f.name.startsWith("doc-") }?.forEach { it.deleteRecursively() }
    }
}

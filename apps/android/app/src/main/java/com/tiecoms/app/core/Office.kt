package com.tiecoms.app.core

import kotlinx.serialization.Serializable

/** CH132 «Editar» documentos del chat (docs/EDITAR-OFFICE.md): contrato y reglas. */
@Serializable
data class OfficeStatusDTO(val edit: Boolean = false)

@Serializable
data class OfficeSessionDTO(val docId: String = "", val name: String = "", val canWrite: Boolean = false, val path: String = "")

object Office {
    private val NAME = Regex("\\.(docx?|xlsx?|pptx?|odt|ods|odp)$", RegexOption.IGNORE_CASE)
    /** Solo adjuntos normales de Chaggu (no WhatsApp ni rutas de correo). */
    private val URL = Regex("^/api/v1/attachments/[^/?#]+$")

    fun editable(a: AttachmentDTO): Boolean = (a.kind == null || a.kind == "file") && a.sizeBytes <= Attachments.MAX_BYTES &&
        NAME.containsMatchIn(a.name) && URL.matches(a.url)
}

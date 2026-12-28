package com.tiecoms.app.core

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonTransformingSerializer

/** Versión del contrato que habla esta app (packages/contracts CONTRACT_VERSION). */
const val CONTRACT_VERSION = "2026-09-29.1"
const val PLATFORM = "android"

@Serializable data class IssuePreferencesDTO(val view: String? = null, val grouping: String? = null)
@Serializable data class PersonalPreferencesDTO(val issues: IssuePreferencesDTO? = null)

@Serializable
data class BlocksResult(val userIds: List<String> = emptyList())

/**
 * Decodificación TOLERANTE: la app instalada debe seguir funcionando cuando el API
 * agregue campos o valores nuevos (regla del contrato: cambios aditivos).
 * Todos los campos tienen valor por defecto; nulos inesperados caen al defecto.
 */
val TcJson: Json = Json {
    ignoreUnknownKeys = true
    coerceInputValues = true
    explicitNulls = false
    encodeDefaults = true
    isLenient = true
}

/** Un texto vacío es lo mismo que ninguno: así cada pantalla pregunta una sola cosa. */
object Filled : KSerializer<String?> {
    private val text = String.serializer().nullable
    override val descriptor: SerialDescriptor = text.descriptor
    override fun serialize(encoder: Encoder, value: String?) = text.serialize(encoder, value)
    override fun deserialize(decoder: Decoder): String? = text.deserialize(decoder)?.trim()?.ifEmpty { null }
}

/** Una lista a la que un elemento raro no la tumba: ese se salta ([ok] dice cuáles sirven) y los demás quedan. */
abstract class LossyList<T : Any>(private val item: KSerializer<T>, private val ok: (T) -> Boolean = { true }) : JsonTransformingSerializer<List<T>>(ListSerializer(item)) {
    override fun transformDeserialize(element: JsonElement): JsonElement =
        JsonArray((element as? JsonArray).orEmpty().filter { e -> runCatching { TcJson.decodeFromJsonElement(item, e) }.getOrNull()?.let(ok) == true })
}

@Serializable
data class DeviceInfo(
    val deviceId: String,
    val name: String,
    val platform: String = PLATFORM,
    val contract: String = CONTRACT_VERSION,
)

@Serializable
data class AvailabilityDTO(val mode: String? = null, val until: String? = null, val silent: Boolean = false, val revision: Long = 0) {
    fun active(nowMs: Long = System.currentTimeMillis()): Boolean = mode in setOf("available", "busy", "focus", "dnd", "rest") && (until == null || runCatching { java.time.Instant.parse(until).toEpochMilli() > nowMs }.getOrDefault(false))
    fun quiet(nowMs: Long = System.currentTimeMillis()) = silent && active(nowMs)
}
@Serializable data class AvailabilityResult(val availability: AvailabilityDTO? = null)

@Serializable
data class UserDTO(
    val id: String = "",
    val name: String = "",
    val email: String? = null,
    val kind: String = "human",
    val title: String? = null,
    val area: String? = null,
    val primaryOrgId: String? = null,
    /** Ruta relativa de la foto (/api/v1/avatars/<uuid>), pública; null = iniciales. */
    val avatarUrl: String? = null,
    /** «No molestar» hasta (SPEC-silencio §3); null = apagado o servidor viejo. */
    val dndUntil: String? = null,
    val availability: AvailabilityDTO? = null,
    /** Solo en bootstrap.me: mi «No molestar todas las noches»; ausente = servidor anterior. */
    val sleep: SleepDTO? = null,
    /** Sonido predeterminado de mis chats (docs/SONIDOS.md): uno de [Sounds.MESSAGE] o "none"; null = el de fábrica (pop). */
    val messageSound: String? = null,
    /** Mi tono de llamada ([Sounds.RINGTONES]); null = el de fábrica (clasico). */
    val ringtone: String? = null,
)

/** Modo sueño: todas las noches, de [start] a [end] (HH:MM en [tz]), no suena nada. */
@Serializable
data class SleepDTO(val on: Boolean = true, val start: String = "22:00", val end: String = "07:00", val tz: String = "America/Bogota", val tzAuto: Boolean = true)

/** Ventana de descanso de otra persona (people[].sleep); null = lo tiene apagado. */
@Serializable
data class SleepWindowDTO(val start: String = "22:00", val end: String = "07:00", val tz: String = "America/Bogota")

@Serializable
data class AuthResult(
    val accessToken: String = "",
    val accessExpiresAt: String = "",
    val refreshToken: String? = null,
    val sessionId: String = "",
    val user: UserDTO = UserDTO(),
)

@Serializable
data class OrganizationDTO(
    val id: String = "",
    val name: String = "",
    val mark: String = "",
    val colorBg: String = "#FF7A00",
    val colorFg: String = "#FFFFFF",
    val myRole: String? = null,
    /** none | idp | dns */
    val verification: String = "none",
    val verifiedDomain: String? = null,
    /** 👀 y ✅ con acción (recordatorio) para la gente de esta empresa; ausente = activas. */
    val reactionActions: Boolean = true,
    /** CH125 Su logo, si subió uno: ruta relativa como la de las fotos; null = sus letras. */
    @Serializable(with = Filled::class) val logoUrl: String? = null,
    /** El dominio de correo que alguien de la empresa probó como suyo; null = su nombre es solo lo que escribieron. */
    @Serializable(with = Filled::class) val mailDomain: String? = null,
    /** No es una empresa: es esta persona, que entró con un correo personal y participa a su nombre. Sin logo ni perfil de empresa en ninguna parte. */
    @Serializable(with = Filled::class) val personId: String? = null,
)

@Serializable
data class PersonDTO(
    val id: String = "",
    val name: String = "",
    val kind: String = "human",
    val orgId: String? = null,
    val title: String? = null,
    val area: String? = null,
    val guest: Boolean = false,
    val guestUntil: String? = null,
    /** Ruta relativa de la foto (/api/v1/avatars/<uuid>), pública; null = iniciales. */
    val avatarUrl: String? = null,
    /** Correo, si el servidor lo comparte (el buscador de «Agregar al grupo» lo usa); ausente en servidores viejos. */
    val email: String? = null,
    /** Horario de descanso (modo sueño); null = apagado o servidor viejo. */
    val sleep: SleepWindowDTO? = null,
    val availability: AvailabilityDTO? = null,
    /** CH102 ficha de persona: teléfono, empresa escrita a mano y bio, si los completó (ausentes en servidores viejos). */
    val phone: String? = null,
    val company: String? = null,
    val bio: String? = null,
)

@Serializable
data class WorkspaceDTO(
    val id: String = "",
    val name: String = "",
    val department: String? = null,
    val glyph: String? = null,
    val owningOrgId: String = "",
    val organizationIds: List<String> = emptyList(),
    val memberIds: List<String> = emptyList(),
    val myRole: String = "member",
    val createdAt: String = "",
    val pinnedAt: String? = null,
    /** Espacio casa de una empresa («Tu organización»): sus grupos van sin cabecera de espacio. Ausente = false. */
    val isOrgHome: Boolean = false,
    /** Relación nueva cuya empresa aún no entra: se muestra en «Relaciones» con este nombre, como pendiente. */
    val counterpartName: String? = null,
    /** CH125: solo en el espacio de una comunidad. La supervisión de la empresa no entra ahí. */
    val community: CommunityInfoDTO? = null,
)

/** Lo que se ve de una comunidad sin abrirla (CH125 · docs/GRUPOS.md). El resto viene en [CommunityDTO]. */
@Serializable
data class CommunityInfoDTO(
    /** El grupo de avisos: lo leen todas las personas y escribe quien administra. */
    val announcementsId: String? = null,
    val description: String = "",
    @Serializable(with = Filled::class) val icon: String? = null,
    @Serializable(with = Filled::class) val color: String? = null,
    @Serializable(with = Filled::class) val photoUrl: String? = null,
    @Serializable(with = Filled::class) val coverUrl: String? = null,
    /** Personas que piden entrar a un grupo que yo administro. */
    val requests: Int = 0,
    /** Grupos a la vista donde no estoy: «Explorar 5 grupos más». */
    val more: Int = 0,
)

@Serializable
data class ConversationDTO(
    val id: String = "",
    val workspaceId: String? = null,
    /**
     * group | internal | direct | multi (valores futuros se tratan como group).
     * `multi` = chat grupal entre personas (de una o varias empresas), sin espacio (workspaceId null).
     */
    val kind: String = "group",
    val level: String? = null,
    val name: String? = null,
    val internalOrgId: String? = null,
    val memberIds: List<String> = emptyList(),
    val lastMessageSeq: Long = 0,
    val lastEventSeq: Long = 0,
    val lastMessageAt: String? = null,
    val lastMessagePreview: String? = null,
    val lastReadSeq: Long = 0,
    val readRevision: Long? = null,
    val unread: Int = 0,
    val canPost: Boolean = true,
    val canManage: Boolean = false,
    val historyFromSeq: Long = 0,
    /** Bifurcación: de qué conversación y mensaje se derivó. */
    val parentId: String? = null,
    val parentMessageId: String? = null,
    val parentMessageSeq: Long? = null,
    /** same | internal | directive | side (conversación lateral privada; valores futuros → derivada genérica) */
    val deriveKind: String? = null,
    val deriveReason: String? = null,
    val returnedAt: String? = null,
    val openIssues: Int = 0,
    /** Preferencias personales. */
    val pinnedAt: String? = null,
    val mutedUntil: String? = null,
    /** Foto del grupo: ruta /api/v1/avatars/<fileId> (null = ícono # / candado / iniciales). */
    val avatarUrl: String? = null,
    /** Último mensaje de una persona (SPEC-v4 §C): se prefiere sobre lastMessagePreview cuando lo último es de sistema. */
    val lastHumanPreview: LastHumanPreviewDTO? = null,
    /** Menciones a mí (o @todos) sin leer (SPEC-v4 §H). */
    val unreadMentions: Int = 0,
    /** Sidechat abierto desde este asunto (docs/TAREAS.md): arriba del compositor va «◆ asunto · ＋ Tarea». */
    val sideIssueId: String? = null,
    /** Admins del grupo, como WhatsApp (docs/ADMINS-INTEGRACIONES.md); solo group/internal/multi. null = servidor viejo. */
    val adminIds: List<String>? = null,
    /** Quién creó el grupo: no se le quita el admin ni se le saca. null = servidor viejo o directo. */
    val createdBy: String? = null,
    /** Sonido de este chat (docs/SONIDOS.md): uno de [Sounds.MESSAGE] o "none"; null = mi predeterminado. */
    val sound: String? = null,
    /**
     * CH125 Rol de cada persona en el grupo, con sus palabras («Líder de proyecto»): userId → texto. No da permisos.
     * null en directos y en servidores anteriores: la app no muestra ni ofrece roles ([MemberTags]).
     */
    @Serializable(with = MemberTags.Tolerant::class) val memberTags: Map<String, String>? = null,
    /** CH125 Lo archivé yo (preferencia personal): sale de la lista y no cuenta en los globos. */
    val archived: Boolean = false,
    /** Cómo se entra a este grupo de una comunidad: announcements · everyone · open · private · hidden. null fuera de una. */
    val communityAccess: String? = null,
    /** Aquí se puede escribir con un alias: «escribiendo…» no se manda ni se muestra, o diría de quién es ([Alias]). */
    val anonAllowed: Boolean = false,
) {
    /** Directos y chats grupales van juntos en la lista: no pertenecen a un espacio. */
    val isChat: Boolean get() = kind == "direct" || kind == "multi"
    /** Conversación lateral: consulta privada que cuelga de un mensaje de [parentId]. */
    val isSide: Boolean get() = deriveKind == "side" && parentId != null
    /** Un grupo de una comunidad al que no se entra solo: lleva candado en vez de «#». */
    val isPrivateHere: Boolean get() = communityAccess != null && communityAccess !in CommunityGroupDTO.OPEN
    /** Borraron lo último y no hay nada anterior que mostrar: '' es de un mensaje borrado y null, de un chat sin mensajes. */
    val lastDeleted: Boolean get() = lastHumanPreview == null && lastMessagePreview == ""

    fun mutedAt(nowMs: Long): Boolean =
        mutedUntil?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() > nowMs }.getOrDefault(false) } ?: false
}

@Serializable
data class LastHumanPreviewDTO(
    val messageId: String = "",
    val seq: Long = 0,
    val authorId: String = "",
    /** Puede ser '' si el mensaje solo trae adjuntos. */
    val body: String = "",
    val attachments: AttachmentSummaryDTO? = null,
    val createdAt: String = "",
    /** Una sola vista (1.7, 4a46c1d): la lista muestra «① Foto / ① Mensaje / ① Nota de voz», nunca el contenido. */
    val viewOnce: Boolean = false,
    /** Lo escribieron con un alias: la fila dice el alias ([Alias.authorShort]). */
    val anon: AnonAliasDTO? = null,
)

@Serializable
data class AttachmentSummaryDTO(
    val count: Int = 0, val images: Int = 0, val videos: Int = 0, val files: Int = 0, val firstName: String? = null,
    val voices: Int = 0, val voiceDurationMs: Long? = null,
)

/** whatsapp | slack | email | teams | tiecoms | other */
@Serializable
data class ForwardedInfo(
    val source: String = "other",
    val author: String? = null,
    val sentAt: String? = null,
    val fromConversationId: String? = null,
    /** Respuesta en privado: el mensaje original al que responde. */
    val messageId: String? = null,
    /** Los pone el servidor cuando hay messageId: número del original (enlace ?m=) y extracto (≤ 200). */
    val messageSeq: Long? = null,
    val excerpt: String? = null,
)

@Serializable
data class MessageDTO(
    val id: String = "",
    val conversationId: String = "",
    val seq: Long = 0,
    val authorId: String = "",
    val clientMessageId: String? = null,
    /** text | system */
    val kind: String = "text",
    val body: String = "",
    val displayBody: String? = null,
    val replyTo: String? = null,
    val createdAt: String = "",
    val editedAt: String? = null,
    val deletedAt: String? = null,
    val mergedFrom: String? = null,
    /** side | same | internal | directive: de qué tipo de derivada volvió («Desde un sidechat»). */
    val mergedKind: String? = null,
    val forwarded: ForwardedInfo? = null,
    /** Vista previa del primer enlace; llega después del envío con `message.updated`. */
    val linkPreview: LinkPreviewDTO? = null,
    /** Adjuntos (SPEC-v4): vacío o ausente en mensajes viejos. */
    val attachments: List<AttachmentDTO> = emptyList(),
    /** Menciones con @ (SPEC-v4 §H): solo las válidas, ordenadas por start (UTF-16 sobre body). */
    val mentions: List<MentionDTO> = emptyList(),
    /** Reacciones (contrato 2026-09-26), en el orden de la primera reacción; ausente en servidores viejos. */
    val reactions: List<ReactionDTO> = emptyList(),
    /** Tema del mensaje (docs/TEMAS.md). null = sin tema o servidor anterior que no lo manda. */
    val topicId: String? = null,
    /** Quién le puso el tema (cualquiera del chat puede etiquetar cualquier mensaje). */
    val topicBy: String? = null,
    /** Etiquetas #Nombre a otras conversaciones (tanda 1.7); name = el nombre al enviar. */
    val refs: List<MessageRefDTO> = emptyList(),
    /** Una sola vista (tanda 1.7): body '' y adjuntos sin url; el contenido solo sale por POST /messages/:id/open. */
    val viewOnce: Boolean = false,
    /** unopened | opened (quien no es autor) | sent (autor); en vivo llega unopened: ver [ViewOnce.state]. */
    val viewOnceState: String? = null,
    val openedBy: List<OpenedBy> = emptyList(),
    /** CH125 El alias con que lo escribieron; null = con su nombre ([Alias]). */
    val anon: AnonAliasDTO? = null,
) {
    /** Sin perfil, directo ni llamada, y no se responde en privado: nadie sabe de quién es. */
    val isAnonymous: Boolean get() = anon != null || authorId == Alias.USER_ID
}

/** Reacción agregada: quién reaccionó con [emoji]; [external] llegó por un puente (WhatsApp), sin cuenta en Chaggu. */
@Serializable
data class ReactionDTO(val emoji: String = "", val userIds: List<String> = emptyList(), val external: List<ExternalReactor> = emptyList()) {
    val count: Int get() = userIds.size + external.size
}

@Serializable
data class ExternalReactor(val name: String = "", val source: String = "other")

/** Respuesta de PUT/DELETE /messages/:id/reactions/:emoji. */
@Serializable
data class ReactResult(
    val message: MessageDTO? = null,
    /** 👀 con acción: el recordatorio que se creó. */
    val reminder: ReminderDTO? = null,
    /** ✅ (o quitar 👀): recordatorios que se cerraron. */
    val closedReminderIds: List<String> = emptyList(),
    /** ✅ sobre un mensaje que abrió un asunto todavía abierto: el cliente ofrece cerrarlo. */
    val openIssueId: String? = null,
)

/** Mención: userId o 'all', y el tramo [start, start + length) de body, que empieza con «@». */
@Serializable
data class MentionDTO(val userId: String = "", val start: Int = 0, val length: Int = 0)

/** Archivo adjunto a un mensaje. `url` y `thumbUrl` son relativas al API y piden Bearer. */
@Serializable
data class AttachmentProvenanceDTO(val version: Int = 1, val provider: String = "", val title: String = "", val attribution: String = "", val sourceUrl: String? = null, val author: String? = null, val license: String? = null, val licenseUrl: String? = null)

@Serializable
data class AttachmentDTO(
    val id: String = "",
    val name: String = "",
    val contentType: String = "application/octet-stream",
    val sizeBytes: Long = 0,
    val width: Int? = null,
    val height: Int? = null,
    val url: String = "",
    val thumbUrl: String? = null,
    /** file | voice (SPEC-v4 §F); ausente en adjuntos viejos. */
    val kind: String? = null,
    val durationMs: Long? = null,
    /** ≤ 64 valores 0–1 para dibujar la onda. */
    val waveform: List<Float>? = null,
    val transcript: TranscriptDTO? = null,
    /** Solo en PDFs firmados con Chaggu: quién firmó, cuándo y las huellas (opcional, decodificación tolerante). */
    @Serializable(with = LenientSigningSerializer::class) val signing: AttachmentSigningDTO? = null,
    val provenance: AttachmentProvenanceDTO? = null,
) {
    val isVoice: Boolean get() = kind == "voice"
    val isImage: Boolean get() = !isVoice && Attachments.mime(contentType).startsWith("image/")
    val isVideo: Boolean get() = !isVoice && Attachments.mime(contentType).startsWith("video/")
    val isGif: Boolean get() = isImage && Attachments.mime(contentType) == "image/gif"
}

/** Open media catalogue, served through Chaggu's authenticated media proxy. */
@Serializable
data class CreativeMediaDTO(
    val id: String = "", val provider: String = "", val title: String = "",
    val previewUrl: String = "", val url: String = "", val width: Int = 0, val height: Int = 0,
    val attribution: String? = null, val sourceUrl: String? = null, val boxCount: Int? = null,
)
@Serializable
data class CreativeProviderDTO(val label: String = "", val url: String = "")
@Serializable
data class CreativeMediaPage(val provider: String = "", val items: List<CreativeMediaDTO> = emptyList(),
    val next: String? = null, val poweredBy: CreativeProviderDTO? = null)
@Serializable
data class GifAttachmentResult(val attachment: AttachmentDTO, val attribution: String? = null)

/** Transcripción de una nota de voz: pending | done | failed | disabled. */
@Serializable
data class TranscriptDTO(
    val status: String = "pending",
    val text: String? = null,
    val language: String? = null,
    val summary: String? = null,
    /** Posible asunto detectado («Crear asunto: …»), si el servidor lo sugiere. */
    val suggestedIssue: String? = null,
)

/** Vista previa de un enlace. `imageUrl` es relativa al API (/api/v1/previews/<uuid>), pública y cacheable. */
@Serializable
data class LinkPreviewDTO(
    val url: String = "",
    val title: String? = null,
    val description: String? = null,
    val siteName: String? = null,
    val imageUrl: String? = null,
) {
    /** Sitio para mostrar: siteName o el host sin «www.». */
    val host: String get() {
        siteName?.takeIf { it.isNotBlank() }?.let { return it }
        val h = runCatching { java.net.URI(url).host }.getOrNull() ?: url
        return h.removePrefix("www.")
    }
    /** Solo se pinta si trae una URL http(s). */
    val usable: Boolean get() = url.startsWith("http://") || url.startsWith("https://")
}

@Serializable
data class BootstrapDTO(
    val contract: String = "",
    val serverTime: String = "",
    val me: UserDTO = UserDTO(),
    val organizations: List<OrganizationDTO> = emptyList(),
    val workspaces: List<WorkspaceDTO> = emptyList(),
    val conversations: List<ConversationDTO> = emptyList(),
    val people: List<PersonDTO> = emptyList(),
    /** Funciones prendidas en el servidor (aditivo): `features.calls` muestra 📞/🎥, la franja y la pestaña «Llamadas». */
    val features: FeaturesDTO = FeaturesDTO(),
    /** gg, el asistente, como participante (docs/GG-CHAT.md); ausente = servidor anterior. */
    val assistantId: String? = null,
    /** 1.7.1: la llamada en la que estoy ahora desde algún dispositivo (franja «En llamada en tu …»). */
    val myActiveCall: CallDTO? = null,
    /** Llamadas perdidas sin ver (migración 042): el número rojo de «Llamadas»; se pone en 0 con POST /calls/seen. */
    val missedCalls: Int = 0,
    /** WhatsApp en la bandeja (migración 081, docs/CONTRATO-GG-CHAT-WA-INBOX.md): chats movidos a Grupos o DMs. Ausente = servidor anterior. */
    val waInbox: List<WaChatDTO> = emptyList(),
    /** Pines de correo (migr. 096): null = servidor anterior (no se ofrece fijar correos). */
    val mailPins: List<MailPinDTO>? = null,
) {
    val callsEnabled: Boolean get() = features.calls
    /** Correo en el chat prendido (`MAIL_ENABLED` en el servidor). */
    val mailEnabled: Boolean get() = features.mail
    /** Tal como llegó: una empresa, o el espacio propio de quien está a su nombre. Para nombrar una empresa, [Names.org]. */
    fun organization(id: String?): OrganizationDTO? = if (id == null) null else organizations.firstOrNull { it.id == id }
}

@Serializable
data class MessagesPage(
    val messages: List<MessageDTO> = emptyList(),
    val hasMore: Boolean = false,
    val lastEventSeq: Long = 0,
)

/** Los eventos se decodifican uno a uno (ver [decodeConversationEvent]). */
@Serializable
data class EventsPageRaw(
    val events: List<JsonElement> = emptyList(),
    val resetRequired: Boolean = false,
    val lastEventSeq: Long = 0,
)

@Serializable
data class SendResult(val message: MessageDTO? = null, val duplicate: Boolean = false, val droppedMentions: List<String> = emptyList())

/** Bandeja de menciones: GET /api/v1/mentions?before&limit. */
@Serializable
/** answered: ya escribí en esa conversación después de la mención (o la respondí citándola); servidor anterior: false. */
data class MentionItemDTO(val message: MessageDTO = MessageDTO(), val conversationId: String = "", val all: Boolean = false, val read: Boolean = false, val answered: Boolean = false, val createdAt: String = "")
@Serializable
data class MentionsPage(val mentions: List<MentionItemDTO> = emptyList(), val hasMore: Boolean = false)

@Serializable
data class InvitationPreviewDTO(
    val workspaceName: String = "",
    val invitedByName: String = "",
    val invitedByOrg: String = "",
    val role: String = "member",
    val email: String? = null,
    val expiresAt: String = "",
    val valid: Boolean = false,
    /** Grupos a los que entra la persona (docs/GRUPOS.md). Ausente en servidores viejos. */
    val groupNames: List<String> = emptyList(),
    /** Enlace o código para varias personas. */
    val multiUse: Boolean = false,
    /** Invitación a un grupo interno de una empresa: se entra como invitado de fuera. */
    val orgHome: Boolean = false,
    /** 'org' = invitación a unirse a una empresa como colega (y a sus grupos); ausente = a un espacio (SPEC-invitar). */
    val kind: String = "workspace",
    /** Con kind 'org': la empresa a la que entra. */
    val orgName: String? = null,
    /** El dominio que comprobó la empresa de quien invita (CH125). null = sin comprobar; "" = el servidor no lo dice (uno anterior, o invita alguien a su nombre). */
    val invitedByDomain: String? = "",
    /** Es una comunidad: de qué se trata y cuántas personas hay. */
    val community: InvitedCommunityDTO? = null,
)

@Serializable
data class InvitedCommunityDTO(val description: String = "", val memberCount: Int = 0)

@Serializable
data class OrgInvitationPreviewDTO(
    val orgName: String = "",
    val invitedByName: String = "",
    val email: String? = null,
    val expiresAt: String = "",
    val valid: Boolean = false,
)

/** Respuesta de POST /workspaces/:id/invitations: `url` para compartir y, sin correo, `code` (K7QM-4XPA). */
@Serializable
data class InvitationCreatedDTO(
    val id: String = "",
    val token: String = "",
    val url: String = "",
    val code: String? = null,
    val expiresAt: String = "",
    val emailSent: Boolean = false,
    val emailStatus: String? = null,
)

/**
 * Invitación con correo sin aceptar (GET /workspaces|organizations/:id/invitations): Reenviar y Anular.
 * [conversationIds] dice a qué grupos entra (null en servidores que no lo mandan); [scope] lo pone la app.
 */
@Serializable
data class PendingInvitationDTO(
    val id: String = "",
    val email: String = "",
    val role: String = "member",
    val invitedById: String = "",
    val invitedByName: String = "",
    val createdAt: String = "",
    val expiresAt: String = "",
    val expired: Boolean = false,
    val emailStatus: String? = null,
    val emailSentAt: String? = null,
    val sendCount: Int = 0,
    val canManage: Boolean = false,
    val conversationIds: List<String>? = null,
    /** workspaces | organizations: a qué ruta van Reenviar y Anular. */
    val scope: String = "workspaces",
    val scopeId: String = "",
)

@Serializable
data class PendingInvitationsPage(val invitations: List<PendingInvitationDTO> = emptyList())

/** Respuesta de POST /groups (el «+» de Grupos). Con shareLink trae el enlace y el código. */
@Serializable
data class CreateGroupResultDTO(
    val workspaceId: String = "",
    val conversationId: String = "",
    val invited: Int = 0,
    val inviteUrl: String? = null,
    val inviteCode: String? = null,
)

/** Supervisión: un grupo donde participa gente de mi empresa (solo owner/admin). */
@Serializable
data class OversightGroupDTO(
    val conversationId: String = "",
    val name: String? = null,
    /** group | internal */
    val kind: String = "group",
    val workspaceId: String = "",
    val workspaceName: String = "",
    val owningOrgId: String = "",
    val organizationIds: List<String> = emptyList(),
    val memberCount: Int = 0,
    /** Personas de mi empresa en el grupo. */
    val myOrgMemberIds: List<String> = emptyList(),
    val lastMessageAt: String? = null,
    /** Si ya soy miembro; si no, se abre en solo lectura. */
    val iAmMember: Boolean = false,
)

/** Respuesta de archivar un grupo: si era el último de un espacio que no es casa, el espacio también se archiva. */
@Serializable
data class ArchiveResult(val archived: Boolean = false, val workspaceArchived: Boolean = false)

@Serializable
data class OversightDTO(val orgId: String = "", val groups: List<OversightGroupDTO> = emptyList())

@Serializable
/** workspaceId vacío = invitación a una empresa sin grupos (kind org). */
data class AcceptInvitationResult(val workspaceId: String = "", val conversationIds: List<String> = emptyList(), val orgId: String? = null, val kind: String? = null)

@Serializable
data class ApiErrorInner(val code: String = "", val message: String = "", val details: JsonElement? = null)

@Serializable
data class ApiErrorBody(val error: ApiErrorInner? = null)

// ---------- Cuerpos de petición ----------
@Serializable
data class LoginBody(val email: String, val password: String, val device: DeviceInfo)

@Serializable
data class SignupBody(
    val name: String,
    val email: String,
    val password: String,
    val orgName: String? = null,
    val orgInviteToken: String? = null,
    val title: String? = null,
    val device: DeviceInfo,
)

@Serializable
data class RefreshBody(val refreshToken: String)

@Serializable
data class SendBody(
    val clientMessageId: String, val body: String, val replyTo: String? = null, val forwarded: ForwardedInfo? = null,
    val attachmentIds: List<String>? = null, val forwardAttachmentIds: List<String>? = null, val mentions: List<MentionDTO>? = null,
    /** Tema con el que sale (docs/TEMAS.md); null no se envía (explicitNulls = false). */
    val topicId: String? = null,
    /** #grupos etiquetados (tanda 1.7); null no se envía. */
    val refs: List<RefInput>? = null,
    /** Una sola vista (tanda 1.7): texto, imágenes o nota de voz; null no se envía. */
    val viewOnce: Boolean? = null,
)

@Serializable
data class SocketSendBody(
    val conversationId: String, val clientMessageId: String, val body: String,
    val replyTo: String? = null, val forwarded: ForwardedInfo? = null, val attachmentIds: List<String>? = null,
    val forwardAttachmentIds: List<String>? = null, val mentions: List<MentionDTO>? = null, val topicId: String? = null,
    val refs: List<RefInput>? = null, val viewOnce: Boolean? = null,
)

@Serializable
data class ReadBody(val seq: Long)

/** Mensaje propio aún no confirmado por el servidor; vive en la cola persistente. */
@Serializable
data class PendingMessage(
    val clientMessageId: String,
    val conversationId: String,
    val body: String,
    val replyTo: String? = null,
    val forwarded: ForwardedInfo? = null,
    val createdAt: String,
    /** Ya subidos (pendientes en el servidor hasta que este mensaje los use). */
    val attachments: List<AttachmentDTO> = emptyList(),
    /** Adjuntos de otro mensaje que se reenvían (el servidor copia la referencia). */
    val forwardAttachments: List<AttachmentDTO> = emptyList(),
    val mentions: List<MentionDTO> = emptyList(),
    /** Tema de la banderita elegida al escribir (docs/TEMAS.md). */
    val topicId: String? = null,
    val refs: List<RefInput> = emptyList(),
    val viewOnce: Boolean = false,
    val attempts: Int = 0,
    /** pending | sending | failed */
    val status: String = "pending",
    val error: String? = null,
    val nextAttemptAt: Long = 0,
)

// ---------- Recordatorios, agenda, asuntos, dominios, WhatsApp ----------
@Serializable
data class ReminderDTO(
    val id: String = "",
    val conversationId: String = "",
    val messageId: String? = null,
    val messageSeq: Long? = null,
    val note: String? = null,
    val remindAt: String = "",
    val firedAt: String? = null,
    val doneAt: String? = null,
)

@Serializable
data class Invitee(val userId: String = "", val rsvp: String = "pending")

@Serializable
data class CalendarEventDTO(
    val id: String = "",
    /** null en directos, chats grupales y laterales (SPEC-v4 §E). */
    val workspaceId: String? = null,
    val conversationId: String = "",
    val originMessageId: String? = null,
    val title: String = "",
    val description: String? = null,
    val location: String? = null,
    val startsAt: String = "",
    val endsAt: String = "",
    val timezone: String = "UTC",
    val organizerId: String = "",
    val invitees: List<Invitee> = emptyList(),
    val cancelledAt: String? = null,
    val updatedAt: String = "",
    /** Comentarios del evento (tanda 1.7); 0 en servidores anteriores. */
    val commentCount: Int = 0,
    /** Los 2 últimos, del más viejo al más nuevo. */
    val lastComments: List<EventCommentDTO> = emptyList(),
)

@Serializable
data class IssueDTO(
    val id: String = "",
    /** null en directos, chats grupales y laterales (SPEC-v4 §E). */
    val workspaceId: String? = null,
    /**
     * null = asunto personal (contrato 2026-09-28): sin conversación, solo lo ve su dueño (visibility private,
     * ownerId = createdBy = yo). No tiene responsable elegible, tareas derivadas ni sidechat.
     */
    val conversationId: String? = null,
    val originMessageId: String? = null,
    val originMessageSeq: Long? = null,
    val title: String = "",
    /** open | in_progress | waiting | done | cancelled */
    val status: String = "open",
    val waitingOnOrgId: String? = null,
    val ownerId: String? = null,
    val assigneeIds: List<String> = emptyList(),
    val requestedBy: String? = null,
    val dueDate: String? = null,
    val createdBy: String = "",
    val createdAt: String = "",
    val updatedAt: String = "",
    val statusSince: String = "",
    val closedAt: String? = null,
    val commentCount: Int = 0,
    /** Tarea derivada de este asunto (null = asunto principal); ausente = servidor anterior (docs/TAREAS.md). */
    val parentIssueId: String? = null,
    /** all (todo el chat) | org (solo visibleOrgId + viewerIds) | private (solo viewerIds); ausente = all. */
    val visibility: String? = null,
    val visibleOrgId: String? = null,
    val viewerIds: List<String> = emptyList(),
    /** Tema de la tarea (docs/TEMAS.md); la creada desde un mensaje con tema lo hereda. Ausente = sin tema. */
    val topicId: String? = null,
    /** Campos propios de la tarea (migración 097): nombre → texto, número o sí/no. null = sin campos o servidor anterior. */
    val fields: kotlinx.serialization.json.JsonObject? = null,
    /** Datos del sistema externo (cliente, prioridad, categoría…), solo para mostrar. */
    val externalMeta: Map<String, String>? = null,
    /** Imágenes y documentos de la tarea (1.7.14), con el mismo acceso que la tarea. Ausente = ninguno o servidor anterior. */
    val attachments: List<AttachmentDTO> = emptyList(),
) {
    val closed: Boolean get() = status == "done" || status == "cancelled"
    /** Asunto personal: sin conversación (🔒 «Personal · solo tú»). */
    val personal: Boolean get() = conversationId.isNullOrEmpty()
    /** Restringida: la ve solo mi empresa o es privada (🔒). */
    val restricted: Boolean get() = visibility == "org" || visibility == "private"
}

@Serializable
data class IssueEventDTO(
    val id: Long = 0,
    val issueId: String = "",
    val actorId: String = "",
    /** created | status | owner | due | title | comment | waiting */
    val kind: String = "",
    val payload: kotlinx.serialization.json.JsonObject = kotlinx.serialization.json.JsonObject(emptyMap()),
    val createdAt: String = "",
)

@Serializable data class IssueDetail(val issue: IssueDTO = IssueDTO(), val events: List<IssueEventDTO> = emptyList(), val children: List<IssueDTO> = emptyList())
@Serializable data class IssuesPage(val issues: List<IssueDTO> = emptyList(), val nextOffset: Int? = null)
@Serializable data class RemindersPage(val reminders: List<ReminderDTO> = emptyList())
@Serializable data class CalendarPage(val events: List<CalendarEventDTO> = emptyList())
@Serializable data class PinsResult(val messageIds: List<String> = emptyList())
@Serializable data class PinnedMessages(val messages: List<MessageDTO> = emptyList())
@Serializable data class ReadResult(val lastReadSeq: Long = 0, val readRevision: Long? = null, val unreadMentions: Int? = null)
@Serializable data class IdResult(val id: String = "")
@Serializable data class AdminIdsResult(val adminIds: List<String> = emptyList())
/** CH125 PUT /conversations/:id/members/:userId/tag → los roles del grupo como quedaron. */
@Serializable data class MemberTagsResult(@Serializable(with = MemberTags.Tolerant::class) val memberTags: Map<String, String> = emptyMap())
@Serializable data class ReturnSuggestion(val summary: String = "", val source: String = "fallback")
@Serializable data class ReturnResult(val parentId: String = "", val messageId: String = "")

@Serializable
data class OrgDomainDTO(
    val domain: String = "",
    /** pending | idp | dns */
    val status: String = "pending",
    val txtName: String = "",
    val txtValue: String = "",
    val verifiedAt: String? = null,
    val lastCheckedAt: String? = null,
)
@Serializable data class DomainsPage(val domains: List<OrgDomainDTO> = emptyList())

@Serializable
data class WaAccountDTO(
    val privacyReady: Boolean? = null,
    val id: String = "",
    val label: String = "",
    /** personal | business */
    val kind: String = "personal",
    /** pending | qr | connected | reconnecting | expired | logged_out | error */
    val status: String = "pending",
    val phone: String? = null,
    val pushName: String? = null,
    val platform: String? = null,
    val qr: String? = null,
    val pairingCode: String? = null,
    val lastError: String? = null,
    val connectedAt: String? = null,
    val lastSyncAt: String? = null,
    val chats: Int = 0,
    val groups: Int = 0,
    val createdAt: String = "",
    /** «Responder desde chaggu» (apagado por defecto: solo lectura). */
    val sendEnabled: Boolean = false,
)
/** POST /whatsapp/chats/:cuenta/:jid/send: sent | queued (el puente lo manda en cuanto pueda) | failed. */
@Serializable data class WaSendResult(val id: String = "", val status: String = "queued", val error: String? = null)
@Serializable data class WaAccountsPage(val accounts: List<WaAccountDTO> = emptyList(), val max: Int = 5)

@Serializable
data class WaChatDTO(
    val accountId: String = "",
    val accountLabel: String = "",
    val accountKind: String = "personal",
    val jid: String = "",
    val name: String = "",
    val isGroup: Boolean = false,
    val participants: Int? = null,
    val description: String? = null,
    val lastMessageAt: String? = null,
    val lastPreview: String? = null,
    val unread: Int = 0,
    val category: String = "otros",
    val categoryManual: Boolean = false,
    val pinned: Boolean = false,
    val hidden: Boolean = false,
    val archivedInWhatsApp: Boolean = false,
    val linkedConversationId: String? = null,
    /** En mi lista principal (migración 081): 'groups' | 'dms'; null = solo en la pantalla WhatsApp. */
    val inboxPlace: String? = null,
    /** Fijado arriba en mi lista principal (hace de pinnedAt). */
    val inboxPinnedAt: String? = null,
    /** Estado de la cuenta (connected, logged_out…): desconectada = fila atenuada «WhatsApp desconectado». null = no se sabe. */
    val accountStatus: String? = null,
)
@Serializable data class WaCount(val total: Int = 0, val unread: Int = 0)
@Serializable data class WaChatsPage(val chats: List<WaChatDTO> = emptyList(), val categories: Map<String, WaCount> = emptyMap(), val next: String? = null, val hasMore: Boolean = false, val syncPartial: Boolean = false)
@Serializable data class WaMediaDTO(val status: String = "unavailable", val attachment: AttachmentDTO? = null, val error: String? = null)
@Serializable data class WaMessageDTO(val id: String = "", val fromMe: Boolean = false, val author: String? = null, val kind: String = "text", val body: String = "", val sentAt: String = "", val media: WaMediaDTO? = null)
@Serializable data class WaMessagesPage(val messages: List<WaMessageDTO> = emptyList())
@Serializable data class WaOrganizeResult(val reviewed: Int = 0, val changed: Int = 0)

// ---------- Chats, perfil y archivos ----------
/** Resultado de POST /chats: con una persona, el directo (existente o nuevo); con varias, un chat `multi`. */
@Serializable data class AvatarResult(val avatarUrl: String? = null)
@Serializable data class CreateChatResult(val id: String = "", val kind: String = "multi")

@Serializable
data class DriveFolderDTO(
    val id: String = "",
    val parentId: String? = null,
    val name: String = "",
    val createdBy: String? = null,
    val createdAt: String = "",
)

@Serializable
data class DriveFileDTO(
    val id: String = "",
    val folderId: String? = null,
    val name: String = "",
    val contentType: String = "application/octet-stream",
    val size: Long = 0,
    val createdBy: String? = null,
    val createdAt: String = "",
    val updatedAt: String? = null,
)

/** Un árbol completo: «Mis archivos» (workspaceId null) o el de un espacio. */
@Serializable
data class DriveTreeDTO(
    val workspaceId: String? = null,
    val folders: List<DriveFolderDTO> = emptyList(),
    val files: List<DriveFileDTO> = emptyList(),
    val canManageAll: Boolean = false,
) {
    fun foldersIn(parent: String?): List<DriveFolderDTO> = folders.filter { it.parentId == parent }.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
    fun filesIn(folder: String?): List<DriveFileDTO> = files.filter { it.folderId == folder }.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })

    /** Ruta de carpetas desde la raíz hasta [id] (migas de pan). */
    fun pathTo(id: String?): List<DriveFolderDTO> {
        val byId = folders.associateBy { it.id }
        val out = ArrayDeque<DriveFolderDTO>()
        var cur = id?.let { byId[it] }
        while (cur != null && out.size < 50) { out.addFirst(cur); cur = cur.parentId?.let { byId[it] } }
        return out.toList()
    }

    /** Búsqueda en todo el árbol (como la web: carpetas y archivos cuyo nombre contiene el texto). */
    fun search(q: String): Pair<List<DriveFolderDTO>, List<DriveFileDTO>> {
        val n = q.trim()
        if (n.isEmpty()) return emptyList<DriveFolderDTO>() to emptyList()
        return folders.filter { it.name.contains(n, ignoreCase = true) } to files.filter { it.name.contains(n, ignoreCase = true) }
    }
}

@Serializable data class LinkResult(val url: String = "")

const val MAX_AVATAR_BYTES = 3 * 1024 * 1024
const val MAX_DRIVE_FILE_BYTES = 25 * 1024 * 1024
const val MAX_FORWARD_TARGETS = 10

/** Mensaje programado (docs/PROGRAMADOS.md): solo lo ve quien lo escribió, hasta que sale. */
@Serializable
data class ScheduledMessageDTO(
    val id: String = "",
    val conversationId: String = "",
    val body: String = "",
    val mentions: List<MentionDTO> = emptyList(),
    val replyTo: String? = null,
    val sendAt: String = "",
    /** pending | sending | sent | cancelled | failed */
    val status: String = "pending",
    val messageId: String? = null,
    val error: String? = null,
    val createdAt: String = "",
    val sentAt: String? = null,
)

@Serializable data class ScheduledPage(val scheduled: List<ScheduledMessageDTO> = emptyList())

/** Columnas de las tareas de un grupo (GET /conversations/:id/task-columns): text | select | number | checkbox. */
@Serializable data class TaskColumnDTO(val name: String = "", val type: String = "text", val options: List<String>? = null)
@Serializable data class TaskColumnsDTO(val columns: List<TaskColumnDTO> = emptyList(), val canEdit: Boolean = false)

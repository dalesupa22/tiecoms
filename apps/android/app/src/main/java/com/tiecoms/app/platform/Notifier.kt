package com.tiecoms.app.platform

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.tiecoms.app.BubbleActivity
import com.tiecoms.app.MainActivity
import com.tiecoms.app.R
import java.util.concurrent.ConcurrentHashMap

/**
 * Notificaciones de mensajes estilo conversación (SPEC-v3 §6): MessagingStyle con la persona y su foto,
 * shortcut de conversación con LocusId (Android 11+ la pone en «Conversaciones»), burbuja, acciones
 * Responder (RemoteInput) y Marcar como leído, canal «Mensajes» con tc_notify y badge.
 * La usan igual el socket (app viva) y FCM (app cerrada); [ledger] evita duplicados por messageId.
 */
class Notifier(private val context: Context) {
    companion object {
        const val CHANNEL_ID = "messages"
        const val CHANNEL_REMINDERS = "reminders"
        const val CHANNEL_EVENTS = "events"
        const val CHANNEL_SOON = "event_soon"
        const val ACTION_REPLY = "com.tiecoms.app.REPLY"
        const val ACTION_MARK_READ = "com.tiecoms.app.MARK_READ"
        const val EXTRA_CONVERSATION = "conversationId"
        const val KEY_REPLY = "reply"
        private const val HISTORY = 6
        private const val MESSAGE_ID = "com.chaggu.messageId"
        private const val MESSAGE_SEQ = "com.chaggu.messageSeq"
    }

    private val soundUri: Uri = Uri.parse("${ContentResolver.SCHEME_ANDROID_RESOURCE}://${context.packageName}/${R.raw.tc_notify}")
    /** Últimos mensajes por conversación para el historial del MessagingStyle. */
    private val history = ConcurrentHashMap<String, ArrayDeque<Line>>()
    /** Decisiones de aviso por messageId, compartidas por el socket y FCM (LRU de 300). */
    val ledger = com.tiecoms.app.core.NoticeLedger(300)

    data class Line(val authorKey: String, val authorName: String, val text: String, val at: Long, val icon: Bitmap?)

    /** Canales: Mensajes (con burbujas), Recordatorios y Reuniones; todos con el sonido tc_notify. */
    fun ensureChannel() {
        val nm = context.getSystemService(NotificationManager::class.java)
        val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        fun channel(id: String, name: Int, desc: Int) = NotificationChannel(id, context.getString(name), NotificationManager.IMPORTANCE_HIGH).apply {
            description = context.getString(desc)
            setSound(soundUri, attrs)
            enableVibration(true)
            setShowBadge(true)
        }
        nm.createNotificationChannels(listOf(
            channel(CHANNEL_ID, R.string.notif_channel_messages, R.string.notif_channel_messages_desc).apply { if (Build.VERSION.SDK_INT >= 29) setAllowBubbles(true) },
            channel(CHANNEL_REMINDERS, R.string.notif_channel_reminders, R.string.notif_channel_reminders_desc),
            channel(CHANNEL_EVENTS, R.string.notif_channel_events, R.string.notif_channel_events_desc),
            channel(CHANNEL_SOON, R.string.cal_channel_soon, R.string.cal_channel_soon_desc),
        ))
    }

    /**
     * Canal por sonido (Android fija el sonido en el canal, no en cada aviso): «Mensajes · Gota», etc.
     * Se crea la primera vez que un chat lo usa; "none" es un canal sin sonido.
     */
    fun messageChannel(sound: String): String {
        val id = com.tiecoms.app.core.Sounds.channelId(sound)
        val nm = context.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(id) == null) {
            val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            val ch = NotificationChannel(id, context.getString(R.string.sound_channel, SoundFiles.label(context, sound)), NotificationManager.IMPORTANCE_HIGH).apply {
                description = context.getString(R.string.notif_channel_messages_desc)
                val res = SoundFiles.message(sound)
                if (res != null) setSound(SoundFiles.uri(context, res), attrs) else setSound(null, null)
                enableVibration(true); setShowBadge(true)
                if (Build.VERSION.SDK_INT >= 29) setAllowBubbles(true)
            }
            runCatching { nm.createNotificationChannel(ch) }
        }
        return id
    }

    fun enabled(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    /** true la primera vez que se ve este messageId (socket y FCM no duplican). */
    fun firstTime(messageId: String?, session: Any): Boolean = ledger.deliver(
        session, messageId, { com.tiecoms.app.core.Notices.Outcome.SHOW }, ownerChanged = ::clearPresented,
    ) { true } == com.tiecoms.app.core.Notices.Outcome.SHOW

    private fun openIntent(uri: String, code: Int): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri), context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun actionIntent(action: String, conversationId: String, mutable: Boolean): PendingIntent {
        val i = Intent(context, NotificationActionReceiver::class.java).setAction(action).putExtra(EXTRA_CONVERSATION, conversationId)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (mutable && Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(context, (action + conversationId).hashCode(), i, flags)
    }

    private fun icon(b: Bitmap?, name: String): IconCompat = b?.let { IconCompat.createWithAdaptiveBitmap(circleSafe(it)) } ?: IconCompat.createWithResource(context, R.mipmap.ic_launcher_round)
    private fun circleSafe(b: Bitmap): Bitmap = if (b.width == b.height) b else Bitmap.createScaledBitmap(b, minOf(b.width, b.height), minOf(b.width, b.height), true)

    /**
     * Mensaje de una conversación. [title]: nombre del chat (grupos) o de la persona (directos);
     * [isGroup]: usa título de conversación en el MessagingStyle; [author]: quien escribió.
     */
    fun showConversation(
        conversationId: String, title: String, isGroup: Boolean, authorKey: String, authorName: String, text: String,
        authorIcon: Bitmap?, silent: Boolean, badge: Int, messageId: String? = null, seq: Long? = null,
        /** Al tocar: otro destino (sidechat → su conversación de origen con el sidechat desplegado). */
        openUri: String? = null,
        /** Nombre del atajo y de la burbuja («Empresa - Grupo»); por defecto el título. */
        shortcutLabel: String = title,
        /** Sonido del chat ya resuelto (docs/SONIDOS.md): usa el canal de ese sonido; null = el canal «Mensajes» de siempre. */
        sound: String? = null,
        /** Tema del mensaje, si se conoce (1.7.5): va en el enlace para abrir filtrado en él. */
        topicId: String? = null,
    ): Boolean {
        if (!enabled()) return false
        val lines = history.getOrPut(conversationId) { ArrayDeque() }
        val line = Line(authorKey, authorName, text, System.currentTimeMillis(), authorIcon)
        synchronized(lines) {
            lines.addLast(line)
            while (lines.size > HISTORY) lines.removeFirst()
        }
        val me = Person.Builder().setName(context.getString(R.string.notif_you)).setKey("me").build()
        val style = NotificationCompat.MessagingStyle(me).setGroupConversation(isGroup)
        if (isGroup) style.setConversationTitle(title)
        synchronized(lines) {
            lines.forEach { l ->
                val p = if (l.authorKey == "me") null else Person.Builder().setName(l.authorName).setKey(l.authorKey).setIcon(icon(l.icon, l.authorName)).build()
                style.addMessage(NotificationCompat.MessagingStyle.Message(l.text, l.at, p))
            }
        }
        val shortcutIcon = if (isGroup) IconCompat.createWithResource(context, R.mipmap.ic_launcher_round) else icon(authorIcon, authorName)
        val deep = "chaggu://c/$conversationId"
        val shortcut = ShortcutInfoCompat.Builder(context, conversationId)
            .setShortLabel(shortcutLabel.take(40)).setLongLabel(shortcutLabel.take(80)).setLongLived(true).setLocusId(LocusIdCompat(conversationId))
            .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse(deep), context, MainActivity::class.java))
            .setIcon(shortcutIcon)
            .apply { if (!isGroup) setPerson(Person.Builder().setName(authorName).setKey(authorKey).setIcon(icon(authorIcon, authorName)).build()) }
            .setCategories(ConversationShortcuts.CATEGORIES)
            .build()
        runCatching { ShortcutManagerCompat.pushDynamicShortcut(context, shortcut) }
        val bubbleIntent = PendingIntent.getActivity(context, ("bubble$conversationId").hashCode(),
            // 1.7.5: la burbuja abre en el mensaje del aviso (y en su tema), no en «General».
            Intent(context, BubbleActivity::class.java).setAction(Intent.ACTION_VIEW)
                .setData(Uri.parse(com.tiecoms.app.core.DeepLinks.conversationUri(conversationId, seq, messageId, topicId))),
            PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val bubble = NotificationCompat.BubbleMetadata.Builder(bubbleIntent, shortcutIcon).setDesiredHeight(640).setSuppressNotification(false).build()
        val reply = NotificationCompat.Action.Builder(R.drawable.ic_stat_chaggu, context.getString(R.string.notif_reply), actionIntent(ACTION_REPLY, conversationId, mutable = true))
            .addRemoteInput(RemoteInput.Builder(KEY_REPLY).setLabel(context.getString(R.string.notif_reply_hint)).build())
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).setShowsUserInterface(false).setAllowGeneratedReplies(true).build()
        val read = NotificationCompat.Action.Builder(R.drawable.ic_stat_chaggu, context.getString(R.string.notif_mark_read), actionIntent(ACTION_MARK_READ, conversationId, mutable = false))
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ).setShowsUserInterface(false).build()
        val n = NotificationCompat.Builder(context, sound?.let { messageChannel(it) } ?: CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_chaggu)
            .setColor(0xFFFF5A36.toInt())
            .setStyle(style)
            .setContentTitle(title).setContentText(text)
            .setShortcutId(conversationId).setLocusId(LocusIdCompat(conversationId))
            .setBubbleMetadata(bubble)
            .addAction(reply).addAction(read)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setNumber(badge)
            .addExtras(android.os.Bundle().apply { putString(MESSAGE_ID, messageId); putLong(MESSAGE_SEQ, seq ?: 0L) })
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setSilent(silent)
            .setContentIntent(openIntent(openUri ?: com.tiecoms.app.core.DeepLinks.conversationUri(conversationId, seq, messageId, topicId), conversationId.hashCode()))
            .build()
        val posted = notify(conversationId.hashCode(), n)
        if (!posted) synchronized(lines) { lines.remove(line) }
        return posted
    }

    /** Recordatorios y reuniones: notificación simple con el mismo canal. */
    fun showMessage(conversationId: String, title: String, text: String, silent: Boolean, tag: String = conversationId, seq: Long? = null, openUri: String? = null): Boolean {
        if (!enabled()) return false
        val uri = openUri ?: ("chaggu://c/$conversationId" + (seq?.let { "?m=$it" } ?: ""))
        val channel = when {
            tag.startsWith("event:soon:") -> CHANNEL_SOON
            tag.startsWith("rem:") || tag.startsWith("reminder:") -> CHANNEL_REMINDERS
            tag.startsWith("cal:") || tag.startsWith("event:") -> CHANNEL_EVENTS
            else -> CHANNEL_ID
        }
        val n = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_chaggu).setColor(0xFFFF5A36.toInt())
            .setContentTitle(title).setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setCategory(NotificationCompat.CATEGORY_REMINDER).setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true).setSilent(silent).setContentIntent(openIntent(uri, tag.hashCode()))
            .build()
        return notify(tag.hashCode(), n)
    }

    /** Tras responder desde la notificación: se agrega «Tú: …» y se vuelve a publicar en silencio. */
    fun appendMine(conversationId: String, title: String, isGroup: Boolean, text: String) {
        val lines = history[conversationId] ?: return
        val last = synchronized(lines) { lines.lastOrNull { it.authorKey != "me" } } ?: return
        synchronized(lines) { lines.addLast(Line("me", context.getString(R.string.notif_you), text, System.currentTimeMillis(), null)) }
        showConversation(conversationId, title, isGroup, last.authorKey, last.authorName, last.text, last.icon, silent = true, badge = 0)
        synchronized(lines) { lines.removeLast() } // showConversation lo volvió a agregar
    }

    private fun notify(id: Int, n: android.app.Notification): Boolean = try {
        NotificationManagerCompat.from(context).notify(id, n); true
    } catch (_: SecurityException) { Log.w("TieComs", "Sin permiso de notificaciones"); false }

    /** Called after a confirmed read (also on another device). Keep newer pushes and Android bubbles. */
    fun syncRead(state: com.tiecoms.app.core.ClientState, badge: Int, openId: String?) = ledger.cancel {
        val data = state.data ?: return@cancel
        val manager = context.getSystemService(NotificationManager::class.java)
        for (entry in manager.activeNotifications) {
            val n = entry.notification
            val chatId = n.shortcutId ?: continue
            if (entry.id != chatId.hashCode() || chatId == openId || n.category != NotificationCompat.CATEGORY_MESSAGE) continue
            if (Build.VERSION.SDK_INT >= 29 && n.flags and android.app.Notification.FLAG_BUBBLE != 0) continue
            val c = data.conversations.firstOrNull { it.id == chatId } ?: continue
            val messageId = n.extras.getString(MESSAGE_ID)
            // Older FCM payloads only carry the message id. Never dismiss an unidentifiable newer push.
            val seq = n.extras.getLong(MESSAGE_SEQ).takeIf { it > 0 }
                ?: c.lastHumanPreview?.takeIf { it.messageId == messageId }?.seq
                ?: state.conversations[chatId]?.messages?.lastOrNull { it.id == messageId }?.seq ?: continue
            if (seq <= c.lastReadSeq) {
                manager.cancel(entry.id)
                history.remove(chatId)
            } else if (seq <= c.lastMessageSeq && n.number != badge) {
                val updated = android.app.Notification.Builder.recoverBuilder(context, n)
                    .setOnlyAlertOnce(true).setNumber(badge).build()
                notify(entry.id, updated)
            }
        }
    }

    fun cancel(conversationId: String) = ledger.cancel {
        NotificationManagerCompat.from(context).cancel(conversationId.hashCode())
        history.remove(conversationId)
    }

    /** Called under the ledger lock when its session owner changes. */
    fun clearPresented() { NotificationManagerCompat.from(context).cancelAll(); history.clear() }
    fun cancelAll() = ledger.cancel { clearPresented(); ledger.clear() }
    fun cancelSession(session: Any) { ledger.clearOwned(session, ::clearPresented) }
}

/**
 * Push remoto (FCM). El token se registra con PUT /api/v1/push/token al tener sesión; al cerrar sesión
 * el servidor lo borra. Sin google-services.json no hay Firebase y esto no hace nada.
 */
interface PushRegistrar {
    fun onToken(token: String)
    suspend fun register() {}
}

class NoopPushRegistrar : PushRegistrar {
    @Volatile var lastToken: String? = null
        private set
    override fun onToken(token: String) { lastToken = token }
}

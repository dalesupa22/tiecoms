package com.tiecoms.app.platform

import android.content.Context
import android.graphics.BitmapFactory
import android.os.Build
import android.util.LruCache
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.tiecoms.app.core.Media
import com.tiecoms.app.core.await
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import okhttp3.Cache
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * Cargador liviano de imágenes públicas (fotos de perfil /api/v1/avatars/…, miniaturas /api/v1/previews/…):
 * caché en memoria (LRU por bytes), caché HTTP en disco de OkHttp (respeta las cabeceras del API),
 * una sola descarga por URL a la vez y reducción al decodificar. Sin dependencias nuevas.
 */
class ImageLoader(context: Context, base: OkHttpClient, private val privacyCheck: (String) -> String = { "" }, private val privacyDenied: (String) -> Unit = {}) {
    /** Byte-array requests only; no private images are retained by Coil after leaving a viewer. */
    val animations = coil.ImageLoader.Builder(context)
        .components {
            if (Build.VERSION.SDK_INT >= 28) add(coil.decode.ImageDecoderDecoder.Factory())
            else add(coil.decode.GifDecoder.Factory())
        }.memoryCache(null).diskCache(null).build()
    private val uncachedHttp = base.newBuilder().cache(null).build()
    private val http = base.newBuilder().cache(Cache(File(context.cacheDir, "images"), 40L * 1024 * 1024))
        // Velocidad (1.7.0): las fotos de perfil (/avatars/<uuid>) son inmutables (una foto nueva = una URL nueva):
        // se guardan en disco un año y se sirven sin red, aunque el servidor no mande cabeceras de caché.
        .addNetworkInterceptor { chain ->
            val r = chain.proceed(chain.request())
            if (r.isSuccessful && isAvatar(chain.request().url.encodedPath))
                r.newBuilder().removeHeader("pragma").header("cache-control", "public, max-age=31536000, immutable").build()
            else r
        }
        .build()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val memory = object : LruCache<String, ImageBitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap) = value.width * value.height * 4
    }
    private val inFlight = ConcurrentHashMap<String, Deferred<ImageBitmap?>>()
    /** URLs que fallaron hace poco: no se reintentan en cada recomposición. */
    private val failedAt = ConcurrentHashMap<String, Long>()

    private fun key(url: String, px: Int) = "$url#$px"

    companion object {
        fun isAvatar(path: String) = path.contains("/avatars/")
    }

    fun cached(url: String, px: Int): ImageBitmap? = memory.get(key(url, px))

    /**
     * CH035: miniaturas protegidas de adjuntos ya decodificadas, SOLO en memoria (nada a disco) y atadas a la sesión:
     * al hacer scroll o volver al chat no se descargan ni decodifican otra vez. Fuera quedan los orígenes de WhatsApp
     * con privacidad y las imágenes a tamaño completo del visor; «una sola vista» no pasa por aquí (sus adjuntos no traen URL).
     */
    private val privateThumbs = com.tiecoms.app.core.SessionLru<ImageBitmap>(16L * 1024 * 1024) { it.width * it.height * 4 }
    fun cachedPrivate(url: String, px: Int, session: Long): ImageBitmap? =
        if (com.tiecoms.app.core.WaPrivacy.source(url) != null) null else privateThumbs.get(session, key(url, px))
    fun clearPrivate() = privateThumbs.clear()

    /** Bounded authenticated bytes; once-only signed URLs bypass every disk/memory cache. */
    /**
     * 1.7.14: la lectura del cuerpo va en IO. `await()` vuelve al hilo de quien llama (Main en un produceState) y, si
     * el cuerpo no llegó junto con las cabeceras, leerlo ahí lanzaba NetworkOnMainThreadException y la imagen quedaba
     * en blanco (se vio con las miniaturas de los archivos de una tarea).
     */
    suspend fun loadBytes(url: String, bearer: String?, private: Boolean = false): ByteArray? =
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { loadBytesIo(url, bearer, private) }

    private suspend fun loadBytesIo(url: String, bearer: String?, private: Boolean): ByteArray? {
        val source = com.tiecoms.app.core.WaPrivacy.source(url)
        val token = source?.let { runCatching { privacyCheck(it) }.getOrNull() ?: return null }
        val transport = if (private || source != null) uncachedHttp else http
        return try {
            transport.newCall(Request.Builder().url(url).apply {
                if (bearer != null) header("authorization", "Bearer $bearer")
                if (private) header("cache-control", "no-store")
            }.build()).await().use { response ->
                if (source != null) {
                    if (runCatching { privacyCheck(source) }.getOrNull() != token) return@use null
                    if (response.code in listOf(403, 404)) privacyDenied(source)
                }
                if (!response.isSuccessful) return@use null
                val body = response.body ?: return@use null
                val max = com.tiecoms.app.core.Attachments.MAX_BYTES
                if (body.contentLength() > max) return@use null
                body.byteStream().use { input ->
                    val out = java.io.ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) {
                        val read = input.read(buffer)
                        if (read < 0) break
                        if (out.size().toLong() + read > max) return@use null
                        out.write(buffer, 0, read)
                    }
                    if (source != null && runCatching { privacyCheck(source) }.getOrNull() != token) null else out.toByteArray()
                }
            }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (_: Exception) { null }
    }

    /** [bearer]: para imágenes protegidas (adjuntos y sus miniaturas). */
    /** [keepSession]: sesión dueña de una miniatura protegida que puede quedar en memoria (ver [cachedPrivate]); null = no se guarda. */
    suspend fun load(url: String, px: Int, bearer: String? = null, retry: Boolean = false, keepSession: Long? = null): ImageBitmap? {
        val waSource = com.tiecoms.app.core.WaPrivacy.source(url) != null
        if (bearer != null || waSource) {
            val keep = keepSession?.takeIf { !waSource }
            keep?.let { privateThumbs.get(it, key(url, px)) }?.let { return it }
            return loadBytes(url, bearer, private = true)?.let { bytes ->
                // CH034: decodificar fuera del hilo de la interfaz (antes corría en Main, en pleno scroll del chat).
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { decode(bytes, px) }
            }?.also { img -> keep?.let { privateThumbs.put(it, key(url, px), img) } }
        }
        return shared(url, key(url, px), retry) { decode(it, px) }
    }

    /**
     * CH125: una foto pública que llena una caja de [width]×[height] píxeles (la portada, lo que ofrece una empresa, sus casos), leída a ese
     * tamaño y no al que vino. Todo pasa lejos del hilo principal: abrir una ficha no espera por sus fotos.
     */
    suspend fun loadFill(url: String, width: Int, height: Int, retry: Boolean = false): ImageBitmap? = shared(url, fillKey(url, width, height), retry) { decodeFill(it, width, height) }
    /** La que ya se había visto: sale en el primer cuadro. */
    fun cachedFill(url: String, width: Int, height: Int): ImageBitmap? = memory.get(fillKey(url, width, height))
    private fun fillKey(url: String, width: Int, height: Int) = "$url#${width}x$height"

    /** Una sola descarga por clave a la vez; lo que llega queda en memoria. */
    private suspend fun shared(url: String, k: String, retry: Boolean, decode: (ByteArray) -> ImageBitmap?): ImageBitmap? {
        memory.get(k)?.let { return it }
        if (!retry) failedAt[k]?.let { if (System.currentTimeMillis() - it < 60_000) return null }
        val fresh = scope.async(start = CoroutineStart.LAZY) {
                try {
                    val bytes = loadBytes(url, null)
                    val img = bytes?.let(decode)
                    if (img != null) { memory.put(k, img); failedAt.remove(k) } else failedAt[k] = System.currentTimeMillis()
                    img
                } catch (_: Exception) {
                    failedAt[k] = System.currentTimeMillis(); null
                } finally { inFlight.remove(k) }
        }
        val job = inFlight.putIfAbsent(k, fresh) ?: fresh.also { it.start() }
        if (job !== fresh) fresh.cancel()
        return job.await()
    }

    private fun decode(bytes: ByteArray, px: Int): ImageBitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val opts = BitmapFactory.Options().apply { inSampleSize = Media.sampleSize(bounds.outWidth, bounds.outHeight, px.coerceAtLeast(1)) }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)?.asImageBitmap()
    }

    /** [Media.fill]: salta de a potencias de dos y lo que falte lo encoge al leer, sin pasar por una foto más grande. */
    internal fun decodeFill(bytes: ByteArray, width: Int, height: Int): ImageBitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0 || width <= 0 || height <= 0) return null
        val f = Media.fill(bounds.outWidth, bounds.outHeight, width, height)
        val opts = BitmapFactory.Options().apply { inSampleSize = f.sample; inScaled = true; inDensity = bounds.outWidth / f.sample; inTargetDensity = f.width }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)?.asImageBitmap()
    }
}

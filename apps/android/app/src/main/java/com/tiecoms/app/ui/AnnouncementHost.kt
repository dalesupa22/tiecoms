package com.tiecoms.app.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.viewinterop.AndroidView
import com.tiecoms.app.R
import com.tiecoms.app.core.AnnouncementDTO
import com.tiecoms.app.core.Announcements
import com.tiecoms.app.core.ChristmasParams
import com.tiecoms.app.core.TcJson
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull

/**
 * CH102 Comunicados (docs/COMUNICADOS.md): al abrir (ya sin splash) pide los vigentes al servidor (4 s); si falla,
 * usa la última respuesta guardada filtrada por fechas. Muestra el primero que sepa mostrar y que toque según su
 * frecuencia (lo visto va por id + revisión). Escena nativa (christmas) o página html aislada en un WebView.
 */
@Composable
fun AnnouncementHost(ready: Boolean, signedIn: Boolean) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    // Una decisión por apertura (sobrevive a la rotación): el comunicado elegido va como JSON.
    var decided by rememberSaveable { mutableStateOf(false) }
    var currentJson by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(ready) {
        if (!ready || decided) return@LaunchedEffect
        val prefs = ctx.getSharedPreferences(Announcements.PREFS, Context.MODE_PRIVATE)
        val mock = container.announcementMock
        val fresh: String? = mock ?: try {
            withTimeoutOrNull(Announcements.FETCH_TIMEOUT_MS) { client.activeAnnouncementsRaw(signedIn) }
        } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
        val freshList = fresh?.let { raw -> Announcements.parse(raw).also { if (mock == null) runCatching { prefs.edit().putString(Announcements.KEY_CACHE, raw).apply() } } }
        val list = Announcements.choose(freshList, prefs.getString(Announcements.KEY_CACHE, null), Instant.now())
        val pick = Announcements.pick(list, LocalDate.now(), offPref(prefs), seen = { k -> runCatching { prefs.getString(k, null) }.getOrNull() },
            forceId = container.forceAnnouncementId)
        currentJson = pick?.let { TcJson.encodeToString(AnnouncementDTO.serializer(), it) }
        decided = true
    }
    val current = remember(currentJson) { currentJson?.let { runCatching { TcJson.decodeFromString(AnnouncementDTO.serializer(), it) }.getOrNull() } } ?: return
    val markSeen = {
        runCatching {
            ctx.getSharedPreferences(Announcements.PREFS, Context.MODE_PRIVATE).edit()
                .putString(Announcements.seenKey(current), Announcements.seenValue(LocalDate.now())).apply()
        }
        Unit
    }
    val close = { currentJson = null }
    val lang = if (LocalConfiguration.current.locales[0]?.language == "es") "es" else "en"
    when {
        current.kind == "scene" && current.scene == "christmas" ->
            ChristmasIntro(ChristmasParams.parse(current.params), lang, onShown = markSeen, onDone = close)
        current.kind == "html" && !current.frameUrl.isNullOrBlank() -> {
            val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
            val reduce = remember { runCatching { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) }.getOrDefault(1f) == 0f }
            val url = remember(current) { client.mediaUrl(current.frameUrl) + Announcements.frameFragment(lang, dark, reduce) }
            AnnouncementFrame(url, onShown = markSeen, onDone = close)
        }
        else -> LaunchedEffect(Unit) { close() }
    }
}

/** ann_off apaga los comunicados; xmas_off es el apagado anterior de la intro (booleano o "1"/"true"). */
private fun offPref(p: android.content.SharedPreferences): Boolean = listOf(Announcements.KEY_OFF, Announcements.KEY_LEGACY_OFF).any { k ->
    runCatching { p.getBoolean(k, false) }.getOrNull() ?: runCatching { p.getString(k, null) in setOf("1", "true") }.getOrDefault(false)
}

/** Único puente con la página: cerrar. */
private class AnnouncementBridge(private val onClose: () -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    @JavascriptInterface fun close() { main.post(onClose) }
}

private const val BRIDGE = "ChagguAnnouncement"
/** Reenvía los `message` con {type:'chaggu:close'} (lo que la página manda con parent.postMessage) al puente nativo. */
private const val BRIDGE_JS = "(function(){if(window.__chagguAnn)return;window.__chagguAnn=1;" +
    "window.addEventListener('message',function(e){try{var d=e&&e.data;if(d&&d.type==='chaggu:close'&&window.$BRIDGE)window.$BRIDGE.close();}catch(_){}});})();"

/**
 * Comunicado html a pantalla completa: WebView con JavaScript, sin archivos, sin cookies ni almacenamiento que quede,
 * sin navegar fuera de la URL inicial (los https van al navegador). «Saltar» nativo encima; se cierra a los 30 s.
 */
@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
@Composable
private fun AnnouncementFrame(url: String, onShown: () -> Unit, onDone: () -> Unit) {
    val done by rememberUpdatedState(onDone)
    val shown by rememberUpdatedState(onShown)
    var closed by remember { mutableStateOf(false) }
    val finish = { if (!closed) { closed = true; done() } }
    LaunchedEffect(Unit) { shown(); delay(Announcements.HTML_MAX_MS); finish() }
    BackHandler { finish() }
    val initial = remember(url) { url.substringBefore('#') }
    val cookies = remember { CookieManager.getInstance() }
    val hadCookies = remember { runCatching { cookies.acceptCookie() }.getOrDefault(true) }
    var web by remember { mutableStateOf<WebView?>(null) }
    DisposableEffect(Unit) {
        onDispose {
            web?.let { w ->
                runCatching {
                    w.stopLoading(); w.removeJavascriptInterface(BRIDGE); w.loadUrl("about:blank")
                    w.clearHistory(); w.clearCache(true); w.clearFormData(); w.destroy()
                }
            }
            // Como incógnito: no queda nada de la página.
            runCatching { WebStorage.getInstance().deleteAllData() }
            runCatching { cookies.removeAllCookies(null); cookies.flush(); cookies.setAcceptCookie(hadCookies) }
        }
    }
    val label = stringResource(R.string.ann_a11y)
    WhiteSystemIcons()
    Box(Modifier.fillMaxSize().background(Color(0xFF08142B)).semantics { paneTitle = label }.testTag("annFrame")) {
        AndroidView(factory = { c ->
            runCatching { cookies.setAcceptCookie(false) }
            WebView(c).apply {
                web = this
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                runCatching { cookies.setAcceptThirdPartyCookies(this, false) }
                settings.apply {
                    javaScriptEnabled = true
                    allowFileAccess = false
                    allowContentAccess = false
                    domStorageEnabled = false
                    databaseEnabled = false
                    javaScriptCanOpenWindowsAutomatically = false
                    setSupportMultipleWindows(false)
                    setGeolocationEnabled(false)
                    cacheMode = WebSettings.LOAD_NO_CACHE
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                }
                addJavascriptInterface(AnnouncementBridge { finish() }, BRIDGE)
                webChromeClient = object : WebChromeClient() {
                    override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
                    override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback?) { callback?.invoke(origin, false, false) }
                }
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        val u = request.url
                        if (u.toString().substringBefore('#') == initial) return false
                        if (request.isForMainFrame && u.scheme == "https") runCatching {
                            view.context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u.toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        }
                        return true
                    }
                    override fun onPageFinished(view: WebView, u: String?) { view.evaluateJavascript(BRIDGE_JS, null) }
                    override fun onPageCommitVisible(view: WebView, u: String?) { view.evaluateJavascript(BRIDGE_JS, null) }
                    // Sin red o la página no existe: no se deja una pantalla vacía.
                    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) { if (request.isForMainFrame) finish() }
                    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: android.webkit.WebResourceResponse) { if (request.isForMainFrame) finish() }
                }
                loadUrl(url)
            }
        }, modifier = Modifier.fillMaxSize())
        SkipPill(stringResource(R.string.ann_skip), Modifier.align(Alignment.TopEnd)) { finish() }
    }
}

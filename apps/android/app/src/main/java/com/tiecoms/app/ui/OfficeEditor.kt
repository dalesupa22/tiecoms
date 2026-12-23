package com.tiecoms.app.ui

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.content.MutableContextWrapper
import android.net.Uri
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.tiecoms.app.R
import com.tiecoms.app.core.AttachmentDTO
import com.tiecoms.app.core.ConnectionStatus
import com.tiecoms.app.core.SessionStatus
import com.tiecoms.app.core.TieComsClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** null donde no hay editor (p. ej. la hoja de compartir): no se muestra «Editar». */
val LocalOfficeEditor = staticCompositionLocalOf<OfficeEditorModel?> { null }

private const val CLOSE_URL = "chagguoffice://close"

/** Un documento abierto. El WebView vive aquí para no perder lo escrito al rotar o llegar mensajes. */
class OfficeDocument(val client: TieComsClient, val generation: Long, val url: String) {
    var web: WebView? = null
    var loaded by mutableStateOf(false)
    var failed by mutableStateOf(false)
    var confirm by mutableStateOf<Pair<String, JsResult>?>(null)

    fun answer(ok: Boolean) {
        val pending = confirm ?: return
        confirm = null
        if (ok) pending.second.confirm() else pending.second.cancel()
    }

    fun destroy() {
        answer(false)
        web?.let { w -> (w.parent as? ViewGroup)?.removeView(w); w.stopLoading(); w.destroy() }
        web = null
    }
}

/** Por actividad: sobrevive a la recreación y muere con ella. */
class OfficeEditorModel(app: Application) : AndroidViewModel(app) {
    var available by mutableStateOf(false)
        private set
    var opening by mutableStateOf<String?>(null)
        private set
    var document by mutableStateOf<OfficeDocument?>(null)
        private set

    suspend fun refreshAvailable(client: TieComsClient) { available = client.officeEditAvailable() }
    fun unavailable() { available = false }

    fun open(ctx: Context, client: TieComsClient, a: AttachmentDTO) {
        if (opening != null || document != null) return
        val generation = client.sessionGeneration
        val lang = if (ctx.resources.configuration.locales[0]?.language == "es") "es" else "en"
        opening = a.id
        viewModelScope.launch {
            try {
                val session = client.officeSession(a.id, lang)
                if (generation == client.sessionGeneration && session.path.startsWith("/api/v1/office-editor"))
                    document = OfficeDocument(client, generation, client.baseUrl.trimEnd('/') + session.path)
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { Toast.makeText(getApplication(), errorText(ctx, e), Toast.LENGTH_LONG).show() }
            finally { opening = null }
        }
    }

    fun close() {
        val doc = document ?: return
        document = null
        // Si está en pantalla lo destruye AndroidView.onRelease.
        if (doc.web?.parent == null) doc.destroy()
    }

    /** Atrás del sistema: la página guarda y pregunta; si no cargó, se cierra aquí. */
    fun back() {
        val doc = document ?: return
        val web = doc.web
        if (web == null || !doc.loaded || doc.failed) { close(); return }
        web.evaluateJavascript("!!window.chagguOfficeClose && (window.chagguOfficeClose(), true)") { if (it != "true" && document === doc) close() }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun webView(context: Context, doc: OfficeDocument): WebView {
        doc.web?.let { w ->
            (w.context as? MutableContextWrapper)?.baseContext = context
            (w.parent as? ViewGroup)?.removeView(w)
            return w
        }
        val origin = Uri.parse(doc.url)
        fun sameOrigin(u: Uri) = u.scheme.equals(origin.scheme, true) && u.host.equals(origin.host, true) && u.port == origin.port
        val web = WebView(MutableContextWrapper(context))
        web.layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
        }
        // El editor es un iframe de otro origen que recibe el formulario: necesita sus cookies.
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (!request.isForMainFrame) return u.scheme !in listOf("https", "http", "about", "blob", "data")
                if (u.toString().startsWith(CLOSE_URL)) { if (document === doc) close(); return true }
                return !sameOrigin(u)
            }
            override fun onPageFinished(view: WebView, url: String) { doc.loaded = true }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) doc.failed = true
            }
            override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
                if (request.isForMainFrame) doc.failed = true
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (document === doc) close()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean {
                doc.answer(false); doc.confirm = message.orEmpty() to result; return true
            }
            override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean = onJsConfirm(view, url, message, result)
            override fun onJsPrompt(view: WebView, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
        }
        doc.web = web
        web.loadUrl(doc.url)
        return web
    }

    override fun onCleared() { document?.destroy(); document = null }
}

/** Raíz de la actividad: ofrece [LocalOfficeEditor] y muestra el documento abierto a pantalla completa. */
@Composable
fun OfficeEditorHost(content: @Composable () -> Unit) {
    val model: OfficeEditorModel = viewModel()
    val client = LocalClient.current
    val status by client.select { it.status }
    val connection by client.select { it.connection }
    val generation = client.sessionGeneration
    LaunchedEffect(client, generation, status, connection == ConnectionStatus.ONLINE) {
        if (status == SessionStatus.READY) model.refreshAvailable(client) else model.unavailable()
    }
    // Cerrar sesión (o cambiar de cuenta) cierra el editor.
    val doc = model.document
    val stale = doc != null && (doc.client !== client || doc.generation != generation || status == SessionStatus.ANONYMOUS)
    SideEffect { if (stale) model.close() }
    CompositionLocalProvider(LocalOfficeEditor provides model, content = content)
    if (doc != null && !stale) OfficeEditorDialog(model, doc)
}

@Composable
private fun OfficeEditorDialog(model: OfficeEditorModel, doc: OfficeDocument) {
    Dialog(onDismissRequest = model::back, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false, dismissOnClickOutside = false)) {
        val window = (LocalView.current.parent as? DialogWindowProvider)?.window
        // Sin esto el diálogo no recibe el teclado como inset.
        @Suppress("DEPRECATION")
        SideEffect { window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE) }
        val context = LocalContext.current
        Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize().testTag("officeEditor")) {
            Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { model.webView(context, doc) },
                    onRelease = { w ->
                        if (model.document !== doc) doc.destroy()
                        else (w.context as? MutableContextWrapper)?.let { it.baseContext = w.context.applicationContext }
                    },
                )
                if (doc.failed) Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
                    Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                        Text(stringResource(R.string.office_failed))
                        Button(onClick = model::close, modifier = Modifier.padding(top = 16.dp)) { Text(stringResource(R.string.close)) }
                    }
                }
            }
        }
        doc.confirm?.let { (message, _) ->
            AlertDialog(onDismissRequest = { doc.answer(false) }, text = { Text(message) },
                confirmButton = { TextButton(onClick = { doc.answer(true) }) { Text(stringResource(android.R.string.ok)) } },
                dismissButton = { TextButton(onClick = { doc.answer(false) }) { Text(stringResource(android.R.string.cancel)) } })
        }
    }
}

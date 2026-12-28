import SwiftUI
import WebKit

/// CH102 Comunicado `html` (docs/COMUNICADOS.md): la página del panel en pantalla completa, aislada.
/// WebView sin almacenamiento persistente ni cookies, sin navegar fuera de la URL inicial (los enlaces https se abren
/// en Safari) y sin acceso a archivos. Único puente: la página manda `postMessage({type:'chaggu:close'})` y se cierra.
/// Encima, siempre el «Saltar» nativo; a los 30 s se cierra sí o sí.
struct AnnouncementWebView: View {
    let url: URL
    var onDone: () -> Void
    @State private var leaving = false
    @State private var closed = false
    @State private var appeared = false

    static let maxSeconds: Double = 30

    /// `API + frameUrl + '#lang=..&platform=ios&theme=..&reducedMotion=0|1'`.
    static func frameURL(baseURL: URL, frameUrl: String, lang: String, dark: Bool, reducedMotion: Bool) -> URL? {
        let base = baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let path = frameUrl.hasPrefix("/") ? frameUrl : "/" + frameUrl
        return URL(string: base + path + "#lang=\(lang == "en" ? "en" : "es")&platform=ios&theme=\(dark ? "dark" : "light")&reducedMotion=\(reducedMotion ? 1 : 0)")
    }

    var body: some View {
        ZStack(alignment: .topTrailing) {
            // Fondo nativo: si la página no ocupa todo, tocarlo cierra.
            Color.black.opacity(0.55).ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { close() }
            IsolatedWebView(url: url) { close() }
                .ignoresSafeArea()
            Button { close() } label: {
                Text(L("xmas.skip"))
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14).padding(.vertical, 6)
                    .background(Capsule().fill(Color.black.opacity(0.35)))
                    .overlay(Capsule().strokeBorder(Color.white.opacity(0.45), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .padding(.top, 12).padding(.trailing, 16)
            .accessibilityIdentifier("announcement.skip")
        }
        .opacity(leaving || !appeared ? 0 : 1)
        .accessibilityIdentifier("announcement.html")
        .onAppear { withAnimation(.easeOut(duration: 0.3)) { appeared = true } }
        .task {
            try? await Task.sleep(for: .seconds(Self.maxSeconds))
            close()
        }
    }

    private func close() {
        guard !closed else { return }
        closed = true
        withAnimation(.easeOut(duration: 0.3)) { leaving = true }
        Task {
            try? await Task.sleep(for: .seconds(0.3))
            onDone()
        }
    }
}

private struct IsolatedWebView: UIViewRepresentable {
    let url: URL
    var onClose: () -> Void

    /// Escucha en `window` el mensaje de cierre (la página es el nivel superior, `parent === window`) y solo eso pasa a nativo.
    static let bridgeScript = """
    (function () {
      window.addEventListener('message', function (e) {
        var d = e && e.data;
        if (d && typeof d === 'object' && d.type === 'chaggu:close') {
          try { window.webkit.messageHandlers.chagguClose.postMessage('close'); } catch (_) {}
        }
      });
    })();
    """

    func makeCoordinator() -> Coordinator { Coordinator(initial: url, onClose: onClose) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        let ucc = WKUserContentController()
        ucc.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.add(WeakMessageHandler(context.coordinator), name: "chagguClose")
        config.userContentController = ucc
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.httpShouldHandleCookies = false
        web.load(req)
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "chagguClose")
        uiView.stopLoading()
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let initial: URL
        let onClose: () -> Void
        init(initial: URL, onClose: @escaping () -> Void) { self.initial = initial; self.onClose = onClose }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "chagguClose" else { return }
            onClose()
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            decisionHandler(AnnouncementNavigation.decide(initial: initial, target: action.request.url,
                                                          mainFrame: action.targetFrame?.isMainFrame ?? false,
                                                          userLink: action.navigationType == .linkActivated) { UIApplication.shared.open($0) })
        }

        /// `target=_blank` / `window.open`: nunca otra ventana; un enlace https va a Safari.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let u = action.request.url, u.scheme?.lowercased() == "https" { UIApplication.shared.open(u) }
            return nil
        }
    }
}

/// Reglas de navegación del comunicado (puras, con prueba).
enum AnnouncementNavigation {
    /// Solo la URL inicial (sin contar el `#…`) en el marco principal, y `about:blank`/`data:` en marcos internos.
    /// Un enlace https tocado por la persona se abre en Safari; todo lo demás (file:, otras rutas) se bloquea.
    static func decide(initial: URL, target: URL?, mainFrame: Bool, userLink: Bool, open: (URL) -> Void) -> WKNavigationActionPolicy {
        guard let target else { return .cancel }
        if mainFrame, sameDocument(initial, target) { return .allow }
        if !mainFrame, let s = target.scheme?.lowercased(), s == "about" || s == "data" { return .allow }
        if userLink, target.scheme?.lowercased() == "https" { open(target) }
        return .cancel
    }

    static func sameDocument(_ a: URL, _ b: URL) -> Bool {
        var x = URLComponents(url: a, resolvingAgainstBaseURL: false), y = URLComponents(url: b, resolvingAgainstBaseURL: false)
        x?.fragment = nil; y?.fragment = nil
        return x?.url != nil && x?.url == y?.url
    }
}

/// WKUserContentController retiene a su manejador: así no queda vivo el coordinador al cerrar.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { target?.userContentController(c, didReceive: m) }
}

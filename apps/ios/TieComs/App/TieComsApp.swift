import SwiftUI
import UIKit
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        MainActor.assumeIsolated { AppFeedback.shared.install() }
        return true
    }

    /// Token APNs → PUT /push/token (lo hace el AppStore).
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        MainActor.assumeIsolated { PushRegistration.tokenReceived(deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NSLog("[Chaggu] APNs no disponible: \(error.localizedDescription)")
    }
}

@main
struct TieComsApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    @State private var store: AppStore
    /// «Actualización disponible» (público, también sin sesión).
    @State private var updates: AppUpdateChecker

    init() {
        PerfCounters.start()
        let base = AppConfig.apiBaseURL
        let secrets = KeychainSecretStore(apiURL: base)
        // Solo para pruebas de interfaz: empezar sin sesión guardada.
        if AppConfig.launchFlag("TCResetSession") { secrets.set(nil) }
        // Solo pruebas de interfaz: empezar con el idioma del sistema.
        if AppConfig.launchFlag("TCResetLanguage") { L10n.choice = .system }
        let s = AppStore(baseURL: base, secrets: secrets, feedback: AppFeedback.shared)
        VoicePlayer.shared.canUseAudio = { [weak s] in s?.callCenter.inCall != true }
        ChoiceSoundPlayer.shared.canUseAudio = { [weak s] in s?.callCenter.inCall != true }
        // Llamadas en «Recientes» de Teléfono (CallKit), salvo en China y en pruebas unitarias.
        if CallKitRules.enabled() {
            let bridge = CallKitBridge()
            s.callCenter.installSystemCalls(bridge)
            // CH029: llamadas entrantes por push VoIP que timbran con la pantalla del sistema (también con la app cerrada).
            // Cada push se reporta a CallKit en el acto (regla de iOS).
            VoipPush.shared.onIncoming = { push, _ in bridge.reportIncomingPush(push) }
            VoipPush.shared.onToken = { [weak s] hex in Task { await s?.registerVoipToken(hex) } }
            VoipPush.shared.start()
        }
        _store = State(initialValue: s)
        _updates = State(initialValue: AppUpdateChecker(baseURL: base))
        // «Abierta» exige mensajes cargados: un chat vacío por un 502 no calla sus avisos.
        AppFeedback.shared.openConversationId = { [weak s] in s?.visibleConversationId }
        AppFeedback.shared.foregroundSession = { [weak s] in
            guard let s, s.appActive, s.me != nil else { return nil }
            return s.foregroundOwner
        }
        AppFeedback.shared.presentsMessage = { [weak s] p, owner, played in s?.presentsForegroundPush(p, localOwner: owner, soundAlreadyPlayed: played) ?? false }
        AppFeedback.shared.onOpenConversation = { [weak s] id in s?.handle(.conversation(id)) }
        AppFeedback.shared.onAnswerCall = { [weak s] callId in s?.answerCallFromPush(callId) }
        AppFeedback.shared.onDeclineCall = { [weak s] callId in
            s?.callCenter.stopRinging(callId: callId, declined: true)
            Task { try? await s?.declineCallRequest(callId) }
        }
        AppFeedback.shared.onOpenCommunity = { [weak s] id in s?.handle(.workspace(id)) }
        AppFeedback.shared.onOpenSide = { [weak s] origin, side in s?.openSide(origin: origin, side: side) }
        AppFeedback.shared.onOpenMessage = { [weak s] conv, mid, seq, topic in s?.openMessage(conv, messageId: mid, seq: seq, topicId: topic) }
        AppFeedback.shared.onOpenIssue = { [weak s] issue, conv, inChat in s?.openIssue(issue, conversationId: conv, inChat: inChat) }
        AppFeedback.shared.onReply = { [weak s] conv, text in await s?.replyFromNotification(conv, text: text) }
        AppFeedback.shared.onMarkRead = { [weak s] conv in await s?.markReadFromNotification(conv) }
        AppFeedback.shared.socketOnline = { [weak s] in s?.connection == .online && s?.appActive == true }
        AppFeedback.shared.dndActive = { [weak s] in s?.foregroundSilenced == true }
        PushRegistration.onToken = { [weak s] hex in Task { await s?.registerPushToken(hex) } }
        // Tras entrar: si nunca se pidió el permiso, primero una pantalla que explica por qué; si ya hay permiso, registrar APNs.
        s.onReady = { [weak s] in
            Task { @MainActor in
                let settings = await UNUserNotificationCenter.current().notificationSettings()
                if settings.authorizationStatus == .notDetermined {
                    if Prefs.notificationsEnabled && !Prefs.pushPrompted && !AppConfig.launchFlag("TCNoPushPrompt") { s?.showPushPrompt = true }
                }
            }
        }
    }

    private let launchedAt = Date()

    /// Un enlace que llega en el primer segundo abrió la app en frío: splash corto.
    private func markLinkLaunch() {
        if Date().timeIntervalSince(launchedAt) < 1.5 { store.launchedByLink = true }
    }

    private func callFromRecents(_ activity: NSUserActivity) {
        guard let r = CallKitRecents.request(activity) else { return }
        store.callFromRecents(r)
    }

    private var isNightProof: Bool {
        #if DEBUG
        return AppConfig.launchFlag("TCNightProof")
        #else
        return false
        #endif
    }
    @ViewBuilder private var appRoot: some View {
        #if DEBUG
        if isNightProof { NightProofView() } else { RootView() }
        #else
        RootView()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            appRoot
                .appTextSize()
                .environment(store)
                .environment(updates)
                .keyboardDismissable()
                .onChange(of: store.callCenter.inCall) { _, active in
                    if active { VoicePlayer.shared.stop() }
                }
                .task {
                    guard !AppConfig.isRunningUnitTests, !isNightProof else { return }
                    await updates.check()
                }
                .task {
                    // Las pruebas unitarias se alojan en la app: no se arranca la sesión real.
                    guard !AppConfig.isRunningUnitTests, !isNightProof else { return }
                    // Si un push VoIP ya arrancó la sesión en segundo plano (llamada entrante), no se reinicia.
                    _ = await store.ensureSession()
                }
                .onOpenURL { markLinkLaunch(); store.handle(url: $0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    markLinkLaunch()
                    if let url = activity.webpageURL { store.handle(url: url) }
                }
                // CH038: tocar una llamada de chaggu en «Recientes» de Teléfono (o pedirla a Siri) vuelve a llamar.
                .onContinueUserActivity(CallKitRecents.activityTypes[0], perform: callFromRecents)
                .onContinueUserActivity(CallKitRecents.activityTypes[1], perform: callFromRecents)
                .onContinueUserActivity(CallKitRecents.activityTypes[2], perform: callFromRecents)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                store.becameActive()
                // Vuelta al frente: una petición (el arranque ya pidió una; check() descarta la repetida).
                if !AppConfig.isRunningUnitTests { Task { await updates.check() } }
            case .background: store.enteredBackground()
            default: break
            }
        }
    }
}

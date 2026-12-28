import SwiftUI

struct ReportContentSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let userId: String
    var messageId: String? = nil
    /// Con qué alias firmó el mensaje (CH125), si fue en anónimo.
    var alias: String? = nil
    @State private var reason = ""
    @State private var busy = false
    @State private var error: String?

    private var trimmed: String { reason.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(L("safety.reportHint")).foregroundStyle(Theme.textSecondary)
                    if let name = alias ?? store.data.flatMap({ Naming.person($0, userId)?.name }) {
                        LabeledContent(L("common.participant"), value: name)
                    }
                }
                Section(L("safety.reason")) {
                    TextField(L("safety.reason"), text: $reason, axis: .vertical)
                        .lineLimit(4...10)
                        .onChange(of: reason) { _, value in if value.count > 2000 { reason = String(value.prefix(2000)) } }
                        .accessibilityIdentifier("safety.reason")
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle(L("safety.reportTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("common.cancel")) { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("safety.send")) {
                        busy = true
                        Task {
                            do {
                                try await store.reportContent(userId: userId, messageId: messageId, reason: trimmed)
                                store.show(L("safety.sent"))
                                dismiss()
                            } catch { self.error = L10n.errorText(error) }
                            busy = false
                        }
                    }
                    .disabled(busy || trimmed.count < 5 || trimmed.count > 2000)
                    .accessibilityIdentifier("safety.send")
                }
            }
        }
    }
}

struct BlockedUsersView: View {
    @Environment(AppStore.self) private var store
    @State private var loading = true
    @State private var error: String?
    @State private var changing: String?

    var body: some View {
        List {
            if loading { ProgressView() }
            if let error {
                Text(error).foregroundStyle(.red)
                Button(L("common.retry")) { Task { await load() } }
            }
            if !loading && error == nil && store.blockedUserIds.isEmpty { Text(L("safety.none")).foregroundStyle(Theme.textSecondary) }
            ForEach(store.blockedUserIds.sorted(), id: \.self) { id in
                HStack {
                    Text(store.data.flatMap { Naming.person($0, id)?.name } ?? L("common.participant"))
                    Spacer()
                    Button(L("safety.unblock")) {
                        changing = id
                        Task {
                            do { try await store.setUserBlocked(id, blocked: false) }
                            catch { self.error = L10n.errorText(error) }
                            changing = nil
                        }
                    }.disabled(changing != nil)
                }
            }
        }
        .navigationTitle(L("safety.blockedUsers"))
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        loading = true
        error = nil
        do { try await store.loadBlockedUsers() } catch { self.error = L10n.errorText(error) }
        loading = false
    }
}

/// «Al entrar aceptas los Términos y la Política de privacidad», con sus enlaces. No hay nada que marcar.
struct LegalNote: View {
    var key: String
    var body: some View {
        let es = L10n.lang == "es"
        let text = L(key, ["terms": "[\(L("safety.termsShort"))](\(AppConfig.website)\(es ? "/terminos/" : "/en/terms/"))",
                           "privacy": "[\(L("safety.privacy"))](\(AppConfig.website)\(es ? "/privacidad/" : "/en/privacy/"))"])
        Text((try? AttributedString(markdown: text)) ?? AttributedString(text)).accessibilityIdentifier(key)
    }
}

/// Las normas, una sola vez y justo al crear la cuenta. Antes eran un interruptor arriba del formulario, también al
/// entrar, que dejaba apagados los botones de Apple, Google y Microsoft (pedido del 22-dic-2026).
struct LegalConsentSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var height: CGFloat = 340
    var accept: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(L("safety.beforeTitle")).font(.title2.weight(.bold)).accessibilityAddTraits(.isHeader)
            Text(L("safety.rulesSummary")).foregroundStyle(Theme.textSecondary)
            LegalNote(key: "auth.legalSignup")
            VStack(spacing: 4) {
                Button(L("safety.acceptContinue")) { accept(); dismiss() }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("signup.acceptContinue")
                Button(L("common.cancel")) { dismiss() }
                    .fontWeight(.semibold)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .accessibilityIdentifier("signup.acceptCancel")
            }
            .padding(.top, 4)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 24)
        .padding(.top, 28)
        .padding(.bottom, 8)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(Theme.background.ignoresSafeArea())
        .presentationDetents([.height(height)])
        .presentationDragIndicator(.visible)
    }
}

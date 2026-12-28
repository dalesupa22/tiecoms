import SwiftUI

struct AuthFlowView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            LoginView()
                .navigationDestination(isPresented: $store.showSignup) { SignupView(orgToken: store.signupOrgToken) }
        }
    }
}

private struct FieldLabel: View {
    var text: String
    var body: some View {
        Text(text).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textSecondary)
    }
}

struct AuthField: View {
    var label: String
    @Binding var text: String
    var secure = false
    var content: UITextContentType?
    var keyboard: UIKeyboardType = .default
    var identifier: String
    var hint: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            FieldLabel(text: label)
            Group {
                if secure { SecureField("", text: $text) } else { TextField("", text: $text) }
            }
            .textContentType(content)
            .keyboardType(keyboard)
            .textInputAutocapitalization(keyboard == .emailAddress || secure ? .never : .words)
            .autocorrectionDisabled(keyboard == .emailAddress || secure)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .background(RoundedRectangle(cornerRadius: 12).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.textSecondary.opacity(0.3)))
            .accessibilityLabel(label)
            .accessibilityHint(hint ?? "")
            .accessibilityIdentifier(identifier)
            if let hint { Text(hint).font(.footnote).foregroundStyle(Theme.textSecondary) }
        }
    }
}

struct ErrorBanner: View {
    var text: String
    var body: some View {
        Label(text, systemImage: "exclamationmark.triangle.fill")
            .font(.subheadline)
            .foregroundStyle(Color(light: 0x9B1C1C, dark: 0xFFB4AB))
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 12).fill(Color(light: 0xFDECEC, dark: 0x3B1D1D)))
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isStaticText)
            .accessibilityIdentifier("auth.error")
    }
}

struct LoginView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var showServer = false
    @State private var ssoBusy: SSOProvider?

    var body: some View {
        @Bindable var store = store
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack { Spacer(); logo; Spacer() }.padding(.top, 8)
                Text(L("brand.tagline")).font(.body).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                AppleSignInButton(enabled: !busy && ssoBusy == nil && !store.appleSignInBusy,
                                  identifier: "login.sso.apple", action: apple)
                    .disabled(busy || ssoBusy != nil || store.appleSignInBusy)
                    .id(colorScheme)
                    .frame(height: 50)
                if store.appleSignInBusy { ProgressView(L("common.wait")) }
                ForEach(SSOProvider.allCases) { provider in
                    Button { sso(provider) } label: {
                        HStack(spacing: 10) {
                            if ssoBusy == provider { ProgressView().controlSize(.small) }
                            Text(provider.label).font(.headline)
                        }
                        .foregroundStyle(Theme.textPrimary)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(RoundedRectangle(cornerRadius: 14).fill(Theme.surface))
                        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.textSecondary.opacity(0.35)))
                    }
                    .disabled(busy || ssoBusy != nil || store.appleSignInBusy)
                    .accessibilityIdentifier("login.sso.\(provider.rawValue)")
                }
                HStack(spacing: 10) {
                    Rectangle().fill(Theme.textSecondary.opacity(0.3)).frame(height: 1)
                    Text(L("auth.orEmail")).font(.footnote).foregroundStyle(Theme.textSecondary)
                    Rectangle().fill(Theme.textSecondary.opacity(0.3)).frame(height: 1)
                }
                .accessibilityHidden(true)
                AuthField(label: L("auth.email"), text: $email, content: .username, keyboard: .emailAddress, identifier: "login.email")
                AuthField(label: L("auth.password"), text: $password, secure: true, content: .password, identifier: "login.password")
                // Solo si el servidor manda correos; se cambia en la web, en el navegador del teléfono.
                if store.signupOptions?.mail == true, let url = MediaURL.absolute("/clave") {
                    Link(L("auth.forgot"), destination: url)
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .trailing)
                        .padding(.vertical, -10)
                        .accessibilityIdentifier("login.forgot")
                }
                if let error { ErrorBanner(text: error) }
                Button(action: submit) { Text(busy ? L("common.wait") : L("auth.login")) }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(busy || ssoBusy != nil || store.appleSignInBusy || email.isEmpty || password.isEmpty)
                    .accessibilityIdentifier("login.submit")
                VStack(spacing: 4) {
                    Text(L("auth.noAccount")).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                    Button(L("auth.createAccount")) { store.signupOrgToken = nil; store.showSignup = true }
                        .disabled(busy || ssoBusy != nil || store.appleSignInBusy)
                        .fontWeight(.semibold)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("login.createAccount")
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity)
                LegalNote(key: "auth.legalLogin")
                    .font(.footnote).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }
            .padding(20)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .sheet(isPresented: $showServer) { ServerSettingsView() }
        .onSubmit(submit)
        .task { await store.loadSignupOptions() }
    }

    @ViewBuilder private var logo: some View {
        #if DEBUG
        LogoView(width: 230)
            .onLongPressGesture(minimumDuration: 1.2) { showServer = true }
            .accessibilityAction(named: Text(L("debug.server"))) { showServer = true }
        #else
        LogoView(width: 230)
        #endif
    }

    private func apple() {
        guard !busy, ssoBusy == nil, !store.appleSignInBusy else { return }
        error = nil
        Task {
            do { try await store.loginWithApple() }
            catch { self.error = appleErrorText(error) }
        }
    }

    private func sso(_ provider: SSOProvider) {
        guard !busy, ssoBusy == nil, !store.appleSignInBusy else { return }
        ssoBusy = provider
        error = nil
        Task {
            do {
                try await store.loginWithSSO(provider)
            } catch SSOError.provider(let code, let message) {
                self.error = L10n.codeText(code, message: message)
            } catch SSOError.couldNotStart {
                self.error = L("err.sso_failed")
            } catch {
                self.error = L10n.errorText(error)
            }
            ssoBusy = nil
        }
    }

    private func submit() {
        guard !busy, ssoBusy == nil, !store.appleSignInBusy, !email.isEmpty, !password.isEmpty else { return }
        busy = true
        error = nil
        Task {
            do { try await store.login(email: email, password: password) } catch { self.error = L10n.errorText(error) }
            busy = false
        }
    }
}

struct SignupView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    var orgToken: String?
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var orgName = ""
    @State private var title = ""
    @State private var orgInvite: OrgInvitationPreviewDTO?
    /// La invitación a un grupo o a una comunidad desde la que viene.
    @State private var invite: InvitationPreviewDTO?
    /// Todavía no se sabe qué necesita: así no aparece un formulario que después cambia.
    @State private var asking = true
    /// El servidor mandó un enlace a su correo: la cuenta nace cuando lo abra.
    @State private var sent: MailSent?
    @State private var error: String?
    @State private var busy = false
    @State private var ssoBusy: SSOProvider?
    @State private var acceptedTerms = false
    @State private var showTerms = false
    @State private var afterAccept: (() -> Void)?

    /// Toda forma de crear la cuenta pasa por aquí: la primera vez muestra las normas y sigue solo si las acepta.
    private func afterTerms(_ next: @escaping () -> Void) {
        if acceptedTerms { next(); return }
        afterAccept = next
        showTerms = true
    }

    private func apple() {
        guard !locked, companyReady else { return }
        error = nil
        afterTerms { Task { await enter { try await store.loginWithApple(orgInviteToken: orgToken, orgName: company) } } }
    }

    private func sso(_ provider: SSOProvider) {
        guard !locked, companyReady else { return }
        error = nil
        afterTerms {
            ssoBusy = provider
            Task {
                await enter { try await store.loginWithSSO(provider, orgInviteToken: orgToken, orgName: company) }
                ssoBusy = nil
            }
        }
    }

    private func submit() {
        guard canSubmit else { return }
        error = nil
        afterTerms {
            busy = true
            Task {
                await enter {
                    try await store.signup(name: name.trimmingCharacters(in: .whitespaces), email: email, password: password,
                                           orgName: company, orgInviteToken: orgToken, title: title.trimmingCharacters(in: .whitespaces))
                }
                busy = false
            }
        }
    }

    /// Crear la cuenta desde una invitación es aceptarla: al entrar, la app ya queda en ese grupo.
    private func enter(_ go: () async throws -> Void) async {
        store.joinOnEntry = guest == nil ? nil : store.waitingInvite
        defer { store.joinOnEntry = nil }
        do { try await go() }
        catch let e as ApiRequestError where e.code == "email_confirm_sent" {
            sent = MailSent(email: email.trimmingCharacters(in: .whitespacesAndNewlines), org: e.joinOrg ?? e.orgName, chooses: e.joinOrg != nil)
        }
        catch SSOError.provider(let code, let message) { error = L10n.codeText(code, message: message) }
        catch SSOError.couldNotStart { error = L("err.sso_failed") }
        catch { self.error = appleErrorText(error) }
    }

    private var joining: Bool { orgToken != nil }
    private var guest: InvitationPreviewDTO? { invite?.valid == true ? invite : nil }
    private var way: SignupWay? { joining ? .team : guest?.way }
    private var invited: Bool { way != nil }
    private var doors: SignupDoors { SignupDoors(store.signupOptions, way) }
    /// Un servidor anterior exige el nombre de la empresa; el de ahora lo deja opcional y a quien viene invitado no se lo pide.
    private var needsCompany: Bool { store.signupOptions == nil && !joining }
    private var typedCompany: String { orgName.trimmingCharacters(in: .whitespaces) }
    private var company: String? { typedCompany.isEmpty || (invited && !needsCompany) ? nil : typedCompany }
    private var companyReady: Bool {
        if needsCompany, typedCompany.count < 2 { error = L("auth.ssoNeedsCompany"); return false }
        return true
    }
    /// La invitación es para una dirección: con otra no entra.
    private var forEmail: String? { joining ? orgInvite?.email : guest?.email }
    private var locked: Bool { busy || ssoBusy != nil || store.appleSignInBusy || (joining && orgInvite?.valid == false) }
    private var canSubmit: Bool {
        !locked && name.trimmingCharacters(in: .whitespaces).count >= 2 && email.contains("@") && password.count >= 10
            && (!needsCompany || typedCompany.count >= 2)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack { Spacer(); LogoView(width: 160); Spacer() }
                if let sent {
                    MailSentView(sent: sent) { self.sent = nil }
                } else if asking {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 160)
                } else {
                    arrival
                    if doors.closed { if let error { ErrorBanner(text: error) } } else { form }
                    if way == .account {
                        Button(L("auth.login")) { store.showSignup = false }.buttonStyle(PrimaryButtonStyle()).accessibilityIdentifier("signup.login")
                    }
                    if store.signupOptions != nil, !invited { InviteCodeEntry(open: doors.closed) }
                }
            }
            .padding(20)
            .frame(maxWidth: 480)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle(L("auth.createAccount"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showTerms, onDismiss: {
            let next = afterAccept
            afterAccept = nil
            if acceptedTerms { next?() }
        }) { LegalConsentSheet { acceptedTerms = true } }
        // Mientras la invitación está encima no se sabe si va a crear la cuenta con ella; al cerrarse, sí.
        .task(id: [orgToken, store.inviteToken == nil ? store.waitingInvite : nil]) { await look() }
    }

    /// Con qué llega: la empresa o el grupo al que lo invitan y quién lo invita. Por su lado, qué correo sirve.
    @ViewBuilder private var arrival: some View {
        if joining {
            if let inv = orgInvite {
                ArrivalCard(title: L("auth.joining", ["org": inv.orgName]),
                            text: !inv.valid ? L("auth.inviteInvalid") : [L("auth.joiningBy", ["name": inv.invitedByName]),
                                inv.groupNames.isEmpty ? nil : L("auth.joiningGroups", ["groups": inv.groupNames.joined(separator: ", ")])].compactMap { $0 }.joined(separator: " "),
                            proof: inv.valid ? inv.proof : nil)
                    .accessibilityIdentifier("signup.joining")
            }
        } else if let inv = guest {
            let from = filled(inv.invitedByOrg).flatMap { $0 == inv.invitedByName ? nil : " (\($0))" } ?? ""
            ArrivalCard(title: inv.target, text: way == .account ? L("signup.accountOnly", ["name": inv.invitedByName])
                            : L("signup.invitedBy", ["name": inv.invitedByName, "org": from]), proof: inv.proof)
                .accessibilityIdentifier("signup.invited")
        } else if let o = store.signupOptions {
            VStack(alignment: .leading, spacing: 4) {
                if doors.closed { Text(L("signup.closedTitle")).font(.title3.weight(.bold)).accessibilityAddTraits(.isHeader) }
                Text(L(doors.closed ? "signup.closed" : o.mode == "corporate" ? (doors.form ? "signup.alone" : "signup.aloneSso") : "signup.any", ["how": o.ssoNames]))
                    .foregroundStyle(Theme.textSecondary)
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("signup.about")
        }
    }

    @ViewBuilder private var form: some View {
        if needsCompany {
            AuthField(label: L("auth.company"), text: $orgName, content: .organizationName, identifier: "signup.company")
        }
        AppleSignInButton(signingUp: true, enabled: !locked, identifier: "signup.sso.apple", action: apple)
            .disabled(locked)
            .id(colorScheme)
            .frame(height: 50)
        if store.appleSignInBusy { ProgressView(L("common.wait")) }
        ForEach(SSOProvider.allCases.filter(doors.allows)) { provider in
            Button { sso(provider) } label: {
                HStack(spacing: 10) {
                    if ssoBusy == provider { ProgressView().controlSize(.small) }
                    Text(provider.label).font(.headline)
                }
                .foregroundStyle(Theme.textPrimary)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .frame(maxWidth: .infinity, minHeight: 50)
                .background(RoundedRectangle(cornerRadius: 14).fill(Theme.surface))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.textSecondary.opacity(0.35)))
            }
            .disabled(locked)
            .accessibilityIdentifier("signup.sso.\(provider.rawValue)")
        }
        if doors.form {
            Text(L("auth.orEmail")).font(.footnote).foregroundStyle(Theme.textSecondary).frame(maxWidth: .infinity)
            AuthField(label: L("auth.name"), text: $name, content: .name, identifier: "signup.name")
            AuthField(label: L(way == .work || (!invited && store.signupOptions?.mode == "corporate") ? "signup.workEmail" : "auth.email"),
                      text: $email, content: .username, keyboard: .emailAddress, identifier: "signup.email",
                      hint: forEmail != nil ? L("signup.forEmail") : way == .many ? L("signup.anyMail") : way == .work ? L("signup.workLink") : nil)
                .disabled(forEmail != nil)
            AuthField(label: L("auth.password"), text: $password, secure: true, content: .newPassword, identifier: "signup.password", hint: L("auth.passwordHint"))
            // Lo opcional va al final: con nombre, correo y contraseña ya puede entrar.
            if !needsCompany, !invited {
                AuthField(label: L("signup.company"), text: $orgName, content: .organizationName, identifier: "signup.company", hint: L("signup.companyHint"))
            }
            AuthField(label: L("auth.title"), text: $title, content: .jobTitle, identifier: "signup.title")
        }
        if let error { ErrorBanner(text: error) }
        if doors.form {
            Button(action: submit) { Text(busy ? L("common.wait") : invited ? L("auth.signupJoin") : L("auth.signup")) }
                .buttonStyle(PrimaryButtonStyle())
                .disabled(!canSubmit)
                .accessibilityIdentifier("signup.submit")
        }
    }

    private func look() async {
        invite = nil
        orgInvite = nil
        asking = true
        // Con mala red no se queda esperando: sale el formulario de siempre y el servidor responde.
        let late = Task { try? await Task.sleep(for: .seconds(4)); if !Task.isCancelled { asking = false } }
        defer { late.cancel(); asking = false }
        async let options: Void = store.loadSignupOptions()
        do {
            if let orgToken {
                let p = try await store.previewOrgInvitation(orgToken)
                orgInvite = p
                if let e = p.email, p.valid || email.isEmpty { email = e }
            } else if let token = store.waitingInvite {
                let p = try await store.previewInvitation(token)
                // La del equipo de una empresa tiene su propio registro, que entra sin confirmar el correo.
                if p.valid, p.isTeam { store.rememberAfterLogin(nil); store.signupOrgToken = token; return }
                invite = p
                if !p.valid { error = L("signup.dead") } else if let e = p.email { email = e }
            }
        } catch let e as ApiRequestError where e.status == 404 && orgToken == nil { error = L("signup.dead") }
        catch is CancellationError {}
        catch { self.error = L10n.errorText(error) }
        await options
    }
}

/// Debajo de quien invita: si su empresa comprobó su dominio.
struct OrgProofLine: View {
    var proof: OrgProof?
    var body: some View {
        if let proof {
            let text = proof.domain.map { L("org.proven", ["org": proof.org, "domain": $0]) } ?? L("org.unproven", ["org": proof.org])
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Image(systemName: proof.domain == nil ? "info.circle" : "checkmark.circle.fill").accessibilityHidden(true)
                Text(verbatim: text).accessibilityIdentifier("invite.proof")
            }
            .font(.footnote)
            .foregroundStyle(proof.domain == nil ? Theme.textSecondary : Color(light: 0x14653F, dark: 0x7FD6A6))
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct ArrivalCard: View {
    var title: String
    var text: String
    var proof: OrgProof?
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.headline)
            Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
            OrgProofLine(proof: proof).padding(.top, 2)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(RoundedRectangle(cornerRadius: 12).fill(Theme.surface))
        .accessibilityElement(children: .combine)
    }
}

/// `chooses`: ya hay una empresa con ese dominio; al abrir el enlace escoge si entra con ella o a su nombre.
struct MailSent: Equatable { var email: String; var org: String?; var chooses = false }

/// «Revisa tu correo»: no es un error, falta abrir el enlace que confirma la dirección.
private struct MailSentView: View {
    @Environment(AppStore.self) private var store
    var sent: MailSent
    var change: () -> Void
    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: "envelope.badge").font(.system(size: 44)).foregroundStyle(Theme.accentText).accessibilityHidden(true)
            Text(L("confirm.checkTitle")).font(.title2.weight(.bold)).accessibilityAddTraits(.isHeader)
            Text(sent.org.map { L(sent.chooses ? "confirm.checkChoose" : "confirm.checkJoin", ["email": sent.email, "org": $0]) } ?? L("confirm.checkCreate", ["email": sent.email]))
                .accessibilityIdentifier("signup.sent")
            Text(L("confirm.checkSpam")).font(.footnote).foregroundStyle(Theme.textSecondary)
            Button(L("auth.backToLogin")) { store.showSignup = false }.buttonStyle(PrimaryButtonStyle()).accessibilityIdentifier("signup.sent.login")
            Button(L("confirm.changeEmail"), action: change).frame(maxWidth: .infinity, minHeight: 44).accessibilityIdentifier("signup.sent.change")
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .padding(.top, 12)
    }
}

/// A quien le dictaron el código en vez de pasarle el enlace.
private struct InviteCodeEntry: View {
    @Environment(AppStore.self) private var store
    @State private var open: Bool
    @State private var code = ""
    init(open: Bool) { _open = State(initialValue: open) }
    private var ready: Bool { code.filter { $0.isLetter || $0.isNumber }.count >= 8 }
    var body: some View {
        if open {
            VStack(alignment: .leading, spacing: 10) {
                AuthField(label: L("join.label"), text: $code, identifier: "signup.code")
                    .textInputAutocapitalization(.characters)
                    .onSubmit(look)
                Button(L("join.look"), action: look).buttonStyle(QuietButtonStyle()).disabled(!ready).accessibilityIdentifier("signup.code.look")
            }
        } else {
            Button(L("signup.haveCode")) { open = true }
                .font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                .accessibilityIdentifier("signup.haveCode")
        }
    }
    private func look() { if ready { store.inviteToken = code.trimmingCharacters(in: .whitespaces) } }
}

/// Pantalla oculta (solo depuración): cambiar la URL del API.
struct ServerSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var url = Prefs.customAPIURL ?? AppConfig.apiBaseURL.absoluteString

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(AppConfig.defaultAPI, text: $url)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier("debug.url")
                } header: { Text(L("debug.server")) } footer: { Text(L("debug.serverHint")) }
                Section {
                    Button(L("debug.useDefault")) { url = AppConfig.defaultAPI }
                }
            }
            .navigationTitle(L("debug.server"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("common.cancel")) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("common.save")) {
                        Prefs.customAPIURL = url == AppConfig.defaultAPI ? nil : url
                        dismiss()
                    }
                    .disabled(URL(string: url)?.scheme == nil)
                }
            }
        }
    }
}

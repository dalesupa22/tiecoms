import Foundation

/// Quién puede abrir una cuenta hoy (`GET /auth/signup/options`). Un servidor anterior no lo dice: `nil`, todo como antes, y él responde.
struct SignupOptionsDTO: Decodable, Equatable, Sendable {
    /// `open`: cualquiera. `corporate`: con el correo de su empresa; con uno personal, invitado. `invite`: solo invitados.
    var mode = "open"
    /// El servidor manda correos: puede confirmar una dirección y ayudar a quien olvidó la contraseña.
    var mail = false
    var google = false, microsoft = false
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        mode = c.v("mode", "open"); mail = c.v("mail", false); google = c.v("google", false); microsoft = c.v("microsoft", false)
    }
    init(mode: String = "open", mail: Bool = false, google: Bool = false, microsoft: Bool = false) {
        self.mode = mode; self.mail = mail; self.google = google; self.microsoft = microsoft
    }
    /// Con qué cuentas deja entrar este servidor, para decirlo en una frase: las dos, la que haya, o nada.
    var ssoNames: String { google && microsoft ? L("pw.or") : google ? "Google" : microsoft ? "Microsoft" : "" }
}

/// Con qué llega quien crea su cuenta: el enlace del equipo de una empresa (`team`), una invitación a su correo (`me`) o el enlace de una
/// empresa, que sirve para varias personas (`many`). Lo que alguien hizo a su nombre no le abre la puerta a un correo personal: con
/// un enlace así (`work`) hace falta el de su empresa, y una invitación a un correo personal (`account`) solo le sirve a quien ya tiene cuenta.
enum SignupWay { case team, me, many, work, account }

extension InvitationPreviewDTO {
    var way: SignupWay { isTeam ? .team : workEmailOnly ? (email == nil ? .work : .account) : email == nil ? .many : .me }
}

/// Por dónde puede entrar quien crea su cuenta. La misma regla de la web (`signup.ts`): solo evita llenar un formulario que no
/// lo va a dejar entrar; el que decide es el servidor.
struct SignupDoors: Equatable {
    /// Por su lado no puede: se entra con invitación.
    var closed = false
    /// Con nombre, correo y contraseña. Sin eso, solo con Google o Microsoft: no hay cómo mandar el enlace que confirma el correo.
    var form = true
    var google = true, microsoft = true

    init(_ o: SignupOptionsDTO?, _ way: SignupWay?) {
        if way == .account || (o?.mode == "invite" && way == nil) { (closed, form, google, microsoft) = (true, false, false, false); return }
        guard let o else { return }
        form = o.mode == "open" || o.mail || (way != nil && way != .work)
        google = o.google; microsoft = o.microsoft
        closed = !form && !google && !microsoft
    }
    func allows(_ p: SSOProvider) -> Bool { p == .google ? google : microsoft }
}

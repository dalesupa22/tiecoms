import SwiftUI
import UIKit.UIGestureRecognizerSubclass

// El nombre de una empresa que se puede tocar (CH125 · docs/GRUPOS.md, «Tocar una fila de la lista»). La regla está en
// Core/NameTap.swift; aquí, quién mira el dedo y quién responde.

/// Lo que hacen los nombres de una fila: abrir el perfil de esa empresa (o su comunidad), o el chat si el toque no fue claro.
struct RowNames {
    var open: (Company) -> Void
    var chat: () -> Void
}

/// Las letras sin su franja de arriba. No se agranda: lo que queda por fuera es de la fila.
private struct NameZone: Shape {
    func path(in rect: CGRect) -> Path { Path(NameTap.zone(rect)) }
}

extension View {
    /// En una fila que ya abre otra cosa: un toque corto y quieto en las letras abre `company`; cualquier otro, el chat.
    @ViewBuilder func nameTap(_ company: Company, _ names: RowNames?) -> some View {
        if let names { modifier(NameTouch(company: company, names: names)) } else { self }
    }
}

private struct NameTouch: ViewModifier {
    /// Lo que miden las letras. En una clase: medirlas no vuelve a dibujar la fila.
    private final class Letters { var size = CGSize.zero }
    let company: Company
    let names: RowNames
    @State private var letters = Letters()
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGSize.self) { $0.size } action: { [letters] in letters.size = $0 }
            .contentShape(NameZone())
            .onTapGesture { NameTap.opens(TouchWatch.last, at: $0, of: letters.size) ? names.open(company) : names.chat() }
    }
}

/// Una empresa o una comunidad nombrada en una ficha: su cara, su nombre y, al tocarla, su perfil o su página.
struct CompanyChip: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    let company: Company
    /// Como la escribió la persona en su perfil, si es distinto.
    var label: String? = nil
    var body: some View {
        Button { companies?.open(company.id, store) } label: {
            HStack(spacing: 5) {
                CompanyMark(company: company, size: 18)
                Text(label ?? company.name).font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.textSecondary).accessibilityHidden(true)
            }
            .padding(.leading, 3).padding(.trailing, 8).padding(.vertical, 3)
            .background(Capsule().fill(Theme.surface))
            // El dedo tiene 44 pt aunque la etiqueta sea baja.
            .padding(.vertical, 10).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.vertical, -10)
        .accessibilityHint(company.viewLabel)
    }
}

/// Bajo el nombre del chat abierto: con quién es. Cada empresa abre su perfil, y la comunidad, su página; lo demás («+ 2»,
/// el cargo) abre la info del chat, como su nombre.
struct ChatWithLine: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    let pieces: [WhoPiece]
    /// Con más empresas por su nombre: se usa si cabe.
    var wide: [WhoPiece] = []
    var info: () -> Void
    var body: some View {
        if wide.isEmpty || wide == pieces { line(pieces) } else { ViewThatFits(in: .horizontal) { line(wide); line(pieces) } }
    }
    private func line(_ pieces: [WhoPiece]) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(pieces.enumerated()), id: \.offset) { _, piece in
                switch piece {
                // Para VoiceOver ya lo dice el nombre del chat.
                case .text(let text): Text(text).contentShape(Rectangle()).onTapGesture(perform: info).accessibilityHidden(true)
                case .company(let co, let name):
                    Button { companies?.open(co.id, store) } label: {
                        Text(name).padding(.bottom, 6).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.bottom, -6)
                    // Lo último que se mira antes de enviar: si no cabe todo, se recorta el cargo y no la empresa.
                    .layoutPriority(1)
                    .accessibilityLabel(co.name).accessibilityHint(co.viewLabel)
                    .accessibilityIdentifier("chat.header.company.\(co.id)")
                }
            }
        }
        .font(.caption2).foregroundStyle(Theme.textSecondary).lineLimit(1).truncationMode(.tail)
    }
}

/// Nunca más ancho que `width`, aunque pregunten por su tamaño ideal: en la barra de arriba, `frame(maxWidth:)` deja que lo de
/// adentro se salga y quede debajo de los botones.
struct NoWider: Layout {
    var width: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(.init(width: min(proposal.width ?? width, width), height: proposal.height)) ?? .zero
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: .init(width: min(bounds.width, width), height: bounds.height))
    }
}

/// Mira el dedo sin meterse: no reconoce nada, no retrasa ni cancela ningún toque, y por eso ni deslizar la lista ni los gestos
/// de una fila se enteran de que está. Solo guarda cuánto duró el último toque y cuánto se movió.
final class TouchWatch: UIGestureRecognizer, UIGestureRecognizerDelegate {
    private static var down: TimeInterval?
    private static var up: TimeInterval?
    private static var from = CGPoint.zero
    private static var moved: CGFloat = 0
    private weak var finger: UITouch?

    /// El último toque. Si la pantalla responde antes de que aquí llegue el final, cuenta hasta ahora.
    static var last: NameTap.Touch? {
        down.map { NameTap.Touch(seconds: (up ?? ProcessInfo.processInfo.systemUptime) - $0, moved: moved) }
    }

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        delegate = self
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        // Un segundo dedo: ya no es un toque.
        guard finger == nil, touches.count == 1, let t = touches.first else { Self.moved = .infinity; return }
        finger = t
        Self.down = t.timestamp; Self.up = nil; Self.moved = 0; Self.from = t.location(in: nil)
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = finger, touches.contains(t) else { return }
        let p = t.location(in: nil)
        Self.moved = max(Self.moved, hypot(p.x - Self.from.x, p.y - Self.from.y))
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lift(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { Self.moved = .infinity; lift(touches) }
    private func lift(_ touches: Set<UITouch>) {
        guard let t = finger, touches.contains(t) else { return }
        Self.up = t.timestamp
        state = .failed
    }
    override func reset() { finger = nil }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

/// Pone el que mira en la ventana de la app, una sola vez.
struct TouchWatcher: UIViewRepresentable {
    final class Post: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let window, window.gestureRecognizers?.contains(where: { $0 is TouchWatch }) != true else { return }
            window.addGestureRecognizer(TouchWatch())
        }
    }
    func makeUIView(context: Context) -> Post {
        let v = Post()
        v.isUserInteractionEnabled = false
        v.isAccessibilityElement = false
        return v
    }
    func updateUIView(_ v: Post, context: Context) {}
}

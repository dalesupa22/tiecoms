import SwiftUI

/// «Responder por mí», encima de la caja: a quién se le contesta, los borradores y todo lo que puede pasar (espera,
/// permiso, fallo), sin salir del chat. Los borradores son siempre de UN mensaje: si llega otro, se dice.
struct GgReplyState: Equatable {
    struct Target: Equatable {
        var id: String
        var author: String
        var text: String
        /// Lo eligió la persona (está respondiendo a ese mensaje); si no, es el último de otra persona.
        var chosen = false
    }
    var open = false
    /// El mensaje de estos borradores.
    var to: Target?
    var drafts: [GgDraft]?
    var busy = false
    var error: String?
    var needConsent = false
    /// Tono de la última petición («Reintentar» repite la misma).
    var tone: String?
    /// Cada petición; una respuesta que llega tarde no pisa a la siguiente.
    var turn = 0

    /// ¿Hay que pedirlos al abrir? La primera vez, si falló o si ahora tocaría responder otro mensaje.
    func stale(for now: Target?) -> Bool { !busy && (drafts == nil || error != nil || isOld(now)) }
    /// Los borradores que se ven son de otro mensaje.
    func isOld(_ now: Target?) -> Bool { now != nil && drafts != nil && now?.id != to?.id }
}

struct GgReplyPanel: View {
    let state: GgReplyState
    /// El mensaje que tocaría responder ahora.
    let now: GgReplyState.Target?
    /// Con el teclado abierto ocupa menos, para no tapar la conversación.
    var compact = false
    var onPick: (GgDraft) -> Void
    var onLoad: (_ tone: String?) -> Void
    var onConsent: () -> Void
    var onClose: () -> Void
    @State private var slow = false
    /// Cuánto se espera antes de avisar que está tardando.
    static let slowAfter: Duration = .seconds(12)

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            head
            // Con el teclado abierto o letra grande no siempre cabe: ahí se desplaza por dentro.
            AtMost(height: compact ? 190 : 300) {
                ViewThatFits(in: .vertical) { content; ScrollView { content }.scrollBounceBehavior(.basedOnSize) }
            }
            // Fuera del desplazamiento: el botón se ve siempre, por largo que sea el texto.
            if state.needConsent {
                Button(L("ai.consentAllow"), action: onConsent).primaryProminent().controlSize(.regular).accessibilityIdentifier("gg.reply.allow")
            }
        }
        .padding(12)
        .modifier(GgGlass())
        .padding(.horizontal, 10).padding(.top, 6)
        .task(id: state.busy ? state.turn : -1) {
            slow = false
            guard state.busy else { return }
            try? await Task.sleep(for: Self.slowAfter)
            if !Task.isCancelled { withAnimation { slow = true } }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("gg.reply.panel")
    }

    private var head: some View {
        HStack(spacing: 8) {
            GgMarkButton(size: 24)
            VStack(alignment: .leading, spacing: 1) {
                Text(L("ggs.replyForMe")).font(.footnote.weight(.bold)).foregroundStyle(Theme.textPrimary)
                if let to = state.to ?? now {
                    Text("\(L("ggs.replyTo", ["name": to.author])): \(to.text)").font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1)
                        .accessibilityIdentifier("gg.reply.to")
                }
            }
            Spacer(minLength: 4)
            Button(action: onClose) {
                Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(Theme.textSecondary).frame(width: 36, height: 36).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(L("common.close")).accessibilityIdentifier("gg.reply.close")
        }
    }

    @ViewBuilder private var content: some View {
        VStack(alignment: .leading, spacing: 8) {
            if state.needConsent {
                Text(L("ai.consentBody")).font(.footnote).foregroundStyle(Theme.textSecondary)
            } else if state.busy {
                ForEach([0.72, 0.94, 0.86], id: \.self) { w in skeleton(w) }
                if slow { Text(L("ggs.slow")).font(.caption).foregroundStyle(Theme.textSecondary).accessibilityIdentifier("gg.reply.slow") }
            } else if let error = state.error {
                HStack(spacing: 8) {
                    Text(error).font(.footnote).foregroundStyle(Theme.textPrimary)
                    Spacer(minLength: 4)
                    Button(L("common.retry")) { onLoad(state.tone) }.font(.footnote.weight(.semibold)).buttonStyle(.bordered).accessibilityIdentifier("gg.reply.retry")
                }
            } else if let drafts = state.drafts {
                if state.isOld(now), let now {
                    Button { onLoad(nil) } label: {
                        Label(L(now.chosen ? "ggs.replyChosen" : "ggs.replyNewer", ["name": now.author]), systemImage: "arrow.clockwise")
                            .font(.footnote.weight(.semibold)).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 10).padding(.vertical, 8)
                            .background(RoundedRectangle(cornerRadius: 12).fill(Theme.orange.opacity(0.14)))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).foregroundStyle(Theme.accentText).accessibilityIdentifier("gg.reply.newer")
                }
                ForEach(drafts) { card($0) }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) { ForEach(["me", "shorter", "formal", "more"], id: \.self) { tone($0) } }
                }
                Text(L("ggs.replyHint")).font(.caption2).foregroundStyle(Theme.textSecondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func card(_ d: GgDraft) -> some View {
        Button { onPick(d) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(L(d.labelKey)).font(.caption2.weight(.bold)).foregroundStyle(Theme.accentText)
                Text(d.text).font(.subheadline).foregroundStyle(Theme.textPrimary).lineLimit(4).multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.bubbleOther))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("gg.replyBubble.\(d.style)")
    }

    private func tone(_ t: String) -> some View {
        Button { onLoad(t) } label: {
            Text(L("ggs.tone.\(t)")).font(.caption.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                .padding(.horizontal, 11).padding(.vertical, 7)
                .background(Capsule().fill(Theme.textSecondary.opacity(0.13))).contentShape(Capsule())
        }
        .buttonStyle(.plain).accessibilityIdentifier("gg.reply.tone.\(t)")
    }

    private func skeleton(_ width: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Capsule().fill(Theme.textSecondary.opacity(0.22)).frame(width: 56, height: 7)
            Capsule().fill(Theme.textSecondary.opacity(0.22)).frame(height: 9).containerRelativeFrame(.horizontal) { w, _ in max(80, (w - 80) * width) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.bubbleOther.opacity(0.7)))
        .accessibilityHidden(true)
    }
}

/// Ofrece a lo sumo `height` de alto y se queda con lo que el contenido ocupe (`frame(maxHeight:)` se estira siempre).
private struct AtMost: Layout {
    var height: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: min(proposal.height ?? height, height))) ?? .zero
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

/// Vidrio del panel (Liquid Glass en iOS 26; antes, material del sistema).
private struct GgGlass: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        if #available(iOS 26.0, *) { content.glassEffect(.regular, in: shape) } else {
            content.background(.regularMaterial, in: shape).overlay(shape.stroke(Theme.textSecondary.opacity(0.15), lineWidth: 0.5))
        }
    }
}

import CoreGraphics
import Foundation

/// Tocar el nombre de una empresa en una fila de la lista (CH125 · apps/web/src/name-tap.ts; docs/GRUPOS.md, «Tocar una fila»).
///
/// Manda abrir el chat. Solo las letras del nombre abren su perfil, y solo con un toque corto y quieto: un dedo que se queda,
/// que se mueve o que cae pegado al título quería el chat. Ante la duda, el chat.
enum NameTap {
    /// Cuánto duró el dedo abajo y qué tan lejos llegó de donde cayó.
    struct Touch: Equatable { var seconds: TimeInterval; var moved: CGFloat }

    static let longest: TimeInterval = 0.4
    static let farthest: CGFloat = 8
    /// La parte de arriba de las letras, pegada al título, que sigue siendo del chat.
    static let strip: CGFloat = 0.3

    /// ¿Ese toque abre el perfil? `point`: dónde cayó, contado desde la esquina de las letras; el sistema le entrega a un texto
    /// pequeño toques que cayeron cerca, y esos son del chat. `touch` nil: no se alcanzó a ver el dedo, así que el chat.
    static func opens(_ touch: Touch?, at point: CGPoint, of letters: CGSize) -> Bool {
        guard let touch, zone(CGRect(origin: .zero, size: letters)).contains(point) else { return false }
        return touch.seconds >= 0 && touch.seconds < longest && touch.moved < farthest
    }

    /// Lo que responde de las letras: su caja sin la franja de arriba, y nada por fuera de ella.
    static func zone(_ letters: CGRect) -> CGRect {
        CGRect(x: letters.minX, y: letters.minY + letters.height * strip, width: letters.width, height: letters.height * (1 - strip))
    }
}

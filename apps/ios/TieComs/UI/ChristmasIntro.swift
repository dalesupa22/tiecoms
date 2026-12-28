import SwiftUI

/// CH102 Intro navideña (como la web, apps/web/src/seasonal.tsx y seasonal.css): cielo nocturno con estrellas, nieve y
/// luna; Santa cruza en su trineo de derecha a izquierda, sube «Feliz Navidad» y tres pingüinos caminan sobre la nieve.
/// Todo se dibuja aquí (Canvas + TimelineView), sin imágenes. Se cierra sola a los ~6,2 s, al tocar o con «Saltar».
/// Con «Reducir movimiento», escena quieta con el mensaje por ~2,2 s.
/// Comunicados (docs/COMUNICADOS.md): textos, duración, colores del cielo, estrellas, nieve, luna, trineo y pingüinos
/// llegan del panel en `params`; los valores por defecto son la intro de siempre.
struct ChristmasIntroView: View {
    var params: ChristmasParams = .defaults
    var onDone: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var start = Date()
    @State private var leaving = false
    @State private var closed = false

    @State private var appeared = false

    private var still: Bool { reduceMotion }

    var body: some View {
        TimelineView(.animation(paused: still || leaving)) { tl in
            let t = still ? 30 : tl.date.timeIntervalSince(start)
            ZStack(alignment: .topTrailing) {
                Canvas { ctx, size in XmasScene.draw(&ctx, size: size, t: t, still: still, params: params) }
                    .ignoresSafeArea()
                GeometryReader { geo in message(t: t, size: geo.size) }
                    .ignoresSafeArea()
                Button { close() } label: {
                    Text(L("xmas.skip"))
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .background(Capsule().fill(Color.white.opacity(0.08)))
                        .overlay(Capsule().strokeBorder(Color.white.opacity(0.35), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .padding(.top, 12).padding(.trailing, 16)
                .accessibilityIdentifier("xmas.skip")
            }
        }
        .background(Color(css: params.sky[2], fallback: Color(xmasHex: 0x08142B)).ignoresSafeArea())
        .contentShape(Rectangle())
        .onTapGesture { close() }
        .opacity(leaving || !appeared ? 0 : 1)
        .scaleEffect(leaving ? 1.02 : 1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(params.title.text(L10n.lang)). \(params.subtitle.text(L10n.lang))")
        .accessibilityIdentifier("xmas.intro")
        .onAppear { withAnimation(.easeOut(duration: 0.6)) { appeared = true } }
        .task {
            start = Date()
            try? await Task.sleep(for: .seconds(still ? 2.2 : Double(params.durationMs) / 1000))
            close()
        }
    }

    @ViewBuilder private func message(t: Double, size: CGSize) -> some View {
        // Sube a partir de 1,2 s en 0,9 s (cubic-bezier(.2,.8,.2,1)).
        let p = still ? 1 : XmasScene.bezier(min(max((t - 1.2) / 0.9, 0), 1), 0.2, 0.8, 0.2, 1)
        let titleSize = min(max(size.width * 0.07, 36), 64)
        let subSize = min(max(size.width * 0.024, 14), 18)
        VStack(spacing: 10) {
            Text(params.title.text(L10n.lang))
                .font(.system(size: titleSize, weight: .regular, design: .serif))
                .foregroundStyle(.white)
                .shadow(color: Color(red: 1, green: 220 / 255, blue: 140 / 255).opacity(0.45), radius: 12, y: 2)
            Text(params.subtitle.text(L10n.lang))
                .font(.system(size: subSize))
                .foregroundStyle(Color(xmasHex: 0xCFE0FF))
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity)
        .opacity(p)
        .scaleEffect(0.96 + 0.04 * p)
        .offset(y: 14 * (1 - p))
        .position(x: size.width / 2, y: size.height * 0.42 + (titleSize + 10 + subSize * 1.3) / 2)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("xmas.message")
    }

    private func close() {
        guard !closed else { return }
        closed = true
        withAnimation(.easeOut(duration: 0.5)) { leaving = true }
        Task {
            try? await Task.sleep(for: .seconds(0.5))
            onDone()
        }
    }
}

extension Color {
    init(xmasHex v: UInt32, opacity: Double = 1) {
        self.init(.sRGB, red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255, opacity: opacity)
    }
}

// MARK: - Escena

enum XmasScene {
    /// Pseudoaleatorio estable (el mismo de la web): las estrellas y copos quedan siempre en el mismo sitio.
    static func rand(_ seed: Double) -> Double {
        let x = sin(seed * 9301 + 49297) * 233280
        return x - floor(x)
    }

    /// cubic-bezier(x1, y1, x2, y2) de CSS evaluada en `x` (0…1).
    static func bezier(_ x: Double, _ x1: Double, _ y1: Double, _ x2: Double, _ y2: Double) -> Double {
        if x <= 0 { return 0 }
        if x >= 1 { return 1 }
        func c(_ t: Double, _ a: Double, _ b: Double) -> Double { 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t }
        var lo = 0.0, hi = 1.0, t = x
        for _ in 0..<24 {
            t = (lo + hi) / 2
            if c(t, x1, x2) < x { lo = t } else { hi = t }
        }
        return c(t, y1, y2)
    }

    /// Animación «alternate» con ease-in-out: 0 → 1 → 0 cada `2 * period` segundos.
    static func swing(_ t: Double, _ period: Double, delay: Double = 0, reverse: Bool = false) -> Double {
        let ph = max(t - delay, 0) / period
        let k = ph.truncatingRemainder(dividingBy: 2)
        var x = k < 1 ? k : 2 - k
        if reverse { x = 1 - x }
        return 0.5 - 0.5 * cos(.pi * x)
    }

    static func lerp(_ a: Double, _ b: Double, _ p: Double) -> Double { a + (b - a) * p }

    static func draw(_ ctx: inout GraphicsContext, size: CGSize, t: Double, still: Bool, params: ChristmasParams = .defaults) {
        let W = size.width, H = size.height
        sky(&ctx, W, H, colors: params.sky)
        stars(&ctx, W, H, t: t, still: still, count: params.stars)
        if params.moon { moon(&ctx, W, H) }
        flakes(&ctx, W, H, t: t, still: still, count: params.snow)
        if params.sleigh { sleigh(&ctx, W, H, t: t, still: still) }
        ground(&ctx, W, H, t: t, still: still, penguins: params.penguins)
    }

    private static func sky(_ ctx: inout GraphicsContext, _ W: Double, _ H: Double, colors: [String]) {
        // radial-gradient(120% 80% at 50% 0%, #1d3b6b, #0f2347 45%, #08142b)
        var g = ctx
        let rx = 1.2 * W, ry = 0.8 * H
        g.translateBy(x: W / 2, y: 0)
        g.scaleBy(x: 1, y: ry / rx)
        g.fill(Path(CGRect(x: -W, y: -10, width: 2 * W, height: (H + 20) * rx / ry)),
               with: .radialGradient(Gradient(stops: [.init(color: color(colors, 0, 0x1D3B6B), location: 0),
                                                      .init(color: color(colors, 1, 0x0F2347), location: 0.45),
                                                      .init(color: color(colors, 2, 0x08142B), location: 1)]),
                                     center: .zero, startRadius: 0, endRadius: rx))
    }

    private static func color(_ list: [String], _ i: Int, _ fallback: UInt32) -> Color {
        i < list.count ? Color(css: list[i], fallback: Color(xmasHex: fallback)) : Color(xmasHex: fallback)
    }

    private static func stars(_ ctx: inout GraphicsContext, _ W: Double, _ H: Double, t: Double, still: Bool, count: Int) {
        for i in 0..<max(count, 0) {
            let d = Double(i)
            let x = rand(d) * W, y = rand(d + 99) * 0.62 * H
            let s = 0.5 + rand(d + 7) * 1.2
            let k = still ? 0.6 : swing(t + rand(d + 3) * 2.4, 1.2)
            let op = 0.35 + 0.65 * k, sc = 0.8 + 0.35 * k
            var g = ctx
            g.opacity = op
            g.translateBy(x: x, y: y)
            g.scaleBy(x: sc, y: sc)
            let r = s * 2
            var glow = g
            glow.addFilter(.blur(radius: s * 2.5))
            glow.fill(Path(ellipseIn: CGRect(x: -r * 1.4, y: -r * 1.4, width: r * 2.8, height: r * 2.8)), with: .color(.white.opacity(0.7)))
            g.fill(Path(ellipseIn: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r)), with: .color(.white))
            if i % 5 == 4 { // destello en cruz (uno de cada cinco)
                let l = s * 16
                g.fill(Path(roundedRect: CGRect(x: -0.75, y: -l / 2, width: 1.5, height: l), cornerRadius: 0.75), with: .color(.white))
                g.fill(Path(roundedRect: CGRect(x: -l / 2, y: -0.75, width: l, height: 1.5), cornerRadius: 0.75), with: .color(.white))
            }
        }
    }

    private static func moon(_ ctx: inout GraphicsContext, _ W: Double, _ H: Double) {
        let d = 74.0
        let rect = CGRect(x: W - W * 0.12 - d, y: H * 0.09, width: d, height: d)
        let c = CGPoint(x: rect.midX, y: rect.midY)
        ctx.fill(Path(ellipseIn: rect.insetBy(dx: -60, dy: -60)),
                 with: .radialGradient(Gradient(colors: [Color(red: 1, green: 240 / 255, blue: 180 / 255).opacity(0.3), .clear]),
                                       center: c, startRadius: d / 2, endRadius: d / 2 + 60))
        ctx.fill(Path(ellipseIn: rect),
                 with: .radialGradient(Gradient(stops: [.init(color: Color(xmasHex: 0xFFFBE6), location: 0),
                                                        .init(color: Color(xmasHex: 0xF3E3A1), location: 0.6),
                                                        .init(color: Color(xmasHex: 0xE8D27A), location: 1)]),
                                       center: CGPoint(x: rect.minX + d * 0.35, y: rect.minY + d * 0.35), startRadius: 0, endRadius: d * 0.8))
    }

    private static func flakes(_ ctx: inout GraphicsContext, _ W: Double, _ H: Double, t: Double, still: Bool, count: Int) {
        for i in 0..<max(count, 0) {
            let d = Double(i)
            let dur = 5 + rand(d + 11) * 6
            let p = ((t + rand(d + 21) * 8).truncatingRemainder(dividingBy: dur)) / dur
            let z = 2 + rand(d + 17) * 4
            let x = rand(d + 300) * W + p * (rand(d + 5) - 0.5) * 80
            let y = -10 + p * 1.1 * H
            ctx.fill(Path(ellipseIn: CGRect(x: x, y: y, width: z, height: z)), with: .color(.white.opacity(0.85)))
        }
    }

    // MARK: Trineo (svg 340 × 110 de la web, volteado: mira a la izquierda)

    private static let reins = SVGPath.parse("M118 62 C 150 50, 185 52, 210 58")
    private static let deerHead = SVGPath.parse("M40 16 l10 -12 l6 3 l-6 14z")
    private static let antlers = SVGPath.parse("M50 3 l-3 -9 M50 3 l3 -8 M47 -6 l-4 -2 M53 -5 l3 -4")
    private static let legA = SVGPath.parse("M10 30 l-4 12 M18 31 l-1 12")
    private static let legB = SVGPath.parse("M32 30 l4 12 M38 29 l6 11")
    private static let body = SVGPath.parse("M20 58 h86 q16 0 16 -16 v-6 h-10 v6 q0 6 -6 6 h-80z")
    private static let runner = SVGPath.parse("M14 76 h100 q14 0 18 -10")
    private static let struts = SVGPath.parse("M30 60 v14 M96 60 v14")
    private static let beard = SVGPath.parse("M53 22 q9 16 18 0 q-2 10 -9 12 q-7 -2 -9 -12z")
    private static let santaHat = SVGPath.parse("M52 15 q10 -18 24 -4 l-4 2 q-8 -8 -18 4z")
    private static let arm = SVGPath.parse("M76 34 q10 -6 12 -16")

    private static func sleigh(_ ctx: inout GraphicsContext, _ W: Double, _ H: Double, t: Double, still: Bool) {
        // xmas-fly: 5,6 s desde 0,3 s, cubic-bezier(.35,.05,.4,1) por tramo; 0 %: (105vw, 40, -4°) · 50 %: (40vw, -10, 2°) · 100 %: (-380, 30, -3°).
        let width = min(340, 0.46 * W), k = width / 340
        var x: Double, y: Double, rot: Double
        if still {
            x = 0.3 * W; y = 0; rot = 0
        } else {
            let u = (t - 0.3) / 5.6
            if u < 0.5 {
                let e = bezier(max(u, 0) / 0.5, 0.35, 0.05, 0.4, 1)
                x = lerp(1.05 * W, 0.4 * W, e); y = lerp(40, -10, e); rot = lerp(-4, 2, e)
            } else {
                let e = bezier(min((u - 0.5) / 0.5, 1), 0.35, 0.05, 0.4, 1)
                x = lerp(0.4 * W, -380, e); y = lerp(-10, 30, e); rot = lerp(2, -3, e)
            }
            if u >= 1 { return }
        }
        var g = ctx
        g.translateBy(x: x + width / 2, y: 0.18 * H + y + 55 * k)
        g.rotate(by: .degrees(rot))
        g.scaleBy(x: -k, y: k) // scaleX(-1): vuela hacia la izquierda
        g.translateBy(x: -170, y: -55)
        g.addFilter(.shadow(color: .black.opacity(0.35), radius: 7, x: 0, y: 6))
        g.drawLayer { s in drawSleigh(&s, t: still ? 0 : t) }
    }

    private static func drawSleigh(_ s: inout GraphicsContext, t: Double) {
        let brown = Color(xmasHex: 0x8A5A36)
        s.stroke(reins, with: .color(Color(xmasHex: 0x7A4B2A)), lineWidth: 1.6)
        for i in 0..<2 {
            var r = s
            let bob = -4 * swing(t, 0.5, delay: Double(i) * 0.25)
            r.translateBy(x: 200 + Double(i) * 70, y: 38 + Double(i) * 4 + bob)
            r.fill(Path(ellipseIn: CGRect(x: 2, y: 12, width: 44, height: 20)), with: .color(brown))
            r.fill(deerHead, with: .color(brown))
            r.fill(Path(ellipseIn: CGRect(x: 48, y: 2, width: 12, height: 12)), with: .color(brown))
            r.fill(Path(ellipseIn: CGRect(x: 59 - 2.4, y: 9 - 2.4, width: 4.8, height: 4.8)),
                   with: .color(i == 1 ? Color(xmasHex: 0xFF3B30) : Color(xmasHex: 0x3B2414)))
            r.stroke(antlers, with: .color(Color(xmasHex: 0x5A3A20)), style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
            let legStyle = StrokeStyle(lineWidth: 3, lineCap: .round)
            let gallop = lerp(-18, 18, swing(t, 0.35))
            for (leg, origin, sign) in [(legA, CGPoint(x: 12, y: 30), 1.0), (legB, CGPoint(x: 38, y: 29), -1.0)] {
                var l = r
                l.translateBy(x: origin.x, y: origin.y)
                l.rotate(by: .degrees(gallop * sign))
                l.translateBy(x: -origin.x, y: -origin.y)
                l.stroke(leg, with: .color(Color(xmasHex: 0x6B4428)), style: legStyle)
            }
        }
        // Trineo
        s.fill(body, with: .linearGradient(Gradient(colors: [Color(xmasHex: 0xE2473A), Color(xmasHex: 0xA8231A)]),
                                           startPoint: CGPoint(x: 0, y: 36), endPoint: CGPoint(x: 0, y: 58)))
        let gold = Color(xmasHex: 0xD9B45B)
        s.stroke(runner, with: .color(gold), style: StrokeStyle(lineWidth: 4, lineCap: .round))
        s.stroke(struts, with: .color(gold), lineWidth: 3)
        // Santa
        let red = Color(xmasHex: 0xD8352A)
        s.fill(circle(62, 36, 17), with: .color(red))
        s.fill(circle(62, 18, 10), with: .color(Color(xmasHex: 0xF6D2B5)))
        s.fill(beard, with: .color(.white))
        s.fill(santaHat, with: .color(red))
        s.fill(circle(78, 12, 3.4), with: .color(.white))
        s.fill(Path(roundedRect: CGRect(x: 51, y: 13, width: 22, height: 4), cornerRadius: 2), with: .color(.white))
        var a = s // saluda: gira desde el hombro
        a.translateBy(x: 76, y: 34)
        a.rotate(by: .degrees(-25 * swing(t, 0.4)))
        a.translateBy(x: -76, y: -34)
        a.stroke(arm, with: .color(red), style: StrokeStyle(lineWidth: 6, lineCap: .round))
        // Saco de regalos
        s.fill(circle(32, 38, 13), with: .color(Color(xmasHex: 0x6B4D2E)))
        s.fill(Path(roundedRect: CGRect(x: 24, y: 22, width: 10, height: 9), cornerRadius: 1.5), with: .color(Color(xmasHex: 0x2F9E6A)))
        s.fill(Path(roundedRect: CGRect(x: 34, y: 20, width: 9, height: 10), cornerRadius: 1.5), with: .color(Color(xmasHex: 0xF2B632)))
        // Estela de destellos
        for i in 0..<6 {
            let d = Double(i)
            var e = s
            e.opacity = 0.2 + 0.8 * swing(t, 0.6, delay: d * 0.08)
            e.fill(circle(-6 - d * 14, 62 + Double(i % 2) * 6, 2.6 - d * 0.3), with: .color(Color(xmasHex: 0xFFE9A8)))
        }
    }

    private static func circle(_ x: Double, _ y: Double, _ r: Double) -> Path {
        Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
    }

    // MARK: Nieve y pingüinos

    private static let hillBack = SVGPath.parse("M0 70 Q 150 20 300 60 T 600 55 T 900 50 T 1200 60 V120 H0Z")
    private static let hillFront = SVGPath.parse("M0 90 Q 200 55 420 85 T 820 80 T 1200 88 V120 H0Z")

    private static func ground(_ ctx: inout GraphicsContext, _ W: Double, _ H: Double, t: Double, still: Bool, penguins count: Int) {
        let gh = max(0.26 * H, 150)
        let top = H - gh
        let fit = CGAffineTransform(translationX: 0, y: top).scaledBy(x: W / 1200, y: gh / 120)
        ctx.fill(hillBack.applying(fit), with: .color(Color(xmasHex: 0xEEF4FB)))
        ctx.fill(hillFront.applying(fit), with: .color(.white))
        // xmas-walk: 6,2 s lineal desde 0,4 s, de -200 a min(78vw, 900).
        let p = still ? 1 : min(max((t - 0.4) / 6.2, 0), 1)
        let walk = still ? 0.3 * W : lerp(-200, min(0.78 * W, 900), p)
        let baseY = H - gh * 0.08
        let penguins: [(hat: Bool, scarf: Bool, delay: Double, scale: Double)] = [(true, false, 0, 1), (false, true, 0.35, 0.85), (false, false, 0.7, 0.7)]
        for (i, pg) in penguins.prefix(min(max(count, 0), 3)).enumerated() {
            var g = ctx
            // Cada uno ocupa 60 pt (+6 de espacio); se escala desde el centro de abajo.
            g.translateBy(x: walk + Double(i) * 66 + 30, y: baseY)
            g.scaleBy(x: pg.scale, y: pg.scale)
            g.translateBy(x: -30, y: -80)
            drawPenguin(&g, t: still ? 0 : t, hat: pg.hat, scarf: pg.scarf, delay: pg.delay)
        }
    }

    private static let beak = SVGPath.parse("M27 27 l3 4 l3 -4z")
    private static let flipL = SVGPath.parse("M11 42 q-7 12 -3 20 q5 -6 6 -16z")
    private static let flipR = SVGPath.parse("M49 42 q7 12 3 20 q-5 -6 -6 -16z")
    private static let scarfBand = SVGPath.parse("M17 33 q13 7 26 0 v5 q-13 7 -26 0z")
    private static let hat = SVGPath.parse("M17 14 q12 -20 27 -2 l2 3 q-14 -6 -29 -1z")
    private static let hatTip = SVGPath.parse("M42 12 q8 4 6 12")

    private static func drawPenguin(_ g: inout GraphicsContext, t: Double, hat wearsHat: Bool, scarf: Bool, delay: Double) {
        let ink = Color(xmasHex: 0x1F2430), red = Color(xmasHex: 0xD8352A), orange = Color(xmasHex: 0xF59E0B)
        let k = swing(t, 0.42, delay: delay)
        var w = g // se bambolea desde los pies
        w.translateBy(x: 30, y: 74)
        w.rotate(by: .degrees(lerp(-7, 7, k)))
        w.translateBy(x: -30, y: -74)
        w.fill(Path(ellipseIn: CGRect(x: 10, y: 22, width: 40, height: 52)), with: .color(ink))
        w.fill(Path(ellipseIn: CGRect(x: 17, y: 32, width: 26, height: 40)), with: .color(.white))
        w.fill(circle(30, 22, 15), with: .color(ink))
        w.fill(Path(ellipseIn: CGRect(x: 20, y: 16, width: 20, height: 18)), with: .color(.white))
        w.fill(circle(25.5, 22, 2.2), with: .color(ink)); w.fill(circle(34.5, 22, 2.2), with: .color(ink))
        w.fill(circle(26.2, 21.3, 0.7), with: .color(.white)); w.fill(circle(35.2, 21.3, 0.7), with: .color(.white))
        w.fill(beak, with: .color(orange))
        let blush = Color(xmasHex: 0xFFB4B4, opacity: 0.7)
        w.fill(Path(ellipseIn: CGRect(x: 19.4, y: 27.4, width: 5.2, height: 3.2)), with: .color(blush))
        w.fill(Path(ellipseIn: CGRect(x: 35.4, y: 27.4, width: 5.2, height: 3.2)), with: .color(blush))
        for (flip, origin, reverse) in [(flipL, CGPoint(x: 11.5, y: 42), false), (flipR, CGPoint(x: 48.5, y: 42), true)] {
            var f = w
            f.translateBy(x: origin.x, y: origin.y)
            f.rotate(by: .degrees(lerp(-12, 14, swing(t, 0.42, delay: delay, reverse: reverse))))
            f.translateBy(x: -origin.x, y: -origin.y)
            f.fill(flip, with: .color(ink))
        }
        if scarf {
            w.fill(scarfBand, with: .color(red))
            w.fill(Path(roundedRect: CGRect(x: 34, y: 36, width: 6, height: 12), cornerRadius: 2), with: .color(red))
        }
        if wearsHat {
            w.fill(hat, with: .color(red))
            w.stroke(hatTip, with: .color(red), style: StrokeStyle(lineWidth: 5, lineCap: .round))
            w.fill(circle(48, 25, 3.6), with: .color(.white))
            w.fill(Path(roundedRect: CGRect(x: 15, y: 12, width: 30, height: 5), cornerRadius: 2.5), with: .color(.white))
        }
        for (cx, reverse) in [(23.0, false), (37.0, true)] { // patitas
            let lift = -3 * swing(t, 0.42, delay: delay, reverse: reverse)
            g.fill(Path(ellipseIn: CGRect(x: cx - 6, y: 75 - 2.6 + lift, width: 12, height: 5.2)), with: .color(orange))
        }
    }
}

// MARK: - Trazos SVG

/// Lector mínimo de trazos SVG (M L H V C Q T Z, absolutos y relativos) para copiar los dibujos de la web tal cual.
enum SVGPath {
    static func parse(_ d: String) -> Path {
        var tokens: [String] = []
        var num = ""
        func flush() { if !num.isEmpty { tokens.append(num); num = "" } }
        for ch in d {
            if ch.isLetter && ch != "e" { flush(); tokens.append(String(ch)) }
            else if ch == "-" { flush(); num = "-" }
            else if ch == "," || ch == " " || ch == "\n" { flush() }
            else if ch == "." && num.contains(".") { flush(); num = "." }
            else { num.append(ch) }
        }
        flush()
        var p = Path()
        var i = 0, cmd: Character = "M"
        var cur = CGPoint.zero, startPt = CGPoint.zero, lastCtrl: CGPoint?
        func n() -> Double { defer { i += 1 }; return Double(tokens[i]) ?? 0 }
        while i < tokens.count {
            if let c = tokens[i].first, c.isLetter { cmd = c; i += 1; if c == "Z" || c == "z" { p.closeSubpath(); cur = startPt; lastCtrl = nil; continue } }
            let rel = cmd.isLowercase
            let o = rel ? cur : .zero
            switch cmd.uppercased() {
            case "M":
                cur = CGPoint(x: o.x + n(), y: o.y + n()); startPt = cur; p.move(to: cur)
                cmd = rel ? "l" : "L"; lastCtrl = nil
            case "L":
                cur = CGPoint(x: o.x + n(), y: o.y + n()); p.addLine(to: cur); lastCtrl = nil
            case "H":
                cur = CGPoint(x: (rel ? cur.x : 0) + n(), y: cur.y); p.addLine(to: cur); lastCtrl = nil
            case "V":
                cur = CGPoint(x: cur.x, y: (rel ? cur.y : 0) + n()); p.addLine(to: cur); lastCtrl = nil
            case "C":
                let c1 = CGPoint(x: o.x + n(), y: o.y + n()), c2 = CGPoint(x: o.x + n(), y: o.y + n())
                cur = CGPoint(x: o.x + n(), y: o.y + n()); p.addCurve(to: cur, control1: c1, control2: c2); lastCtrl = nil
            case "Q":
                let c = CGPoint(x: o.x + n(), y: o.y + n())
                cur = CGPoint(x: o.x + n(), y: o.y + n()); p.addQuadCurve(to: cur, control: c); lastCtrl = c
            case "T":
                let c = lastCtrl.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
                cur = CGPoint(x: o.x + n(), y: o.y + n()); p.addQuadCurve(to: cur, control: c); lastCtrl = c
            default:
                i += 1
            }
        }
        return p
    }
}

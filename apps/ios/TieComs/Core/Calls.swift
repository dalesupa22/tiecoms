import AVFoundation
import AudioToolbox
import CallKit
import Foundation
import Observation
import UIKit
import UserNotifications

// Llamadas de voz y video con Amazon Chime SDK (docs/LLAMADAS.md). Paridad con apps/web/src/call.ts y screens/Call.tsx:
// - el API crea la reunión y el attendee; aquí solo se conecta el audio y el video (CallMedia);
// - latido cada 30 s (si responde 409 not_in_call, la llamada se cierra);
// - transcripción: el SDK entrega frases parciales (subtítulos) y finales; las finales van al API en lotes cada ~3 s.

// MARK: - DTOs

/// Lo que se pasa tal cual al SDK: `meeting.Meeting` (CreateMeeting) y `attendee.Attendee` (CreateAttendee, con JoinToken).
/// No se guarda ni se reenvía.
struct CallJoinDTO: Decodable, Sendable {
    struct MediaPlacement: Decodable, Equatable, Sendable {
        var audioHostUrl: String
        var audioFallbackUrl: String
        var signalingUrl: String
        var turnControlUrl: String
        var eventIngestionUrl: String?
        init(from decoder: Decoder) throws {
            let c = try container(decoder)
            audioHostUrl = c.v("AudioHostUrl", "")
            audioFallbackUrl = c.v("AudioFallbackUrl", "")
            signalingUrl = c.v("SignalingUrl", "")
            turnControlUrl = c.v("TurnControlUrl", "")
            eventIngestionUrl = c.o("EventIngestionUrl")
        }
    }
    struct Meeting: Decodable, Equatable, Sendable {
        var meetingId: String
        var externalMeetingId: String?
        var mediaRegion: String
        var mediaPlacement: MediaPlacement
        /// MeetingFeatures.Video.MaxResolution ("HD", "FHD", "None"), si viene.
        var videoMaxResolution: String?
        init(from decoder: Decoder) throws {
            let c = try container(decoder)
            meetingId = c.v("MeetingId", "")
            externalMeetingId = c.o("ExternalMeetingId")
            mediaRegion = c.v("MediaRegion", "us-east-1")
            mediaPlacement = try c.decode(MediaPlacement.self, forKey: AnyKey("MediaPlacement"))
            let features = try? c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("MeetingFeatures"))
            let video = features.flatMap { try? $0.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("Video")) }
            videoMaxResolution = video?.o("MaxResolution")
        }
    }
    struct Attendee: Decodable, Equatable, Sendable {
        var attendeeId: String
        var externalUserId: String
        var joinToken: String
        init(from decoder: Decoder) throws {
            let c = try container(decoder)
            attendeeId = c.v("AttendeeId", "")
            externalUserId = c.v("ExternalUserId", "")
            joinToken = c.v("JoinToken", "")
        }
    }

    var call: CallDTO
    var meeting: Meeting
    var attendee: Attendee

    /// Proveedor falso del API (CALLS_PROVIDER=fake): no hay servidor de medios al que conectarse.
    var isFake: Bool { meeting.meetingId.hasPrefix("fake-") || meeting.mediaPlacement.audioHostUrl.contains("fake.invalid") }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        call = try c.decode(CallDTO.self, forKey: AnyKey("call"))
        (meeting, attendee) = try Self.media(c)
    }

    init(call: CallDTO, meeting: Meeting, attendee: Attendee) { self.call = call; self.meeting = meeting; self.attendee = attendee }

    /// `meeting.Meeting` y `attendee.Attendee` (iguales en la llamada normal y en la de invitado).
    static func media(_ c: KeyedDecodingContainer<AnyKey>) throws -> (Meeting, Attendee) {
        let m = try c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("meeting"))
        let a = try c.nestedContainer(keyedBy: AnyKey.self, forKey: AnyKey("attendee"))
        return (try m.decode(Meeting.self, forKey: AnyKey("Meeting")), try a.decode(Attendee.self, forKey: AnyKey("Attendee")))
    }
}

// MARK: - Invitados por enlace (docs/LLAMADAS.md › Invitados por enlace)

/// GET /call-links/:token (público): lo mínimo para la pantalla «Entrar a la llamada».
struct GuestCallPreviewDTO: Decodable, Equatable, Sendable {
    /// Nombre del grupo o chat (null en un chat directo).
    var title: String?
    var hostName: String
    var orgName: String?
    var kind: String
    /// Hay alguien de chaggu dentro: se puede entrar.
    var active: Bool
    var isVideo: Bool { kind == "video" }
    init(title: String?, hostName: String, orgName: String?, kind: String, active: Bool) {
        self.title = title; self.hostName = hostName; self.orgName = orgName; self.kind = kind; self.active = active
    }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        title = c.o("title"); hostName = c.v("hostName", ""); orgName = c.o("orgName")
        kind = c.v("kind", "audio"); active = c.v("active", false)
    }
}

/// Lo que ve el invitado de la llamada (join y cada latido): sin ids de la conversación.
struct GuestCallStateDTO: Decodable, Equatable, Sendable {
    var callId: String
    var kind: String
    var active: Bool
    var transcribing: Bool
    var activeUserIds: [String]
    var guests: [CallGuestDTO]
    /// Nombres de las personas y de los invitados («guest:{id}» → nombre).
    var names: [String: String]
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        callId = try c.decode(String.self, forKey: AnyKey("callId"))
        kind = c.v("kind", "audio"); active = c.v("active", false); transcribing = c.v("transcribing", false)
        activeUserIds = c.v("activeUserIds", []); guests = c.lossyArray("guests"); names = c.v("names", [:])
    }
}

/// POST /call-links/:token/join → { guestId, secret, call, meeting, attendee }.
struct GuestJoinDTO: Decodable, Sendable {
    var guestId: String
    var secret: String
    var state: GuestCallStateDTO
    /// Lista para conectar con el SDK (la llamada con la forma de CallDTO).
    var join: CallJoinDTO
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        guestId = try c.decode(String.self, forKey: AnyKey("guestId"))
        secret = try c.decode(String.self, forKey: AnyKey("secret"))
        state = try c.decode(GuestCallStateDTO.self, forKey: AnyKey("call"))
        let (m, a) = try CallJoinDTO.media(c)
        join = CallJoinDTO(call: CallRules.guestCall(state, prev: nil), meeting: m, attendee: a)
    }
}

/// Mi entrada como invitado: el secreto solo vive en memoria (latido y salida).
struct GuestSession: Equatable, Sendable {
    var id: String
    var secret: String
    var token: String
    /// Título para la pantalla de la llamada (grupo o quien invita).
    var title: String
    /// Como me ven los demás («guest:{id}»).
    var userId: String { CallRules.guestUserId(id) }
}

/// Cómo terminó mi llamada de invitado (texto de la pantalla del enlace).
enum GuestOutcome: Equatable, Sendable { case left, ended }

/// GET /calls/active → { calls }.
struct ActiveCallDTO: Decodable, Identifiable, Sendable {
    var call: CallDTO
    var title: String?
    var id: String { call.id }
    init(call: CallDTO, title: String?) { self.call = call; self.title = title }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        call = try c.decode(CallDTO.self, forKey: AnyKey("call"))
        title = c.o("title")
    }
}
struct ActiveCallsPage: Decodable, Sendable {
    var calls: [ActiveCallDTO]
    init(from decoder: Decoder) throws { calls = try container(decoder).lossyArray("calls") }
}

/// Quita la notificación push de una llamada (collapseId `call-{id}`) cuando otro dispositivo contesta o rechaza.
enum CallPushCleanup {
    static func remove(callId: String) {
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: ["call-\(callId)"])
        center.getDeliveredNotifications { list in
            let ids = list.filter { ($0.request.content.userInfo["callId"] as? String) == callId }.map(\.request.identifier)
            if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
        }
    }
}

/// `{ call }` de GET /conversations/:id/call, leave, end y transcription.
struct CallResult: Decodable, Sendable {
    var call: CallDTO?
    init(from decoder: Decoder) throws { call = try container(decoder).o("call") }
}

/// Una fila del historial (pestaña «Llamadas»).
struct CallHistoryItemDTO: Decodable, Equatable, Identifiable, Sendable {
    var call: CallDTO
    /// Todos los que entraron alguna vez, en orden de llegada.
    var participantIds: [String]
    var durationSec: Int?
    var hasSummary: Bool
    /// Perdida para mí: me sonó, no rechacé y no entré (etiqueta roja «Perdida»).
    var missed: Bool = false
    var id: String { call.id }

    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        call = try c.decode(CallDTO.self, forKey: AnyKey("call"))
        participantIds = c.v("participantIds", [])
        durationSec = c.intOpt("durationSec")
        hasSummary = c.v("hasSummary", false)
        missed = c.v("missed", false)
    }
    init(call: CallDTO, participantIds: [String], durationSec: Int?, hasSummary: Bool, missed: Bool = false) {
        self.call = call; self.participantIds = participantIds; self.durationSec = durationSec; self.hasSummary = hasSummary; self.missed = missed
    }
}

struct CallHistoryPage: Decodable, Sendable {
    var calls: [CallHistoryItemDTO]
    var hasMore: Bool
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        calls = c.lossyArray("calls")
        hasMore = c.v("hasMore", false)
    }
}

struct CallTranscriptDTO: Decodable, Equatable, Sendable {
    var call: CallDTO
    var summary: String?
    var segments: [CallTranscriptSegmentDTO]
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        call = try c.decode(CallDTO.self, forKey: AnyKey("call"))
        summary = c.o("summary")
        segments = c.lossyArray("segments")
    }
    init(call: CallDTO, summary: String?, segments: [CallTranscriptSegmentDTO]) {
        self.call = call; self.summary = summary; self.segments = segments
    }
}

/// Frase del SDK (TranscriptResult) ya aplanada: la primera alternativa y quién habló.
struct TranscriptPiece: Equatable, Sendable {
    var resultId: String
    var isPartial: Bool
    var text: String
    var attendeeId: String?
    var externalUserId: String?
    var language: String?
    var startMs: Int
    var endMs: Int
}

/// Frase final para POST /calls/:id/transcript (CallTranscriptInput).
struct CallSegmentInput: Equatable, Sendable {
    var resultId: String
    var attendeeId: String?
    var externalUserId: String?
    var language: String?
    var text: String
    var startMs: Int
    var endMs: Int
    var json: [String: Any] {
        ["resultId": resultId, "attendeeId": attendeeId ?? NSNull(), "externalUserId": externalUserId ?? NSNull(),
         "language": language ?? NSNull(), "text": text, "startMs": startMs, "endMs": endMs]
    }
}

struct Caption: Equatable, Identifiable, Sendable {
    var resultId: String
    var userId: String?
    var text: String
    var partial: Bool
    /// Pedazo de audio en Groq: «⏳ Procesando…».
    var processing = false
    var id: String { resultId }
}

struct CallTile: Equatable, Identifiable, Sendable {
    var tileId: Int
    var local: Bool
    var userId: String?
    var active: Bool
    /// Pantalla compartida (attendee «{id}#content»), no la cámara.
    var content = false
    var id: Int { tileId }
}

/// Qué se comparte de una llamada terminada.
enum CallShareWhat: String, CaseIterable, Identifiable, Sendable {
    case summary, transcript, both
    var id: String { rawValue }
    var label: String { L(self == .summary ? "calls.shareSummary" : self == .transcript ? "calls.shareTranscript" : "calls.shareBoth") }
    var icon: String { self == .summary ? "sparkles" : self == .transcript ? "text.quote" : "doc.on.doc" }
}

// MARK: - Reglas puras (paridad con la web; las usan la vista y las pruebas)

enum CallRules {
    static let heartbeatSeconds: UInt64 = 30
    /// Los invitados laten más seguido: así también se enteran de quién entra y sale (no tienen socket).
    static let guestHeartbeatSeconds: UInt64 = 15
    static let guestNameMax = 60
    static let ringSeconds: UInt64 = 45
    static let flushSeconds: Double = 3
    static let maxBatch = 50
    static let maxCaptions = 6

    /// m:ss
    static func clock(_ seconds: Int) -> String { L10n.clockDuration(seconds) }

    /// 1.7.1: el ExternalUserId es «{userId}#{deviceKey}» (un attendee por dispositivo); la persona es lo de antes del «#».
    static func personId(_ externalUserId: String) -> String {
        String(externalUserId.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first ?? Substring(externalUserId))
    }

    /// Id de un invitado dentro de la llamada (su ExternalUserId en Chime).
    static func guestUserId(_ guestId: String) -> String { "guest:\(guestId)" }
    static func isGuest(_ id: String) -> Bool { id.hasPrefix("guest:") }

    /// Quienes están dentro: personas de chaggu y luego los invitados por enlace (callPeople de la web).
    static func people(_ c: CallDTO) -> [String] {
        var seen = Set<String>()
        return (c.activeUserIds + c.guests.map { guestUserId($0.id) }).filter { seen.insert($0).inserted }
    }

    /// Nombre de un invitado (de `guests`, o de `names` en la vista del invitado).
    static func guestName(_ c: CallDTO, _ id: String) -> String? {
        guard isGuest(id) else { return nil }
        let n = c.guests.first { guestUserId($0.id) == id }?.name ?? c.names[id]
        return n?.isEmpty == false ? n : nil
    }

    /// La llamada que ve un invitado, con la forma de CallDTO para reusar la pantalla (guestCall de la web).
    static func guestCall(_ g: GuestCallStateDTO, prev: CallDTO?) -> CallDTO {
        var c = CallDTO(id: g.callId, conversationId: "", kind: g.kind, startedBy: "",
                        startedAt: prev?.startedAt ?? ISODate.string(Date()), endedAt: g.active ? nil : ISODate.string(Date()),
                        activeUserIds: g.activeUserIds, transcribing: g.transcribing, hasTranscript: false)
        c.names = g.names
        c.guests = g.guests
        return c
    }

    /// El latido del invitado dice que ya no está: 409 not_in_call o 404 (la llamada terminó o lo sacaron).
    static func guestGone(_ error: Error) -> Bool {
        guard let e = error as? ApiRequestError else { return false }
        return e.code == "not_in_call" || e.status == 404 || e.status == 410
    }

    /// Nombre para entrar: 1–60 caracteres sin espacios sobrantes.
    static func cleanGuestName(_ raw: String) -> String? {
        let n = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? nil : String(n.prefix(guestNameMax))
    }

    /// Attendee de una pantalla compartida: «{attendeeId}#content»; la persona es la del attendee base.
    static func baseAttendee(_ attendeeId: String) -> String { personId(attendeeId) }

    /// Sin respuesta: terminó y nunca entraron dos personas.
    static func isMissed(_ item: CallHistoryItemDTO) -> Bool { item.call.endedAt != nil && item.participantIds.count < 2 }

    /// Número de llamadas perdidas sin ver: el que llega (bootstrap o calls.missed) reemplaza al anterior, nunca se suma.
    static func missedCount(current: Int, incoming: Int) -> Int { max(0, incoming) }

    /// Grupal: la conversación no es un directo (o, si no la conozco, hubo más de otro participante).
    static func isGroup(_ item: CallHistoryItemDTO, conv: ConversationDTO?, me: String) -> Bool {
        if let conv { return conv.kind != .direct }
        return item.participantIds.filter { $0 != me }.count > 1
    }

    /// Qué se puede compartir: resumen, transcripción o ambas (en ese orden).
    static func shareOptions(_ t: CallTranscriptDTO) -> [CallShareWhat] {
        let s = !(t.summary ?? "").isEmpty, tr = !t.segments.isEmpty
        return (s ? [.summary] : []) + (tr ? [.transcript] : []) + (s && tr ? [.both] : [])
    }

    /// Texto plano para copiar o compartir con el sistema (como asText de la web).
    static func shareText(_ t: CallTranscriptDTO, _ what: CallShareWhat, speaker: (CallTranscriptSegmentDTO) -> String) -> String {
        var parts: [String] = []
        if what != .transcript, let s = t.summary, !s.isEmpty { parts.append("\(L("call.summary")):\n\(s)") }
        if what != .summary, !t.segments.isEmpty {
            parts.append("\(L("call.transcriptTitle")):\n" + t.segments.map { "[\(clock($0.startMs / 1000))] \(speaker($0)): \($0.text)" }.joined(separator: "\n"))
        }
        return parts.joined(separator: "\n\n")
    }

    /// Aplica frases del SDK: subtítulos (últimos 6, reemplazando por resultId) y las finales para mandar.
    static func applyTranscript(_ captions: [Caption], _ pieces: [TranscriptPiece]) -> (captions: [Caption], finals: [CallSegmentInput]) {
        var out = captions
        var finals: [CallSegmentInput] = []
        for p in pieces {
            let text = p.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            out.removeAll { $0.resultId == p.resultId }
            out.append(Caption(resultId: p.resultId, userId: p.externalUserId, text: text, partial: p.isPartial))
            if out.count > maxCaptions { out.removeFirst(out.count - maxCaptions) }
            if !p.isPartial {
                finals.append(CallSegmentInput(resultId: p.resultId, attendeeId: p.attendeeId, externalUserId: p.externalUserId,
                                               language: p.language, text: String(text.prefix(4000)),
                                               startMs: max(0, p.startMs), endMs: max(0, p.endMs)))
            }
        }
        return (out, finals)
    }

    /// «Llamando…» los primeros 45 s; después, «No contestó».
    static func inviteState(since: Date, now: Date = Date()) -> CallCenter.InviteState {
        now.timeIntervalSince(since) < TimeInterval(ringSeconds) ? .ringing : .noAnswer
    }

    /// Salida por defecto al conectar: auricular en voz y altavoz en video; Bluetooth o audífonos conectados mandan.
    static func defaultOutput(_ devices: [CallAudioDevice], video: Bool) -> String? {
        if let ext = devices.first(where: { $0.kind == .bluetooth || $0.kind == .wired }) { return ext.id }
        return devices.first { $0.kind == (video ? .speaker : .receiver) }?.id
    }

    /// Estoy en esta llamada desde otro dispositivo (myDevices) y no desde este.
    static func onOtherDevice(_ call: CallDTO, inCallHere: String?, myKey: String = CallRules.deviceKey) -> CallDTO.MyDevice? {
        guard call.endedAt == nil, call.id != inCallHere else { return nil }
        return call.myDevices.first { $0.deviceKey != myKey }
    }

    /// Este dispositivo en la llamada (contrato 1.7.1): los primeros 8 caracteres del id del dispositivo.
    static var deviceKey: String {
        let k = Prefs.deviceId.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }.prefix(8)
        return k.isEmpty ? "ios" : String(k)
    }

    /// Una llamada terminada no pisa a otra más nueva que ya esté en curso (putCall de client-core).
    /// Sola en la llamada (CH029, como WhatsApp): «Sonando…» si el teléfono de alguien confirmó que suena, «Llamando…»
    /// si la empecé yo; si no, «Esperando a que alguien entre…» (entré a una que quedó sola).
    static func waitingKey(_ call: CallDTO, me: String) -> String {
        if call.ringingUserIds.contains(where: { $0 != me }) { return "call.ringingOut" }
        return call.startedBy == me ? "call.calling" : "call.waiting"
    }

    // CH038: tono de «llamando» para quien llama (antes no oía nada: «pareciera que no estuviera llamando»).
    static let ringbackHz = 425.0
    static let ringbackOnSeconds = 1.0
    /// Un ciclo: 1 s de tono y 4 s de silencio, en bucle.
    static let ringbackCycleSeconds = 5.0
    static let ringbackVolume: Float = 0.35
    static let ringbackSampleRate = 16_000

    /// Suena el tono de «llamando»: la empecé yo (no como invitado), sigue en curso, estoy sola (nadie más ni invitados)
    /// y no han pasado los 45 s de «No contestó». Silenciarme no lo cambia.
    static func shouldRingback(call: CallDTO, me: String, isGuest: Bool, elapsed: TimeInterval) -> Bool {
        guard !isGuest, !me.isEmpty, call.endedAt == nil, call.startedBy == me,
              elapsed >= 0, elapsed < TimeInterval(ringSeconds) else { return false }
        return !people(call).contains { personId($0) != me }
    }

    /// WAV PCM 16 bits mono de un ciclo del tono (425 Hz con rampas de 10 ms y luego silencio), para AVAudioPlayer en bucle.
    static func ringbackWAV(rate: Int = ringbackSampleRate, hz: Double = ringbackHz, on: Double = ringbackOnSeconds,
                            cycle: Double = ringbackCycleSeconds, fade: Double = 0.01, amplitude: Double = 0.8) -> Data {
        let total = Int((cycle * Double(rate)).rounded()), tone = min(total, Int((on * Double(rate)).rounded()))
        let ramp = max(1, Int((fade * Double(rate)).rounded()))
        var pcm = Data(capacity: total * 2)
        for i in 0..<total {
            var s = 0.0
            if i < tone {
                let g = min(1, Double(i) / Double(ramp), Double(tone - i) / Double(ramp))
                s = amplitude * g * sin(2 * .pi * hz * Double(i) / Double(rate))
            }
            withUnsafeBytes(of: Int16((max(-1, min(1, s)) * 32767).rounded()).littleEndian) { pcm.append(contentsOf: $0) }
        }
        var out = Data(capacity: 44 + pcm.count)
        func tag(_ t: String) { out.append(contentsOf: Array(t.utf8)) }
        func u32(_ x: Int) { withUnsafeBytes(of: UInt32(x).littleEndian) { out.append(contentsOf: $0) } }
        func u16(_ x: Int) { withUnsafeBytes(of: UInt16(x).littleEndian) { out.append(contentsOf: $0) } }
        tag("RIFF"); u32(36 + pcm.count); tag("WAVE")
        // fmt: PCM, 1 canal, frecuencia, bytes por segundo, bloque de 2 bytes, 16 bits.
        tag("fmt "); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        tag("data"); u32(pcm.count)
        out.append(pcm)
        return out
    }

    /// Cada cuánto se pregunta si sigue la llamada que suena en el sistema (CH029).
    static let incomingCheckSeconds: UInt64 = 3

    /// La llamada que suena en el sistema debe terminar: ya no hay llamada en curso (o es otra), terminó, o ya estoy
    /// dentro desde otro dispositivo. nil = sigue sonando. `call` es la de la conversación (GET /conversations/:id/call).
    /// `acked`: ya confirmé que me suena; si después no aparezco en ringingUserIds, rechacé en otro dispositivo.
    static func incomingEnd(_ call: CallDTO?, callId: String, me: String?, acked: Bool = false) -> CXCallEndedReason? {
        guard let call, call.id == callId, call.endedAt == nil else { return .remoteEnded }
        if let me, call.activeUserIds.contains(me) { return .answeredElsewhere }
        if acked, let me, !call.ringingUserIds.contains(me) { return .declinedElsewhere }
        return nil
    }

    static func merge(_ current: CallDTO?, _ incoming: CallDTO) -> CallDTO? {
        if incoming.endedAt != nil, let current, current.id != incoming.id { return current }
        return incoming.endedAt == nil ? incoming : nil
    }

    /// Error que no se arregla reintentando un lote de frases (apagada o fuera de la llamada): se descarta.
    static func dropBatch(_ error: Error) -> Bool {
        guard let e = error as? ApiRequestError else { return false }
        return !e.isNetwork && e.status < 500
    }
}

// MARK: - Medios (SDK)

/// Lo que la sesión de medios le cuenta a la llamada.
@MainActor
protocol CallMediaDelegate: AnyObject {
    func mediaDidStart()
    func mediaDidStop(error: String?)
    func mediaMuteChanged(_ muted: Bool)
    func mediaTileAdded(_ tile: CallTile)
    func mediaTileRemoved(_ tileId: Int)
    func mediaSpeaking(_ userIds: [String])
    func mediaTranscript(_ pieces: [TranscriptPiece])
    /// Alguien silenció o activó su micrófono (ids de persona).
    func mediaRemoteMute(_ userIds: [String], muted: Bool)
}

/// Sesión de audio y video. `ChimeCallMedia` usa el SDK; `NullCallMedia` sirve para el proveedor falso del API y las pruebas.
@MainActor
protocol CallMedia: AnyObject {
    var delegate: CallMediaDelegate? { get set }
    /// Conecta el audio (y el video remoto). Llama a mediaDidStart cuando hay audio.
    /// `callKit`: CallKit ya activó la sesión de audio (CallKitBridge); el SDK no la toca.
    func start(callKit: Bool) throws
    func stop()
    func setMuted(_ muted: Bool)
    func startCamera() throws
    func stopCamera()
    func switchCamera()
    func bind(_ view: UIView, tileId: Int)
    func unbind(tileId: Int)
    /// Vista para pintar un video (DefaultVideoRenderView con el SDK). `fit`: sin recortar (pantallas compartidas).
    func makeVideoView(fit: Bool) -> UIView
    /// Salidas de audio disponibles y la activa (1.7.1).
    func audioDevices() -> [CallAudioDevice]
    func activeAudioDevice() -> String?
    func chooseAudioDevice(_ id: String)
}

extension CallMedia {
    func start() throws { try start(callKit: false) }
}

/// Una salida de audio de la llamada.
struct CallAudioDevice: Equatable, Identifiable, Sendable {
    enum Kind: Equatable, Sendable {
        case receiver, speaker, bluetooth, wired, other
        init(_ t: MediaKindRaw) { self = t.kind }
        var symbol: String {
            switch self {
            case .receiver: return "iphone"
            case .speaker: return "speaker.wave.3.fill"
            case .bluetooth: return "airpodspro"
            case .wired: return "headphones"
            case .other: return "hifispeaker"
            }
        }
    }
    var id: String
    var label: String
    var kind: Kind
}

/// Tipo del SDK sin importar AmazonChimeSDK aquí (lo adapta ChimeCallMedia).
protocol MediaKindRaw { var kind: CallAudioDevice.Kind { get } }

/// Sin conexión real: la llamada queda «en vivo» al instante. Para CALLS_PROVIDER=fake y pruebas.
@MainActor
final class NullCallMedia: CallMedia {
    weak var delegate: CallMediaDelegate?
    private(set) var started = false
    private(set) var camera = false
    private(set) var muted = false
    func start(callKit: Bool) throws {
        started = true
        DispatchQueue.main.async { [weak self] in self?.delegate?.mediaDidStart() }
    }
    func stop() { started = false }
    func setMuted(_ m: Bool) { muted = m; delegate?.mediaMuteChanged(m) }
    /// Con cámara, un recuadro local (vacío) para ver la cuadrícula en pruebas.
    func startCamera() throws { camera = true; delegate?.mediaTileAdded(CallTile(tileId: 1, local: true, userId: nil, active: true)) }
    func stopCamera() { if camera { delegate?.mediaTileRemoved(1) }; camera = false }
    func switchCamera() {}
    func bind(_ view: UIView, tileId: Int) {}
    func unbind(tileId: Int) {}
    func makeVideoView(fit: Bool) -> UIView { UIView() }
    private(set) var active = "receiver"
    func audioDevices() -> [CallAudioDevice] {
        [CallAudioDevice(id: "receiver", label: L("call.out.receiver"), kind: .receiver), CallAudioDevice(id: "speaker", label: L("call.out.speaker"), kind: .speaker)]
    }
    func activeAudioDevice() -> String? { active }
    func chooseAudioDevice(_ id: String) { active = id }
}

// MARK: - La llamada en curso

/// Aviso de llamada entrante (evento de cuenta `call.ringing`).
struct IncomingCall: Equatable, Identifiable, Sendable {
    var call: CallDTO
    var callerName: String
    var title: String?
    var id: String { call.id }
}

/// Estado de la llamada de este dispositivo (una a la vez).
struct CallView: Equatable {
    enum Phase: Equatable { case connecting, live, ended }
    var call: CallDTO
    var phase: Phase = .connecting
    var muted = false
    var camera = false
    var tiles: [CallTile] = []
    var captions: [Caption] = []
    /// Quién suena ahora (ids de persona).
    var speaking: [String] = []
    var error: String?
    /// Salida de audio (1.7.1): la elegida y las disponibles.
    var audioOut: String?
    var audioDevices: [CallAudioDevice] = []
    /// Personas con el micrófono silenciado (indicador por persona).
    var mutedUsers: Set<String> = []
    /// Agregados que aún no entran: cuándo se les llamó («Llamando…»; a los 45 s, «No contestó»).
    var invites: [String: Date] = [:]
    /// Pantallas compartidas por otros (recuadros de contenido de Chime).
    var screens: [CallTile] = []
    /// Entré con un enlace de invitado (sin transcripción, sin agregar personas).
    var isGuest = false
}

@MainActor
@Observable
final class CallCenter: CallMediaDelegate {
    private(set) var view: CallView? { didSet { syncRecorder(); syncRingback() } }
    private(set) var ringing: IncomingCall?
    /// Pantalla completa de la llamada (si no, la píldora de arriba).
    var expanded = false
    /// Estoy en la llamada como invitado por enlace (id y secreto para latir y salir).
    private(set) var guest: GuestSession?
    /// Cómo terminó la última llamada de invitado («Saliste» / «La llamada terminó»).
    var guestOutcome: GuestOutcome?

    @ObservationIgnored weak var store: AppStore?
    /// Fábrica de la sesión de medios (las pruebas ponen NullCallMedia).
    @ObservationIgnored var makeMedia: (CallJoinDTO) -> CallMedia = { j in
        if j.isFake || AppConfig.launchFlag("TCFakeCallMedia") { return NullCallMedia() }
        return ChimeCallMedia(join: j)
    }
    /// Solo pruebas (CALLS_STT_PROVIDER=fake): en vez del micrófono se manda un pedazo «texto:…».
    @ObservationIgnored var fakeCaptions = AppConfig.launchFlag("TCFakeCaptions")
    /// Grabador de pedazos para Groq (docs/LLAMADAS.md); las pruebas lo cambian.
    @ObservationIgnored var makeRecorder: (CallCenter, CallDTO) -> CallChunkRecorder = { center, call in
        let upload: (AudioChunk) -> Void = { [weak center] chunk in
            guard let store = center?.store else { return }
            Task { await store.sendCallAudio(call.id, chunk) }
        }
        if center.fakeCaptions || center.media is NullCallMedia && !AppConfig.launchFlag("TCRealMic") { return FakeChunkRecorder(upload: upload) }
        return MicChunkRecorder(callStartedAt: ISODate.parse(call.startedAt) ?? Date(), isMuted: { [weak center] in center?.view?.muted ?? true }, upload: upload)
    }
    @ObservationIgnored private(set) var recorder: CallChunkRecorder?
    @ObservationIgnored private(set) var media: CallMedia?
    @ObservationIgnored private var beat: Task<Void, Never>?
    @ObservationIgnored private var flushTask: Task<Void, Never>?
    @ObservationIgnored private var ringTask: Task<Void, Never>?
    @ObservationIgnored private(set) var outbox: [CallSegmentInput] = []
    @ObservationIgnored private var leaving = false
    /// «Pasar aquí»: dispositivo mío que sale cuando este conecta.
    @ObservationIgnored var handOffFrom: String?
    @ObservationIgnored private var attendeeUsers: [String: String] = [:]
    /// Vista pegada a cada recuadro: solo quien la pegó la suelta (al ampliar una pantalla hay dos vistas por un momento).
    @ObservationIgnored private var bound: [Int: ObjectIdentifier] = [:]
    /// Lotes enviados (pruebas y diagnóstico).
    @ObservationIgnored private(set) var sentBatches = 0

    // CallKit (CallKitBridge.swift): la llamada en «Recientes» de Teléfono. Sin puente (China, pruebas), como antes.
    @ObservationIgnored private(set) var systemCalls: CallKitBridge?
    /// UUID de CallKit de la llamada en curso (nil si el sistema no la conoce).
    @ObservationIgnored private(set) var systemCallId: UUID?
    /// La sesión de audio la activó CallKit: al colgar la desactiva el sistema, no la app.
    @ObservationIgnored private var systemAudio = false
    @ObservationIgnored private var systemOutgoing = false
    /// Contestada en la pantalla del sistema y todavía entrando (CH029): colgar ahí la cancela.
    @ObservationIgnored private var answering: UUID?

    /// Cómo terminó una llamada que el sistema conoce.
    enum SystemEndCause: Equatable { case local, remote, failed }
    /// Sentido de la llamada en Recientes.
    enum Direction: Equatable { case outgoing, incoming }

    // CH038: tono de «llamando» para quien llama mientras está sola (CallRules.shouldRingback).
    /// El tono suena ahora (o sonaría: con medios falsos no se reproduce).
    @ObservationIgnored private(set) var ringbackOn = false
    /// Llamada a la que corresponde el tono y desde cuándo espera (al conectar este dispositivo).
    @ObservationIgnored private var ringbackCall: String?
    @ObservationIgnored private var ringbackSince = Date()
    /// Ya entró alguien, pasaron los 45 s o colgué: no vuelve a sonar en esta llamada aunque quede sola otra vez.
    @ObservationIgnored private var ringbackOver = false
    @ObservationIgnored private var ringbackTimer: Task<Void, Never>?

    func installSystemCalls(_ bridge: CallKitBridge) {
        systemCalls = bridge
        bridge.center = self
    }

    var inCall: Bool { view != nil && view?.phase != .ended }

    /// Llama o entra a la llamada en curso de la conversación.
    func start(_ conversationId: String, kind: String) async throws {
        if let v = view, v.call.conversationId == conversationId, v.phase != .ended { expanded = true; return }
        if view != nil { await hangUp() }
        guard let store else { return }
        let j = try await store.startCallRequest(conversationId, kind: kind)
        await connect(j, camera: kind == "video", direction: .outgoing)
    }

    /// Entrar desde el aviso o la franja «Unirse». `incoming`: contesté una llamada que me sonaba (Recientes: entrante).
    /// `callerName`: quien llama (si no conozco el chat, es el nombre que ve el sistema).
    /// `systemCall` (CH029): la llamada ya la contesté en la pantalla del sistema (push VoIP); no se vuelve a registrar.
    func join(_ callId: String, camera: Bool, incoming: Bool = false, callerName: String? = nil, systemCall: UUID? = nil) async throws {
        if view?.call.id == callId, view?.phase != .ended {
            expanded = true
            if let systemCall { answering = nil; systemCalls?.end(systemCall, cause: .remote) }
            return
        }
        if view != nil { await hangUp() }
        guard let store else { return }
        let j: CallJoinDTO
        do { j = try await store.joinCallRequest(callId) } catch {
            if let systemCall { answering = nil; systemCalls?.end(systemCall, cause: .failed) }
            throw error
        }
        if let systemCall {
            // Colgué en la pantalla del sistema mientras se entraba: se sale en el servidor y no se conecta.
            guard answering == systemCall else { _ = try? await store.leaveCallRequest(callId); return }
            answering = nil
        }
        await connect(j, camera: camera, direction: incoming ? .incoming : .outgoing, name: callerName, systemCall: systemCall)
    }

    /// Entrar con el enlace /llamada/<token> (con o sin sesión). La vista ya preguntó si había otra llamada.
    func joinAsGuest(token: String, name: String, camera: Bool, title: String) async throws {
        if let g = guest, g.token == token, inCall { return }
        if view != nil { await hangUp() }
        guard let store else { return }
        let j = try await store.joinCallLink(token, name: name)
        guest = GuestSession(id: j.guestId, secret: j.secret, token: token, title: title)
        guestOutcome = nil
        await connect(j.join, camera: camera, direction: .outgoing, name: title)
    }

    /// Nombre de la llamada para el sistema: el del chat (en un directo, la otra persona) o el de quien llama.
    private func systemName(_ call: CallDTO, fallback: String?) -> String {
        if let d = store?.data, let c = d.conversations.first(where: { $0.id == call.conversationId }) {
            // Directo: la persona; grupo o chat grupal: su nombre.
            return CallKitRules.handleName(Naming.title(d, c))
        }
        return CallKitRules.handleName(fallback)
    }

    private func connect(_ j: CallJoinDTO, camera: Bool, direction: Direction, name: String? = nil, systemCall: UUID? = nil) async {
        leaving = false
        outbox = []
        bound = [:]
        attendeeUsers = [j.attendee.attendeeId: CallRules.personId(j.attendee.externalUserId)]
        var v = CallView(call: j.call, camera: false)
        v.isGuest = guest != nil
        view = v
        expanded = true
        let m = makeMedia(j)
        media = m
        m.delegate = self
        // Contestada en la pantalla del sistema: desde ya es la llamada del sistema (si algo falla, el teardown la termina).
        if let uuid = systemCall { systemCallId = uuid; systemOutgoing = false }
        do {
            var callKitAudio = false
            if !(m is NullCallMedia) {
                guard await Self.microphoneAllowed() else { throw CallMediaError.microphone }
                // CallKit: la llamada queda en Recientes y el sistema activa el audio. Si algo falla, como antes.
                if let sys = systemCalls, let uuid = systemCall {
                    // Contestada en la pantalla del sistema: ya existe; el audio llega con didActivate.
                    _ = uuid
                    callKitAudio = await sys.waitForAudio()
                    guard media === m else { return }
                    if !callKitAudio { NSLog("[Chaggu] CallKit no activó el audio a tiempo: la app lo activa") }
                } else if let sys = systemCalls {
                    let label = guest != nil ? CallKitRules.handleName(name) : systemName(j.call, fallback: name)
                    let uuid = await sys.begin(outgoing: direction == .outgoing, name: label, video: camera || j.call.isVideo,
                                               conversationId: guest != nil ? nil : j.call.conversationId)
                    guard media === m else {
                        // Colgué mientras el sistema la registraba.
                        if let uuid { sys.end(uuid, cause: .local) }
                        return
                    }
                    if let uuid {
                        systemCallId = uuid
                        systemOutgoing = direction == .outgoing
                        callKitAudio = await sys.waitForAudio()
                        guard media === m else { return }
                        if !callKitAudio { NSLog("[Chaggu] CallKit no activó el audio a tiempo: la app lo activa") }
                    }
                }
                if !callKitAudio {
                    // Con una llamada de CallKit en curso el sistema puede haberla activado ya: no es un error.
                    if systemCallId != nil { try? Self.activateAudioSession(video: camera) } else { try Self.activateAudioSession(video: camera) }
                }
                systemAudio = callKitAudio
            }
            try m.start(callKit: callKitAudio)
            if camera { await startCamera() }
            if guest != nil { startGuestHeartbeat(j.call.id) } else { startHeartbeat(j.call.id) }
        } catch {
            view?.error = (error as? CallMediaError)?.text ?? error.localizedDescription
            let id = j.call.id, g = guest
            await teardown(keepError: true, cause: .failed)
            await leaveRemote(id, guest: g)
        }
    }

    /// Salir en el servidor: el invitado con su secreto; la persona de chaggu con su dispositivo.
    private func leaveRemote(_ callId: String, guest g: GuestSession?, forAll: Bool = false) async {
        if let g { try? await store?.guestLeave(g.id, secret: g.secret) }
        else { _ = try? await store?.leaveCallRequest(callId, forAll: forAll) }
    }

    // MARK: Controles

    func toggleMute() {
        guard let v = view, let media else { return }
        media.setMuted(!v.muted)
        // El botón de silencio de la interfaz del sistema (CallKit) también cambia.
        if let id = systemCallId { systemCalls?.setMuted(id, !v.muted) }
    }

    // MARK: CallKit → llamada

    /// Colgaron desde la interfaz del sistema (CXEndCallAction): se cuelga la llamada de chaggu.
    func systemEnded(_ uuid: UUID) {
        if answering == uuid { answering = nil; return }
        guard systemCallId == uuid else { return }
        // El sistema ya la dio por terminada: el teardown no vuelve a pedírselo.
        systemCallId = nil
        Task { await hangUp() }
    }

    /// Silencio desde el sistema (CXSetMutedCallAction): el micrófono de Chime.
    func systemMuted(_ uuid: UUID, _ muted: Bool) {
        guard systemCallId == uuid, let v = view, v.muted != muted else { return }
        media?.setMuted(muted)
    }

    // MARK: Entrante por push VoIP (CH029)

    /// La llamada que llegó por push ya suena en la pantalla del sistema: el aviso propio de la app se calla, quien
    /// llama ve «Sonando…» y, mientras suene, se vigila si cuelgan o contesto en otro dispositivo.
    func systemIncomingRinging(_ push: VoipCallPush) {
        if ringing?.call.id == push.callId { dismissRing() }
        if view?.call.id == push.callId, inCall { systemCalls?.endIncoming(push.callId, reason: .answeredElsewhere); return }
        Task { @MainActor [weak self] in
            guard let store = self?.store, await store.ensureSession() else { return }
            let acked = (try? await store.ringingCallRequest(push.callId)) != nil
            // Con la app cerrada el socket puede tardar: se pregunta cada pocos segundos mientras suene.
            while let self, self.systemCalls?.hasIncoming(push.callId) == true {
                if let r = try? await store.activeCallRequest(push.conversationId) {
                    if let reason = CallRules.incomingEnd(r, callId: push.callId, me: store.me?.id, acked: acked) {
                        self.systemCalls?.endIncoming(push.callId, reason: reason)
                        return
                    }
                }
                try? await Task.sleep(nanoseconds: CallRules.incomingCheckSeconds * 1_000_000_000)
            }
        }
    }

    /// Contesté en la pantalla del sistema: se entra a la llamada (arrancando la sesión si la app estaba cerrada).
    func systemAnswered(_ uuid: UUID, _ push: VoipCallPush) {
        if ringing?.call.id == push.callId { dismissRing() }
        answering = uuid
        Task { @MainActor [weak self] in
            guard let self, let store = self.store else { return }
            guard await store.ensureSession() else { self.answering = nil; self.systemCalls?.end(uuid, cause: .failed); return }
            guard self.answering == uuid else { return }
            do { try await self.join(push.callId, camera: false, incoming: true, callerName: push.displayName, systemCall: uuid) }
            catch { store.show(L10n.errorText(error)) }
        }
    }

    /// Colgué en la pantalla del sistema mientras sonaba: rechazar (deja de sonar en mis otros dispositivos).
    func systemDeclined(_ push: VoipCallPush) {
        if ringing?.call.id == push.callId { dismissRing() }
        Task { @MainActor [weak self] in
            guard let store = self?.store, await store.ensureSession() else { return }
            try? await store.declineCallRequest(push.callId)
        }
    }

    /// El sistema reinició el proveedor (providerDidReset): la llamada ya no existe para él.
    func systemDidReset() {
        guard let id = systemCallId else { return }
        systemEnded(id)
    }

    func toggleCamera() async {
        guard let v = view, let media else { return }
        if v.camera { media.stopCamera(); view?.camera = false; view?.tiles.removeAll { $0.local } }
        else { await startCamera() }
    }

    func switchCamera() { media?.switchCamera() }

    private func startCamera() async {
        guard let media else { return }
        if !(media is NullCallMedia) {
            guard await AVCaptureDevice.requestAccess(for: .video) else { view?.error = L("call.noCamera"); return }
        }
        do { try media.startCamera(); view?.camera = true } catch { view?.error = L("call.noCamera") }
    }

    func bind(_ v: UIView, tileId: Int) {
        bound[tileId] = ObjectIdentifier(v)
        media?.bind(v, tileId: tileId)
    }
    /// Suelta el recuadro solo si esta vista es la que lo tiene (la otra ya lo tomó al ampliar o volver).
    func unbind(_ v: UIView, tileId: Int) {
        guard bound[tileId] == ObjectIdentifier(v) else { return }
        bound[tileId] = nil
        media?.unbind(tileId: tileId)
    }
    func isBound(_ v: UIView, tileId: Int) -> Bool { bound[tileId] == ObjectIdentifier(v) }
    /// `fit`: sin recortar (pantallas compartidas); si no, llena el recuadro (cámaras).
    func makeVideoView(fit: Bool = false) -> UIView { media?.makeVideoView(fit: fit) ?? UIView() }

    /// Prender (tras la confirmación) o apagar la transcripción.
    func setTranscription(_ on: Bool, aiSummary: Bool = false) async throws {
        guard let v = view, !v.isGuest, let store else { return }
        if !on { await flush() }
        let call = try await store.setCallTranscriptionRequest(v.call.id, on: on, aiSummary: aiSummary)
        if let call { view?.call = call }
        if !on { view?.captions = [] }
    }

    /// Graba el micrófono propio mientras la llamada está en vivo y se transcribe (como syncRecorder de la web).
    private func syncRecorder() {
        // Los invitados no transcriben su audio (la transcripción con Groq pide sesión).
        let want = view.map { $0.phase == .live && $0.call.transcribing && !$0.isGuest } ?? false
        if want, recorder == nil, let call = view?.call {
            let r = makeRecorder(self, call)
            recorder = r
            r.start()
        } else if !want, let r = recorder {
            r.stop()
            recorder = nil
        }
    }

    /// CH038: decide el tono de «llamando» con cada cambio de la llamada (quién entra, fase, fin). Suena cuando el
    /// audio ya está activo (fase en vivo: la sesión playAndRecord de la llamada, sin tocar su categoría).
    private func syncRingback(now: Date = Date()) {
        guard let v = view, v.phase != .ended else {
            ringbackTimer?.cancel(); ringbackTimer = nil
            ringbackCall = nil
            setRingback(false)
            return
        }
        if ringbackCall != v.call.id {
            ringbackCall = v.call.id
            ringbackSince = now
            ringbackOver = false
            // A los 45 s se vuelve a decidir aunque nada cambie (sin respuesta: se calla).
            ringbackTimer?.cancel()
            let id = v.call.id
            ringbackTimer = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: (CallRules.ringSeconds * 1000 + 100) * 1_000_000)
                guard !Task.isCancelled, let self, self.ringbackCall == id else { return }
                self.syncRingback()
            }
        }
        guard !ringbackOver else { setRingback(false); return }
        // Desde lo más antiguo entre «conecté» y el inicio de la llamada en el servidor.
        let since = min(ringbackSince, ISODate.parse(v.call.startedAt) ?? ringbackSince)
        let want = CallRules.shouldRingback(call: v.call, me: store?.me?.id ?? "", isGuest: v.isGuest, elapsed: now.timeIntervalSince(since))
        if !want {
            ringbackOver = true
            ringbackTimer?.cancel(); ringbackTimer = nil
        }
        setRingback(want && v.phase == .live)
    }

    private func setRingback(_ on: Bool) {
        guard on != ringbackOn else { return }
        ringbackOn = on
        if on, !(media is NullCallMedia) { Ringback.shared.start() } else if !on { Ringback.shared.stop() }
    }

    /// `call.processing` / `call.transcript` (por la cuenta): «⏳ Procesando…» con el nombre y luego las frases.
    func onTranscriptEvent(callId: String, userId: String, segId: String, segments: [CallTranscriptSegmentDTO]?) {
        guard var v = view, v.call.id == callId else { return }
        let key = "p:\(segId)"
        var caps = v.captions.filter { $0.resultId != key }
        if let segments {
            for s in segments {
                caps.removeAll { $0.resultId == s.resultId }
                caps.append(Caption(resultId: s.resultId, userId: s.speakerUserId ?? userId, text: s.text, partial: false))
            }
        } else {
            caps.append(Caption(resultId: key, userId: userId, text: "", partial: true, processing: true))
        }
        v.captions = Array(caps.suffix(8))
        view = v
    }

    /// Sumar personas a la llamada en curso (o a la de mi otro dispositivo, `callId`).
    func invite(_ userIds: [String], callId: String? = nil) async throws {
        guard let id = callId ?? view?.call.id, let store, !userIds.isEmpty, callId != nil || guest == nil else { return }
        try await store.inviteToCall(id, userIds: userIds)
        if view?.call.id == id { let now = Date(); for u in userIds { view?.invites[u] = now } }
    }

    /// Estado de un agregado que aún no entra.
    enum InviteState: Equatable { case ringing, noAnswer }
    func inviteState(_ userId: String, now: Date = Date()) -> InviteState? {
        guard let v = view, !v.call.activeUserIds.contains(userId), let at = v.invites[userId] else { return nil }
        return CallRules.inviteState(since: at, now: now)
    }

    // MARK: Colgar

    func hangUp(forAll: Bool = false) async {
        guard let v = view else { return }
        // El tono se calla ya, sin esperar a mandar las frases pendientes.
        ringbackOver = true; setRingback(false)
        let id = v.call.id, g = guest
        if g == nil { await flush() }
        await teardown(outcome: .left, cause: .local)
        await leaveRemote(id, guest: g, forAll: forAll && g == nil)
    }

    /// `outcome`: solo en la llamada de invitado, qué dice después la pantalla del enlace.
    /// `cause`: cómo se le cuenta el final a CallKit (colgué yo, colgaron o falló).
    private func teardown(keepError: Bool = false, outcome: GuestOutcome? = nil, cause: SystemEndCause = .remote) async {
        leaving = true
        if guest != nil { guestOutcome = outcome; guest = nil }
        bound = [:]
        beat?.cancel(); beat = nil
        flushTask?.cancel(); flushTask = nil
        let m = media
        media = nil
        m?.stopCamera()
        m?.stop()
        // CallKit: el sistema desactiva el audio al terminar (didDeactivate devuelve la categoría de la app).
        if let sid = systemCallId { systemCallId = nil; systemCalls?.end(sid, cause: cause) }
        if m != nil && !(m is NullCallMedia) && !systemAudio { Self.deactivateAudioSession() }
        systemAudio = false
        let err = keepError ? view?.error : nil
        view = nil
        expanded = false
        if let err { store?.show(err) }
    }

    /// Cerrar sesión o cambiar de cuenta: se cuelga sin esperar.
    func reset() {
        // La llamada como invitado no depende de la cuenta: cerrar sesión no la corta.
        if guest != nil {
            ringTask?.cancel(); ringTask = nil
            ringing = nil
            return
        }
        if let id = view?.call.id, let store { Task { _ = try? await store.leaveCallRequest(id) } }
        leaving = true
        beat?.cancel(); beat = nil
        flushTask?.cancel(); flushTask = nil
        ringTask?.cancel(); ringTask = nil
        ringbackTimer?.cancel(); ringbackTimer = nil
        media?.stop(); media = nil
        if let sid = systemCallId { systemCallId = nil; systemCalls?.end(sid, cause: .local) }
        systemAudio = false
        view = nil; ringing = nil; expanded = false; outbox = []
    }

    // MARK: Latido

    private func startHeartbeat(_ callId: String) {
        beat?.cancel()
        beat = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: CallRules.heartbeatSeconds * 1_000_000_000)
                guard !Task.isCancelled, let self, self.view?.call.id == callId, let store = self.store else { return }
                do { try await store.callHeartbeatRequest(callId) } catch {
                    if (error as? ApiRequestError)?.code == "not_in_call" { await self.teardown(); return }
                }
            }
        }
    }

    /// Invitado: latido cada 15 s con el secreto; trae quién está. Si ya no estoy o terminó, se cierra.
    private func startGuestHeartbeat(_ callId: String) {
        beat?.cancel()
        beat = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: CallRules.guestHeartbeatSeconds * 1_000_000_000)
                guard !Task.isCancelled, let self, self.view?.call.id == callId else { return }
                await self.guestBeat()
            }
        }
    }

    /// Un latido del invitado (también lo llaman las pruebas).
    func guestBeat() async {
        guard let g = guest, let store, view != nil else { return }
        do {
            let s = try await store.guestHeartbeat(g.id, secret: g.secret)
            guard guest == g, var v = view else { return }
            if !s.active { await teardown(outcome: .ended); return }
            v.call = CallRules.guestCall(s, prev: v.call)
            if v != view { view = v }
        } catch {
            guard guest == g else { return }
            if CallRules.guestGone(error) { await teardown(outcome: .ended) }
        }
    }

    // MARK: Estado desde el socket

    /// `call.updated` / respuestas del API: quién está, si transcribe, si terminó.
    func callChanged(_ c: CallDTO) {
        if var v = view, v.call.id == c.id {
            // Los agregados sin chat (invitedUserIds) que aún no entran cuentan como «Llamando…» desde que se ven.
            let now = Date()
            for u in c.invitedUserIds where v.invites[u] == nil && !c.activeUserIds.contains(u) { v.invites[u] = now }
            // 1.7.1: el servidor manda cuándo se llamó a cada agregado y si ya entró.
            for i in c.invited {
                if i.joined { v.invites[i.userId] = nil } else if let at = ISODate.parse(i.at), !c.activeUserIds.contains(i.userId) { v.invites[i.userId] = at }
            }
            for u in c.activeUserIds { v.invites[u] = nil }
            if c.endedAt != nil, v.phase != .ended { Task { await teardown(outcome: .ended) }; return }
            v.call = c
            if v != view { view = v }
        }
        if let r = ringing, r.call.id == c.id, c.endedAt != nil || (store?.me.map { c.activeUserIds.contains($0.id) } ?? false) { dismissRing() }
        if systemCalls?.hasIncoming(c.id) == true, let reason = CallRules.incomingEnd(c, callId: c.id, me: store?.me?.id) {
            systemCalls?.endIncoming(c.id, reason: reason)
        }
    }

    // MARK: Llamada entrante

    func showIncoming(_ call: CallDTO, callerName: String, title: String?) {
        guard view?.call.id != call.id, call.endedAt == nil else { return }
        // Ya suena en la pantalla del sistema (llegó por push VoIP): no se duplica el aviso.
        if systemCalls?.hasIncoming(call.id) == true { return }
        ringing = IncomingCall(call: call, callerName: callerName, title: title)
        // Quien llama ve «Sonando…» (CH029).
        if let store { Task { try? await store.ringingCallRequest(call.id) } }
        ringTask?.cancel()
        ringTask = Task { @MainActor [weak self] in
            // Suena y vibra hasta 45 s o hasta que se conteste, se rechace o termine.
            let until = Date().addingTimeInterval(TimeInterval(CallRules.ringSeconds))
            while !Task.isCancelled, Date() < until {
                RingTone.play(self?.store?.me?.ringtone)
                try? await Task.sleep(nanoseconds: UInt64(ChatSounds.ringEvery * 1_000_000_000))
            }
            if !Task.isCancelled, self?.ringing?.call.id == call.id { self?.ringing = nil }
        }
    }

    /// «Ahora no»: deja de sonar en todos mis dispositivos (POST /calls/:id/decline → call.declined).
    func decline() {
        guard let r = ringing else { return }
        dismissRing()
        if let store { Task { try? await store.declineCallRequest(r.call.id) } }
    }

    /// Otro dispositivo mío contestó o rechazó (call.answered / call.declined): deja de sonar y quita el aviso.
    func stopRinging(callId: String, declined: Bool = false) {
        if ringing?.call.id == callId { dismissRing() }
        systemCalls?.endIncoming(callId, reason: declined ? .declinedElsewhere : .answeredElsewhere)
        CallPushCleanup.remove(callId: callId)
    }

    /// «Pasar aquí» desde la franja de llamada en otro dispositivo.
    func handOff(_ call: CallDTO, from deviceKey: String?) {
        handOffFrom = deviceKey
        Task { do { try await join(call.id, camera: false) } catch { store?.show(L10n.errorText(error)) } }
    }

    func dismissRing() {
        ringTask?.cancel(); ringTask = nil
        RingTone.stop(store?.me?.ringtone)
        ringing = nil
    }

    func answer(camera: Bool) {
        guard let r = ringing else { return }
        dismissRing()
        Task {
            do { try await join(r.call.id, camera: camera, incoming: true, callerName: r.callerName) } catch { store?.show(L10n.errorText(error)) }
        }
    }

    // MARK: Transcripción

    private func queue(_ finals: [CallSegmentInput]) {
        guard !finals.isEmpty else { return }
        outbox.append(contentsOf: finals)
        scheduleFlush(CallRules.flushSeconds)
    }

    private func scheduleFlush(_ seconds: Double) {
        guard flushTask == nil else { return }
        flushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            self.flushTask = nil
            await self.flush()
        }
    }

    /// Manda las frases finales pendientes (lotes de hasta 50). Sin red se reintenta; fuera de la llamada se descartan.
    func flush() async {
        flushTask?.cancel(); flushTask = nil
        guard let id = view?.call.id, let store, !outbox.isEmpty, guest == nil else { return }
        let batch = Array(outbox.prefix(CallRules.maxBatch))
        outbox.removeFirst(batch.count)
        do {
            try await store.sendCallTranscriptRequest(id, batch)
            sentBatches += 1
        } catch {
            if !CallRules.dropBatch(error) { outbox.insert(contentsOf: batch, at: 0); scheduleFlush(5); return }
        }
        if !outbox.isEmpty { scheduleFlush(0.5) }
    }

    // MARK: CallMediaDelegate

    func mediaDidStart() {
        guard view?.phase == .connecting else { return }
        view?.phase = .live
        // Saliente conectada: Recientes cuenta la duración desde aquí.
        if let id = systemCallId, systemOutgoing { systemCalls?.reportConnected(id) }
        // Auricular por defecto en voz, altavoz en video (si hay Bluetooth o audífonos, se quedan esos).
        refreshAudio()
        if let v = view, let target = CallRules.defaultOutput(v.audioDevices, video: v.camera || v.call.isVideo) { chooseAudio(target) }
        // «Pasar aquí»: ya conectado, se saca a mi otro dispositivo.
        if let key = handOffFrom, let id = view?.call.id, let store {
            handOffFrom = nil
            Task { _ = try? await store.leaveCallRequest(id, deviceKey: key) }
        }
    }

    /// Lee las salidas de audio disponibles y la activa.
    func refreshAudio() {
        guard let media else { return }
        view?.audioDevices = media.audioDevices()
        view?.audioOut = media.activeAudioDevice()
    }

    func chooseAudio(_ id: String) {
        media?.chooseAudioDevice(id)
        view?.audioOut = id
        refreshAudio()
        if view?.audioOut == nil { view?.audioOut = id }
    }

    /// 🔊: con solo auricular y altavoz, alterna; con más salidas la vista muestra la lista.
    func toggleSpeaker() {
        guard let v = view else { return }
        let onSpeaker = v.audioDevices.first { $0.id == v.audioOut }?.kind == .speaker
        let target = v.audioDevices.first { $0.kind == (onSpeaker ? .receiver : .speaker) }
        if let target { chooseAudio(target.id) }
    }
    func mediaDidStop(error: String?) {
        guard !leaving, let v = view else { return }
        if let error { view?.error = error }
        let id = v.call.id, g = guest
        Task { await teardown(keepError: error != nil, outcome: .ended, cause: error != nil ? .failed : .remote); await leaveRemote(id, guest: g) }
    }
    func mediaMuteChanged(_ muted: Bool) { view?.muted = muted }
    func mediaTileAdded(_ tile: CallTile) {
        guard var v = view else { return }
        if tile.content {
            v.screens.removeAll { $0.tileId == tile.tileId }
            v.screens.append(tile)
        } else {
            v.tiles.removeAll { $0.tileId == tile.tileId }
            v.tiles.append(tile)
        }
        if v != view { view = v }
    }
    func mediaTileRemoved(_ tileId: Int) {
        guard var v = view else { return }
        v.tiles.removeAll { $0.tileId == tileId }
        v.screens.removeAll { $0.tileId == tileId }
        if v != view { view = v }
    }
    func mediaSpeaking(_ userIds: [String]) {
        // CH038: si ya se oye a otra persona, el tono se calla aunque el socket aún no avise que entró.
        if ringbackOn, let me = store?.me?.id, userIds.contains(where: { CallRules.personId($0) != me }) { ringbackOver = true; setRingback(false) }
        if view?.speaking != userIds { view?.speaking = userIds }
    }
    func mediaRemoteMute(_ userIds: [String], muted: Bool) {
        guard var v = view else { return }
        if muted { v.mutedUsers.formUnion(userIds) } else { v.mutedUsers.subtract(userIds) }
        view = v
    }
    func mediaTranscript(_ pieces: [TranscriptPiece]) {
        guard let v = view else { return }
        let r = CallRules.applyTranscript(v.captions, pieces)
        view?.captions = r.captions
        queue(r.finals)
    }

    // MARK: Audio del sistema

    enum CallMediaError: Error {
        case microphone
        var text: String { L("call.micDenied") }
    }

    static func microphoneAllowed() async -> Bool {
        await withCheckedContinuation { cont in
            AVAudioApplication.requestRecordPermission { cont.resume(returning: $0) }
        }
    }

    /// playAndRecord / voiceChat: cancelación de eco y la llamada sigue en segundo plano (UIBackgroundModes audio).
    static func activateAudioSession(video: Bool) throws {
        try configureAudioCategory(video: video)
        try AVAudioSession.sharedInstance().setActive(true)
    }

    /// Solo la categoría (con CallKit la activa el sistema: CallKitBridge la pone al ejecutar la acción).
    static func configureAudioCategory(video: Bool) throws {
        var options: AVAudioSession.CategoryOptions = [.allowBluetoothHFP, .allowBluetoothA2DP]
        if video { options.insert(.defaultToSpeaker) }
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: video ? .videoChat : .voiceChat, options: options)
    }

    static func deactivateAudioSession() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        restoreAppAudioCategory()
    }

    /// De vuelta al modo de los sonidos de la app (no interrumpen otra música y respetan el modo silencio).
    static func restoreAppAudioCategory() {
        try? AVAudioSession.sharedInstance().setCategory(.ambient, mode: .default, options: [.mixWithOthers])
    }
}

/// Tono de llamada elegido (docs/SONIDOS.md), un ciclo cada 2,2 s, con vibración. No depende de «Sonido de mensajes».
@MainActor
enum RingTone {
    static func play(_ ringtone: String?) {
        guard !AppConfig.isRunningUnitTests else { return }
        ChoiceSoundPlayer.shared.play(ChatSounds.ringFile(ringtone), force: true)
        AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
    }
    static func stop(_ ringtone: String?) { ChoiceSoundPlayer.shared.stop(ChatSounds.ringFile(ringtone)) }
}

/// CH038: tono de «llamando» (425 Hz, 1 s sí y 4 s no) en la sesión de audio de la llamada, ya activa.
@MainActor
final class Ringback {
    static let shared = Ringback()
    private var player: AVAudioPlayer?

    func start() {
        guard !AppConfig.isRunningUnitTests else { return }
        if player == nil, let p = try? AVAudioPlayer(data: CallRules.ringbackWAV(), fileTypeHint: AVFileType.wav.rawValue) {
            p.numberOfLoops = -1
            p.volume = CallRules.ringbackVolume
            p.prepareToPlay()
            player = p
        }
        guard let p = player else { return }
        // El primer pitido de una vez.
        p.currentTime = 0
        p.play()
    }

    func stop() { player?.stop() }
}

// MARK: - Red

extension AppStore {
    /// Estado local de la llamada activa de una conversación (null en el API = no hay).
    /// `keepDevices`: el call.updated de la conversación no trae myDevices: se conserva el último conocido.
    func putCall(_ call: CallDTO, keepDevices: Bool = false) {
        let cid = call.conversationId
        var call = call
        if keepDevices, call.myDevices.isEmpty, let prev = liveCalls[cid], prev.id == call.id { call.myDevices = prev.myDevices }
        let next = CallRules.merge(liveCalls[cid], call)
        // Sin cambios no sube la revisión (la pestaña Llamadas recarga con ella: evita recargar sin fin).
        if next == liveCalls[cid], callsChecked.contains(cid) { callCenter.callChanged(call); return }
        liveCalls[cid] = next
        callsChecked.insert(cid)
        callsRevision += 1
        callCenter.callChanged(call)
    }

    func loadCall(_ conversationId: String) async {
        guard data?.callsEnabled == true else { return }
        let stamp = sessionStamp
        guard let r: CallResult = try? await api.request("/conversations/\(conversationId)/call"), (try? requireSession(stamp)) != nil else { return }
        callsChecked.insert(conversationId)
        if let c = r.call { putCall(c) } else if liveCalls[conversationId] != nil { liveCalls[conversationId] = nil; callsRevision += 1 }
    }

    func startCallRequest(_ conversationId: String, kind: String) async throws -> CallJoinDTO {
        let j: CallJoinDTO = try await api.request("/conversations/\(conversationId)/call", method: "POST", json: ["kind": kind, "deviceKey": CallRules.deviceKey])
        putCall(j.call)
        return j
    }

    func joinCallRequest(_ callId: String) async throws -> CallJoinDTO {
        let j: CallJoinDTO = try await api.request("/calls/\(callId)/join", method: "POST", json: ["deviceKey": CallRules.deviceKey])
        putCall(j.call)
        return j
    }

    // Invitados por enlace: API público, sin sesión (el token del enlace o el secreto del invitado).
    private func linkPath(_ token: String) -> String { token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? token }

    func previewCallLink(_ token: String) async throws -> GuestCallPreviewDTO {
        try await api.publicRequest("/call-links/\(linkPath(token))")
    }

    func joinCallLink(_ token: String, name: String) async throws -> GuestJoinDTO {
        try await api.publicRequest("/call-links/\(linkPath(token))/join", method: "POST", json: ["name": name])
    }

    func guestHeartbeat(_ guestId: String, secret: String) async throws -> GuestCallStateDTO {
        try await api.publicRequest("/call-guests/\(linkPath(guestId))/heartbeat", method: "POST", json: ["secret": secret])
    }

    func guestLeave(_ guestId: String, secret: String) async throws {
        let _: GuestOk = try await api.publicRequest("/call-guests/\(linkPath(guestId))/leave", method: "POST", json: ["secret": secret])
    }

    func callHeartbeatRequest(_ callId: String) async throws {
        try await api.requestData("/calls/\(callId)/heartbeat", method: "POST", json: ["deviceKey": CallRules.deviceKey])
    }

    /// «Ahora no»: deja de sonar en todos mis dispositivos (los demás no se enteran).
    func declineCallRequest(_ callId: String) async throws {
        try await api.requestData("/calls/\(callId)/decline", method: "POST", json: [:])
    }

    /// CH029: mi teléfono está sonando (aviso de la app o pantalla del sistema): quien llama ve «Sonando…».
    func ringingCallRequest(_ callId: String) async throws {
        try await api.requestData("/calls/\(callId)/ringing", method: "POST", json: [:])
    }

    /// La llamada en curso de una conversación (nil si no hay), sin tocar el estado local.
    func activeCallRequest(_ conversationId: String) async throws -> CallDTO? {
        let r: CallResult = try await api.request("/conversations/\(conversationId)/call")
        return r.call
    }

    /// Llegó el número de perdidas sin ver (bootstrap o calls.missed). Con la pestaña Llamadas abierta se marca vista otra vez.
    func applyMissedCalls(_ n: Int) {
        let next = CallRules.missedCount(current: missedCalls, incoming: n)
        if next != missedCalls { missedCalls = next }
        if next > 0, tab == .calls { markCallsSeen() }
    }

    /// Abrí Llamadas: el número rojo se quita aquí y en mis otros dispositivos (POST /calls/seen; los errores se ignoran).
    func markCallsSeen() {
        if missedCalls != 0 { missedCalls = 0 }
        guard data?.callsEnabled == true else { return }
        let api = api
        Task { _ = try? await api.requestData("/calls/seen", method: "POST", json: [:]) }
    }

    /// Llamadas sin terminar de mis conversaciones (y a las que me invitaron): «En curso ahora».
    func activeCalls() async throws -> [ActiveCallDTO] {
        let r: ActiveCallsPage = try await api.request("/calls/active")
        for c in r.calls { putCall(c.call) }
        return r.calls
    }

    /// `deviceKey`: saca solo a ese dispositivo mío («Pasar aquí»).
    @discardableResult
    func leaveCallRequest(_ callId: String, forAll: Bool = false, deviceKey: String? = nil) async throws -> CallDTO? {
        let body: [String: Any] = ["deviceKey": deviceKey ?? CallRules.deviceKey]
        let r: CallResult = try await api.request("/calls/\(callId)/\(forAll ? "end" : "leave")", method: "POST", json: body)
        if let c = r.call { putCall(c) }
        return r.call
    }

    func setCallTranscriptionRequest(_ callId: String, on: Bool, aiSummary: Bool) async throws -> CallDTO? {
        let r: CallResult = try await api.request("/calls/\(callId)/transcription", method: "POST", json: ["on": on, "aiSummary": aiSummary])
        if let c = r.call { putCall(c) }
        return r.call
    }

    func sendCallTranscriptRequest(_ callId: String, _ segments: [CallSegmentInput]) async throws {
        try await api.requestData("/calls/\(callId)/transcript", method: "POST", json: ["segments": segments.map(\.json)])
    }

    func callTranscript(_ callId: String) async throws -> CallTranscriptDTO {
        try await api.request("/calls/\(callId)/transcript")
    }

    func callHistory(before: String? = nil) async throws -> CallHistoryPage {
        var path = "/calls?limit=30"
        if let before, let q = before.addingPercentEncoding(withAllowedCharacters: .alphanumerics) { path += "&before=\(q)" }
        return try await api.request(path)
    }

    /// Enviar el resumen o la transcripción a otro chat (sale como mensaje mío).
    func shareCall(_ callId: String, to conversationId: String, what: CallShareWhat) async throws {
        try await requireName([conversationId])
        try await api.requestData("/calls/\(callId)/share", method: "POST", json: ["conversationId": conversationId, "what": what.rawValue])
    }
}

/// `{ ok: true }` de /call-guests/:id/leave.
private struct GuestOk: Decodable {}

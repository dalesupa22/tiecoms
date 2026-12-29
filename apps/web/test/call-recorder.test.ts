import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseAudioInput, hangUp, joinAsGuest, setTranscription, startCall, toggleMute } from '../src/call.ts';

// La entrada de Chime es la única pista de la llamada. Un segundo getUserMedia
// recibiría otro micrófono, independiente de los cambios de dispositivo y de mute.
type Mic = { id: string; active: boolean; getTracks: () => { stop: () => void }[] };
const stopTrack = vi.fn();
const mic = (id: string): Mic => ({ id, active: true, getTracks: () => [{ stop: stopTrack }] });
const getUserMedia = vi.fn(async () => mic('solo-permiso'));
const sent = vi.fn(async (_id: string, _audio: Blob) => {});
const call = (transcribing: boolean) => ({ id: 'k', callId: 'k', conversationId: 'chat', active: true, startedAt: new Date().toISOString(), transcribing });
vi.mock('../src/app-client.ts', () => ({
  apiUrl: (path: string) => path,
  client: {
    subscribe() {}, startCall: async () => ({ call: call(true) }), leaveCall: async () => {},
    setCallTranscription: async (_id: string, on: boolean) => call(on),
    sendCallAudio: (id: string, audio: Blob) => sent(id, audio),
  },
}));

vi.mock('amazon-chime-sdk-js', () => {
  class Devices {
    observer!: { audioInputDidChange: (s: Mic | undefined) => void };
    addMediaStreamBrokerObserver(observer: Devices['observer']) { this.observer = observer; }
  }
  return {
    ConsoleLogger: class {}, LogLevel: {}, DefaultDeviceController: Devices,
    MeetingSessionConfiguration: class {}, DefaultActiveSpeakerPolicy: class {},
    DefaultMeetingSession: class {
      audioVideo = this;
      observer!: { audioVideoDidStart: () => void };
      mute!: (on: boolean) => void;
      constructor(_config: unknown, _logger: unknown, private devices: Devices) {}
      listAudioInputDevices() { return [{ deviceId: 'usb' }]; }
      async startAudioInput(id: string) { this.devices.observer.audioInputDidChange(mic(id)); }
      bindAudioElement() {}
      addObserver(observer: { audioVideoDidStart: () => void }) { this.observer = observer; }
      addContentShareObserver() {}
      realtimeSubscribeToMuteAndUnmuteLocalAudio(cb: (on: boolean) => void) { this.mute = cb; }
      realtimeMuteLocalAudio() { this.mute(true); }
      realtimeUnmuteLocalAudio() { this.mute(false); }
      realtimeSubscribeToAttendeeIdPresence() {}
      subscribeToActiveSpeakerDetector() {}
      start() { this.observer.audioVideoDidStart(); }
      stopContentShare() {}
      stopLocalVideoTile() {}
      async stopVideoInput() {}
      async stopAudioInput() { this.devices.observer.audioInputDidChange(undefined); }
      stop() {}
    },
  };
});

const recording = new Set<Recorder>();
class Recorder {
  static isTypeSupported() { return true; }
  state = 'inactive';
  samples: string[] = [];
  ondataavailable!: (event: { data: Blob }) => void;
  onstop!: () => void;
  constructor(readonly stream: Mic) {}
  start() { this.state = 'recording'; recording.add(this); }
  stop() {
    this.state = 'inactive';
    recording.delete(this);
    // La notificación real de cierre llega de forma asíncrona.
    void Promise.resolve().then(() => {
      this.ondataavailable({ data: new Blob(this.samples) });
      this.onstop();
    });
  }
}
const say = (words: string) => recording.forEach((r) => r.samples.push(r.stream.id + '/' + words));
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const audio = async () => Promise.all(sent.mock.calls.map(([, blob]) => blob.text()));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal('document', { createElement: () => ({}) });
  vi.stubGlobal('addEventListener', vi.fn());
  vi.stubGlobal('removeEventListener', vi.fn());
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('AudioContext', class {
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { getFloatTimeDomainData: (b: Float32Array) => b.fill(0.1) }; }
    async close() {}
  });
});
afterEach(async () => {
  await hangUp();
  recording.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('micrófono de la transcripción', () => {
  it('corta al silenciar, ignora la voz privada y reanuda en la entrada elegida', async () => {
    await startCall('chat', 'audio');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    say('antes');
    await advance(1_000);
    toggleMute();
    expect(recording.size).toBe(0);
    say('privado');
    await chooseAudioInput('bluetooth');
    await advance(21_000);
    expect(recording.size).toBe(0);
    expect(await audio()).toEqual(['usb/antes']);
    toggleMute();
    say('después');
    await advance(1_000);
    await chooseAudioInput('externo');
    say('otra entrada');
    await advance(1_000);
    await setTranscription(false);
    expect(recording.size).toBe(0);
    await advance(0);
    expect(await audio()).toEqual(['usb/antes', 'bluetooth/después', 'externo/otra entrada']);
    expect(stopTrack).toHaveBeenCalledTimes(1); // Solo la comprobación de permisos.
  });

  it('no inicia en mute y el cierre de un bloque anterior no cancela una reanudación rápida', async () => {
    await startCall('chat', 'audio');
    toggleMute();
    await setTranscription(false);
    await setTranscription(true);
    expect(recording.size).toBe(0);
    toggleMute();
    say('primero');
    await advance(900);
    toggleMute();
    say('privado');
    toggleMute();
    say('segundo');
    await advance(20_000);
    expect(await audio()).toEqual(['usb/primero', 'usb/segundo']);
    expect(recording.size).toBe(1);
  });

  it('aplica el mismo corte al invitado y conserva el último fragmento al colgar', async () => {
    const posts = vi.fn(async (_path: string, _init: RequestInit) =>
      Response.json({ guestId: 'g', secret: 'clave-de-prueba', call: call(true) }));
    vi.stubGlobal('fetch', posts);
    await joinAsGuest('enlace', 'Ana', false);
    say('hola');
    await advance(1_000);
    toggleMute();
    expect(recording.size).toBe(0);
    say('privado');
    await advance(2_000);
    toggleMute();
    say('adiós');
    await advance(1_000);
    await hangUp();
    await advance(0);
    const pieces = posts.mock.calls.filter(([path]) => path === '/api/v1/call-guests/g/audio');
    expect(await Promise.all(pieces.map(([, init]) => (init.body as Blob).text()))).toEqual(['usb/hola', 'usb/adiós']);
    expect(pieces[1]?.[1].headers).toMatchObject({ 'x-guest-secret': 'clave-de-prueba', 'x-seg-id': expect.stringMatching(/^mic2-/) });
    expect(sent).not.toHaveBeenCalled();
    expect(recording.size).toBe(0);
  });
});

/**
 * Actualizar la app de computador sin descargar ni reemplazar (docs/ACTUALIZAR.md). La parte nativa (actualizar.rs) busca, baja, comprueba la
 * firma e instala; aquí va el orden: lo nuevo se baja callado y solo entonces se ofrece. Así actualizar es un toque que tarda un par de
 * segundos, y la app nunca se cierra sin que la persona lo diga. Sin DOM ni textos.
 */
export interface Native {
  /** La versión que hay para esta instalación, o null. */
  check: () => Promise<string | null>;
  download: (percent: (n: number) => void) => Promise<void>;
  /** Instala esa versión, que tiene que ser la bajada, y vuelve a abrir la app. */
  install: (version: string) => Promise<void>;
}
/** Lo que se publicó (/app-version) y es más nuevo que esta app. */
export interface Release { version: string; url: string }
/** Lo que no se puede cortar volviendo a abrir: una llamada, o algo sin guardar o sin enviar. */
export type Busy = 'call' | 'unsaved' | null;
export type Step =
  | { at: 'none' }
  /** Queda la descarga de siempre: aquí no se puede, o no se pudo. `failed`: ya estaba bajada y no se dejó instalar. */
  | { at: 'byHand'; version: string; url: string; failed: boolean }
  /** Había una lista y salió otra: se ve cómo baja. La primera vez no se muestra nada. */
  | { at: 'getting'; version: string; percent: number }
  /** Ya está aquí. `checking`: la tocaron, y se mira si sigue siendo la publicada. */
  | { at: 'ready' | 'checking' | 'installing'; version: string };

/** 0.3.32 → 332, como `latest_build` en app_releases. */
export const desktopCode = (v: string) => { const m = v.match(/^(\d+)\.(\d+)\.(\d+)/); return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : 0; };

/** Cuánto se espera después de una bajada que falló. A la cuarta queda «Descargar» hasta que se vuelva a abrir la app: cada intento la baja entera. */
const WAITS = [10, 30, 60].map((min) => min * 60_000);

export function createUpdater({ published, native, busy, ask, say, show, now = Date.now }: {
  /** Lo publicado hoy, o null si no hay nada más nuevo (también cuando se retiró). Falla si no hay red. */
  published: () => Promise<Release | null>;
  native: Native;
  busy: () => Promise<Busy>;
  /** Se perdería algo: ¿sigue? */
  ask: () => Promise<boolean>;
  /** Por qué no se hizo nada. */
  say: (why: 'call' | 'offline' | 'gone') => void;
  show: (s: Step) => void;
  now?: () => number;
}) {
  let step: Step = { at: 'none' }, got: string | null = null, looking: Promise<void> | null = null, tapped = false;
  const fails = new Map<string, { n: number; next: number }>(), stuck = new Set<string>();
  const to = (s: Step) => { step = s; show(s); };
  const byHand = (r: Release) => to({ at: 'byHand', version: r.version, url: r.url, failed: stuck.has(r.version) });

  async function bring(r: Release, seen: boolean): Promise<void> {
    got = null;
    const f = fails.get(r.version);
    if (stuck.has(r.version) || (f && (f.n > WAITS.length || now() < f.next))) return byHand(r);
    if (seen) to({ at: 'getting', version: r.version, percent: 0 });
    // El paquete tiene que ser de la misma versión que se anunció: mientras se publica o se retira una, pueden no coincidir.
    if ((await native.check().catch(() => null)) !== r.version) return byHand(r);
    try { await native.download((percent) => { if (step.at === 'getting') to({ ...step, percent }); }); } catch {
      const n = f?.n ?? 0;
      fails.set(r.version, { n: n + 1, next: now() + (WAITS[n] ?? 0) });
      return byHand(r);
    }
    got = r.version;
    to({ at: 'ready', version: r.version });
  }
  async function review(): Promise<void> {
    let r: Release | null;
    try { r = await published(); } catch { return; } // Sin red: queda como estaba.
    if (tapped) return;
    if (!r) { got = null; if (step.at !== 'none') to({ at: 'none' }); return; }
    if (r.version !== got) await bring(r, step.at === 'ready');
  }
  return {
    /** Al volver a la ventana y cada tanto. No estorba si ya se está mirando, bajando o instalando. */
    look: (): Promise<void> => (tapped ? Promise.resolve() : (looking ??= review().finally(() => { looking = null; }))),
    /** Tocó «Actualizar». */
    async go(): Promise<void> {
      if (tapped || step.at !== 'ready') return;
      const { version } = step;
      tapped = true;
      try {
        const why = await busy();
        if (why === 'call') return say('call');
        if (why === 'unsaved' && !(await ask())) return;
        to({ at: 'checking', version });
        let r: Release | null;
        try { r = await published(); } catch { to({ at: 'ready', version }); return say('offline'); }
        // La retiraron mientras esperaba: poner una versión mala es justo lo que retirarla quería evitar.
        if (!r) { got = null; to({ at: 'none' }); return say('gone'); }
        if (r.version !== version) return await bring(r, true);
        // Pudo entrar una llamada mientras contestaba.
        if ((await busy()) === 'call') { to({ at: 'ready', version }); return say('call'); }
        to({ at: 'installing', version });
        try { await native.install(version); } catch { got = null; stuck.add(version); byHand(r); }
      } finally { tapped = false; }
    },
  };
}

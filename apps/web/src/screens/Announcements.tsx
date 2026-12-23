/**
 * CH102 Panel de comunicados (solo equipo de chaggu, docs/COMUNICADOS.md): crear, programar, previsualizar, prender y
 * apagar escenas y avisos generales en todas las apps sin publicar otra versión.
 */
import { useEffect, useState } from 'react';
import { ChristmasParams, type AnnouncementAdminDTO, type AnnouncementDTO, type AnnouncementInput, type AnnouncementPlatform } from '@tiecoms/contracts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { errorText, getLang } from '../i18n.ts';
import { toast } from '../menu.tsx';
import { AnnouncementView } from '../seasonal.tsx';
import './announcements.css';

const tr = (es: string, en: string) => getLang() === 'en' ? en : es;
const PLATFORMS: AnnouncementPlatform[] = ['web', 'desktop', 'ios', 'android'];
const PLATFORM_LABEL: Record<AnnouncementPlatform, string> = { web: 'Web', desktop: tr('Escritorio', 'Desktop'), ios: 'iPhone', android: 'Android' };
const FREQ_LABEL = { once: tr('Una sola vez', 'Once'), daily: tr('Una vez al día', 'Once a day'), every_open: tr('Cada vez que abre', 'Every open') };

const HTML_TEMPLATE = `<!doctype html>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  html,body{margin:0;height:100%;overflow:hidden;font-family:system-ui,-apple-system,sans-serif;color:#fff;
    background:radial-gradient(120% 80% at 50% 0%,#3b1d6b,#160b2e)}
  .wrap{height:100%;display:grid;place-items:center;text-align:center}
  h1{font-size:clamp(32px,8vw,64px);margin:0;animation:in .9s cubic-bezier(.2,.8,.2,1) both}
  p{opacity:.8;animation:in .9s .3s both}
  @keyframes in{from{opacity:0;transform:translateY(16px) scale(.96)}}
  .dot{position:absolute;width:8px;height:8px;border-radius:50%;animation:fall linear infinite}
  @keyframes fall{to{transform:translateY(110vh) rotate(720deg)}}
</style>
<div class="wrap"><div><h1 id="t">¡Feliz año nuevo!</h1><p id="s">de parte de todo el equipo de chaggu ✨</p></div></div>
<script>
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get('lang') === 'en') { t.textContent = 'Happy New Year!'; s.textContent = 'from all of us at chaggu ✨'; }
  if (q.get('reducedMotion') !== '1') for (let i = 0; i < 80; i++) {
    const d = document.createElement('i'); d.className = 'dot';
    d.style.cssText = 'left:' + Math.random()*100 + '%;top:-10px;background:hsl(' + Math.random()*360 + ',90%,65%);animation-duration:' + (3+Math.random()*4) + 's;animation-delay:' + (-Math.random()*5) + 's';
    document.body.appendChild(d);
  }
  // Cerrar desde la página: así lo cierra chaggu en web, escritorio, iPhone y Android.
  setTimeout(() => parent.postMessage({ type: 'chaggu:close' }, '*'), 6000);
</script>`;

const toLocalInput = (iso: string) => { const d = new Date(iso); const z = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; };
const fromLocalInput = (v: string) => new Date(v).toISOString();

type Draft = AnnouncementInput & { id: string | null; revision: number; frameUrl: string | null };

function blank(kind: 'scene' | 'html'): Draft {
  const start = new Date(); start.setMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 7 * 86_400_000);
  return {
    id: null, revision: 1, frameUrl: null, name: kind === 'scene' ? tr('Navidad', 'Christmas') : tr('Nuevo comunicado', 'New announcement'),
    kind, scene: kind === 'scene' ? 'christmas' : null, params: kind === 'scene' ? ChristmasParams.parse({}) : {},
    html: kind === 'html' ? HTML_TEMPLATE : null, startsAt: start.toISOString(), endsAt: end.toISOString(), frequency: 'daily',
    platforms: [...PLATFORMS], signedOut: false, priority: 0, enabled: false,
  };
}
const fromDTO = (a: AnnouncementAdminDTO): Draft => ({
  id: a.id, revision: a.revision, frameUrl: a.frameUrl, name: a.name, kind: a.kind, scene: a.scene, params: a.params, html: a.html,
  startsAt: a.startsAt, endsAt: a.endsAt, frequency: a.frequency, platforms: a.platforms, signedOut: a.signedOut, priority: a.priority, enabled: a.enabled,
});
const asDTO = (d: Draft): AnnouncementDTO => ({
  id: d.id ?? 'preview', revision: d.revision, kind: d.kind, scene: d.scene, params: d.params, frameUrl: d.frameUrl,
  frequency: d.frequency, startsAt: d.startsAt, endsAt: d.endsAt, priority: d.priority, signedOut: d.signedOut,
});

function status(a: AnnouncementAdminDTO) {
  const now = Date.now();
  if (!a.enabled) return { cls: 'off', label: tr('Apagado', 'Off') };
  if (new Date(a.endsAt).getTime() <= now) return { cls: 'done', label: tr('Terminó', 'Ended') };
  if (new Date(a.startsAt).getTime() > now) return { cls: 'soon', label: tr('Programado', 'Scheduled') };
  return { cls: 'live', label: tr('Al aire', 'Live') };
}
const fmt = (iso: string) => new Date(iso).toLocaleString(getLang() === 'en' ? 'en' : 'es', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function AnnouncementsAdmin() {
  const me = useClient((s) => s.data?.me);
  const [list, setList] = useState<AnnouncementAdminDTO[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<AnnouncementDTO | null>(null);
  const load = () => client.adminAnnouncements().then((r) => setList(r.announcements)).catch((e) => toast(errorText(e)));
  useEffect(() => { if (me?.platformAdmin) void load(); }, [me?.platformAdmin]);

  if (!me?.platformAdmin) return <div className="page"><div className="page-narrow"><h1>{tr('Comunicados', 'Announcements')}</h1><p className="hint">{tr('Solo el equipo de chaggu administra los comunicados.', 'Only the chaggu team manages announcements.')}</p></div></div>;

  const toggle = (a: AnnouncementAdminDTO) => client.saveAnnouncement(a.id, { ...fromDTO(a), enabled: !a.enabled })
    .then(() => { toast(!a.enabled ? tr('Prendido: lo verán al abrir chaggu', 'On: people will see it when they open chaggu') : tr('Apagado', 'Off')); void load(); })
    .catch((e) => toast(errorText(e)));
  const remove = (a: AnnouncementAdminDTO) => onYes(tr(`¿Borrar «${a.name}»?`, `Delete “${a.name}”?`), tr('Borrar', 'Delete'), () => client.deleteAnnouncement(a.id).then(load).catch((e) => toast(errorText(e))));

  return <div className="page"><div className="page-narrow ann-admin" style={{ maxWidth: 980 }}>
    <div className="row"><h1 className="grow">📣 {tr('Comunicados', 'Announcements')}</h1>
      <button className="btn small" onClick={() => setDraft(blank('scene'))}>🎄 {tr('Escena navideña', 'Christmas scene')}</button>
      <button className="btn small primary" onClick={() => setDraft(blank('html'))}>✨ {tr('HTML libre', 'Custom HTML')}</button>
    </div>
    <p className="hint">{tr('Lo que prendas aquí aparece al abrir chaggu en web, escritorio, iPhone y Android, sin publicar otra versión. Cada persona puede apagar las animaciones de temporada en su menú.',
      'Whatever you turn on here shows when people open chaggu on web, desktop, iPhone and Android, with no new release. Anyone can turn seasonal animations off from their menu.')}</p>

    {draft && <Editor draft={draft} onChange={setDraft} onCancel={() => setDraft(null)} onPreview={setPreview}
      onSaved={(a) => { setDraft(fromDTO(a)); void load(); }} />}

    {!list ? <p className="hint">…</p> : list.length === 0 ? <p className="hint">{tr('Aún no hay comunicados.', 'No announcements yet.')}</p> : (
      <div className="ann-list">{list.map((a) => { const st = status(a); return (
        <div key={a.id} className={`ann-item${draft?.id === a.id ? ' is-editing' : ''}`}>
          <div className="ann-icon">{a.kind === 'html' ? '✨' : '🎄'}</div>
          <div className="grow">
            <div className="ann-name">{a.name} <span className={`ann-badge ${st.cls}`}>{st.label}</span></div>
            <div className="small muted">{fmt(a.startsAt)} → {fmt(a.endsAt)} · {FREQ_LABEL[a.frequency]} · {a.platforms.map((p) => PLATFORM_LABEL[p]).join(', ')}{a.signedOut ? ` · ${tr('también sin sesión', 'also signed out')}` : ''}{a.revision > 1 ? ` · rev ${a.revision}` : ''}</div>
          </div>
          <label className="ann-switch" title={a.enabled ? tr('Apagar', 'Turn off') : tr('Prender', 'Turn on')}><input type="checkbox" checked={a.enabled} onChange={() => toggle(a)} /><span /></label>
          <button className="btn small" onClick={() => setPreview(asDTO(fromDTO(a)))}>▶ {tr('Ver', 'Preview')}</button>
          <button className="btn small" onClick={() => setDraft(fromDTO(a))}>✎</button>
          <button className="btn small" onClick={() => remove(a)} aria-label={tr('Borrar', 'Delete')}>🗑</button>
        </div>); })}</div>
    )}
    {preview && <AnnouncementView a={preview} onDone={() => setPreview(null)} />}
  </div></div>;
}

function Editor({ draft, onChange, onCancel, onSaved, onPreview }: {
  draft: Draft; onChange: (d: Draft) => void; onCancel: () => void; onSaved: (a: AnnouncementAdminDTO) => void; onPreview: (a: AnnouncementDTO) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [reshow, setReshow] = useState(false);
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const p = ChristmasParams.safeParse(draft.params).data ?? ChristmasParams.parse({});
  const setP = (patch: Partial<ChristmasParams>) => set({ params: { ...p, ...patch } });
  const save = (then?: (a: AnnouncementAdminDTO) => void) => {
    setBusy(true);
    const { id, revision: _r, frameUrl: _f, ...input } = draft;
    client.saveAnnouncement(id, { ...input, reshow: reshow || undefined })
      .then((a) => { setReshow(false); toast(tr('Guardado', 'Saved')); onSaved(a); then?.(a); })
      .catch((e) => toast(errorText(e))).finally(() => setBusy(false));
  };
  // La escena se ve al instante con lo que está en el formulario; el HTML se sirve aislado desde el API, así que se guarda primero.
  const previewNow = () => draft.kind === 'scene' ? onPreview(asDTO(draft)) : save((a) => onPreview({ ...asDTO(fromDTO(a)) }));

  return <div className="ann-editor">
    <div className="row"><strong className="grow">{draft.id ? tr('Editar comunicado', 'Edit announcement') : tr('Nuevo comunicado', 'New announcement')}</strong>
      <button className="btn small" onClick={onCancel}>✕</button></div>
    <label>{tr('Nombre interno', 'Internal name')}<input value={draft.name} maxLength={120} onChange={(e) => set({ name: e.target.value })} /></label>

    {draft.kind === 'scene' ? <fieldset>
      <legend>🎄 {tr('Escena navideña', 'Christmas scene')}</legend>
      <div className="ann-grid2">
        <label>{tr('Título (español)', 'Title (Spanish)')}<input value={p.title.es} maxLength={160} onChange={(e) => setP({ title: { ...p.title, es: e.target.value } })} /></label>
        <label>{tr('Título (inglés)', 'Title (English)')}<input value={p.title.en} maxLength={160} onChange={(e) => setP({ title: { ...p.title, en: e.target.value } })} /></label>
        <label>{tr('Subtítulo (español)', 'Subtitle (Spanish)')}<input value={p.subtitle.es} maxLength={160} onChange={(e) => setP({ subtitle: { ...p.subtitle, es: e.target.value } })} /></label>
        <label>{tr('Subtítulo (inglés)', 'Subtitle (English)')}<input value={p.subtitle.en} maxLength={160} onChange={(e) => setP({ subtitle: { ...p.subtitle, en: e.target.value } })} /></label>
      </div>
      <div className="ann-grid3">
        <label>{tr('Duración', 'Duration')} · {(p.durationMs / 1000).toFixed(1)} s<input type="range" min={2500} max={20000} step={100} value={p.durationMs} onChange={(e) => setP({ durationMs: +e.target.value })} /></label>
        <label>{tr('Estrellas', 'Stars')} · {p.stars}<input type="range" min={0} max={120} value={p.stars} onChange={(e) => setP({ stars: +e.target.value })} /></label>
        <label>{tr('Nieve', 'Snow')} · {p.snow}<input type="range" min={0} max={150} value={p.snow} onChange={(e) => setP({ snow: +e.target.value })} /></label>
      </div>
      <div className="row wrap gap">
        <span className="small muted">{tr('Cielo', 'Sky')}</span>
        {p.sky.map((c, i) => <input key={i} type="color" value={c} onChange={(e) => { const sky = [...p.sky] as typeof p.sky; sky[i] = e.target.value; setP({ sky }); }} />)}
        <label className="check"><input type="checkbox" checked={p.moon} onChange={(e) => setP({ moon: e.target.checked })} /> {tr('Luna', 'Moon')}</label>
        <label className="check"><input type="checkbox" checked={p.sleigh} onChange={(e) => setP({ sleigh: e.target.checked })} /> {tr('Santa en trineo', 'Santa\'s sleigh')}</label>
        <label className="check"><input type="checkbox" checked={p.logoHat} onChange={(e) => setP({ logoHat: e.target.checked })} /> {tr('Gorrito en el logo', 'Hat on the logo')}</label>
        <label className="check"><input type="checkbox" checked={p.chatSleigh} onChange={(e) => setP({ chatSleigh: e.target.checked })} /> {tr('Visitas en el fondo del chat (Santa, reno, pingüinos, nieve)', 'Visitors in the chat background (Santa, reindeer, penguins, snow)')}</label>
        {p.chatSleigh && <label className="check">{tr('cada', 'every')} <select value={p.chatSleighEveryS} onChange={(e) => setP({ chatSleighEveryS: +e.target.value })}>{[[45, '45 s'], [120, '2 min'], [300, '5 min'], [900, '15 min'], [1800, '30 min']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
        <label className="check">{tr('Pingüinos', 'Penguins')} <select value={p.penguins} onChange={(e) => setP({ penguins: +e.target.value })}>{[0, 1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        <button className="btn small" onClick={() => set({ params: ChristmasParams.parse({}) })}>{tr('Restablecer', 'Reset')}</button>
      </div>
    </fieldset> : <fieldset>
      <legend>✨ HTML · CSS · JS</legend>
      <p className="hint small">{tr('Corre aislado (sin acceso a la sesión ni a datos). Ciérralo desde la página con', 'Runs isolated (no access to the session or data). Close it from the page with')} <code>parent.postMessage({'{'} type: 'chaggu:close' {'}'}, '*')</code>. {tr('El idioma y el tema llegan en', 'Language and theme arrive in')} <code>location.hash</code> (lang, platform, theme, reducedMotion).</p>
      <textarea className="ann-code" spellCheck={false} value={draft.html ?? ''} onChange={(e) => set({ html: e.target.value })} rows={16} />
      <button className="btn small" onClick={() => set({ html: HTML_TEMPLATE })}>{tr('Usar plantilla', 'Use template')}</button>
    </fieldset>}

    <fieldset><legend>{tr('Cuándo y dónde', 'When and where')}</legend>
      <div className="ann-grid3">
        <label>{tr('Desde', 'From')}<input type="datetime-local" value={toLocalInput(draft.startsAt)} onChange={(e) => e.target.value && set({ startsAt: fromLocalInput(e.target.value) })} /></label>
        <label>{tr('Hasta', 'Until')}<input type="datetime-local" value={toLocalInput(draft.endsAt)} onChange={(e) => e.target.value && set({ endsAt: fromLocalInput(e.target.value) })} /></label>
        <label>{tr('Frecuencia', 'Frequency')}<select value={draft.frequency} onChange={(e) => set({ frequency: e.target.value as Draft['frequency'] })}>{Object.entries(FREQ_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      </div>
      <div className="row wrap gap">
        {PLATFORMS.map((pl) => <label key={pl} className="check"><input type="checkbox" checked={draft.platforms.includes(pl)}
          onChange={(e) => set({ platforms: e.target.checked ? [...draft.platforms, pl] : draft.platforms.filter((x) => x !== pl) })} /> {PLATFORM_LABEL[pl]}</label>)}
        <label className="check"><input type="checkbox" checked={draft.signedOut} onChange={(e) => set({ signedOut: e.target.checked })} /> {tr('También en la pantalla de entrada', 'Also on the sign-in screen')}</label>
        <label className="check">{tr('Prioridad', 'Priority')} <input type="number" min={-100} max={100} value={draft.priority} style={{ width: 64 }} onChange={(e) => set({ priority: Math.round(+e.target.value) || 0 })} /></label>
      </div>
    </fieldset>

    <div className="row wrap gap ann-actions">
      <label className="check"><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> <strong>{tr('Prendido', 'On')}</strong></label>
      {draft.id && <label className="check" title={tr('Quienes ya lo vieron lo vuelven a ver', 'People who already saw it see it again')}><input type="checkbox" checked={reshow} onChange={(e) => setReshow(e.target.checked)} /> {tr('Volver a mostrarlo a todos', 'Show it again to everyone')}</label>}
      <span className="grow" />
      <button className="btn" disabled={busy} onClick={previewNow}>▶ {draft.kind === 'html' ? tr('Guardar y ver', 'Save and preview') : tr('Vista previa', 'Preview')}</button>
      <button className="btn primary" disabled={busy || draft.platforms.length === 0} onClick={() => save()}>{tr('Guardar', 'Save')}</button>
    </div>
  </div>;
}

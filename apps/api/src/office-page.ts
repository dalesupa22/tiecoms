/**
 * La pantalla de edición: una barra (cerrar, nombre, estado, «Enviar al chat») y Collabora en un marco.
 * La usan igual la web y el escritorio (dentro de un iframe) y iPhone y Android (a pantalla completa en un WebView).
 * Al cerrar avisa al marco que la contiene, o navega a chagguoffice://close, que las apps móviles interceptan.
 */
import { createHash } from 'node:crypto';

const STYLE = `
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f6f3ec;color:#1c1b18}
body{display:flex;flex-direction:column;height:100dvh;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
header{display:flex;align-items:center;gap:10px;padding:8px 10px;background:#fff;border-bottom:1px solid #e3ded2;min-height:52px}
.name{flex:1;min-width:0}
.name b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.name span{display:block;font-size:12px;color:#6c685e}
button{font:inherit;border:1px solid #d8d2c4;background:#fff;color:inherit;border-radius:999px;padding:8px 14px;min-height:36px;cursor:pointer;white-space:nowrap}
button.primary{background:#1c1b18;border-color:#1c1b18;color:#fff}
button:disabled{opacity:.45;cursor:default}
#close{padding:0;width:36px;font-size:20px;line-height:1;border:0}
iframe{flex:1;width:100%;border:0;min-height:0;background:#fff}
#message{flex:1;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px}
#message[hidden],iframe[hidden],button[hidden]{display:none}
@media (prefers-color-scheme:dark){html,body{background:#151412;color:#ece9e1}header,button{background:#201f1c;border-color:#3a3833}button.primary{background:#ece9e1;border-color:#ece9e1;color:#151412}.name span{color:#a29d92}}
`;

const SCRIPT = `
(() => {
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get('t') || '', lang = hash.get('lang') === 'en' ? 'en' : 'es';
  const es = lang === 'es';
  const T = es
    ? { close:'Cerrar', send:'Enviar al chat', sending:'Enviando…', sent:'Enviado al chat ✓', loading:'Abriendo documento…', saved:'Todo guardado', dirty:'Cambios sin guardar', saving:'Guardando…', readonly:'Solo lectura', notSaved:'No se pudo guardar. Espera un momento e inténtalo otra vez.', failed:'No se pudo abrir el documento.', leave:'Tus últimos cambios aún no se guardan. ¿Cerrar de todos modos?' }
    : { close:'Close', send:'Send to chat', sending:'Sending…', sent:'Sent to chat ✓', loading:'Opening document…', saved:'All changes saved', dirty:'Unsaved changes', saving:'Saving…', readonly:'Read only', notSaved:'Could not save. Wait a moment and try again.', failed:'Could not open the document.', leave:'Your latest changes are not saved yet. Close anyway?' };
  const $ = (id) => document.getElementById(id);
  document.documentElement.lang = lang;
  $('close').setAttribute('aria-label', T.close);
  $('send').textContent = T.send;
  $('message').textContent = T.loading;
  let editor = null, modified = false, version = 0, ready = false, canWrite = false;

  async function api(path, body) {
    const res = await fetch('/api/v1/office-editor/' + path, { method:'POST', headers:{ 'content-type':'application/json' }, body: JSON.stringify(Object.assign({ token }, body)) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.error && data.error.message) || T.failed);
    return data;
  }
  const state = (text) => { $('state').textContent = text; };
  const post = (MessageId, Values) => editor && $('frame').contentWindow.postMessage(JSON.stringify({ MessageId, SendTime: Date.now(), Values: Values || {} }), editor);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Pide guardar y espera a que el API tenga una versión nueva.
  async function save() {
    if (!canWrite || !modified) return true;
    state(T.saving);
    const before = version;
    post('Action_Save', { DontTerminateEdit: true, DontSaveIfUnmodified: true, Notify: true });
    for (let i = 0; i < 40; i++) {
      await wait(500);
      version = (await api('status', {})).version;
      if (version > before) { modified = false; state(T.saved); return true; }
      if (!modified) { await wait(1500); version = (await api('status', {})).version; state(T.saved); return true; }
    }
    state(T.dirty);
    return false;
  }

  window.addEventListener('message', (event) => {
    if (!editor || event.origin !== editor || event.source !== $('frame').contentWindow) return;
    let m; try { m = JSON.parse(event.data); } catch { return; }
    const v = m.Values || {};
    if (m.MessageId === 'App_LoadingStatus' && v.Status === 'Frame_Ready') post('Host_PostmessageReady');
    if (m.MessageId === 'App_LoadingStatus' && v.Status === 'Document_Loaded') {
      ready = true; post('Host_PostmessageReady'); $('send').disabled = !canWrite; state(canWrite ? T.saved : T.readonly);
    }
    if (m.MessageId === 'Doc_ModifiedStatus') { modified = !!v.Modified; state(modified ? T.dirty : T.saved); }
    if (m.MessageId === 'UI_Close') close();
  });

  $('send').addEventListener('click', async () => {
    const button = $('send'); button.disabled = true; button.textContent = T.sending;
    try {
      if (!(await save())) throw new Error(T.notSaved);
      const bytes = crypto.getRandomValues(new Uint8Array(12));
      await api('publish', { requestId: Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') });
      button.textContent = T.sent; state(T.saved);
      setTimeout(() => { button.textContent = T.send; button.disabled = false; }, 4000);
    } catch (e) { state(e.message); button.textContent = T.send; button.disabled = false; }
  });

  async function close() {
    let ok = true;
    if (ready && modified) { try { ok = await save(); } catch { ok = false; } }
    if (!ok && !confirm(T.leave)) return;
    if (window.parent !== window) window.parent.postMessage({ type:'chaggu-office-close' }, '*');
    else location.href = 'chagguoffice://close';
  }
  $('close').addEventListener('click', close);
  // El botón atrás de Android y la tecla Escape de la web pasan por aquí.
  window.chagguOfficeClose = close;
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  (async () => {
    try {
      const info = await api('info', { lang });
      editor = new URL(info.actionUrl).origin;
      canWrite = info.canWrite; version = info.version;
      document.title = info.name; $('name').textContent = info.name;
      $('send').hidden = !canWrite;
      const form = $('form');
      form.action = info.actionUrl;
      $('token').value = info.token; $('ttl').value = String(info.tokenTtl);
      $('message').hidden = true; $('frame').hidden = false;
      form.submit();
      state(T.loading);
    } catch (e) { $('message').textContent = e.message || T.failed; }
  })();
})();
`;

export const EDITOR_PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>chaggu</title><style>${STYLE}</style></head>
<body>
<header><button type="button" id="close">×</button><div class="name"><b id="name"></b><span id="state" role="status"></span></div><button type="button" id="send" class="primary" disabled hidden></button></header>
<div id="message"></div>
<iframe name="office" id="frame" hidden allow="clipboard-read; clipboard-write; fullscreen" title="editor"></iframe>
<form id="form" method="post" target="office" hidden><input type="hidden" name="access_token" id="token"><input type="hidden" name="access_token_ttl" id="ttl"><input type="hidden" name="ui_defaults" value="TextSidebar=false;SpreadsheetSidebar=false;PresentationSidebar=false;SavedUIState=false"></form>
<script>${SCRIPT}</script>
</body></html>`;

const sha = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

export function editorPageHeaders(editorOrigin: string): Record<string, string> {
  const editor = editorOrigin ? new URL(editorOrigin).origin : "'none'";
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src ${sha(SCRIPT)}; style-src ${sha(STYLE)}; connect-src 'self'; frame-src ${editor}; form-action ${editor}; base-uri 'none'; frame-ancestors 'self' tauri://localhost http://tauri.localhost`,
  };
}

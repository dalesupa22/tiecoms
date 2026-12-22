import type { ReactNode } from 'react';

/** Los que también se dibujan fuera de React (swipe.ts). */
export const ICON_D = {
  reply: 'M9.5 6.5 4.5 11.5l5 5M5 11.5h8.8a5.7 5.7 0 0 1 5.7 5.7v1',
  check: 'm5 12.6 4.4 4.4L19 7.5',
  pin: 'M9 4.5h6l-.8 5.2 3 3.1v1.7H6.8v-1.7l3-3.1zM12 14.5V20',
  dot: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z',
};
/** Íconos de línea del chat, con el mismo trazo que el riel (Rail.tsx). Toman el color del botón. */
const PATHS = {
  plus: <path d="M12 5.5v13M5.5 12h13" />,
  smile: <><circle cx="12" cy="12" r="8.5" /><path d="M8.6 14.1c.8 1.3 1.9 2 3.4 2s2.6-.7 3.4-2M9.2 9.8h.01M14.8 9.8h.01" /></>,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.8 11.5a6.2 6.2 0 0 0 12.4 0M12 17.7V21" /></>,
  send: <path d="M12 19V5.5M6.2 11.2 12 5.4l5.8 5.8" />,
  reply: <path d={ICON_D.reply} />,
  forward: <path d="m14.5 6.5 5 5-5 5M19 11.5h-8.8a5.7 5.7 0 0 0-5.7 5.7v1" />,
  thread: <><path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h11A2.5 2.5 0 0 1 20 7.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4.4 3.7V16A2.5 2.5 0 0 1 4 13.5z" /><path d="M8.5 9.2h7M8.5 12.1h4" /></>,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="2.6" /><path d="M15.5 5.6a2 2 0 0 0-1.7-1.1H6.5a2 2 0 0 0-2 2v7.3a2 2 0 0 0 1.1 1.7" /></>,
  more: <path d="M5.6 12h.01M12 12h.01M18.4 12h.01" strokeWidth="2.6" />,
  down: <path d="m6 9.5 6 6 6-6" />,
  next: <path d="M5 12h13.5M12.8 6.3l5.7 5.7-5.7 5.7" />,
  back: <path d="M14.5 5.5 8 12l6.5 6.5" />,
  close: <path d="m6.8 6.8 10.4 10.4M17.2 6.8 6.8 17.2" />,
  check: <path d={ICON_D.check} />,
  checks: <path d="m2.8 12.8 4 4 8.2-9M11.2 15.6l1.2 1.2 8.2-9" />,
  phone: <path d="M6.6 3.5h2.3l1.4 4-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4 1.4v2.3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z" />,
  pin: <path d={ICON_D.pin} />,
  bellOff: <path d="M9.2 5.6A5.2 5.2 0 0 1 17.2 10v3.2M6.8 9.4V13l-1.6 3h11.3M10 19a2.2 2.2 0 0 0 4 0M4.5 4.5l15 15" />,
  lock: <><rect x="5.5" y="10.5" width="13" height="9" rx="2.4" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></>,
  search: <><circle cx="11" cy="11" r="6.2" /><path d="m15.8 15.8 4 4" /></>,
  dot: <path d={ICON_D.dot} />,
  circle: <circle cx="12" cy="12" r="7.5" />,
  mail: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.6" /><path d="m4.6 8 7.4 5 7.4-5" /></>,
  calendar: <><rect x="4" y="5.5" width="16" height="14" rx="2.6" /><path d="M4 10.2h16M8.5 3.5v4M15.5 3.5v4" /></>,
  task: <><rect x="4.5" y="4.5" width="15" height="15" rx="4" /><path d="m8.5 12.3 2.5 2.5 4.6-5.2" /></>,
  trash: <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.8 11.2a1.8 1.8 0 0 0 1.8 1.6h5.8a1.8 1.8 0 0 0 1.8-1.6L17.5 7M10.3 10.8v5M13.7 10.8v5" />,
  open: <path d="m7.5 16.5 9.5-9.5M9.3 6.8h7.9v7.9" />,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 7.6V12l2.9 1.9" /></>,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l2.7-2.7a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-2.7 2.7a4 4 0 0 0 5.7 5.7l1.2-1.2" />,
  edit: <path d="m5 19 1-4L15.8 5.2a1.9 1.9 0 0 1 2.7 0l.3.3a1.9 1.9 0 0 1 0 2.7L9 18zM14 7l3 3" />,
  spark: <path d="M11 4.8c.7 4.4 2.6 6.4 7 7.1-4.4.7-6.3 2.7-7 7.1-.7-4.4-2.6-6.4-7-7.1 4.4-.7 6.3-2.7 7-7.1zM18.6 4.2v3.4M20.3 5.9h-3.4" />,
  megaphone: <path d="M4.5 10.2v3.6h3l8 4.2V6l-8 4.2zM18.5 9.6a4 4 0 0 1 0 4.8M8 14l1.2 5" />,
  tag: <path d="M4.5 5.2h6.3l8.4 8.4a1.7 1.7 0 0 1 0 2.4l-3.4 3.4a1.7 1.7 0 0 1-2.4 0l-8.9-8.9zM8.4 9.1h.01" />,
  share: <path d="M12 15.5V4.6M7.8 8.6 12 4.4l4.2 4.2M5 13.5V18a1.8 1.8 0 0 0 1.8 1.8h10.4A1.8 1.8 0 0 0 19 18v-4.5" />,
  download: <path d="M12 4.5v11M7.8 11.5l4.2 4.2 4.2-4.2M5 19.5h14" />,
  archive: <><rect x="3.8" y="5" width="16.4" height="4.2" rx="1.4" /><path d="M5.3 9.2v8A1.8 1.8 0 0 0 7.1 19h9.8a1.8 1.8 0 0 0 1.8-1.8v-8M10 12.6h4" /></>,
  bookmark: <path d="M7 4.8h10v14.4l-5-3.6-5 3.6z" />,
  bell: <path d="M6.5 16.5h11L16 13.8V10a4 4 0 0 0-8 0v3.8zM10.2 19a2 2 0 0 0 3.6 0" />,
  note: <path d="M6 4.5h8.5l4 4v11H6zM9 11h6M9 14.5h4.5" />,
  hash: <path d="M9.5 5 8 19M16 5l-1.5 14M5.5 9.5h14M4.5 14.5h14" />,
  photo: <><rect x="4" y="5" width="16" height="14" rx="2.6" /><circle cx="9" cy="10" r="1.6" /><path d="m5 17 4.3-4 3 2.6 2.9-3.1 4.3 4.3" /></>,
  video: <><rect x="3.5" y="6.5" width="11.5" height="11" rx="2.4" /><path d="m15 11 5.5-3v8L15 13z" /></>,
  people: <><circle cx="9" cy="8.8" r="3" /><path d="M3.5 18.5c.6-3.2 2.7-4.8 5.5-4.8s4.9 1.6 5.5 4.8M15.5 6.2a3 3 0 0 1 0 5.4M17 14.2c2 .5 3.2 2 3.6 4.3" /></>,
  person: <><circle cx="12" cy="8.5" r="3.4" /><path d="M5.5 19c.7-3.5 3.1-5.2 6.5-5.2s5.8 1.7 6.5 5.2" /></>,
  clip: <path d="m18.6 11.4-6.9 6.9a4 4 0 0 1-5.7-5.7l7.2-7.2a2.7 2.7 0 0 1 3.8 3.8l-7.1 7.1a1.3 1.3 0 0 1-1.9-1.9l6.3-6.3" />,
  undo: <path d="M5 9.5h8.5a5 5 0 0 1 0 10H9M8.5 6 5 9.5 8.5 13" />,
  moon: <path d="M18.5 14.3a7.5 7.5 0 0 1-8.8-8.8 7.5 7.5 0 1 0 8.8 8.8z" />,
  leave: <path d="M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19H10M15 8l4 4-4 4M19 12H9.5" />,
  shield: <path d="M12 4 5.5 6.5V12c0 4 2.7 6.6 6.5 8 3.8-1.4 6.5-4 6.5-8V6.5z" />,
  folder: <path d="M3.8 7.5a1.7 1.7 0 0 1 1.7-1.7h4l1.8 2h7.2a1.7 1.7 0 0 1 1.7 1.7v7.3a1.7 1.7 0 0 1-1.7 1.7h-13a1.7 1.7 0 0 1-1.7-1.7z" />,
  expand: <path d="M14 4.8h5.2V10M10 19.2H4.8V14M18.8 5.2l-5.6 5.6M5.2 18.8l5.6-5.6" />,
  minimize: <path d="M6 17.5h12" />,
  palette: <><path d="M12 4a8 8 0 1 0 0 16c1.3 0 1.8-.8 1.8-1.7 0-1.4-1-1.6-1-2.7 0-.8.7-1.4 1.6-1.4h2a3.6 3.6 0 0 0 3.6-3.6C20 6.8 16.4 4 12 4z" /><path d="M8.2 10.4h.01M11 7.6h.01M15 8.2h.01" strokeWidth="2.4" /></>,
  bot: <><rect x="5" y="8.5" width="14" height="10" rx="3.2" /><path d="M12 5v3.5M10 15.8h4M3 12.5V15M21 12.5V15" /><path d="M9.3 12.6h.01M14.7 12.6h.01" strokeWidth="2.4" /></>,
  layers: <path d="m12 4.5 8 4.2-8 4.2-8-4.2zM4.3 12.6l7.7 4 7.7-4M4.3 16.2l7.7 4 7.7-4" />,
  sign: <path d="M4 18.4c3 .8 4.2-6.8 6.2-6.8 1.6 0 .2 4.4 1.9 4.4 1.3 0 1.6-2 2.8-2 1 0 .9 1.4 2.4 1.4H20M13.6 9.2l4.6-4.6 1.6 1.6-4.6 4.6h-1.6z" />,
  alarm: <><circle cx="12" cy="13" r="6.8" /><path d="M12 9.4V13l2.4 1.6M4.6 7 7.2 4.7M19.4 7l-2.6-2.3" /></>,
  grid: <><rect x="4.2" y="4.2" width="6.8" height="6.8" rx="2" /><rect x="13" y="4.2" width="6.8" height="6.8" rx="2" /><rect x="4.2" y="13" width="6.8" height="6.8" rx="2" /><rect x="13" y="13" width="6.8" height="6.8" rx="2" /></>,
  sliders: <><path d="M4.5 8.2h8M17.5 8.2h2M4.5 15.8h2M11.5 15.8h8" /><circle cx="15" cy="8.2" r="2.4" /><circle cx="9" cy="15.8" r="2.4" /></>,
  sound: <path d="M4.5 10v4h3.2l4.3 3.6V6.4L7.7 10zM15.3 9.4a3.8 3.8 0 0 1 0 5.2M17.8 7a7.2 7.2 0 0 1 0 10" />,
  soundOff: <path d="M4.5 10v4h3.2l4.3 3.6V6.4L7.7 10zM15.6 9.8l4.4 4.4M20 9.8l-4.4 4.4" />,
  contrast: <><circle cx="12" cy="12" r="7.5" /><path d="M12 4.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" /></>,
  presence: <><circle cx="12" cy="12" r="7.5" /><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" /></>,
  bullets: <><path d="M9.5 7h10M9.5 12h10M9.5 17h10" /><path d="M5 7h.01M5 12h.01M5 17h.01" strokeWidth="2.6" /></>,
  code: <path d="m8.4 8-4 4 4 4M15.6 8l4 4-4 4M13.4 6l-2.8 12" />,
  once: <><circle cx="12" cy="12" r="8" /><path d="m10.6 9.4 1.9-1.1v7.4" /></>,
  music: <><path d="M9.5 17V6.6l9-1.9v10.4" /><circle cx="7.3" cy="17" r="2.2" /><circle cx="16.3" cy="15.1" r="2.2" /></>,
  whatsapp: <><path d="M4.3 19.7 5.5 15.6A7.8 7.8 0 1 1 8.5 18.6z" /><path d="M9.3 9.3c0 3 2.6 5.6 5.6 5.6l.9-1.2-1.7-1-1 .8a3.8 3.8 0 0 1-2.3-2.3l.8-1-1-1.7z" /></>,
  up: <path d="m6.5 14.5 5.5-5.5 5.5 5.5" />,
  crown: <path d="M5 18.5h14M5.2 15.4 4 8l4.5 3L12 5.8l3.5 5.2L20 8l-1.2 7.4z" />,
  info: <><circle cx="12" cy="12" r="8" /><path d="M12 11v5M12 8h.01" /></>,
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  gif: <><rect x="3" y="6" width="18" height="12" rx="3.2" /><path d="M9.6 10.4a1.9 1.9 0 1 0 .1 3.1v-1.4H8.6M12.4 10v4M15 14v-4h2.3M15 12.1h1.9" strokeWidth="1.5" /></>,
  globe: <><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4c2.4 2.3 3.6 5 3.6 8s-1.2 5.7-3.6 8c-2.4-2.3-3.6-5-3.6-8S9.6 6.3 12 4z" /></>,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 18 }: { name: IconName; size?: number }) => (
  <svg className="ico-line" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{PATHS[name]}</svg>
);

/** Los menús se escriben con un símbolo (`icon: '⧉'`); aquí se dibuja como ícono de línea. Lo que no esté sale tal cual. */
const GLYPHS: Record<string, IconName> = {
  '⧉': 'copy', '✉': 'mail', '📌': 'pin', '📅': 'calendar', '◆': 'task', '＋': 'plus', '🗑': 'trash', '↗': 'open', '🕒': 'clock', '⏰': 'alarm', '🔗': 'link', '⛓': 'link',
  '💬': 'thread', '◍': 'thread', '✎': 'edit', '✨': 'spark', '📣': 'megaphone', '🏷': 'tag', '⤴': 'share', '⤓': 'download', '⭳': 'download', '✓': 'check', '✅': 'check',
  '✆': 'phone', '📱': 'phone', '◯': 'circle', '○': 'circle', '●': 'dot', '⌫': 'close', '↪': 'forward', '↦': 'forward', '↩': 'reply', '#': 'hash', '🗄': 'archive', '🔖': 'bookmark',
  '🔔': 'bell', '🔕': 'bellOff', '📝': 'note', '⤺': 'undo', '↺': 'undo', '⎋': 'leave', '🔒': 'lock', '🖼': 'photo', '📷': 'photo', '📹': 'video', '🎥': 'video', '👥': 'people', '👤': 'person',
  '📎': 'clip', '🌙': 'moon', '🛌': 'moon', '🛡': 'shield', '📂': 'folder', '▶': 'play', '🌐': 'globe', '▦': 'people', '⌗': 'hash', '☎': 'phone', '↓': 'download', '✕': 'close', '☑': 'task', '⊞': 'grid', '⚙': 'sliders', '🔊': 'sound', '🔈': 'soundOff', '◐': 'contrast', '◉': 'presence',
  '•': 'bullets', '</>': 'code', '①': 'once', '🎵': 'music', '🟢': 'whatsapp', '⌃': 'up', '⌄': 'down', '👑': 'crown', 'ⓘ': 'info', '🔎': 'search', '🎞': 'gif', '📁': 'folder', '◎': 'people', '🤖': 'bot', '🗂': 'layers', '✍': 'sign', '🎨': 'palette', '⤢': 'expand', '⋯': 'more', '😊': 'smile',
};
export function Glyph({ of, size = 17 }: { of?: string; size?: number }) {
  const name = of && GLYPHS[of.replace(/\uFE0F/g, '')];
  return name ? <Icon name={name} size={size} /> : <>{of ?? ''}</>;
}

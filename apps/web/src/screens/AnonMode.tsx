import { ANON_KEEP_DAYS, type AnonAliasDTO, type AnonMeDTO, type BootstrapDTO, type ConversationDTO, type MessageDTO } from '@tiecoms/contracts';
import { AliasFace } from '../alias-ui.tsx';
import { aliasName } from '../anon.ts';
import { useWritesAnon, writesAnon } from '../anon-mode.ts';
import { client, useClient } from '../app-client.ts';
import { onYes } from '../asking.tsx';
import { errorText, locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { openAnonHow } from '../later.tsx';
import { openMenuAbove, toast, type MenuItem } from '../menu.tsx';
import { Avatar, personById } from '../ui.tsx';

/**
 * Con mi nombre o en anónimo (CH125): en los grupos que lo permiten, cada quien escoge con cuál escribe.
 * Mientras esté en anónimo se tiene que notar sin leer: la caja toma el color del alias, su cara reemplaza al ＋ y encima
 * dice con qué nombre sale. Nunca vuelve sola al nombre propio: si algo impide escribir en anónimo, se explica y no se envía.
 */
export interface AnonMode {
  /** Aquí se puede escoger. */
  offer: boolean;
  on: boolean;
  alias: AnonAliasDTO | null;
  name: string;
  /** Lo que ahora mismo impide escribir en anónimo. */
  why: string | null;
  /** Debo una respuesta aquí. No impide escribir (el silencio diría quién soy), pero lo anónimo no la cumple. */
  owes: boolean;
}
const until = (iso: string) => new Date(iso).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
const paused = (me: AnonMeDTO | undefined) => (me?.mutedUntil && Date.parse(me.mutedUntil) > Date.now() ? me.mutedUntil : null);
export const aliasStopped = (me: AnonMeDTO | undefined) => !!paused(me) || !!me?.missing;
const people = (n: number, one: 'am.missingOne' | 'am.shortOne', many: 'am.missing' | 'am.short') => (n === 1 ? t(one) : t(many, { n }));

export function useAnonMode(conv: ConversationDTO, owes: boolean): AnonMode {
  const me = useClient((s) => s.anonMe[conv.id]), on = useWritesAnon(conv.id) && conv.canPost, stop = paused(me);
  return {
    offer: conv.canPost && (on || !!conv.anonAllowed), on, alias: me?.alias ?? null, name: me ? aliasName(me.alias) : t('am.anon'),
    why: !conv.anonAllowed ? t('am.off') : stop ? t('am.muted', { when: until(stop) }) : me?.missing ? people(me.missing, 'am.missingOne', 'am.missing') : null, owes,
  };
}

/** Quién sale en lo que voy a escribir: mi foto o la cara de mi alias. Al tocarla se cambia. */
export function WhoButton({ d, conv, mode, onPick }: { d: BootstrapDTO; conv: ConversationDTO; mode: AnonMode; onPick: (anon: boolean) => void }) {
  const items = (): MenuItem[] => {
    const me = client.getState().anonMe[conv.id], short = paused(me) ? t('am.paused') : me?.missing ? people(me.missing, 'am.shortOne', 'am.short') : null;
    return [
      { label: t('am.who'), disabled: true },
      { label: d.me.name, icon: '👤', hint: mode.on ? undefined : '✓', onSelect: () => onPick(false) },
      { label: me ? aliasName(me.alias) : t('am.anon'), icon: me?.alias.emoji ?? '🎭', hint: mode.on ? '✓' : short ?? t('am.tag'), disabled: !mode.on && !!short, onSelect: () => onPick(true) },
      { divider: true },
      { label: t('anon.how'), icon: '🛡', onSelect: () => openAnonHow(true) },
    ];
  };
  const open = async (el: HTMLElement) => {
    // Si ya hay gente suficiente, o si me pausaron, se sabe al abrir. Con lo de antes basta si la red no responde.
    if (conv.anonAllowed) await client.loadAnonMe(conv.id).catch((e) => { if (!client.getState().anonMe[conv.id]) toast(errorText(e)); });
    openMenuAbove(el, items());
  };
  const now = mode.on ? mode.name : t('am.named');
  return (
    <button type="button" className={`bring-btn composer-who ${mode.on ? 'is-on' : ''}`} title={`${now} · ${t('am.change')}`} aria-label={`${now}. ${t('am.change')}`} aria-haspopup="menu" onClick={(e) => void open(e.currentTarget)}>
      {mode.on ? <AliasFace a={mode.alias} size={28} /> : <Avatar person={personById(d, d.me.id)} org={null} size={28} />}
      <span className="composer-who-more" aria-hidden><Icon name="down" size={11} /></span>
    </button>
  );
}

/** Encima de la caja: con qué nombre sale lo que escriba, o por qué no salió (`note`, con `sure` si se puede enviar igual). */
export interface AnonNote { text: string; sure?: boolean }
export function AnonBar({ mode, note, onName, onSend }: { mode: AnonMode; note: AnonNote | null; onName: () => void; onSend: () => void }) {
  const stop = note?.text ?? mode.why;
  return (
    <div className={`anon-bar ${stop ? 'is-off' : ''}`} role="status">
      <Icon name={stop ? 'info' : 'shield'} size={16} />
      <span className="grow">{stop ?? <><b>{t('am.as', { name: mode.name })}</b> {t(mode.owes ? 'am.owed' : 'am.asWhy')}</>}</span>
      <span className="anon-acts">
        {note?.sure && <button type="button" className="link-btn" onClick={onSend}>{t('am.sendAnyway')}</button>}
        <button type="button" className="link-btn" onClick={onName}>{t('am.useName')}</button>
      </span>
    </div>
  );
}

/**
 * En anónimo solo se escribe. Reaccionar, votar a la vista, fijar, llamar, contestar una invitación o soltar algo sobre el chat
 * sale con el nombre propio: antes de hacerlo sin darse cuenta, se pregunta. Es una pregunta y no un aviso con botón: se
 * contesta con el teclado, también encima de una ventana, y no se va sola. Donde se escribe o se escoge en una ventana o en
 * una caja (un hilo, una tarea, un comentario), se dice ahí mismo: <NamedHere>.
 */
export function asMyself(where: string | null | readonly string[], what: 'react' | 'vote' | 'do', run: () => void) {
  if (withParents(where).some(writesAnon)) askNamed(what, run); else run();
}
export const askNamed = (what: 'react' | 'vote' | 'do', run: () => void) => onYes(`${t(`am.${what}Ask`)} ${t(`am.${what}Name`)}`, t(`am.${what}Go`), run, true);

/** De dónde salió un hilo, hasta el grupo del que cuelga: lo lee la misma gente, y ahí no se puede escoger alias. */
export function comesFrom(conv: ConversationDTO): string[] {
  const all = client.getState().data?.conversations ?? [], out: string[] = [];
  for (let up = conv.parentId; up && !out.includes(up); up = all.find((c) => c.id === out.at(-1))?.parentId ?? null) out.push(up);
  return out;
}

/** Donde se escribe o se escoge algo que sale a un chat (o a varios) en el que escribo en anónimo: va con mi nombre. Se oye al salir: el foco cae más abajo. */
export function NamedHere({ id }: { id?: string | null | readonly string[] }) {
  return useWritesAnon(withParents(id)) ? <p className="am-named" role="alert"><Icon name="person" size={16} />{t('am.doName')}</p> : null;
}

/** En un hilo vale lo del grupo del que cuelga: lo lee la misma gente. */
function withParents(where: string | null | undefined | readonly string[]): string[] {
  const all = client.getState().data?.conversations ?? [];
  return [where ?? []].flat().flatMap((id) => { const conv = all.find((c) => c.id === id); return conv ? [id, ...comesFrom(conv)] : [id]; });
}

/** Pausar a quien lo escribió, sin saber quién es, y quitarle la pausa. `run` lo hace en el servidor. */
export function pauseItems(run: (action: 'mute' | 'unmute', days?: number) => Promise<unknown>): MenuItem[] {
  const fail = (e: unknown) => toast(errorText(e));
  const lift = () => void run('unmute').then(() => toast(t('am.resumed'))).catch(fail);
  const pause = (days: number) => () => void run('mute', days).then(() => toast(t('anon.mod.muted'), { label: t('common.undo'), run: lift }, 7000)).catch(fail);
  return [{ label: t('anon.mod.mute1'), onSelect: pause(1) }, { label: t('anon.mod.mute7'), onSelect: pause(7) }, { label: t('anon.mod.mute30'), onSelect: pause(30) }, { divider: true }, { label: t('am.resume'), onSelect: lift }];
}
/** Lo que puede hacer quien administra con lo que escribió un alias, sin saber de quién es. */
export function aliasMenu(m: MessageDTO): MenuItem[] {
  // También en un mensaje ya quitado: si no, después de quitarlo no habría de dónde levantar la pausa. En uno de hace días ya nadie sabe a quién pausar.
  const old = Date.now() - Date.parse(m.createdAt) > (ANON_KEEP_DAYS + 1) * 86_400_000;
  const pauses: MenuItem[] = old ? [] : [{ label: t('anon.mod.mute'), icon: '⏸', items: pauseItems((action, days) => client.moderateAnon(m.id, action, days)) }];
  return m.deletedAt ? pauses : [
    { divider: true },
    ...pauses,
    { label: t('anon.mod.remove'), icon: '🗑', danger: true, onSelect: () => onYes(t('am.removeAsk'), t('anon.mod.remove'), () => client.moderateAnon(m.id, 'remove').then(() => toast(t('anon.mod.removed'))).catch((e) => toast(errorText(e)))) },
  ];
}

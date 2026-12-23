/**
 * CH102 Viralidad entre empresas (docs/VIRALIDAD-EMPRESAS.md):
 *  - CompanyWelcomeCard: cuando llega la primera persona de otra empresa al grupo («member.joined» con `company`).
 *  - GroupWelcomeCard: el grupo recién creado con otra empresa («group.created» con `with`).
 *  - CompanySetupCard: «Configura tu empresa» para la empresa invitada (invitar a su equipo, más grupos, otra empresa).
 *  - CompanyMatchCard: «¿Es tu empresa?», en el inicio de quien entró a su nombre (docs/REGISTRO.md).
 * Los avisos son compatibles hacia atrás: los clientes viejos muestran la línea de siempre.
 */
import { useEffect, useState, type FormEvent } from 'react';
import type { CompanyMatchDTO, MessageDTO } from '@tiecoms/contracts';
import { openDialog } from '../actions.tsx';
import { client, onOtherAccount, useClient } from '../app-client.ts';
import { myOrgIn } from '../add-invite.ts';
import { hideSetup, hiddenSetups, setupFor, type CompanySetup } from '../company-setup.ts';
import { errorText, t } from '../i18n.ts';
import { toast } from '../menu.tsx';
import { OrgMark, orgById, personById } from '../ui.tsx';
import { AddMembersDialog } from '../later.tsx';
import { asMyself } from './AnonMode.tsx';
import { InviteToGroupDialog, openCreateGroup, OrgProof } from './Groups.tsx';

const myOrgIds = (orgs: { id: string; myRole?: string }[]) => new Set(orgs.filter((o) => o.myRole).map((o) => o.id));

/** Tarjeta de bienvenida: la otra empresa llegó al grupo. */
export function CompanyWelcomeCard({ m, p, canPost }: { m: MessageDTO; p: { name?: string; company: string; companyId?: string; host?: string }; canPost: boolean }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === m.conversationId);
  const ws = d.workspaces.find((w) => w.id === conv?.workspaceId);
  const newcomer = personById(d, m.authorId);
  const company = (p.companyId && orgById(d, p.companyId)) || null;
  const host = ws ? orgById(d, ws.owningOrgId) : null;
  const companyName = company?.name ?? p.company;
  const hostName = host?.name ?? p.host ?? '';
  const iAmCompany = !!p.companyId && myOrgIds(d.organizations).has(p.companyId);
  const isMe = m.authorId === d.me.id;
  const [waved, setWaved] = useState(false);
  // Si abajo ya sale «Configura tu empresa», sus botones no se repiten aquí.
  const guided = !!ws && !!setupFor(d, ws.id) && !hiddenSetups().has(ws.id);
  const first = (newcomer?.name ?? p.name ?? '').split(' ')[0] ?? '';
  const wave = () => asMyself(m.conversationId, 'do', () => {
    setWaved(true);
    client.send(m.conversationId, t('welcome.waveText', { name: first, company: companyName })).catch((e) => { setWaved(false); toast(errorText(e)); });
  });
  return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-card-row">
      <div className="welcome-card" role="group" aria-label={t('welcome.title', { company: companyName })}>
        <div className="welcome-marks" aria-hidden>
          <OrgMark org={host} size={40} /><span className="welcome-join">🤝</span><OrgMark org={company ?? { id: '', name: companyName, mark: companyName.slice(0, 1).toUpperCase(), colorBg: '#1f6feb', colorFg: '#fff' }} size={40} />
        </div>
        <div className="welcome-title">{isMe ? t('welcome.titleMe', { company: companyName }) : t('welcome.title', { company: companyName })}</div>
        <div className="welcome-body">{isMe
          ? t('welcome.bodyMe', { company: companyName, host: hostName })
          : t('welcome.body', { name: newcomer?.name ?? p.name ?? '', company: companyName, host: hostName })}</div>
        <div className="welcome-feats" aria-label={t('welcome.featsLabel')}>
          <span>💬 {t('welcome.featChat')}</span><span>◆ {t('welcome.featTasks')}</span><span>📎 {t('welcome.featFiles')}</span><span>📞 {t('welcome.featCalls')}</span>
        </div>
        <div className="welcome-actions">
          {iAmCompany && !guided && conv && <button className="btn primary small" onClick={() => openDialog((close) => <AddMembersDialog conversationId={conv.id} initialKind="mine" onClose={close} />)}>＋ {t('setup.teamBtn', { org: companyName })}</button>}
          {iAmCompany && !guided && ws && <button className="btn small" onClick={() => openCreateGroup({ kind: 'workspace', workspaceId: ws.id })}># {t('setup.groupBtn')}</button>}
          {!iAmCompany && !isMe && canPost && <button className="btn primary small" disabled={waved} onClick={wave}>{waved ? `✓ ${t('welcome.waved')}` : `👋 ${t('welcome.wave', { name: first })}`}</button>}
        </div>
      </div>
    </div>
  );
}

/** El grupo recién creado con otra empresa: qué es, quién llega y cómo invitarla. */
export function GroupWelcomeCard({ m, p }: { m: MessageDTO; p: { name?: string; with: string } }) {
  const d = useClient((s) => s.data)!;
  const conv = d.conversations.find((c) => c.id === m.conversationId);
  const ws = d.workspaces.find((w) => w.id === conv?.workspaceId);
  const host = ws ? orgById(d, ws.owningOrgId) : null;
  // Las dos partes son siempre la dueña del espacio y la invitada, sin importar de cuál sea quien mira.
  const otherId = ws?.organizationIds.find((id) => id !== ws.owningOrgId);
  const other = otherId ? orgById(d, otherId) : null;
  const pending = !other;
  const myOrg = ws ? orgById(d, myOrgIn(d, ws)) : null;
  const creator = personById(d, m.authorId);
  const canInvite = !!conv && conv.kind === 'group' && ws?.myRole !== 'guest';
  return (
    <div id={`msg-${m.conversationId}-${m.seq}`} className="msg-card-row">
      <div className="welcome-card is-group" role="group" aria-label={t('gwelcome.title', { name: p.name ?? '' })}>
        <div className="welcome-marks" aria-hidden>
          <OrgMark org={host} size={34} /><span className="welcome-join">＋</span>
          {other ? <OrgMark org={other} size={34} /> : <span className="welcome-pending" title={t('groups.pending')}>{p.with.slice(0, 1).toUpperCase()}</span>}
        </div>
        <div className="welcome-title">#{p.name}</div>
        <div className="welcome-body">{t('gwelcome.body', { name: creator?.name.split(' ')[0] ?? '', host: host?.name ?? '', with: other?.name ?? p.with })}</div>
        <ul className="welcome-tips">
          <li>{t('gwelcome.tipHistory', { with: other?.name ?? p.with })}</li>
          <li>{t('gwelcome.tipInternal', { host: myOrg?.name ?? host?.name ?? '' })}</li>
          <li>{t('gwelcome.tipTasks')}</li>
        </ul>
        {pending && canInvite && (
          <div className="welcome-actions">
            <span className="tag">{t('gwelcome.waiting', { with: p.with })}</span>
            <button className="btn primary small" onClick={() => openDialog((close) => <InviteToGroupDialog conversationId={conv!.id} onClose={close} />)}>＋ {t('gwelcome.invite', { with: p.with })}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** «Configura tu empresa»: aparece arriba del grupo (y en Grupos) mientras falten pasos y no se oculte. */
export function CompanySetupBanner({ workspaceId }: { workspaceId: string | null | undefined }) {
  const d = useClient((s) => s.data);
  const [hidden, setHidden] = useState(() => hiddenSetups());
  const setup = d ? setupFor(d, workspaceId) : null;
  if (!setup || hidden.has(setup.workspaceId)) return null;
  return <CompanySetupCard setup={setup} onHide={() => { hideSetup(setup.workspaceId); setHidden(hiddenSetups()); }} />;
}

/** Las guías pendientes de todas mis relaciones (para la portada de Grupos). */
export function CompanySetupList({ setups }: { setups: CompanySetup[] }) {
  const [hidden, setHidden] = useState(() => hiddenSetups());
  const shown = setups.filter((s) => !hidden.has(s.workspaceId));
  if (!shown.length) return null;
  return <>{shown.map((s) => <CompanySetupCard key={s.workspaceId} setup={s} onHide={() => { hideSetup(s.workspaceId); setHidden(hiddenSetups()); }} />)}</>;
}

export function CompanySetupCard({ setup, onHide }: { setup: CompanySetup; onHide: () => void }) {
  const d = useClient((s) => s.data)!;
  const org = orgById(d, setup.orgId);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(setup.orgName);
  const [busy, setBusy] = useState(false);
  const total = setup.steps.length;
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2 || name.trim() === setup.orgName) { setEditing(false); return; }
    setBusy(true);
    client.renameOrg(setup.orgId, name.trim()).then(() => { setEditing(false); toast(t('setup.renamed')); }).catch((err) => toast(errorText(err))).finally(() => setBusy(false));
  };
  const action = (key: string) => {
    if (key === 'team') {
      if (setup.conversationId) openDialog((close) => <AddMembersDialog conversationId={setup.conversationId!} initialKind="mine" onClose={close} />);
    } else if (key === 'group') openCreateGroup({ kind: 'workspace', workspaceId: setup.workspaceId });
    else openCreateGroup({ kind: 'company' });
  };
  const next = setup.steps.find((s) => !s.done)?.key;
  return (
    <section className="setup-card" aria-label={t('setup.title', { org: setup.orgName })}>
      <div className="setup-head">
        <OrgMark org={org} size={34} />
        <div className="grow" style={{ minWidth: 0 }}>
          {editing ? (
            <form className="row" style={{ gap: 6 }} onSubmit={save}>
              <input className="input" autoFocus value={name} minLength={2} maxLength={120} onChange={(e) => setName(e.target.value)} aria-label={t('setup.nameLabel')} />
              <button className="btn primary small" disabled={busy}>{t('common.save')}</button>
              <button type="button" className="btn ghost small" onClick={() => { setEditing(false); setName(setup.orgName); }}>{t('common.cancel')}</button>
            </form>
          ) : (
            <div className="setup-title">{t('setup.title', { org: setup.orgName })}
              {setup.canRename && <button className="link-btn small setup-rename" onClick={() => setEditing(true)} title={t('setup.rename')}>✎ {t('setup.rename')}</button>}
            </div>
          )}
          <div className="small muted">{t('setup.sub', { host: setup.hostName })}</div>
        </div>
        <span className="setup-count" aria-label={t('setup.progress', { n: setup.doneCount, total })}>{setup.doneCount}/{total}</span>
        <button className="icon-btn" onClick={onHide} aria-label={t('setup.hide')} title={t('setup.hide')}>×</button>
      </div>
      <div className="setup-bar" aria-hidden><span style={{ width: `${Math.round((setup.doneCount / total) * 100)}%` }} /></div>
      <ol className="setup-steps">
        {setup.steps.map((s) => (
          <li key={s.key} className={`setup-step${s.done ? ' is-done' : ''}${s.key === next ? ' is-next' : ''}`}>
            <span className="setup-check" aria-hidden>{s.done ? '✓' : ''}</span>
            <span className="grow" style={{ minWidth: 0 }}>
              <b>{t(`setup.${s.key}` as 'setup.team', { org: setup.orgName, host: setup.hostName })}</b>
              <span className="small muted" style={{ display: 'block' }}>{t(`setup.${s.key}Hint` as 'setup.teamHint', { org: setup.orgName, host: setup.hostName })}</span>
            </span>
            {!s.done && (s.key !== 'team' || setup.conversationId) && (
              <button className={`btn small${s.key === next ? ' primary' : ''}`} onClick={() => action(s.key)}>
                {t(`setup.${s.key}Btn` as 'setup.teamBtn', { org: setup.orgName, host: setup.hostName })}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------- «¿Es tu empresa?» ----------
/** La última respuesta, para que al volver al inicio no aparezca de golpe. Es de una sola cuenta. */
let lastMatch: CompanyMatchDTO | null = null;
onOtherAccount(() => { lastMatch = null; });

/** Entré a mi nombre y probé un correo de un dominio que otra empresa dice tener. Hasta que no toque «Es la mía», allá no saben de mí. */
export function CompanyMatchCard() {
  const own = useClient((s) => !!s.data?.organizations.some((o) => o.id === s.data!.me.primaryOrgId && o.personId));
  const typed = useClient((s) => s.data?.me.company ?? '');
  // Con cada cambio en mis empresas (me agregaron, me contestaron que no) se vuelve a preguntar.
  const orgs = useClient((s) => s.data?.organizations);
  const [match, setMatch] = useState(lastMatch);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const put = (m: CompanyMatchDTO | null) => { lastMatch = m; setMatch(m); };
  useEffect(() => {
    if (!own) {
      // Le contestaron que sí: se le dice, que era lo que esperaba.
      const yes = lastMatch?.asked && orgs?.find((o) => o.id === lastMatch!.orgId && o.myRole);
      if (yes) toast(t('match.joined', { org: yes.name }));
      put(null);
      return;
    }
    let here = true;
    client.companyMatch().then((m) => { if (here) put(m); }).catch(() => {});
    return () => { here = false; };
  }, [own, orgs]);
  if (!own || !match) return null;
  const answer = (mine: boolean, orgName?: string) => {
    setBusy(true); setError(null);
    client.answerCompanyMatch({ mine, orgId: match.orgId, ...(orgName ? { orgName } : {}) }).then((r) => {
      put(r.match);
      if (r.done === 'joined') toast(t('match.joined', { org: match.orgName }));
      if (!mine && !r.done && !r.match) toast(t('match.later', { org: match.orgName }));
      if (r.done === 'created') { const d = client.getState().data; toast(t('match.created', { org: (d && orgById(d, r.orgId ?? null)?.name) ?? orgName ?? '' })); }
    }).catch((e) => {
      const changed = ['match_gone', 'domain_taken'].includes(e?.details?.reason);
      if (!changed) { setError(errorText(e)); return; }
      // La pregunta puede ser ahora por otra empresa, o ya no haber: se vuelve a mirar, y lo que pasó no se queda pegado a ella.
      toast(errorText(e)); client.companyMatch().then(put).catch(() => {});
    }).finally(() => setBusy(false));
  };
  return <MatchView key={match.orgId} match={match} typed={typed} busy={busy} error={error} answer={answer} />;
}

interface MatchProps { match: CompanyMatchDTO; typed: string; busy: boolean; error: string | null; answer: (mine: boolean, orgName?: string) => void }
export function MatchView({ match: m, typed, busy, error, answer }: MatchProps) {
  const [naming, setNaming] = useState(false), org = m.orgName, domain = m.domain;
  // Lo pidió y entretanto le abrieron la puerta: ya no hay a quién esperar.
  const waits = m.asked && !m.enters;
  // Si con su dominio no puede abrir otra (ya es de esa empresa, o es una universidad), decir que no solo quita la pregunta.
  const no = () => (m.opens ? setNaming(true) : answer(false));
  return (
    <section className="setup-card match-card" aria-label={t('match.title')}>
      <div className="setup-title">{t('match.title')}</div>
      {!(m.declined && error) && <p>{waits ? t('match.asked', { org }) : m.declined && !m.enters ? t('match.declined', { org }) : m.invited ? t('confirm.team', { org }) : t(m.proven ? 'match.proven' : 'match.says', { org, domain })}</p>}
      {m.invited && <><OrgProof org={org} domain={m.proven ? domain : null} />{!m.proven && <p className="small muted">{t('confirm.teamHint')}</p>}</>}
      {error && <div className="error" role="alert">{error}</div>}
      {naming && m.opens ? <NameMine match={m} typed={typed} busy={busy} open={(name) => answer(false, name)} back={() => setNaming(false)} /> : <>
        <div className="match-acts">
          {!waits && <button className="btn primary" disabled={busy} onClick={() => answer(true)}>{t(m.enters ? 'match.mine' : m.declined ? 'match.again' : 'match.mineAsk')}</button>}
          <button className="btn" disabled={busy} onClick={no}>{t(m.opens ? 'match.open' : 'match.notMine')}</button>
        </div>
        {!m.asked && !m.declined && !m.invited && <p className="small muted">{t('match.quiet', { org })}</p>}
      </>}
    </section>
  );
}

/** Cómo se llama la suya. En blanco, la que escribió al registrarse o su dominio. */
export function NameMine({ match: m, typed, busy, open, back }: { match: CompanyMatchDTO; typed: string; busy: boolean; open: (name: string) => void; back: () => void }) {
  const [name, setName] = useState(typed);
  return (
    <form onSubmit={(e) => { e.preventDefault(); open(name.trim()); }}>
      <label className="field"><span>{t('match.name')}</span><input className="input" autoFocus autoComplete="organization" minLength={2} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('auth.companyPh')} />
        <small className="hint">{t('match.nameHint', { domain: m.domain, org: m.orgName })}</small></label>
      <div className="match-acts"><button className="btn primary" disabled={busy}>{t(busy ? 'common.wait' : 'match.openIt')}</button><button type="button" className="btn ghost" disabled={busy} onClick={back}>{t('common.cancel')}</button></div>
    </form>
  );
}

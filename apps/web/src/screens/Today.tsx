import { useEffect, useMemo, useState } from 'react';
import { client, useClient } from '../app-client.ts';
import { locale, t } from '../i18n.ts';
import { Icon } from '../icons.tsx';
import { owedOf } from '../asks.ts';
import { arrange, type InboxRow } from '../inbox.ts';
import { isClosed } from '../issue-bits.tsx';
import { IssueDrawer, IssueRow, MailConnectNudge, RemindersSection, TodayAgenda, TodayTaskStats } from '../later.tsx';
import { goNextUnread, nextKeys } from '../read-actions.ts';
import { navigate } from '../router.ts';
import { useInbox } from '../use-inbox.ts';
import { openCreateGroup } from './Groups.tsx';
import { CompanyMatchCard } from './Welcome.tsx';
import { ChatRow, Count, MarkAllButton, WaChatRow, useListSurface, useRowData, useSteadyPhotos } from './InboxList.tsx';

/**
 * Hoy (CH125): a quién le debes una respuesta, en orden: donde te mencionaron, tus directos y luego los grupos. Son las
 * mismas filas y la misma cuenta de la lista. La agenda, los recordatorios y las tareas van al lado.
 */
const FIRST = 6;
const greeting = () => { const h = new Date().getHours(); return t(h < 12 ? 'today.morning' : h < 19 ? 'today.afternoon' : 'today.evening'); };

export function TodayScreen() {
  const d = useClient((s) => s.data)!;
  const queued = useClient((s) => s.pending.length);
  const { rows, unread } = useInbox();
  const { still, surface } = useListSurface();
  const photos = useSteadyPhotos(rows, null, still);
  const pending = useMemo(() => arrange(rows, photos, { place: 'all', unreadOnly: true }).flatMap((b) => b.rows), [rows, photos]);
  const recent = useMemo(() => arrange(rows, photos, { place: 'all', unreadOnly: false }).filter((b) => b.bucket !== 'unread').flatMap((b) => b.rows).filter((r) => !pending.includes(r) && !owedOf(r)).slice(0, FIRST), [rows, photos, pending]);
  const at = (r: InboxRow) => (r.sum.unreadMentions ?? 0) > 0;
  const date = new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' });
  // Primero lo que alguien no puede seguir sin mí.
  const owed = useMemo(() => rows.filter((r) => owedOf(r)), [rows]);
  const left = pending.filter((r) => !owed.includes(r)), mentioned = left.filter(at);

  return (
    <div className="page"><div className="page-narrow today">
      <header className="today-head">
        <div className="grow">
          <div className="small muted">{date.charAt(0).toUpperCase() + date.slice(1)}</div>
          <h1>{greeting()}, {d.me.name.split(' ')[0]}.</h1>
          <div className="muted">{!unread.all ? t('today.upToDate')
            : `${t(unread.all === 1 ? 'today.toReadOne' : 'today.toRead', { n: unread.all })}${mentioned.length ? ` · ${t(mentioned.length === 1 ? 'today.atYouOne' : 'today.atYou', { n: mentioned.length })}` : ''}`}</div>
        </div>
        {unread.all > 0 && <div className="today-go">
          <button className="btn primary" title={nextKeys} onClick={() => goNextUnread(null)}>{t('today.start')} <Icon name="next" /></button>
          <MarkAllButton place="all" />
        </div>}
      </header>
      <CompanyMatchCard />
      <MailConnectNudge />
      {d.workspaces.length === 0 && !pending.length ? (
        <div className="card today-start">
          <div className="serif">{t('today.startTitle')}</div>
          <div className="muted">{t('today.startBody')}</div>
          <button className="btn primary" onClick={() => openCreateGroup()}>{t('today.newSpace')}</button>
        </div>
      ) : (
        <div className="cols">
          <section className="today-chats inbox" {...surface}>
            <TodayBlock title={t('ask.today')} rows={owed} />
            <TodayBlock title={t('today.mentions')} rows={mentioned} />
            <TodayBlock title={t('today.directs')} rows={left.filter((r) => !at(r) && r.place === 'dms')} />
            <TodayBlock title={t('today.groups')} rows={left.filter((r) => !at(r) && r.place === 'groups')} />
            {!pending.length && !owed.length && <div className="inbox-done"><span className="inbox-done-ico"><Icon name="checks" size={26} /></span><b>{t('read.caughtUp')}</b><span className="muted small">{t('today.nothing')}</span></div>}
            <div className="today-recent"><TodayBlock title={t('today.recent')} rows={recent} count={false} /></div>
          </section>
          <section className="today-side">
            <TodayAgenda />
            <RemindersSection />
            <MyTasks />
          </section>
        </div>
      )}
      {queued > 0 && <div className="hint" style={{ marginTop: 16 }}>{t('today.queued')}: {queued}</div>}
    </div></div>
  );
}

function TodayBlock({ title, rows, count = true }: { title: string; rows: InboxRow[]; count?: boolean }) {
  const { dir, groups, day } = useRowData();
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <div className="today-block">
      <div className="today-block-head"><b>{title}</b>{count && <Count chats n={rows.length} at={rows.some((r) => r.sum.unreadMentions) ? 1 : 0} />}</div>
      {shown.map((r) => (r.wa ? <WaChatRow key={r.id} row={r} day={day} roomy /> : <ChatRow key={r.id} row={r} dir={dir} group={groups.get(r.id)} day={day} roomy />))}
      {rows.length > shown.length && <button className="btn ghost small" onClick={() => setAll(true)}>{t('today.more', { n: rows.length - shown.length })}</button>}
    </div>
  );
}

function MyTasks() {
  const d = useClient((s) => s.data)!;
  const issues = useClient((s) => s.issues);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { client.loadIssues({ mine: true }).catch(() => {}); }, []);
  const visible = useMemo(() => new Set(d.conversations.map((c) => c.id)), [d.conversations]);
  const mine = useMemo(() => Object.values(issues).filter((i) => (i.ownerId === d.me.id || i.assigneeIds?.includes(d.me.id)) && !isClosed(i) && (!i.conversationId || visible.has(i.conversationId)))
    .sort((a, b) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9')), [issues, visible, d.me.id]);
  return (
    <section>
      <div className="row" style={{ marginBottom: 10 }}><span className="eyebrow grow">{t('issue.yours')}</span><button className="btn ghost small" onClick={() => navigate('/asuntos')}>{t('nav.issues')} ›</button></div>
      <div className="list">{mine.length ? mine.slice(0, 5).map((i) => <IssueRow key={i.id} i={i} showOwner={false} hideFields onOpen={setOpen} />) : <div className="empty">{t('issue.yoursEmpty')}</div>}</div>
      <TodayTaskStats />
      {open && <IssueDrawer id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

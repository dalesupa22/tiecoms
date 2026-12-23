import type { BootstrapDTO, IssueDTO, IssueStatus } from '@tiecoms/contracts';
import { openDialog } from './actions.tsx';
import { client } from './app-client.ts';
import { askYes } from './asking.tsx';
import { taskLink } from './app-links.ts';
import { errorText, getLang, t } from './i18n.ts';
import { SideFromIssueDialog, TasksDialog } from './later.tsx';
import { copyLink, toast, type MenuItem } from './menu.tsx';
import { navigate } from './router.ts';
import { asMyself } from './screens/AnonMode.tsx';
import { issueTopicMenu } from './screens/Topics.tsx';

/** Lo de Tareas que la lista y el chat necesitan desde el arranque; el resto (Issues.tsx) se descarga aparte. */
export const taskText = (es: string, en: string) => getLang() === 'en' ? en : es;
export const isPersonal = (i: Pick<IssueDTO, 'conversationId'>) => !i.conversationId;
const CLOSED = new Set<IssueStatus>(['done', 'cancelled']);
const STALL_DAYS = 2;

export const isClosed = (i: IssueDTO) => CLOSED.has(i.status);
const daysSince = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
/** Fecha local (no UTC): en Colombia, de noche, UTC ya es mañana y todo saldría vencido. */
export const localIso = (x = new Date()) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const todayIso = () => localIso();

/** Señal de cuello de botella: lleva días sin moverse, o se venció. */
export function issueFlags(i: IssueDTO) {
  if (isClosed(i)) return { stalledDays: 0, overdue: false, dueToday: false };
  const stalledDays = daysSince(i.statusSince);
  const overdue = !!i.dueDate && i.dueDate < todayIso();
  return { stalledDays: stalledDays >= STALL_DAYS ? stalledDays : 0, overdue, dueToday: i.dueDate === todayIso() };
}

/** Completar o reabrir con un toque, y «Deshacer» en el aviso: los asuntos se manejan como tareas. El chat se entera de quién fue. */
export function toggleDone(i: IssueDTO) {
  const prev = i.status;
  const next: IssueStatus = isClosed(i) || i.review === 'approved' ? 'open' : 'done';
  asMyself(i.conversationId, 'do', () => void (next === 'open' && i.review ? client.reviewIssue(i.id, null) : Promise.resolve()).then(() => client.updateIssue(i.id, { status: next }))
    .then(() => toast(next === 'done' ? t('issue.completed') : t('issue.reopenedToast'), { label: t('issue.undo'), run: () => void client.updateIssue(i.id, { status: prev }).catch((e) => toast(errorText(e))) }))
    .catch((e) => toast(errorText(e))));
}

export function copyTaskLink(i: IssueDTO) {
  void copyLink(taskLink(i.id), taskText('Enlace de la tarea copiado', 'Task link copied'));
}
/** Quien la creó o administra el chat; los tickets de integración se cancelan, no se borran. */
export function canDeleteTask(d: BootstrapDTO, i: IssueDTO) {
  if (i.integrationId) return false;
  const c = d.conversations.find((x) => x.id === i.conversationId);
  return i.createdBy === d.me.id || (!!c?.canManage && !!c.workspaceId);
}
export async function deleteTask(i: IssueDTO, after?: () => void) {
  const kids = Object.values(client.getState().issues).filter((x) => x.parentIssueId === i.id).length;
  const msg = taskText(`¿Eliminar «${i.title}»${kids ? ` y sus ${kids} subtareas` : ''}? Se borran sus comentarios y archivos. No se puede deshacer.`,
    `Delete «${i.title}»${kids ? ` and its ${kids} subtasks` : ''}? Its comments and files are deleted. This can't be undone.`);
  if (!(await askYes(msg, taskText('Eliminar tarea', 'Delete task')))) return;
  try { await client.deleteIssue(i.id); toast(taskText('Tarea eliminada', 'Task deleted')); after?.(); } catch (e) { toast(errorText(e)); }
}

export function issueQuickMenu(i: IssueDTO): MenuItem[] {
  const set = (status: IssueDTO['status']) => asMyself(i.conversationId, 'do', () => void client.updateIssue(i.id, { status }).catch((e) => toast(errorText(e))));
  const d = client.getState().data;
  const tail: MenuItem[] = [
    { label: taskText('Copiar enlace', 'Copy link'), icon: '🔗', onSelect: () => copyTaskLink(i) },
    ...(d && canDeleteTask(d, i) ? [{ label: taskText('Eliminar tarea', 'Delete task'), icon: '🗑', danger: true, onSelect: () => void deleteTask(i) } as MenuItem] : []),
  ];
  if (isClosed(i)) return [
    { label: t('issue.reopen'), icon: '↺', onSelect: () => toggleDone(i) },
    { divider: true },
    { label: t('issue.open'), icon: '◆', onSelect: () => navigate(i.conversationId ? `/c/${i.conversationId}?issue=${i.id}` : `/asuntos?issue=${i.id}`) },
    ...tail,
  ];
  const top = !i.parentIssueId && !isPersonal(i);
  return [
    { label: t('issue.complete'), icon: '✓', onSelect: () => toggleDone(i) },
    ...(top ? [
      { label: t('task.add'), icon: '＋', onSelect: () => openDialog((close) => <TasksDialog parentId={i.id} onClose={close} />) },
      ...(i.visibility !== 'org' && i.visibility !== 'private' ? [{ label: t('task.sidechat'), icon: '💬', onSelect: () => openDialog((close) => <SideFromIssueDialog issue={i} onClose={close} />) }] : []),
      { divider: true },
    ] : []),
    ...(i.status !== 'in_progress' ? [{ label: t('issue.markInProgress'), icon: '▶', onSelect: () => set('in_progress') }] : []),
    ...(i.status !== 'waiting' ? [{ label: t('issue.markWaiting'), icon: '⏸', onSelect: () => set('waiting') }] : []),
    ...(i.status !== 'open' ? [{ label: t('issue.markOpen'), icon: '○', onSelect: () => set('open') }] : []),
    ...(i.conversationId ? [issueTopicMenu(i.id, i.topicId, client.getState().topics[i.conversationId] ?? [])].filter((x): x is MenuItem => !!x) : []),
    { divider: true },
    { label: t('issue.open'), icon: '◆', onSelect: () => navigate(i.conversationId ? `/c/${i.conversationId}?issue=${i.id}` : `/asuntos?issue=${i.id}`) },
    ...tail,
  ];
}

/** Casilla redonda: completa o reabre sin abrir el asunto. */
export function IssueCheck({ i, size = 20 }: { i: IssueDTO; size?: number }) {
  const done = isClosed(i);
  return (
    <span role="checkbox" tabIndex={0} aria-checked={done} aria-label={done ? t('issue.reopen') : t('issue.complete')} title={done ? t('issue.reopen') : t('issue.complete')}
      className={`issue-check ${done ? 'on' : ''} ${i.status === 'in_progress' ? 'is-doing' : ''}`} style={{ width: size, height: size }}
      onClick={(e) => { e.stopPropagation(); toggleDone(i); }}
      onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); toggleDone(i); } }}>
      {done ? '✓' : ''}
    </span>
  );
}

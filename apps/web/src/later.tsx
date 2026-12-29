import { useEffect, useReducer, useState, type ReactNode } from 'react';
import { t } from './i18n.ts';
import { toast } from './menu.tsx';

/**
 * Lo que se descarga aparte (CH125). El arranque trae la lista y el chat; Tareas, Correo, Agenda y las demás pantallas
 * llegan cuando el navegador queda libre (warmUp) o en el momento de abrirlas. Una pieza que ya llegó se pinta en el
 * mismo cuadro: React.lazy la suspende siempre la primera vez y haría parpadear las tarjetas del chat.
 */
interface Part<M> { get: () => Promise<M>; now: () => M | null }
const idle: Part<unknown>[] = [];
function part<M>(load: () => Promise<M>, warm = true): Part<M> {
  let mod: M | null = null, job: Promise<M> | null = null;
  const p: Part<M> = { now: () => mod, get: () => (job ??= load().then((m) => (mod = m), (e) => { job = null; throw e; })) };
  if (warm) idle.push(p);
  return p;
}

type Wait<P> = 'page' | 'pane' | 'card' | null | /** Lo que se ve mientras llega. */ ((props: P) => ReactNode);
function piece<M, P extends object>(from: Part<M>, pick: (m: M) => (props: P) => ReactNode, wait: Wait<P> = null) {
  return function Later(props: P) {
    const [, arrived] = useReducer((n: number) => n + 1, 0);
    const [failed, setFailed] = useState(false);
    const mod = from.now();
    useEffect(() => {
      if (mod || failed) return;
      let live = true;
      from.get().then(() => { if (live) arrived(); }, () => { if (live) setFailed(true); });
      return () => { live = false; };
    }, [mod, failed]);
    if (mod) { const C = pick(mod); return <C {...props} />; }
    if (failed) return <button type="button" className="btn small later-retry" onClick={() => setFailed(false)}>{t('later.retry')}</button>;
    if (!wait) return null;
    if (typeof wait === 'function') return wait(props);
    return <div className={`later later-${wait}`} role="status" aria-label={t('common.loading')}><i /><i /><i /></div>;
  };
}
/** Una acción de esas piezas: se hace apenas llegan (casi siempre ya están). */
const action = <M, A extends unknown[]>(from: Part<M>, pick: (m: M) => (...args: A) => unknown) => (...args: A): void => {
  const mod = from.now();
  if (mod) pick(mod)(...args);
  else void from.get().then((m) => pick(m)(...args), () => toast(t('later.failed')));
};

/** Trae el resto de a una pieza, en los ratos libres, para que después todo abra de una y sin depender de la red. */
let warmed = false;
export function warmUp() {
  if (warmed || (navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
  warmed = true;
  const free = (fn: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 120));
  const next = (i: number) => { const p = idle[i]; if (p) free(() => { void p.get().catch(() => {}).then(() => next(i + 1)); }); };
  setTimeout(() => next(0), 900);
}

// ---------- Los canales de un chat ----------
/** Primero que los demás: es lo que sigue a un toque en la pestaña. */
const channels = part(() => import('./screens/Canales.tsx'));
export const ChannelView = piece(channels, (m) => m.ChannelView, 'pane');
export const ChannelSpot = piece(channels, (m) => m.ChannelSpot);
export const ChannelEmpty = piece(channels, (m) => m.ChannelEmpty);
/** Mientras llega, la caja de siempre donde lo escrito sale por chaggu. */
export const ChannelBox = piece(channels, (m) => m.ChannelComposer, (p) => (p.ch.tab === 'all' || p.ch.tab === 'chaggu' ? p.children : null));
export const channelsHere = channels.now;

// ---------- Tarjetas y diálogos del chat ----------
const issues = part(() => import('./screens/Issues.tsx'));
const calendar = part(() => import('./screens/Calendar.tsx'));
const agenda = part(() => import('./screens/Agenda.tsx'));
const mail = part(() => import('./screens/Mail.tsx'));
const dialogs = part(() => import('./screens/Dialogs.tsx'));
const gifs = part(() => import('./screens/Gifs.tsx'));
const bring = part(() => import('./screens/Bring.tsx'));
const meetings = part(() => import('./screens/Meetings.tsx'));
const myLinks = part(() => import('./screens/MyLinks.tsx'));
const integrations = part(() => import('./screens/Integrations.tsx'));
const personal = part(() => import('./screens/PersonalChats.tsx'));
const taskReports = part(() => import('./screens/TaskReports.tsx'));
const info = part(() => import('./screens/Info.tsx'));
const company = part(() => import('./screens/Company.tsx'));
const social = part(() => import('./screens/SocialDialogs.tsx'));
const people = part(() => import('./screens/Gente.tsx'));
const card = part(() => import('./screens/CanalesFicha.tsx'));
const inviting = part(() => import('./screens/InviteOne.tsx'));
const attendees = part(() => import('./screens/Quienes.tsx'));

export const ChatInfoPanel = piece(info, (m) => m.ChatInfoPanel);
export const openChatInfo = action(info, (m) => m.openChatInfo);
export const openPersonProfile = action(info, (m) => m.openPerson);
export const openRole = action(info, (m) => m.openRole);
export const openNewMail = action(card, (m) => m.openNewMail);
export const openInvite = action(inviting, (m) => m.openInvite);
export const openThread = action(people, (m) => m.openThread);
export const openTalk = action(people, (m) => m.openTalk);
/** La ficha de quien escribe desde un correo o un número, esté o no en chaggu. */
export const openMailPerson = action(people, (m) => m.openMailPerson);
export const openWaPerson = action(people, (m) => m.openWaPerson);
/** Quiénes están en un hilo de correo, y a quiénes les llegó uno de sus correos. */
export const openAttendees = action(attendees, (m) => m.openAttendees);
export const openRecipients = action(attendees, (m) => m.openRecipients);
export const FirmChannels = piece(people, (m) => m.FirmChannels);
export const PeopleAround = piece(people, (m) => m.PeopleAround, 'page');
export const openCompany = action(company, (m) => m.openCompany);
export const openNewPoll = action(social, (m) => m.openNewPoll);
export const openPollVotes = action(social, (m) => m.openPollVotes);
export const openAsk = action(social, (m) => m.openAsk);
export const openAskPeople = action(social, (m) => m.openAskPeople);
export const openCannot = action(social, (m) => m.openCannot);
export const IssueChatCard = piece(issues, (m) => m.IssueChatCard, 'card');
export const IssueDrawer = piece(issues, (m) => m.IssueDrawer);
export const IssueRow = piece(issues, (m) => m.IssueRow);
export const NewIssueDialog = piece(issues, (m) => m.NewIssueDialog);
export const TasksDialog = piece(issues, (m) => m.TasksDialog);
export const SideFromIssueDialog = piece(issues, (m) => m.SideFromIssueDialog);
export const SideIssueStrip = piece(issues, (m) => m.SideIssueStrip);
export const ConversationIssues = piece(issues, (m) => m.ConversationIssues);
export const EventChatCard = piece(calendar, (m) => m.EventChatCard, 'card');
export const EventComments = piece(calendar, (m) => m.EventComments);
export const EventRow = piece(calendar, (m) => m.EventRow);
export const TodayAgenda = piece(calendar, (m) => m.TodayAgenda, 'card');
export const MeetingStrip = piece(calendar, (m) => m.MeetingStrip);
export const newEvent = action(calendar, (m) => m.newEvent);
export const openEvent = action(calendar, (m) => m.openEvent);
export const MailSharedRow = piece(mail, (m) => m.MailSharedRow, 'card');
export const WaSharedRow = piece(mail, (m) => m.WaSharedRow, 'card');
export const MailPickDialog = piece(mail, (m) => m.MailPickDialog);
export const MailConnectNudge = piece(mail, (m) => m.MailConnectNudge);
export const openMailShare = action(mail, (m) => m.openMailShare);
export const openMailOriginal = action(mail, (m) => m.openMailOriginal);
export const openMailLink = action(mail, (m) => m.openMailLink);
export const openWaShare = action(mail, (m) => m.openWaShare);
export const openMailDrawer = action(mail, (m) => m.openMailDrawer);
export const openForwardCard = action(mail, (m) => m.openForwardCard);
export const AddMembersDialog = piece(dialogs, (m) => m.AddMembersDialog);
export const InviteDialog = piece(dialogs, (m) => m.InviteDialog);
export const openGifPicker = action(gifs, (m) => m.openGifPicker);
export const BringDialog = piece(bring, (m) => m.BringDialog);
export const RemindersSection = piece(bring, (m) => m.RemindersSection);
export const MeetingDialog = piece(meetings, (m) => m.MeetingDialog);
export const newRoomDialog = action(myLinks, (m) => m.newRoomDialog);
export const startMeetingNow = action(myLinks, (m) => m.startMeetingNow);
export const IntegrationsPanel = piece(integrations, (m) => m.IntegrationsPanel);
export const PersonalChatDialog = piece(personal, (m) => m.PersonalChatDialog);
export const TodayTaskStats = piece(taskReports, (m) => m.TodayTaskStats);

// ---------- Paneles (WhatsApp, correo, tareas… en la barra y en la cuadrícula) ----------
const panes = part(() => import('./screens/Panes.tsx'));
export const InboxPane = piece(panes, (m) => m.InboxPane, 'pane');
export const MailPane = piece(panes, (m) => m.MailPane, 'pane');
export const SectionPane = piece(panes, (m) => m.SectionPane, 'pane');
export const TasksPane = piece(panes, (m) => m.TasksPane, 'pane');
export const WaListPane = piece(panes, (m) => m.WaListPane, 'pane');
export const WaPane = piece(panes, (m) => m.WaPane, 'pane');
export const WaChatScreen = piece(panes, (m) => m.WaChatScreen, 'pane');

// ---------- Pantallas ----------
const pages = part(() => import('./screens/Pages.tsx'));
const whatsapp = part(() => import('./screens/WhatsApp.tsx'));
const notes = part(() => import('./screens/Notes.tsx'));
const files = part(() => import('./screens/Files.tsx'));
const alerts = part(() => import('./screens/Alerts.tsx'));
const agents = part(() => import('./screens/Agents.tsx'));
const community = part(() => import('./screens/Community.tsx'));
const boards = part(() => import('./screens/Board.tsx'));
const store = part(() => import('./screens/Store.tsx'));
const saved = part(() => import('./screens/Saved.tsx'));
const companyAdmin = part(() => import('./screens/CompanyAdmin.tsx'), false);
const announcements = part(() => import('./screens/Announcements.tsx'), false);
const auth = part(() => import('./screens/Auth.tsx'), false);
const invite = part(() => import('./screens/Invite.tsx'), false);
const mcp = part(() => import('./screens/McpAuthorize.tsx'), false);
const teams = part(() => import('./screens/Teams.tsx'), false);
const updateDesktop = part(() => import('./update-desktop.tsx'), false);
export const InboxScreen = piece(pages, (m) => m.InboxScreen, 'page');
export const PeopleScreen = piece(pages, (m) => m.PeopleScreen, 'page');
export const SettingsScreen = piece(pages, (m) => m.SettingsScreen, 'page');
export const SpacesScreen = piece(pages, (m) => m.SpacesScreen, 'page');
export const WorkspaceScreen = piece(pages, (m) => m.WorkspaceScreen, 'page');
export const IssuesScreen = piece(issues, (m) => m.IssuesScreen, 'page');
export const AgendaScreen = piece(agenda, (m) => m.AgendaScreen, 'page');
export const MailScreen = piece(mail, (m) => m.MailScreen, 'page');
export const ShareScreen = piece(bring, (m) => m.ShareScreen, 'page');
export const PersonalChatsScreen = piece(personal, (m) => m.PersonalChatsScreen, 'page');
export const WhatsAppScreen = piece(whatsapp, (m) => m.WhatsAppScreen, 'page');
/** Dejar que esa cuenta de WhatsApp envíe desde chaggu (pide confirmar). */
export const turnOnWaSend = action(whatsapp, (m) => (a: { id: string; label: string }, then: () => void) => m.setWaSend(a, true).then((ok) => { if (ok) then(); }));
export const NotesScreen = piece(notes, (m) => m.NotesScreen, 'page');
export const FilesScreen = piece(files, (m) => m.FilesScreen, 'page');
export const AlertsScreen = piece(alerts, (m) => m.AlertsScreen, 'page');
export const AgentsScreen = piece(agents, (m) => m.AgentsScreen, 'page');
export const CommunityScreen = piece(community, (m) => m.CommunityScreen, 'page');
export const SavedScreen = piece(saved, (m) => m.SavedScreen, 'page');
export const openCommunityInvite = action(community, (m) => m.openInvite);
export const openNewCommunity = action(community, (m) => m.openNewCommunity);
export const openCommunityRequests = action(community, (m) => m.openRequests);
export const openGroupAccess = action(community, (m) => m.openGroupAccess);
export const openAnonHow = action(community, (m) => m.openHow);
export const BoardsTab = piece(boards, (m) => m.BoardsTab, 'pane');
export const BoardPage = piece(boards, (m) => m.BoardPage, 'page');
export const openNewBoard = action(boards, (m) => m.openNewBoard);
export const StoreTab = piece(store, (m) => m.StoreTab, 'pane');
export const StoreItemPage = piece(store, (m) => m.StoreItemPage, 'pane');
export const openNewItem = action(store, (m) => m.openNewItem);
export const CompanyAdminScreen = piece(companyAdmin, (m) => m.CompanyAdminScreen, 'page');
export const AnnouncementsAdmin = piece(announcements, (m) => m.AnnouncementsAdmin, 'page');
export const AuthScreen = piece(auth, (m) => m.AuthScreen);
export const ConfirmSignupScreen = piece(auth, (m) => m.ConfirmSignupScreen);
export const PasswordScreen = piece(auth, (m) => m.PasswordScreen);
export const SsoReturnScreen = piece(auth, (m) => m.SsoReturnScreen);
export const InviteScreen = piece(invite, (m) => m.InviteScreen);
export const McpAuthorizeScreen = piece(mcp, (m) => m.McpAuthorizeScreen);
export const TeamsScreen = piece(teams, (m) => m.TeamsScreen, 'page');
export const DesktopUpdateBanner = piece(updateDesktop, (m) => m.DesktopUpdateBanner);

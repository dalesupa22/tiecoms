/**
 * Rutas de Guardados, encuestas, confirmar recibido y respuesta obligatoria, comunidades y espacio anónimo
 * (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). Se registran dentro de las rutas con sesión (http.ts).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import {
  AnonCommentEditInput, AnonCommentInput, AnonFeedQuery, AnonMessageInput, AnonMessageModerateInput, AnonModerateInput, AnonPostEditInput, AnonPostInput, AnonReportInput, AnonRoomInput, LetAnonInput, AnonVoteInput,
  AskDeclineInput, BoardCardInput, BoardCommentInput, CheckInInput, CommunityGroupInput, CommunityMembersInput, ConfirmPaymentInput, CreateBoardInput, CreateCommunityInput, CreateOrderInput, CreateStoreItemInput,
  GroupRequestInput, ManualPaymentInput, MoveBoardCardInput, PollVoteInput, RemindInput, SentPaymentInput, SavedFolderInput, SavedQuery, SaveMessageInput, StoreSettingsInput, TestPaymentInput, UndoCheckInInput, UpdateAnonRoomInput,
  UpdateBoardCardInput, UpdateBoardInput, UpdateCommunityGroupInput, UpdateCommunityInput, UpdateStoreItemInput, ShowSuggestInput,
} from '@tiecoms/contracts';
import { pool } from './db.ts';
import { ApiError } from './errors.ts';
import * as anon from './modules/anon.ts';
import * as anonChat from './modules/anon-chat.ts';
import * as boards from './modules/boards.ts';
import * as store from './modules/store.ts';
import * as asks from './modules/asks.ts';
import * as communities from './modules/communities.ts';
import { communityCompanies } from './modules/company-profile.ts';
import * as polls from './modules/polls.ts';
import { MAX_AVATAR_BYTES } from './modules/profile.ts';
import * as saved from './modules/saved.ts';
import { suggestShow } from './modules/site-reader.ts';

type P<T extends string> = { Params: Record<T, string> };
/** `?force=true`: ya se le preguntó y dijo que sí. */
type Force = { Querystring: { force?: string } };
const uuid = (v: unknown) => z.uuid().parse(v);
const perUser = (max: number, timeWindow: string) => ({ rateLimit: { hook: 'preHandler' as const, max, timeWindow, keyGenerator: (r: FastifyRequest) => r.userId } });

export function registerSocialRoutes(priv: FastifyInstance) {
  // ---------- Guardados ----------
  priv.get('/api/v1/saved/index', async (req) => saved.index(req.userId));
  priv.get('/api/v1/saved', async (req) => saved.list(req.userId, SavedQuery.parse(req.query)));
  priv.put<P<'id'>>('/api/v1/saved/messages/:id', async (req) => saved.save(req.userId, uuid(req.params.id), SaveMessageInput.parse(req.body ?? {}).folderId));
  priv.delete<P<'id'>>('/api/v1/saved/messages/:id', async (req) => saved.unsave(req.userId, uuid(req.params.id)));
  priv.post('/api/v1/saved/folders', async (req) => saved.createFolder(req.userId, SavedFolderInput.parse(req.body).name));
  priv.patch<P<'id'>>('/api/v1/saved/folders/:id', async (req) => saved.renameFolder(req.userId, uuid(req.params.id), SavedFolderInput.parse(req.body).name));
  priv.delete<P<'id'>>('/api/v1/saved/folders/:id', async (req) => saved.deleteFolder(req.userId, uuid(req.params.id)));

  // ---------- Encuestas ----------
  priv.get<P<'id'>>('/api/v1/messages/:id/poll', async (req) => polls.pollVoters(req.userId, uuid(req.params.id)));
  // Sin registro de la petición: con la hora y la IP se sabría quién votó en una secreta.
  priv.put<P<'id'>>('/api/v1/messages/:id/poll/vote', { logLevel: 'silent', config: perUser(120, '1 minute') }, async (req) => polls.votePoll(req.userId, uuid(req.params.id), PollVoteInput.parse(req.body).optionIds));
  priv.post<P<'id'>>('/api/v1/messages/:id/poll/close', async (req) => polls.closePoll(req.userId, uuid(req.params.id)));

  // ---------- Confirmar recibido y respuesta obligatoria ----------
  priv.get<P<'id'>>('/api/v1/messages/:id/ask', async (req) => asks.detail(req.userId, uuid(req.params.id)));
  priv.get<P<'id'>>('/api/v1/messages/:id/ask/proof', async (req) => asks.proof(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/messages/:id/ask/confirm', async (req) => asks.confirm(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/messages/:id/ask/decline', async (req) => asks.decline(req.userId, uuid(req.params.id), AskDeclineInput.parse(req.body ?? {}).note));
  priv.post<P<'id'>>('/api/v1/messages/:id/ask/withdraw', async (req) => asks.withdraw(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/conversations/:id/asks/confirm', async (req) => asks.confirmAll(req.userId, uuid(req.params.id)));

  // ---------- Comunidades ----------
  priv.get('/api/v1/communities/discover', async (req) => ({ communities: await communities.discover(req.userId) }));
  priv.post('/api/v1/communities', { config: perUser(20, '1 hour') }, async (req) => communities.create(req.userId, CreateCommunityInput.parse(req.body)));
  priv.get<P<'id'>>('/api/v1/communities/:id', async (req) => communities.get(req.userId, uuid(req.params.id)));
  priv.get<P<'id'>>('/api/v1/communities/:id/companies', async (req) => communityCompanies(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/communities/:id/photos', { bodyLimit: MAX_AVATAR_BYTES, config: perUser(40, '1 minute') }, async (req) => communities.addShowPhoto(req.userId, uuid(req.params.id), req.body as Buffer));
  priv.post<P<'id'>>('/api/v1/communities/:id/suggest', { config: perUser(6, '1 minute') }, async (req) => {
    await communities.communityAccess(pool, req.userId, uuid(req.params.id), 'admin');
    return suggestShow(req.userId, uuid(req.params.id), ShowSuggestInput.parse(req.body));
  });
  priv.patch<P<'id'>>('/api/v1/communities/:id', async (req) => communities.update(req.userId, uuid(req.params.id), UpdateCommunityInput.parse(req.body)));
  priv.delete<P<'id'> & Force>('/api/v1/communities/:id', async (req) => communities.archive(req.userId, uuid(req.params.id), req.query.force === 'true'));
  priv.put<P<'id'>>('/api/v1/communities/:id/avatar', { bodyLimit: MAX_AVATAR_BYTES, config: perUser(20, '1 minute') },
    async (req) => communities.setPhoto(req.userId, uuid(req.params.id), Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)));
  priv.delete<P<'id'>>('/api/v1/communities/:id/avatar', async (req) => communities.setPhoto(req.userId, uuid(req.params.id), null));
  priv.post<P<'id'>>('/api/v1/communities/:id/join', async (req) => communities.join(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/communities/:id/invite', { config: perUser(30, '1 minute') }, async (req) =>
    communities.invite(req.userId, uuid(req.params.id), z.object({ lang: z.enum(['es', 'en']).default('es') }).parse(req.body ?? {}).lang));
  priv.post<P<'id'>>('/api/v1/communities/:id/groups', async (req) => communities.createGroup(req.userId, uuid(req.params.id), CommunityGroupInput.parse(req.body)));
  priv.patch<P<'id' | 'cid'>>('/api/v1/communities/:id/groups/:cid', async (req) =>
    communities.updateGroup(req.userId, uuid(req.params.id), uuid(req.params.cid), UpdateCommunityGroupInput.parse(req.body)));
  priv.post<P<'id' | 'cid'>>('/api/v1/communities/:id/groups/:cid/join', async (req) => communities.joinGroup(req.userId, uuid(req.params.id), uuid(req.params.cid)));
  priv.post<P<'id' | 'cid'>>('/api/v1/communities/:id/groups/:cid/request', { config: perUser(30, '1 hour') }, async (req) => communities.requestGroup(req.userId, uuid(req.params.id), uuid(req.params.cid)));
  priv.delete<P<'id' | 'cid'>>('/api/v1/communities/:id/groups/:cid/request', async (req) => communities.cancelRequest(req.userId, uuid(req.params.id), uuid(req.params.cid)));
  priv.post<P<'id' | 'cid' | 'uid'>>('/api/v1/communities/:id/groups/:cid/requests/:uid', async (req) =>
    communities.answerRequest(req.userId, uuid(req.params.id), uuid(req.params.cid), uuid(req.params.uid), GroupRequestInput.parse(req.body).accept));
  priv.post<P<'id'>>('/api/v1/communities/:id/rooms', { config: perUser(30, '1 hour') }, async (req) => communities.createRoom(req.userId, uuid(req.params.id), AnonRoomInput.parse(req.body)));
  priv.patch<P<'id' | 'rid'>>('/api/v1/communities/:id/rooms/:rid', async (req) => communities.updateRoom(req.userId, uuid(req.params.id), uuid(req.params.rid), UpdateAnonRoomInput.parse(req.body)));
  priv.post<P<'id'>>('/api/v1/communities/:id/members', async (req) => communities.addMembers(req.userId, uuid(req.params.id), CommunityMembersInput.parse(req.body).userIds));
  priv.delete<P<'id' | 'uid'> & Force>('/api/v1/communities/:id/members/:uid', async (req) => communities.removeMember(req.userId, uuid(req.params.id), uuid(req.params.uid), req.query.force === 'true'));
  priv.put<P<'id' | 'uid'>>('/api/v1/communities/:id/members/:uid/admin', async (req) =>
    communities.setAdmin(req.userId, uuid(req.params.id), uuid(req.params.uid), z.object({ admin: z.boolean() }).parse(req.body).admin));

  // ---------- Tableros ----------
  const write = { config: perUser(240, '10 minutes') };
  priv.post<P<'id'>>('/api/v1/communities/:id/boards', { config: perUser(30, '1 hour') }, async (req) => boards.create(req.userId, uuid(req.params.id), CreateBoardInput.parse(req.body)));
  priv.get<P<'id'>>('/api/v1/boards/:id', async (req) => boards.get(req.userId, uuid(req.params.id)));
  priv.patch<P<'id'>>('/api/v1/boards/:id', async (req) => boards.update(req.userId, uuid(req.params.id), UpdateBoardInput.parse(req.body)));
  priv.post<P<'id'>>('/api/v1/boards/:id/seen', async (req) => boards.seen(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/boards/:id/cards', { config: perUser(60, '1 hour') }, async (req) => boards.createCard(req.userId, uuid(req.params.id), BoardCardInput.parse(req.body)));
  priv.get<P<'id'>>('/api/v1/cards/:id', async (req) => boards.card(req.userId, uuid(req.params.id)));
  priv.patch<P<'id'>>('/api/v1/cards/:id', write, async (req) => boards.updateCard(req.userId, uuid(req.params.id), UpdateBoardCardInput.parse(req.body)));
  priv.post<P<'id'>>('/api/v1/cards/:id/move', write, async (req) => boards.moveCard(req.userId, uuid(req.params.id), MoveBoardCardInput.parse(req.body)));
  priv.delete<P<'id'>>('/api/v1/cards/:id', write, async (req) => boards.removeCard(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/cards/:id/restore', write, async (req) => boards.removeCard(req.userId, uuid(req.params.id), true));
  priv.put<P<'id'>>('/api/v1/cards/:id/interest', write, async (req) => boards.interest(req.userId, uuid(req.params.id), true));
  priv.delete<P<'id'>>('/api/v1/cards/:id/interest', write, async (req) => boards.interest(req.userId, uuid(req.params.id), false));
  priv.post<P<'id'>>('/api/v1/cards/:id/comments', { config: perUser(60, '10 minutes') }, async (req) => boards.comment(req.userId, uuid(req.params.id), BoardCommentInput.parse(req.body).body));
  priv.delete<P<'id'>>('/api/v1/board-comments/:id', write, async (req) => boards.removeComment(req.userId, uuid(req.params.id)));

  // ---------- Compras ----------
  const pay = { config: perUser(60, '10 minutes') };
  priv.get<P<'id'>>('/api/v1/communities/:id/store', async (req) => store.get(req.userId, uuid(req.params.id)));
  priv.put<P<'id'>>('/api/v1/communities/:id/store/settings', pay, async (req) => store.settings(req.userId, uuid(req.params.id), StoreSettingsInput.parse(req.body)));
  priv.post<P<'id'>>('/api/v1/communities/:id/store/items', { config: perUser(60, '1 hour') }, async (req) => {
    const { lang } = z.object({ lang: z.enum(['es', 'en']).default('es') }).parse(req.body);
    return store.createItem(req.userId, uuid(req.params.id), CreateStoreItemInput.parse(req.body), lang);
  });
  priv.post<P<'id'>>('/api/v1/communities/:id/store/check-in', { config: perUser(600, '10 minutes') }, async (req) => store.checkIn(req.userId, uuid(req.params.id), CheckInInput.parse(req.body)));
  priv.patch<P<'id'>>('/api/v1/store/items/:id', pay, async (req) => store.updateItem(req.userId, uuid(req.params.id), UpdateStoreItemInput.parse(req.body)));
  priv.get<P<'id'>>('/api/v1/store/items/:id/people', async (req) => store.people(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/store/items/:id/remind', { config: perUser(30, '1 hour') }, async (req) => store.remind(req.userId, uuid(req.params.id), RemindInput.parse(req.body ?? {}).keys));
  priv.post<P<'id'>>('/api/v1/store/items/:id/orders', pay, async (req) => store.order(req.userId, uuid(req.params.id), CreateOrderInput.parse(req.body ?? {})));
  priv.post<P<'id'>>('/api/v1/store/items/:id/payments', { config: perUser(600, '10 minutes') }, async (req) => store.manual(req.userId, uuid(req.params.id), ManualPaymentInput.parse(req.body)));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/pay-test', pay, async (req) => store.payTest(req.userId, uuid(req.params.id), TestPaymentInput.parse(req.body).approve));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/sent', pay, async (req) => store.markSent(req.userId, uuid(req.params.id), SentPaymentInput.parse(req.body).sent));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/cancel', pay, async (req) => store.cancel(req.userId, uuid(req.params.id)));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/confirm', { config: perUser(600, '10 minutes') }, async (req) => store.confirm(req.userId, uuid(req.params.id), ConfirmPaymentInput.parse(req.body ?? {})));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/refund', pay, async (req) => store.refund(req.userId, uuid(req.params.id), ConfirmPaymentInput.parse(req.body ?? {}).note));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/undo-check-in', { config: perUser(600, '10 minutes') }, async (req) => store.undoCheckIn(req.userId, uuid(req.params.id), UndoCheckInInput.parse(req.body ?? {}).entered));
  priv.post<P<'id'>>('/api/v1/store/orders/:id/invoice', pay, async (req) => store.invoiceSent(req.userId, uuid(req.params.id), z.object({ sent: z.boolean() }).parse(req.body).sent));

  // ---------- Grupos anónimos, y escribir con un alias en un grupo ----------
  // Sin registro de peticiones: con la hora, la IP y la ruta se podría atar una publicación con quien la hizo. Los errores
  // que no son de la persona se anotan aparte, sin decir de quién venían.
  const quiet = <R>(fn: (req: FastifyRequest<P<'id'>>) => Promise<R>) => async (req: any, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    try { return await fn(req); } catch (e: any) {
      if (!(e instanceof ApiError) && !(e instanceof ZodError)) console.error('[anon]', req.method, req.routeOptions?.url, e?.message);
      throw e;
    }
  };
  const silent = (max: number, timeWindow: string) => ({ logLevel: 'silent' as const, config: perUser(max, timeWindow) });
  const read = silent(300, '1 minute');
  const vote = silent(240, '1 minute');
  const talk = silent(60, '10 minutes');
  priv.get('/api/v1/communities/:id/anon', read, quiet((req) => anon.feed(req.userId, uuid(req.params.id), AnonFeedQuery.parse(req.query))));
  priv.post('/api/v1/communities/:id/anon/seen', read, quiet((req) => anon.seen(req.userId, uuid(req.params.id), z.object({ roomId: z.uuid().optional() }).parse(req.body ?? {}).roomId)));
  priv.get('/api/v1/communities/:id/anon/reports', read, quiet((req) => anon.reports(req.userId, uuid(req.params.id))));
  priv.post('/api/v1/communities/:id/anon/posts', silent(15, '1 hour'), quiet((req) => anon.createPost(req.userId, uuid(req.params.id), AnonPostInput.parse(req.body))));
  priv.get('/api/v1/anon/posts/:id', read, quiet((req) => anon.thread(req.userId, uuid(req.params.id))));
  priv.patch('/api/v1/anon/posts/:id', talk, quiet((req) => anon.editPost(req.userId, uuid(req.params.id), AnonPostEditInput.parse(req.body).body)));
  priv.delete('/api/v1/anon/posts/:id', talk, quiet((req) => anon.deletePost(req.userId, uuid(req.params.id))));
  priv.put('/api/v1/anon/posts/:id/vote', vote, quiet((req) => anon.votePost(req.userId, uuid(req.params.id), AnonVoteInput.parse(req.body).value)));
  priv.put('/api/v1/anon/posts/:id/poll', vote, quiet((req) => anon.votePoll(req.userId, uuid(req.params.id), PollVoteInput.parse(req.body).optionIds)));
  priv.post('/api/v1/anon/posts/:id/report', talk, quiet((req) => anon.reportPost(req.userId, uuid(req.params.id), AnonReportInput.parse(req.body).reason)));
  priv.post('/api/v1/anon/posts/:id/moderate', vote, quiet((req) => anon.moderatePost(req.userId, uuid(req.params.id), AnonModerateInput.parse(req.body))));
  priv.post('/api/v1/anon/posts/:id/comments', talk, quiet((req) => anon.createComment(req.userId, uuid(req.params.id), AnonCommentInput.parse(req.body))));
  priv.patch('/api/v1/anon/comments/:id', talk, quiet((req) => anon.editComment(req.userId, uuid(req.params.id), AnonCommentEditInput.parse(req.body).body)));
  priv.delete('/api/v1/anon/comments/:id', talk, quiet((req) => anon.deleteComment(req.userId, uuid(req.params.id))));
  priv.put('/api/v1/anon/comments/:id/vote', vote, quiet((req) => anon.voteComment(req.userId, uuid(req.params.id), AnonVoteInput.parse(req.body).value)));
  priv.post('/api/v1/anon/comments/:id/report', talk, quiet((req) => anon.reportComment(req.userId, uuid(req.params.id), AnonReportInput.parse(req.body).reason)));
  priv.post('/api/v1/anon/comments/:id/moderate', vote, quiet((req) => anon.moderateComment(req.userId, uuid(req.params.id), AnonModerateInput.parse(req.body))));
  priv.put<{ Params: { id: string } }>('/api/v1/anon/conversations/:id', talk, async (req) => anonChat.allow(req.userId, uuid(req.params.id), LetAnonInput.parse(req.body).on));
  priv.get('/api/v1/anon/conversations/:id/me', read, quiet((req) => anonChat.me(req.userId, uuid(req.params.id))));
  priv.post('/api/v1/anon/conversations/:id/messages', silent(120, '10 minutes'), quiet((req) => anonChat.send(req.userId, uuid(req.params.id), AnonMessageInput.parse(req.body))));
  priv.patch('/api/v1/anon/messages/:id', talk, quiet((req) => anonChat.edit(req.userId, uuid(req.params.id), z.object({ body: AnonMessageInput.shape.body }).parse(req.body).body)));
  priv.delete('/api/v1/anon/messages/:id', talk, quiet((req) => anonChat.remove(req.userId, uuid(req.params.id))));
  priv.post('/api/v1/anon/messages/:id/moderate', vote, quiet((req) => anonChat.moderate(req.userId, uuid(req.params.id), AnonMessageModerateInput.parse(req.body))));
}

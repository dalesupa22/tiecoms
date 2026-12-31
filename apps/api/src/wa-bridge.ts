import { lookupWaUsernameOnce } from './modules/wa-username-lookup.ts';
import { recoverExclusions } from './modules/wa-exclusions.ts';
import { retryLockedAliasRecovery } from './modules/wa-alias-recovery.ts';
import { deliverScheduledWaOutbox } from './modules/mcp-scheduled-wa-guard.ts';
import { directGrant, directQueueRef } from './modules/mcp-wa-verified-direct.ts';
import { queueWaWebhooks } from './modules/mcp-wa.ts';
import { startWaLeaseHeartbeat,waLeaseQuery } from './modules/wa-lease.ts';
import { applyWaLocks, requireWaVisible, finishWaPrivacy, shutdownWaPrivacy,quarantineWaSession } from './modules/wa-privacy.ts';
import { privacyAppState, PRIVACY_COLLECTIONS } from './modules/wa-privacy-hydration.ts';
import { createWaPrivacyRecovery } from './modules/wa-privacy-recovery.ts';
import { privacyExceptionDetails,privacyWarningDetails } from './modules/wa-privacy-diagnostics.ts';
import { downloadPendingWaMedia } from './modules/wa-media-bridge.ts';
/**
 * Puente de WhatsApp: mantiene vivas las cuentas que cada persona conectó.
 *
 * Usa Baileys, que se vincula como «dispositivo vinculado» (igual que WhatsApp
 * Web), así funciona tanto con WhatsApp personal como con WhatsApp Business y
 * lee grupos, chats y mensajes. Lee y nada más, salvo lo que la persona responde desde chaggu en una cuenta
 * con «Responder desde chaggu» activado (wa_outbox). Nunca marca como leído.
 *
 * Un proceso reclama cada cuenta con un lease en la BD (una sesión por cuenta
 * aunque haya varias réplicas). Las credenciales se guardan cifradas en wa_auth.
 */
import { hostname } from 'node:os';
import pino from 'pino';
import makeWASocket, { Browsers, DisconnectReason, fetchLatestWaWebVersion, jidNormalizedUser, makeCacheableSignalKeyStore } from 'baileys';
import { pool,tx } from './db.ts';
import { startWatchdog } from './watchdog.ts';
import {
  bridgeToTieComs, chatFromWa, dbAuthState, groupRow, msgRow, notifyOwner, organizeAccount, setStatus as persistStatus, skipJid, storeMessages, tsOf,
  upsertChats, upsertContacts, upsertResolvedUsername, storeGroupMembers, type ChatRow, type MsgRow, type Session,
  storeReaction, aliasOf, rememberSenders, storeAliases,
} from './modules/wa-sync.ts';

import { installSignalLogGuard } from './modules/wa-quiet-signal.ts';
import { isTransientDbError, retryTransientDb } from './modules/wa-retry.ts';

// Antes de abrir cualquier sesión: libsignal imprime las llaves de cifrado por consola.
installSignalLogGuard();

const BRIDGE_ID = `${hostname()}:${process.pid}`;
const LEASE_SECONDS = 60;
const setStatus=(id:string,fields:Record<string,unknown>)=>persistStatus(id,fields,BRIDGE_ID);

const quarantineSession=(s:Session)=>quarantineWaSession(s,BRIDGE_ID,stopLocal);

/** Del historial inicial solo se guarda lo reciente. */
const HISTORY_DAYS = 120;
const logger = pino({ level: process.env.WA_LOG_LEVEL ?? 'error' });

/** Versión de WhatsApp Web que se anuncia; una vieja hace que el servidor cierre antes del QR. */
let waVersion: { v: [number, number, number]; at: number } | null = null;
async function currentVersion() {
  if (!waVersion || Date.now() - waVersion.at > 6 * 3600_000) {
    const r = await fetchLatestWaWebVersion().catch(() => null);
    if (r?.version) waVersion = { v: r.version as [number, number, number], at: Date.now() };
  }
  return waVersion?.v;
}

// ---------- Sesiones ----------
const sessions = new Map<string, Session>();
const scopedSockets = new WeakSet<NonNullable<Session['sock']>>();

async function syncGroups(s: Session) {
  if (!s.sock) return;
  try {
    const groups = await s.sock.groupFetchAllParticipating();
    await upsertChats(s, Object.values(groups).map(groupRow));
    await storeGroupMembers(s, Object.values(groups)).catch((e) => console.error(`[wa] ${s.id} participantes`, e?.message));
    // Los participantes traen LID y número: con eso se ponen nombres a los mensajes.
    await storeAliases(s, Object.values(groups).flatMap((g) => g.participants ?? []).map(aliasOf));
    await resolveLids(s);
    notifyOwner(s);
  } catch (e: any) { console.error(`[wa] ${s.id} no pude leer los grupos`, e?.message); }
}

/** Autores que solo conocemos por LID: se le pregunta a Baileys su número (lo guarda al descifrar). */
async function resolveLids(s: Session) {
  const repo = (s.sock as any)?.signalRepository?.lidMapping;
  if (!repo) return;
  const { rows } = await pool.query(
    `SELECT DISTINCT m.author_jid AS lid FROM wa_messages m
      WHERE m.account_id = $1 AND m.author_jid LIKE '%@lid'
        AND NOT EXISTS (SELECT 1 FROM wa_jid_alias a WHERE a.account_id = m.account_id AND a.lid = m.author_jid)
      LIMIT 5000`,
    [s.id],
  );
  const pairs: { lid: string; pn: string | null }[] = [];
  for (const r of rows) pairs.push({ lid: r.lid, pn: await repo.getPNForLID(r.lid).catch(() => null) });
  await storeAliases(s, pairs);
  const found = pairs.filter((p) => p.pn).length;
  if (rows.length) console.log(`[wa] ${s.id} LID resueltos ${found}/${rows.length}`);
}

async function unresolvedLocks(s:Session) {
  return waLeaseQuery(s.id,s.leaseOwner,`SELECT jid FROM wa_chats c WHERE c.account_id=$1 AND c.wa_locked IS TRUE
    AND (jid LIKE '%@lid' OR jid LIKE '%@s.whatsapp.net')
    AND NOT EXISTS(SELECT 1 FROM wa_jid_alias a WHERE a.account_id=c.account_id AND (a.lid=c.jid OR a.pn=c.jid))`,[s.id]);
}

async function resolveLockedAliases(s:Session, sock:NonNullable<Session['sock']>) {
  const repo=sock.signalRepository?.lidMapping;
  if(s.stopping || s.sock!==sock) return false;
  const rows=await unresolvedLocks(s);
  if(!repo || !rows.rows.length) return rows.rows.length>0;
  const pairs=[];
  for(const {jid} of rows.rows) {
    if(s.stopping || s.sock!==sock) return false;
    if(jid.endsWith('@lid')) pairs.push({lid:jid,pn:await repo.getPNForLID(jid).catch(()=>null)});
    else pairs.push({pn:jid,lid:await repo.getLIDForPN(jid).catch(()=>null)});
  }
  if(s.stopping || s.sock!==sock) return false;
  await storeAliases(s,pairs);
  // The exclusion guard can reject even a complete pair from Baileys' cache.
  return (await unresolvedLocks(s)).rows.length>0;
}

// Optional one-shot repair: historical candidate numbers are never trusted until
// the live provider returns the exact LID. The file is private and time-limited.
async function recoverLockedAliasCandidates(s:Session,mode:'legacy'|'verify'|'contacts'='legacy',stable=()=>true) {
  const path=process.env.WA_ALIAS_RECOVERY_FILE;
  if(!path || process.env.WA_ALIAS_RECOVERY_ACCOUNT_ID!==s.id || !s.sock || s.stopping) return;
  const event=mode==='contacts'?'wa.alias_contacts':mode==='verify'?'wa.alias_verify':'wa.alias_recovery';
  try {
    const sock=s.sock;
    if(!sock.executeUSyncQuery || !s.leaseOwner) return null;
    const result=await recoverExclusions({
      path, accountId:s.id, userId:s.userId, owner:s.leaseOwner, sock,
      contacts:mode==='contacts'?sock:undefined, scoped:mode==='verify', mapping:mode==='verify'?sock:undefined,
      alive:()=>!stop && !s.stopping && sessions.get(s.id)===s && s.sock===sock && stable(),
    });
    if(!result) return null;
    if(result.confirmed) notifyOwner(s);
    console.log(JSON.stringify({event,accountId:s.id,...result}));
    return result;
  } catch(error) { if((error as NodeJS.ErrnoException)?.code!=='ENOENT') console.error(JSON.stringify({event:event+'_failed',accountId:s.id,...privacyExceptionDetails(error)})); return null; }
}

async function connect(s: Session, attachRecovery = createWaPrivacyRecovery()) {
  if(s.stopping || stop) return;
  const savedPrivacy=(await pool.query('SELECT privacy_hydrated_at FROM wa_accounts WHERE id=$1',[s.id])).rows[0];
  const reconstruct=!savedPrivacy?.privacy_hydrated_at;
  await quarantineSession(s);
  const auth = await dbAuthState(s.id,BRIDGE_ID);
  const hydration=privacyAppState(auth.state.keys,reconstruct);
  const privacyStarted=Date.now();
  let privacyPhase='connecting';
  let lockRevision=0;
  const snapshotLocks=new Map<string,boolean>();
  let lockWork: Promise<void> = Promise.resolve();
  // Before confirmation the account is already quarantined. A latched failure
  // invalidates that attempt. Later failures must also close visibility immediately.
  const invalidatePrivacy=()=>{
    hydration.recordFailure();
    if(privacyPhase==='confirm' || privacyPhase==='ready') return recovery.fail();
  };
  // Baileys can swallow irrecoverable/missing-key sync failures and resolve void.
  // Observe before pino's level filtering; never treat that resolution alone as success.
  const watchLogger=(base:any):any=>new Proxy(base,{get(target,prop){
    if(prop==='child') return (...args:any[])=>watchLogger(target.child(...args));
    const value=target[prop];
    if((prop==='warn'||prop==='error') && typeof value==='function') return (...args:any[])=>{
      if(args.some(v=>v && typeof v==='object' && PRIVACY_COLLECTIONS.includes(v.name)) || args.some(v=>typeof v==='string' && /(?:failed to sync|blocked on missing key|app.state.*(?:fail|error))/i.test(v))) {
        void invalidatePrivacy();
        console.error(JSON.stringify({event:'wa.privacy.warning',accountId:s.id,phase:privacyPhase,elapsedMs:Date.now()-privacyStarted,...privacyWarningDetails(args)}));
      }
      return value.apply(target,args);
    };
    return typeof value==='function' ? value.bind(target) : value;
  }});
  const sessionLogger=watchLogger(logger);
  s.registered = !!auth.state.creds.registered;
  let pairingRequested = false;
  let qrShown = false;
  let organizeTimer: NodeJS.Timeout | null = null;
  const organizeSoon = () => {
    if (organizeTimer) clearTimeout(organizeTimer);
    organizeTimer = setTimeout(() => void organizeAccount(s).then(() => notifyOwner(s)).catch(() => {}), 5000);
  };

  const version = await currentVersion();
  const grant = s.kind === 'personal' ? await directGrant() : null;
  const scopedSocket = grant?.accountId === s.id && grant.userId === s.userId;
  if(s.stopping || stop) return;
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: { creds: auth.state.creds, keys: makeCacheableSignalKeyStore(hydration.keys as any, sessionLogger) },
    logger: sessionLogger,
    // «Desktop» hace que WhatsApp cierre con 428 antes del QR (probado 24-sep-2026); Chrome sí funciona.
    browser: Browsers.macOS('Chrome'),
    syncFullHistory: true,
    markOnlineOnConnect: false,
    // processOutbox stores our own sends after the receipt. A synthetic append
    // could race it and resolve a verified LID through a different alias.
    ...(scopedSocket ? { emitOwnEvents: false } : {}),
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => skipJid(jid),
    getMessage: async () => undefined,
  });
  if (scopedSocket) scopedSockets.add(sock);
  s.sock = sock;
  const current=()=>!stop && !s.stopping && sessions.get(s.id)===s && s.sock===sock;
  const recovery=attachRecovery({
    current,
    quarantine:()=>quarantineSession(s),
    stillQuarantined:async()=>{
      const result=await waLeaseQuery(s.id,BRIDGE_ID,
        "SELECT privacy_synced_at IS NULL AS pending FROM wa_accounts WHERE id=$1 AND status='connected' AND removed_at IS NULL",[s.id]);
      return result.rows[0]?.pending===true;
    },
    // Only connection.close opens a replacement, with the same credentials and a fresh hydration guard.
    restart:()=>sock.end(new Error('Reintento de sincronización de privacidad')),
    resolveAliases:async()=>{
      let pending=false;
      const work=lockWork.then(async()=>{
        if(current() && hydration.complete()) pending=await resolveLockedAliases(s,sock);
      });
      lockWork=work.catch(()=>{}); // A lookup failure is handled by the retry controller.
      await work;
      return pending;
    },
    report:error=>console.error(JSON.stringify({event:'wa.privacy.recovery_failed',accountId:s.id,...privacyExceptionDetails(error)})),
  });
  const cutoff = Date.now() - HISTORY_DAYS * 86400_000;

  sock.ev.on('creds.update', () => void auth.saveCreds().catch((e) => console.error('[wa] no pude guardar credenciales', e.message)));

  sock.ev.on('connection.update', async (u) => {
    if (s.stopping || s.sock !== sock) return;
    try {
      if (u.qr && !s.registered) {
        qrShown = true;
        if (s.pairPhone && !pairingRequested) {
          pairingRequested = true;
          const code = await sock.requestPairingCode(s.pairPhone);
          await setStatus(s.id, { status: 'qr', qr: u.qr, pairing_code: code, last_error: null });
        } else {
          await setStatus(s.id, { status: 'qr', qr: u.qr, last_error: null });
        }
        notifyOwner(s);
      }
      if (u.connection === 'open') {
        s.retries = 0;
        s.registered = true;
        s.me = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
        await setStatus(s.id, {
          status: 'connected', qr: null, pairing_code: null, last_error: null, connected_at: new Date(), last_sync_at: new Date(),
          phone: s.me?.split('@')[0] ?? null, push_name: sock.user?.name ?? sock.user?.notify ?? null, platform: auth.state.creds.platform ?? null,
        });
        notifyOwner(s);
        void syncGroups(s);
        // Runs through Baileys' app-state transaction lock; automatic history sync
        // and this reconstruction share the same shadow state and lock-event queue.
        void (async()=>{
          try {
            // A newly linked device receives app-state encryption keys after open.
            privacyPhase='wait_key';
            const keyDeadline=Date.now()+30_000;
            while(!auth.state.creds.myAppStateKeyId && !s.stopping && s.sock===sock && Date.now()<keyDeadline) await new Promise(r=>setTimeout(r,250));
            if(s.stopping || s.sock!==sock) return;
            if(!auth.state.creds.myAppStateKeyId) throw new Error('Falta clave de estado de privacidad');
            privacyPhase='resync';
            let timeout:NodeJS.Timeout | undefined;
            try { hydration.acceptReceipt(await Promise.race([(sock.resyncAppState as any)([...PRIVACY_COLLECTIONS],false),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(new Error('privacy timeout')),60_000);})])); } finally {if(timeout) clearTimeout(timeout);}
            privacyPhase='persist_locks';
            await lockWork;
            privacyPhase='resolve_aliases';
            await resolveLockedAliases(s,sock);
            const aliasRecovery=!reconstruct && current() && hydration.complete() ? await recoverLockedAliasCandidates(s) : null;
            if(s.stopping || s.sock!==sock || !hydration.complete()) throw new Error('Estado de privacidad incompleto');
            privacyPhase='checkpoint';
            await hydration.commit();
            privacyPhase='confirm';
            let done=false;
            for(let attempt=0;attempt<3 && !done;attempt++) {
              const revision=lockRevision;
              await lockWork;
              try {
                await finishWaPrivacy(s.id,s.userId,()=>lockRevision===revision && !s.stopping && s.sock===sock && hydration.complete(),
                  reconstruct ? [...snapshotLocks].filter(([,locked])=>locked).map(([jid])=>jid) : undefined,BRIDGE_ID);
                done=true;
              } catch (error) { if(lockRevision===revision) throw error; }
            }
            if(!done) throw new Error('La privacidad sigue cambiando');
            if(!current()) return;
            if(!hydration.complete()) throw new Error('Estado de privacidad incompleto');
            const {rows}=await waLeaseQuery(s.id,BRIDGE_ID,'SELECT wa_account_visible($1) AS ready',[s.id]);
            if(!current() || !hydration.complete()) throw new Error('Estado de privacidad incompleto');
            const pendingAliases=rows[0]?.ready!==true;
            privacyPhase='ready';
            recovery.ready();
            if(pendingAliases) recovery.aliasesPending();
            console.log(JSON.stringify({event:pendingAliases?'wa.privacy.aliases_pending':'wa.privacy.ready',accountId:s.id,elapsedMs:Date.now()-privacyStarted,reconstruct,...hydration.diagnostics()}));
            notifyOwner(s);
            // A one-use, session-scoped directory lookup. A display name is never a reading grant.
            if (scopedSocket && process.env.WA_USERNAME_LOOKUP_FILE) {
              const revision = lockRevision;
              const stable = () => current() && hydration.complete() && privacyPhase === 'ready' && revision === lockRevision;
              setTimeout(() => {
                if (!stable()) return;
                void lookupWaUsernameOnce({ accountId: s.id, userId: s.userId, sock, alive: stable,
                  persist: (lid, username, active) => upsertResolvedUsername(s, lid, username, active),
                }).then(status => {
                  if (status) console.log(JSON.stringify({event: 'wa.username_lookup', status}));
                }).catch(() => console.error('wa.username_lookup_failed'));
              }, 25_000).unref();
            }
            // Distinct, short-lived grants. No retry and no provider call without the matching file.
            if(pendingAliases && !reconstruct && process.env.WA_ALIAS_RECOVERY_ACCOUNT_ID===s.id && process.env.WA_ALIAS_RECOVERY_FILE) {
              for(const mode of ['verify','contacts'] as const) setTimeout(()=>{
                const revision=lockRevision;
                const stable=()=>current() && hydration.complete() && privacyPhase==='ready' && revision===lockRevision;
                if(stable()) void recoverLockedAliasCandidates(s,mode,stable);
              },mode==='verify'?30_000:90_000).unref();
            }
            if(aliasRecovery?.unavailable && !aliasRecovery.mismatch && !('issues' in aliasRecovery)) void retryLockedAliasRecovery({attempts:1,
              alive:()=>!s.stopping && s.sock===sock,
              wait:()=>new Promise(resolve=>setTimeout(resolve,15000)),
              run:async()=>await recoverLockedAliasCandidates(s) ?? null});
          } catch (error) {
            if(s.stopping || s.sock!==sock) return;
            console.error(JSON.stringify({event:'wa.privacy.pending',accountId:s.id,phase:privacyPhase,elapsedMs:Date.now()-privacyStarted,reconstruct,...privacyExceptionDetails(error),...hydration.diagnostics()}));
            await recovery.fail();
          }
        })();
      }
      if (u.connection === 'close') {
        // Invalidate the hydration guard before yielding to the database.
        const quarantine=recovery.close();
        s.sock = null;
        lockRevision++;
        await quarantine;
        if(s.stopping) return;
        await quarantineSession(s);
        if(s.stopping) return;
        const code = (u.lastDisconnect?.error as any)?.output?.statusCode as number | undefined;
        console.log(`[wa] ${s.id} conexión cerrada (${code ?? '?'}: ${u.lastDisconnect?.error?.message ?? ''})`);
        if (code === DisconnectReason.loggedOut) {
          // Se cerró desde el teléfono («Cerrar sesión» en Dispositivos vinculados).
          await waLeaseQuery(s.id,BRIDGE_ID,'DELETE FROM wa_auth WHERE account_id = $1', [s.id]);
          await setStatus(s.id,{privacy_hydrated_at:null});
          await setStatus(s.id, { status: 'logged_out', qr: null, pairing_code: null, lease_owner: null, lease_until: null });
          stopLocal(s);
        } else if (!s.registered && qrShown && code !== DisconnectReason.restartRequired) {
          // Nadie escaneó a tiempo: se deja de intentar hasta que la persona pida otro código.
          await setStatus(s.id, { status: 'expired', qr: null, pairing_code: null, lease_owner: null, lease_until: null });
          stopLocal(s);
        } else {
          s.retries++;
          if (!s.registered && s.retries > 5) { await fail(s, new Error(`WhatsApp cerró la conexión antes de dar el código (${code ?? '?'})`)); return; }
          const wait = code === DisconnectReason.restartRequired ? 0 : Math.min(60_000, 1000 * 2 ** Math.min(s.retries, 6));
          if (code !== DisconnectReason.restartRequired) await setStatus(s.id, { status: 'reconnecting', last_error: `cierre ${code ?? '?'}` });
          setTimeout(() => { if (!s.stopping && sessions.get(s.id) === s) void connect(s,attachRecovery).catch((e) => fail(s, e)); }, wait);
        }
        notifyOwner(s);
      }
    } catch (e: any) { console.error(`[wa] ${s.id} connection.update`, e?.message); }
  });

  sock.ev.on('chats.lock', ({id,locked}) => {
    lockRevision++;
    snapshotLocks.set(jidNormalizedUser(id)||id,locked);
    // Preserve provider ordering, including an unlock immediately after a lock.
    lockWork=lockWork.then(async()=>{
      if(s.stopping || s.sock!==sock) return;
      const gone=()=>s.stopping || s.sock!==sock;
      await retryTransientDb(()=>applyWaLocks(s.id,s.userId,[{jid:jidNormalizedUser(id)||id,locked}],false,BRIDGE_ID),{shouldStop:gone});
      const pending=await retryTransientDb(()=>resolveLockedAliases(s,sock),{shouldStop:gone});
      if(pending && privacyPhase==='ready') recovery.aliasesPending();
      if(gone()) return;
      notifyOwner(s);
    }).catch(async(error)=>{
      if(!current()) return;
      await invalidatePrivacy();
      console.error(JSON.stringify({event:'wa.privacy.lock_failed',accountId:s.id,phase:privacyPhase,transientDb:isTransientDbError(error),...privacyExceptionDetails(error)}));
    });
  });
  sock.ev.on('messaging-history.set', async ({ chats, contacts, messages, lidPnMappings, isLatest }) => {
    try {
      await lockWork;
      await upsertContacts(s, contacts, 'history');
      await storeAliases(s, lidPnMappings ?? []);
      await rememberSenders(s, messages);
      await upsertChats(s, chats.map(chatFromWa).filter(Boolean) as ChatRow[]);
      const rows = messages.filter((m) => tsOf(m.messageTimestamp).getTime() >= cutoff).map((m) => msgRow(s, m)).filter(Boolean) as MsgRow[];
      await storeMessages(s, rows, false);
      await setStatus(s.id, { last_sync_at: new Date() });
      organizeSoon();
      notifyOwner(s);
      if (isLatest) { console.log(`[wa] ${s.id} historial recibido`); void resolveLids(s).then(() => notifyOwner(s)).catch(() => {}); }
    } catch (e: any) { console.error(`[wa] ${s.id} historial`, e?.message); }
  });
  sock.ev.on('lid-mapping.update', (m) => void storeAliases(s, [m]).catch(() => {}));
  sock.ev.on('contacts.upsert', (c) => void upsertContacts(s, c).then(organizeSoon).catch(() => {}));
  sock.ev.on('contacts.update', (c) => void upsertContacts(s, c, 'update').catch(() => {}));
  sock.ev.on('chats.upsert', (c) => void upsertChats(s, c.map(chatFromWa).filter(Boolean) as ChatRow[]).then(() => notifyOwner(s)).catch(() => {}));
  sock.ev.on('chats.update', (c) => void upsertChats(s, c.map(chatFromWa).filter(Boolean) as ChatRow[],false).then(() => notifyOwner(s)).catch(() => {}));
  sock.ev.on('groups.upsert', (g) => void upsertChats(s, g.map(groupRow)).then(() => storeGroupMembers(s, g)).then(() => notifyOwner(s)).catch(() => {}));
  sock.ev.on('groups.update', (g) => void upsertChats(s, g.filter((x) => x.id).map((x) => ({
    jid: x.id!, name: x.subject ?? null, isGroup: true, participants: x.size ?? null, description: x.desc ?? null,
  }))).then(() => notifyOwner(s)).catch(() => {}));
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    try {
      await lockWork;
      // Store alternative addresses before any forwarding or inbox event.
      await rememberSenders(s,messages);
      for (const m of messages) if (m.message?.reactionMessage) await storeReaction(s, m).catch((e) => console.error(`[wa] ${s.id} reacción`, e?.message));
      const rows = messages.map((m) => msgRow(s, m)).filter(Boolean) as MsgRow[];
      const inserted = await storeMessages(s, rows, type === 'notify');
      if (inserted.length) notifyOwner(s);
      // Avisos al instante a las integraciones que escuchan esos chats (docs/MCP.md); nunca frena el puente.
      if (type === 'notify' && inserted.length) await queueWaWebhooks(s.id, inserted).catch((e) => console.error(`[wa] ${s.id} avisos MCP`, e?.message));
      if (type === 'notify') await bridgeToTieComs(s, inserted);
      // El nombre que se puso quien escribe (y su número junto al LID) sirve cuando no está en la libreta.
      await rememberSenders(s, messages);
    } catch (e: any) { console.error(`[wa] ${s.id} mensajes`, e?.message); }
  });
}

async function fail(s: Session, e: any) {
  s.stopping=true;
  await quarantineSession(s).catch(()=>{});
  console.error(`[wa] ${s.id} falló`, e?.message ?? e);
  await setStatus(s.id, { status: 'error', privacy_synced_at:null, last_error: String(e?.message ?? e).slice(0, 500), lease_owner: null, lease_until: null }).catch(() => {});
  stopLocal(s);
}

function stopLocal(s: Session) {
  s.stopping = true;
  try { s.sock?.end(undefined); } catch {}
  s.sock = null;
  if (sessions.get(s.id) === s) sessions.delete(s.id);
}

async function start(row: any) {
  if(stop) return;
  const s: Session = { id: row.id, userId: row.user_id, kind: row.kind, pairPhone: row.pair_phone, sock: null, stopping: false, retries: 0, registered: false, me: null, notifyTimer: null,leaseOwner:BRIDGE_ID };
  sessions.set(s.id, s);
  console.log(`[wa] ${s.id} iniciando (${row.status})`);
  try { await connect(s); } catch (e) { await fail(s, e); }
}

/** Cuentas desconectadas por su dueño: se cierra la sesión en WhatsApp y se borra todo. */
async function purgeRemoved() {
  const { rows } = await pool.query('SELECT id FROM wa_accounts WHERE removed_at IS NOT NULL');
  for (const r of rows) {
    const s = sessions.get(r.id);
    if (s?.sock) {
      try { await s.sock.logout('chaggu: cuenta desconectada'); } catch {}
    }
    if (s) stopLocal(s);
    await tx(async c=>{
      const originals=await c.query("SELECT media_info->>'key' AS key FROM wa_messages WHERE account_id=$1 AND media_info->>'key' IS NOT NULL",[r.id]);
      for(const original of originals.rows) await c.query("INSERT INTO jobs(kind,payload) VALUES('wa.delete_original',$1)",[JSON.stringify({key:original.key})]);
      await c.query('DELETE FROM wa_accounts WHERE id=$1',[r.id]);
    });
    console.log(`[wa] ${r.id} desconectada y borrada`);
  }
}

/**
 * Manda lo que las personas respondieron desde chaggu (wa_outbox) por las cuentas que atiende este proceso. El texto se borra al
 * enviar (queda en WhatsApp). Un envío que se quedó «sending» no se reintenta a ciegas: pudo haber salido.
 */
async function processOutbox() {
  // Expire single-use scoped replies even when no local session is online.
  await pool.query(`UPDATE wa_outbox SET status='failed', error='La respuesta ya no está disponible.', body=''
    WHERE status='queued' AND jid ~ $1
      AND (created_at<=now()-interval '2 minutes' OR attempts<>0 OR mcp_schedule_id IS NOT NULL)`, [directQueueRef.source]);
  const live = [...sessions.values()].filter((s) => s.sock && s.registered && !s.stopping);
  if (live.length) {
    const { rows } = await pool.query(
      `UPDATE wa_outbox SET status = 'sending', attempts = attempts + 1, claimed_at = now()
        WHERE id IN (SELECT o.id FROM wa_outbox o JOIN wa_accounts a ON a.id = o.account_id
                      WHERE o.status = 'queued' AND o.account_id = ANY($1) AND a.lease_owner=$2 AND a.lease_until>now() AND a.send_enabled
                        AND ((left(o.jid,7)<>'direct_' AND wa_chat_visible(o.account_id,o.jid))
                          OR (o.jid ~ $3 AND o.mcp_schedule_id IS NULL AND o.attempts=0 AND o.created_at>now()-interval '2 minutes'))
                      ORDER BY o.created_at LIMIT 20 FOR UPDATE OF o SKIP LOCKED)
        RETURNING id, account_id, jid, body`,
      [live.map((s) => s.id),BRIDGE_ID,directQueueRef.source],
    );
    for (const r of rows) {
      const s = sessions.get(r.account_id);
      const scoped = directQueueRef.test(r.jid);
      try {
        if (!s?.sock || s.stopping) throw new Error('La sesión de WhatsApp no está lista');
        const sock = s.sock;
        await waLeaseQuery(s.id,BRIDGE_ID,'SELECT 1',[]);
        if (!scoped) await requireWaVisible(pool,r.account_id,r.jid);
        // Directos y programados guardan el recibo antes de actualizar el historial.
        await deliverScheduledWaOutbox(r.id, async destination => {
          if (stop || s.stopping || s.sock !== sock || sessions.get(s.id) !== s) throw new Error('La sesión de WhatsApp no está lista');
          if (scoped) {
            const me = sock.authState.creds.me;
            const ownLid = me?.lid && jidNormalizedUser(me.lid);
            const lid = /^[1-9][0-9]{0,19}@lid$/;
            if (!destination || !scopedSockets.has(sock) || !s.registered || s.leasePaused || !sock.ws.isOpen || !ownLid || !lid.test(ownLid)
                || !s.me || jidNormalizedUser(me.id) !== s.me || !lid.test(destination.lid)
                || !/^[1-9][0-9]{6,14}@s\.whatsapp\.net$/.test(destination.pn)
                || destination.lid === ownLid || destination.pn === s.me) throw new Error('Destino no disponible');
            const sent = await sock.sendMessage(destination.lid, { text: r.body, linkPreview: null });
            if (sent?.key?.fromMe !== true || sent.key.remoteJid !== destination.lid
                || (sent.key.remoteJidAlt != null && sent.key.remoteJidAlt !== destination.pn)) throw new Error('Recibo no válido');
            return sent;
          }
          return sock.sendMessage(r.jid, { text: r.body });
        }, async (sent, destination) => {
          const row = sent && msgRow(s, sent);
          if (!row) return;
          if (scoped) {
            if (destination && row.chat === destination.lid && row.fromMe && row.kind === 'text') {
              await storeMessages(s, [{ ...row, chat: destination.pn }], false);
            }
            return;
          }
          await storeMessages(s, [row], false);
          await queueWaWebhooks(s.id, [row]);
        }, { accountId: r.account_id, jid: r.jid, leaseOwner: BRIDGE_ID, body: r.body });
        notifyOwner(s);
      } catch (e: any) {
        const reason = scoped ? 'No se confirmó la respuesta. Revisa WhatsApp antes de reintentar.' : String(e?.message ?? e).slice(0, 300);
        console.error(`[wa] ${r.account_id} no pude enviar`, reason);
        await pool.query("UPDATE wa_outbox SET status = 'failed', error = $2, body = '' WHERE id = $1 AND status = 'sending'", [r.id, reason]);
      }
    }
  }
  await pool.query("UPDATE wa_outbox SET status = 'failed', error = 'Se interrumpió el envío. Revisa en WhatsApp antes de reintentar.', body = '' WHERE status = 'sending' AND COALESCE(claimed_at,created_at) < now() - interval '2 minutes'");
  await pool.query("DELETE FROM wa_outbox WHERE status IN ('sent', 'failed') AND created_at < now() - interval '7 days'");
}

let mediaDownloading=false,mediaCursor=0;
async function tick() {
  if(stop) return;
  await purgeRemoved();
  // One background account per tick: provider media I/O cannot delay account leases, sends, or reconnects.
  const candidates=[...sessions.values()].filter(s=>s.sock && !s.stopping);
  if(!mediaDownloading && candidates.length) {
    const s=candidates[mediaCursor++ % candidates.length]!;mediaDownloading=true;
    void downloadPendingWaMedia(s.id,s.sock!,()=>!s.stopping && sessions.get(s.id)===s,BRIDGE_ID).then(n=>{if(n && !s.stopping) notifyOwner(s);}).catch(()=>{}).finally(()=>{mediaDownloading=false;});
  }
  await processOutbox().catch((e: any) => console.error('[wa] outbox', e?.message));
  if(stop) return;
  const mine = [...sessions.keys()];

  // Las cuentas que alguien más dejó de atender (o nuevas) se reclaman aquí.
  const { rows } = await pool.query(
    `UPDATE wa_accounts SET lease_owner = $1, lease_until = now() + make_interval(secs => $2), privacy_synced_at = NULL
      WHERE id IN (SELECT id FROM wa_accounts
                    WHERE removed_at IS NULL AND status IN ('pending', 'qr', 'connected', 'reconnecting')
                      AND (lease_until IS NULL OR lease_until < now()) AND NOT (id = ANY($3))
                    FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [BRIDGE_ID, LEASE_SECONDS, mine],
  );
  if(stop) {
    if(rows.length) await pool.query('UPDATE wa_accounts SET privacy_synced_at=NULL,lease_owner=NULL,lease_until=NULL WHERE id=ANY($1) AND lease_owner=$2',[rows.map(r=>r.id),BRIDGE_ID]);
    return;
  }
  for (const r of rows) void start(r);
}

let stop = false;
let wake: (() => void) | null = null;
let leaseHeartbeat: ReturnType<typeof startWaLeaseHeartbeat<Session>> | null=null;
let shutdown:Promise<void>|null=null;

let watchdog: ReturnType<typeof startWatchdog> | null = null;
function requestStop() {
  stop=true;
  watchdog?.stop();
  leaseHeartbeat?.stop();
  if(!shutdown) {
    const active=[...sessions.values()];
    shutdown=shutdownWaPrivacy(active,BRIDGE_ID,stopLocal).catch(()=>{
      for(const s of active) stopLocal(s);
      console.error('[wa] no pude guardar la cuarentena de cierre; los leases vencerán');
    });
  }
  wake?.();
}

async function main() {
  const listener = await pool.connect();
  await listener.query('LISTEN tiecoms_wa');
  listener.on('notification', () => wake?.());
  leaseHeartbeat=startWaLeaseHeartbeat(()=>[...sessions.values()].filter(s=>!s.leasePaused),BRIDGE_ID,LEASE_SECONDS,stopLocal);
  console.log(`[wa] puente ${BRIDGE_ID} iniciado`);
  // Si un tick queda colgado (p. ej. una consulta sin respuesta tras caerse la BD), sale y Docker lo reinicia.
  // 10 min: una vuelta puede enviar hasta 20 mensajes y cada envío a WhatsApp puede tardar.
  if (!stop) watchdog = startWatchdog('wa', Number(process.env.WATCHDOG_STALL_MS ?? 600_000));
  while (!stop) {
    try { await tick(); } catch (e: any) { console.error('[wa] error en ciclo', e?.message); }
    watchdog?.beat();
    if(stop) break;
    await new Promise<void>((r) => { wake = r; setTimeout(r, 5000); });
    wake = null;
  }
  listener.release();
  // Al apagar se sueltan los leases para que otra réplica retome sin esperar.
  requestStop();
  await shutdown;
  await pool.end();
  process.exit(0);
}

process.on('unhandledRejection', (e: any) => console.error('[wa] promesa sin manejar', e?.message ?? e));
process.on('SIGTERM', requestStop);
process.on('SIGINT', requestStop);
void main();

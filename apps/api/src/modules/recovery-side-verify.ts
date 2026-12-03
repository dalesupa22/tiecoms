// ISOLATED PROTOTYPE. Compare a retried recovery graph with persisted records
// using PostgreSQL typed comparisons (timestamps retain microsecond precision).
import type {Tx} from '../db.ts';
import type {HistoricalSideGraph} from './recovery-side-context.ts';
const allow:Record<string,Set<string>>={
  conversations:new Set('id workspace_id kind level name internal_org_id dm_key created_by created_at archived_at last_message_seq last_event_seq last_message_at parent_conversation_id parent_message_id derive_kind derive_reason derived_by returned_at returned_message_id avatar_file_id side_issue_id task_columns ticket_intake'.split(' ')),
  conversation_memberships:new Set('conversation_id user_id can_post can_manage history_from_seq added_by joined_at removed_at'.split(' ')),
  messages:new Set('id conversation_id seq author_id client_message_id kind body body_sha256 reply_to source_channel external_id created_at edited_at deleted_at merged_from_conversation_id forwarded link_preview attachments merged_kind mentions reactions external_reactions link_previews topic_id topic_by refs view_once view_once_body view_once_opened view_once_purged_at display_body'.split(' ')),
  conversation_events:new Set('conversation_id event_seq type message_id payload created_at'.split(' ')),
  read_cursors:new Set('conversation_id user_id last_read_seq updated_at revision'.split(' ')),
};
async function hasExact(c:Tx,table:string,row:Record<string,any>,ignore=new Set<string>()){
  const keys=Object.keys(row).filter(k=>!ignore.has(k));
  if(!allow[table]||!keys.length||keys.some(k=>!allow[table]!.has(k)))throw Error('historical_side_column_invalid');
  const checks=keys.map(k=>`a."${k}" IS NOT DISTINCT FROM b."${k}"`).join(' AND ');
  const result=await c.query(`SELECT 1 FROM ${table} a CROSS JOIN jsonb_populate_record(NULL::${table},$1::jsonb) b WHERE ${checks} LIMIT 1`,[JSON.stringify(row)]);
  return !!result.rowCount;
}
export async function verifyHistoricalSide(c:Tx,g:HistoricalSideGraph,humans:Set<string>) {
  const id=g.record.id;
  if(!await hasExact(c,'conversations',g.record,new Set(['last_message_seq','last_event_seq','last_message_at'])))throw Error('historical_side_graph_mismatch');
  const counters=await c.query('SELECT last_message_seq >= $2::bigint AND last_event_seq >= $3::bigint AS valid FROM conversations WHERE id=$1',[id,g.record.last_message_seq,g.record.last_event_seq]);
  if(!counters.rows[0]?.valid)throw Error('historical_side_graph_mismatch');
  for(const m of g.membershipRecords){
    const cursor=g.cursorRecords.find(x=>x.user_id===m.user_id)??null;
    const archived=await c.query('SELECT 1 FROM historical_side_membership_recovery WHERE side_id=$1 AND user_id=$2 AND source_metadata=$3::jsonb',[id,m.user_id,JSON.stringify({membership:m,cursor})]);
    if(!archived.rowCount)throw Error('historical_side_graph_mismatch');
    if(humans.has(m.user_id)&&!await hasExact(c,'conversation_memberships',m))throw Error('historical_side_graph_mismatch');
  }
  const missingActors=await c.query('SELECT count(*)::int n FROM conversation_memberships WHERE conversation_id=$1 AND user_id<>ALL($2::uuid[])',[id,[...humans]]);
  if(missingActors.rows[0].n)throw Error('historical_side_graph_mismatch');
  for(const m of g.messageRecords)if(!await hasExact(c,'messages',m))throw Error('historical_side_graph_mismatch');
  for(const e of g.conversationEventRecords)if(!await hasExact(c,'conversation_events',e))throw Error('historical_side_graph_mismatch');
  for(const cur of g.cursorRecords)if(humans.has(cur.user_id)&&!await hasExact(c,'read_cursors',cur))throw Error('historical_side_graph_mismatch');
}

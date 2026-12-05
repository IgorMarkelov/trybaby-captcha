import type { Env, Invite, Member, MemberEvent, RequestEvent, Source, Update, Message } from './types.js';
import { telegram, TelegramError, safeCode, type TelegramCall } from './telegram.js';
import { command } from './reports.js';
export const VERSION = '9.1.0';
const MAX_AGE = 120;
const now = () => Math.floor(Date.now()/1000);
const validId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const validDate = (v: unknown): v is number => validId(v) && v > 0;
const bit = (v: boolean | undefined) => v === undefined ? null : Number(v);
export function configOK(env: Env): boolean {
  const link = /^https:\/\/t\.me\/\+[A-Za-z0-9_-]+$/;
  return /^-100\d+$/.test(env.GROUP_ID ?? '') && /^\d+$/.test(env.BOT_ID ?? '') &&
    /^[A-Za-z0-9_]+$/.test(env.GROUP_USERNAME ?? '') && /^[A-Za-z0-9_]+$/.test(env.BOT_USERNAME ?? '') &&
    env.BOT_TOKEN?.startsWith(`${env.BOT_ID}:`) && /^[A-Za-z0-9_-]{32,256}$/.test(env.WEBHOOK_SECRET ?? '') &&
    link.test(env.TRUSTED_MAIN_LINK ?? '') && link.test(env.TRUSTED_MODAL_LINK ?? '') &&
    env.TRUSTED_MAIN_LINK !== env.TRUSTED_MODAL_LINK && ['observe','auto'].includes(env.APPROVAL_MODE);
}
export function sourceOf(invite: Invite | undefined, env: Env): Source {
  if (!invite?.invite_link) return 'unknown';
  if (invite.invite_link === env.TRUSTED_MAIN_LINK) return 'main';
  if (invite.invite_link === env.TRUSTED_MODAL_LINK) return 'modal';
  return 'other';
}
function trusted(invite: Invite | undefined, env: Env, source: Source) {
  return (source === 'main' || source === 'modal') && invite?.creator?.id === Number(env.BOT_ID) && invite.is_revoked === false;
}
export function isMember(member: Member): boolean {
  return ['member','administrator','creator'].includes(member.status) || (member.status === 'restricted' && member.is_member === true);
}
function log(updateId: number, kind: string, status: string, source?: Source) {
  console.log(JSON.stringify({update_id:updateId, kind, status, ...(source ? {source} : {})}));
}
async function insert(env: Env, id: number, kind: string, user: number, date: number, source: Source, status: string,
  invite?: Invite, guard = false, actor: string | null = null, via?: boolean, folder?: boolean) {
  const ts = now();
  const result = await env.DB.prepare(`INSERT OR IGNORE INTO events
    (update_id,kind,user_id,event_at,received_at,source,status,actor,via_join_request,via_chat_folder,
     invite_present,invite_creator_is_bot,invite_requires_request,guard_present,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,kind,user,date,ts,source,status,actor,bit(via),bit(folder),
      Number(Boolean(invite)),invite?.creator ? Number(invite.creator.id === Number(env.BOT_ID)) : null,
      bit(invite?.creates_join_request),Number(guard),ts).run();
  if (!result.success) throw new Error('db_insert_failed');
  return result.meta.changes === 1;
}
async function finish(env: Env, id: number, status: string, error: string | null = null) {
  const result = await env.DB.prepare('UPDATE events SET status=?,error_code=?,updated_at=? WHERE update_id=? AND status=\'processing\'')
    .bind(status,error,now(),id).run();
  if (!result.success || result.meta.changes !== 1) throw new Error('db_finish_failed');
  log(id,'processing_result',status);
}
async function stillCurrent(env: Env, id: number, req: RequestEvent): Promise<boolean> {
  if (now()-req.date > MAX_AGE || req.date > now()+30) return false;
  const newer = await env.DB.prepare(`SELECT update_id FROM events WHERE user_id=? AND
    ((kind='request' AND (event_at>? OR (event_at=? AND update_id>?))) OR
     (kind IN ('join','leave') AND (event_at>? OR (event_at=? AND update_id>?)))) LIMIT 1`)
    .bind(req.from.id,req.date,req.date,id,req.date,req.date,id).first();
  return !newer;
}
// Guard queries identify a particular request, unlike approveChatJoinRequest.
// Never use the ordinary approval endpoint as a fallback for a Guard query.
async function guardRequest(env: Env, id: number, req: RequestEvent, tg: TelegramCall, source: Source) {
  const queryId = req.query_id!;
  const answer = async (result: 'approve' | 'queue') => {
    const ok = await tg<boolean>('answerChatJoinRequestQuery', {
      chat_join_request_query_id: queryId, result
    });
    if (ok !== true) throw new TelegramError('unexpected_result');
  };
  // Reserve the update before any side effect. Guard queries with the same user/date
  // may be distinct, so migration 0002 excludes them from the ordinary dedup index.
  try {
    if (!await insert(env,id,'request',req.from.id,req.date,source,'processing',req.invite_link,true)) {
      log(id,'request','duplicate',source); return;
    }
  } catch {
    // Storage unavailable: fail closed, attempt to leave the decision to admins.
    try { await answer('queue'); log(id,'request','guard_queue_storage_error',source); }
    catch (error) { console.error(JSON.stringify({update_id:id,kind:'request',status:'guard_storage_and_answer_error',error_code:safeCode(error)})); }
    return;
  }
  const age = now()-req.date;
  const fresh = age >= -2 && age <= 5;
  const isTrusted = trusted(req.invite_link,env,source);
  const approve = fresh && isTrusted && env.APPROVAL_MODE === 'auto';
  const outcome = approve ? 'approved' : !fresh ? 'manual_stale' : isTrusted && env.APPROVAL_MODE === 'observe' ? 'observe_trusted' : 'guard_queued';
  try {
    await answer(approve ? 'approve' : 'queue');
  } catch (error) {
    const code = safeCode(error);
    // No blind retry; the query may already have been answered.
    await finish(env,id,/^telegram_4\d\d$/.test(code)?'approval_rejected':'approval_uncertain',code);
    return;
  }
  await finish(env,id,outcome);
  log(id,'request',outcome,source);
}
async function joinRequest(env: Env, id: number, req: RequestEvent, tg: TelegramCall) {
  if (req.chat?.id !== Number(env.GROUP_ID) || !validId(req.from?.id) || !validDate(req.date)) return;
  const source = sourceOf(req.invite_link,env);
  let status = 'processing';
  if (typeof req.query_id === 'string' && req.query_id.length > 0) { await guardRequest(env,id,req,tg,source); return; }
  if (req.query_id !== undefined) status = 'manual_guard';
  else if (!trusted(req.invite_link,env,source)) status = 'manual';
  else if (env.APPROVAL_MODE !== 'auto') status = 'observe_trusted';
  else if (now()-req.date > MAX_AGE || req.date > now()+30) status = 'manual_stale';
  if (!await insert(env,id,'request',req.from.id,req.date,source,status,req.invite_link,Boolean(req.query_id))) {
    log(id,'request','duplicate',source); return;
  }
  log(id,'request',status,source);
  if (status !== 'processing') return;
  // No automatic retry after ambiguous timeout or 5xx: Telegram approval is keyed only by user/chat,
  // so a cancelled request replaced by a new one could otherwise be approved unintentionally.
  try {
    if (!await stillCurrent(env,id,req)) { await finish(env,id,'manual_stale'); return; }
    try {
      const result = await tg<boolean>('approveChatJoinRequest',{chat_id:Number(env.GROUP_ID),user_id:req.from.id});
      if (result !== true) throw new TelegramError('unexpected_result');
    } catch (error) {
      // Explicit rate limit is a rejection, not an ambiguous success. One short retry only.
      if (!(error instanceof TelegramError && error.code === 'telegram_429' && error.retryAfter >= 1 && error.retryAfter <= 2)) throw error;
      await new Promise(resolve=>setTimeout(resolve,error.retryAfter*1000));
      if (!await stillCurrent(env,id,req)) { await finish(env,id,'manual_stale'); return; }
      const result = await tg<boolean>('approveChatJoinRequest',{chat_id:Number(env.GROUP_ID),user_id:req.from.id});
      if (result !== true) throw new TelegramError('unexpected_result');
    }
  } catch (error) {
    const code = safeCode(error);
    // A timeout/5xx can mean approval already happened. Never report it as a confirmed failure.
    const definite = /^telegram_4\d\d$/.test(code);
    await finish(env,id,definite ? 'approval_rejected' : 'approval_uncertain',code);
    return;
  }
  await finish(env,id,'approved');
}
async function membership(env: Env, id: number, event: MemberEvent) {
  if (event.chat?.id !== Number(env.GROUP_ID) || !validDate(event.date) || !event.old_chat_member || !event.new_chat_member) return;
  const user = event.new_chat_member.user?.id;
  if (!validId(user)) return;
  const oldMember = isMember(event.old_chat_member), newMember = isMember(event.new_chat_member);
  if (oldMember === newMember) return;
  const kind = newMember ? 'join' : 'leave';
  const actor = event.from?.id === Number(env.BOT_ID) ? 'our_bot' : event.from?.id === user ? 'self' :
    event.from?.is_bot === true ? 'other_bot' : validId(event.from?.id) && event.from?.is_bot === false ? 'other_human' : 'unknown';
  const source = sourceOf(event.invite_link,env);
  if (await insert(env,id,kind,user,event.date,source,'recorded',event.invite_link,false,actor,event.via_join_request,event.via_chat_folder_invite_link)) log(id,kind,'recorded',source);
}
async function message(env: Env, id: number, msg: Message, tg: TelegramCall) {
  if (msg.chat?.type !== 'private' || !validId(msg.from?.id) || msg.chat.id !== msg.from.id || !validDate(msg.date) || !msg.text?.startsWith('/')) return;
  // Check membership before storing any private command. Unauthorized users are ignored.
  const member = await tg<Member>('getChatMember',{chat_id:Number(env.GROUP_ID),user_id:msg.from.id});
  if (!['administrator','creator'].includes(member.status)) return;
  if (!await insert(env,id,'command',msg.from.id,msg.date,'unknown','processing')) return;
  try { await command(env,msg.from.id,msg.text,tg); }
  catch (error) { await finish(env,id,'command_error',safeCode(error)); return; }
  await finish(env,id,'recorded');
}
export async function processUpdate(env: Env, update: Update, tg: TelegramCall = telegram(env.BOT_TOKEN)) {
  if (!validId(update?.update_id) || update.update_id < 0) throw new Error('invalid_update');
  if (update.chat_join_request) await joinRequest(env,update.update_id,update.chat_join_request,tg);
  else if (update.chat_member) await membership(env,update.update_id,update.chat_member);
  else if (update.message) await message(env,update.update_id,update.message,tg);
}
function secureEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0; for (let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff === 0;
}
export async function handle(request: Request, env: Env, tg?: TelegramCall): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && (path === '/' || path === '/health')) {
    try {
      await env.DB.prepare('SELECT update_id FROM events LIMIT 1').first();
      const ok = configOK(env);
      return Response.json({ok,version:VERSION},{status:ok?200:503,headers:{'Cache-Control':'no-store'}});
    } catch { return Response.json({ok:false,version:VERSION},{status:503,headers:{'Cache-Control':'no-store'}}); }
  }
  if (path !== '/telegram/webhook') return new Response('Not found',{status:404});
  if (request.method !== 'POST') return new Response('Method not allowed',{status:405});
  if (!env.WEBHOOK_SECRET || !secureEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '',env.WEBHOOK_SECRET)) return new Response('Forbidden',{status:403});
  if (!configOK(env)) return new Response('Configuration incomplete',{status:503});
  let update: Update;
  try { update = await request.json() as Update; if (!validId(update?.update_id) || update.update_id < 0) throw new Error(); }
  catch { return new Response('Invalid update',{status:400}); }
  try { await processUpdate(env,update,tg); return new Response('OK'); }
  catch (error) {
    const detail = error instanceof Error ? error.message : '';
    const code = safeCode(error);
    const error_code = /^(telegram_[0-9]{3}|http_[0-9]{3}_invalid_json|network_or_timeout|unexpected_result)$/.test(code)
      ? code
      : /D1_ERROR|D1_EXEC_ERROR|D1_TYPE_ERROR/i.test(detail) ? 'd1_error'
      : /^(db_insert_failed|db_finish_failed)$/.test(detail) ? detail
      : error instanceof TypeError ? 'type_error' : 'internal_error';
    console.error(JSON.stringify({
      update_id: update.update_id,
      status: 'processing_error',
      kind: update.message ? 'message' : update.chat_join_request ? 'request' : update.chat_member ? 'membership' : 'other',
      error_code
    }));
    return new Response('Retry',{status:503});
  }
}
export async function maintenance(env: Env) {
  const ts = now();
  const days = Number(env.RETENTION_DAYS);
  const retention = Number.isInteger(days) && days>=7 && days<=365 ? days : 90;
  await env.DB.prepare(`UPDATE events SET status=CASE WHEN kind='request' THEN 'approval_uncertain' ELSE 'command_error' END,
    error_code='interrupted',updated_at=? WHERE status='processing' AND updated_at<?`).bind(ts,ts-300).run();
  await env.DB.prepare('DELETE FROM events WHERE received_at<?').bind(ts-retention*86400).run();
  await env.DB.prepare('DELETE FROM admin_cursors WHERE updated_at<?').bind(ts-retention*86400).run();
}
export default { fetch: (request: Request, env: Env) => handle(request,env), scheduled: (_event: unknown,env: Env,ctx: {waitUntil(p: Promise<unknown>):void}) => ctx.waitUntil(maintenance(env)) };

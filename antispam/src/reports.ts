import type { Env, Member } from './types.js';
import type { TelegramCall } from './telegram.js';
const now = () => Math.floor(Date.now()/1000);
const timezone = (env: Env) => env.REPORT_TZ || 'Europe/Moscow';
function fmt(ts: number, env: Env) {
  return new Intl.DateTimeFormat('ru-RU',{timeZone:timezone(env),dateStyle:'short',timeStyle:'medium'}).format(new Date(ts*1000));
}
// Moscow day boundary; general timezone via Intl parts and iterative offset correction.
export function dayStart(ts: number, tz: string): number {
  const formatter = new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const parts = (ms: number) => Object.fromEntries(formatter.formatToParts(new Date(ms)).map(p=>[p.type,p.value]));
  const p = parts(ts*1000);
  const target = Date.UTC(Number(p.year),Number(p.month)-1,Number(p.day));
  let guess = target;
  for (let i=0;i<3;i++) {
    const q = parts(guess);
    const wall = Date.UTC(Number(q.year),Number(q.month)-1,Number(q.day),Number(q.hour),Number(q.minute),Number(q.second));
    guess += target-wall;
  }
  return Math.floor(guess/1000);
}
interface CountRow {kind:string;source:string;status:string;actor:string|null; guard_present:number; n:number}
export async function report(env: Env, start: number, end: number, title: string) {
  const {results} = await env.DB.prepare(`SELECT kind,source,status,actor,guard_present,COUNT(*) AS n FROM events
    WHERE received_at>=? AND received_at<? AND kind IN ('request','join','leave') GROUP BY kind,source,status,actor,guard_present`)
    .bind(start,end).all<CountRow>();
  const sum = (predicate: (r: CountRow)=>boolean) => results.reduce((n,r)=>n+(predicate(r)?Number(r.n):0),0);
  const count = (kind:string,source?:string) => sum(r=>r.kind===kind && (!source || r.source===source));
  const status = (s:string) => sum(r=>r.kind==='request' && r.status===s);
  const actor = (a:string) => sum(r=>r.kind==='join' && r.actor===a);
  return [title,`${fmt(start,env)} — ${fmt(end,env)} (${timezone(env)})`, '',
    `Заявки: ${count('request')}`,
    `• Главная: ${count('request','main')}`,`• Модалка: ${count('request','modal')}`,
    `• Другие ссылки: ${count('request','other')}`,`• Источник неизвестен: ${count('request','unknown')}`,
    `Бот подтвердил одобрение: ${status('approved')}`,
    `Оставлены на ручную проверку: ${status('manual')+status('manual_guard')+status('guard_queued')+status('manual_stale')+status('observe_trusted')}`,
    `Из них доверенные в режиме наблюдения: ${status('observe_trusted')}`,
    `С Guard Bot: ${sum(r=>r.kind==='request' && r.guard_present===1)}`,
    `Guard: переданы администраторам: ${status('guard_queued')+sum(r=>r.kind==='request' && r.guard_present===1 && ['observe_trusted','manual_stale'].includes(r.status))}`,
    `Guard: старые необработанные: ${status('manual_guard')}`,`Устаревшие: ${status('manual_stale')}`,
    `Решение отклонено API: ${status('approval_rejected')}`,`Результат не подтверждён: ${status('approval_uncertain')+status('processing')}`,'',
    `Фактические вступления: ${count('join')}`,
    `• Главная: ${count('join','main')}`,`• Модалка: ${count('join','modal')}`,
    `• Другие ссылки: ${count('join','other')}`,`• Источник неизвестен: ${count('join','unknown')}`,
    `Инициатор события — наш бот: ${actor('our_bot')}`,
    `Другой человек (в т.ч. администратор): ${actor('other_human')}`,
    `Сам участник: ${actor('self')}`,`Другой бот / неизвестно: ${actor('other_bot')+actor('unknown')}`,
    `Выходы: ${count('leave')}`,'',
    'Считаются события по времени получения, а не уникальные люди. Заявки и вступления — разные события. Инициатор вступления не всегда означает одобрение заявки. Неизвестный источник не равен публичному входу.'
  ].join('\n');
}
interface WebhookInfo {url?:string;pending_update_count?:number;last_error_date?:number;allowed_updates?:string[]}
interface BotInfo {id:number;username?:string;supports_join_request_queries?:boolean}
interface ChatInfo {id:number;username?:string;join_by_request?:boolean;guard_bot?:{id:number;username?:string}}
async function statusReport(env:Env,tg:TelegramCall) {
  const me = await tg<BotInfo>('getMe');
  const chat = await tg<ChatInfo>('getChat',{chat_id:Number(env.GROUP_ID)});
  const member = await tg<Member>('getChatMember',{chat_id:Number(env.GROUP_ID),user_id:me.id});
  const hook = await tg<WebhookInfo>('getWebhookInfo');
  const row = await env.DB.prepare(`SELECT MAX(received_at) AS last_event FROM events WHERE kind IN ('request','join','leave')`).first<{last_event:number|null}>();
  const errors = await env.DB.prepare(`SELECT COUNT(*) AS n FROM events WHERE status IN ('approval_rejected','approval_uncertain') AND received_at>=?`).bind(now()-86400).first<{n:number}>();
  const targetOK = me.id===Number(env.BOT_ID) && me.username?.toLowerCase()===env.BOT_USERNAME.toLowerCase() && chat.id===Number(env.GROUP_ID) && chat.username?.toLowerCase()===env.GROUP_USERNAME.toLowerCase();
  return ['TryBaby AntiSpam v9.1.0',`Режим: ${env.APPROVAL_MODE}`,`Бот и чат: ${targetOK?'совпадают':'НЕ СОВПАДАЮТ'}`,
    `Право приглашать: ${member.status==='creator'||(member.status==='administrator'&&member.can_invite_users===true)?'есть':'нет'}`,
    'Telegram API и D1: ответили',`Webhook: ${hook.url?'установлен':'не установлен'}`,
    `Ожидают доставки: ${hook.pending_update_count??'неизвестно'}`,
    `Последняя ошибка доставки: ${hook.last_error_date?fmt(hook.last_error_date,env):'не сообщена'}`,
    `Последнее событие группы: ${row?.last_event?fmt(row.last_event,env):'нет'}`,
    `Ошибки / неопределённые одобрения за 24 ч: ${errors?.n??0}`,
    `Guard Mode: ${me.supports_join_request_queries===true?'включён':'выключен'}`,
    `Guard Bot: ${chat.guard_bot?.id===Number(env.BOT_ID)?'наш бот':chat.guard_bot?'другой бот':'не назначен'}`,
    `Общая модерация: ${chat.join_by_request===true?'включена':'не подтверждена API'}`].join('\n');
}
async function linksReport(env:Env) {
  const lines=['Доверенные ссылки (точное совпадение URL + создатель — наш бот)', 'Адреса не показываются в отчёте.'];
  for (const [source,label] of [['main','Приложение / Главная'],['modal','Приложение / Модалка']] as const) {
    const row=await env.DB.prepare(`SELECT event_at,kind,invite_requires_request,invite_creator_is_bot FROM events WHERE source=? AND invite_present=1 ORDER BY received_at DESC,update_id DESC LIMIT 1`).bind(source).first<{event_at:number;kind:string;invite_requires_request:number|null;invite_creator_is_bot:number|null}>();
    const counts=await env.DB.prepare(`SELECT kind,COUNT(*) AS n FROM events WHERE source=? AND received_at>=? AND kind IN ('request','join') GROUP BY kind`).bind(source,now()-7*86400).all<{kind:string;n:number}>();
    lines.push('',label,`За 7 дней: заявки ${counts.results.find(r=>r.kind==='request')?.n??0}, вступления ${counts.results.find(r=>r.kind==='join')?.n??0}`,
      row?`Последнее наблюдение: ${fmt(row.event_at,env)} (${row.kind}); заявки по ссылке: ${row.invite_requires_request===null?'неизвестно':row.invite_requires_request?'да':'нет'}; создатель наш бот: ${row.invite_creator_is_bot===null?'неизвестно':row.invite_creator_is_bot?'да':'нет'}`:'Наблюдений пока нет.');
  }
  lines.push('','Это последние наблюдения, а не проверка текущих настроек ссылки в Telegram.');
  return lines.join('\n');
}
export const HELP = 'TryBaby AntiSpam v9.1\n\n/summary — сводка с предыдущего запроса\n/day — сегодня\n/week — последние 7 суток\n/stats — сегодня или /stats 7\n/status — состояние бота\n/links — статистика ссылок\n\nКоманды работают в личном чате с ботом. Капчи нет.';
export async function command(env:Env,userId:number,text:string,tg:TelegramCall) {
  const [raw='',arg] = text.trim().split(/\s+/);
  const cmd=raw.split('@')[0]?.toLowerCase();
  const ts=now();
  let reply:string; let cursor:number|undefined;
  if (cmd==='/summary') {
    const row=await env.DB.prepare('SELECT last_summary FROM admin_cursors WHERE user_id=?').bind(userId).first<{last_summary:number}>();
    // Half-open intervals avoid counting a boundary twice. Current second is included next time.
    const start=Math.min(ts,row?.last_summary??dayStart(ts,timezone(env)));
    reply=await report(env,start,ts,'Короткая сводка'); cursor=ts;
  } else if (cmd==='/day'||(cmd==='/stats'&&arg!=='7')) reply=await report(env,dayStart(ts,timezone(env)),ts+1,'Статистика за сегодня');
  else if (cmd==='/week'||(cmd==='/stats'&&arg==='7')) reply=await report(env,ts-7*86400,ts+1,'Статистика за последние 7 суток');
  else if (cmd==='/status') reply=await statusReport(env,tg);
  else if (cmd==='/links') reply=await linksReport(env);
  else if (cmd==='/alerts_on'||cmd==='/alerts_off') reply='Старые уведомления о сбоях локального сервера и туннеля отключены в v9. Используйте /status и Cloudflare Observability.';
  else reply=HELP;
  await tg('sendMessage',{chat_id:userId,text:reply});
  if (cursor!==undefined) await env.DB.prepare(`INSERT INTO admin_cursors(user_id,last_summary,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET last_summary=MAX(last_summary,excluded.last_summary),updated_at=excluded.updated_at`).bind(userId,cursor,ts).run();
}

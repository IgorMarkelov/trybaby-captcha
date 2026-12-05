// Run via telegram.sh, which reads secrets without echoing or saving them.
const action=process.argv[2];
const token=process.env.BOT_TOKEN;
const secret=process.env.WEBHOOK_SECRET;
const group=Number(process.env.GROUP_ID||'-1001651162468');
const username=process.env.GROUP_USERNAME||'trybaby_app';
const botId=Number(process.env.BOT_ID||'7469582094');
const botUsername=process.env.BOT_USERNAME||'trybaby_antispam_bot';
const base=process.env.WORKER_URL||'https://antispam.trybabyapp.workers.dev';
const hook=new URL('/telegram/webhook',base).href;
const allowed=['chat_join_request','chat_member','message'];
if (!['check','register','commands','remove','request-links'].includes(action)) {console.error('Usage: bash scripts/telegram.sh check|register|commands|remove|request-links');process.exit(1);}
if (!token?.startsWith(`${botId}:`)) {console.error('Неверный токен для указанного BOT_ID');process.exit(1);}
async function api(method,params={}) {
  let res,body;
  try {res=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(params),signal:AbortSignal.timeout(15000),redirect:'error'});body=await res.json();}
  catch {throw new Error(`${method}: network/invalid response`);}
  if (!res.ok||body.ok!==true) throw new Error(`${method}: Telegram ${body.error_code??res.status}`);
  return body.result;
}
async function main() {
  const me=await api('getMe');
  const chat=await api('getChat',{chat_id:group});
  const member=await api('getChatMember',{chat_id:group,user_id:me.id});
  if(me.id!==botId||me.username?.toLowerCase()!==botUsername.toLowerCase()||chat.id!==group||chat.username?.toLowerCase()!==username.toLowerCase()) throw new Error('Бот или группа не совпадают с конфигурацией. Остановлено.');
  if(!['creator','administrator'].includes(member.status)||(member.status==='administrator'&&!member.can_invite_users)) throw new Error('Нет прав администратора на приглашение. Остановлено.');
  const info=await api('getWebhookInfo');
  console.log(`Бот @${me.username}, чат @${chat.username}, права OK.`);
  console.log(`Webhook: ${!info.url?'нет':info.url===hook?'наш адрес':'другой адрес'}; очередь: ${info.pending_update_count??'?'}`);
  console.log(`Общая модерация: ${chat.join_by_request===true?'включена по ответу API':chat.join_by_request===false?'выключена по ответу API':'API не сообщил; проверьте в клиенте'}`);
  if(action==='check') return;
  if(process.env.CONFIRM_CHANGE!=='YES') throw new Error('Изменения не подтверждены');
  if(action==='register') {
    if(!/^[A-Za-z0-9_-]{32,256}$/.test(secret||'')) throw new Error('WEBHOOK_SECRET не соответствует формату');
    const health=await fetch(new URL('/health',base),{signal:AbortSignal.timeout(10000)});
    if(!health.ok||(await health.json()).version!=='9.0.0') throw new Error('Worker /health не готов. Webhook не изменён.');
    // Test the shared secret with a harmless empty update (no DB write or Telegram API call).
    const probe=await fetch(hook,{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':secret},body:'{}',signal:AbortSignal.timeout(10000)});
    if(probe.status!==400) throw new Error('Worker не подтвердил общий секрет (ожидался 400 для пустого события).');
    if(info.url&&info.url!==hook) throw new Error('Уже установлен другой webhook. Сначала явно удалите его, если это согласовано.');
    await api('setWebhook',{url:hook,secret_token:secret,allowed_updates:allowed,max_connections:1,drop_pending_updates:false});
    const after=await api('getWebhookInfo');
    if(after.url!==hook||!allowed.every(x=>after.allowed_updates?.includes(x))) throw new Error('Webhook не подтверждён, проверьте getWebhookInfo');
    console.log('Webhook установлен. Очередь сохранена. Остановите старый polling ДО этой операции.');
  } else if(action==='remove') {
    if(info.url&&info.url!==hook) throw new Error('Webhook принадлежит другому адресу; этот скрипт его не удаляет.');
    await api('deleteWebhook',{drop_pending_updates:false});
    console.log('Webhook удалён, очередь сохранена.');
  } else if(action==='commands') {
    await api('setMyCommands',{scope:{type:'all_private_chats'},commands:[
      ['start','Список команд'],['summary','Сводка с прошлого запроса'],['day','Статистика за сегодня'],['week','Статистика за 7 суток'],['stats','Статистика'],['status','Состояние бота'],['links','Статистика ссылок']
    ].map(([command,description])=>({command,description}))});
    console.log('Меню команд обновлено.');
  } else if(action==='request-links') {
    const links=[process.env.TRUSTED_MAIN_LINK,process.env.TRUSTED_MODAL_LINK];
    if(links.some(x=>!/^https:\/\/t\.me\/\+[A-Za-z0-9_-]+$/.test(x||''))||links[0]===links[1]) throw new Error('Нужны две разные точные ссылки');
    // No read-only Bot API method for inspecting an arbitrary existing invite. This action is explicitly mutating.
    for(const [i,link] of links.entries()) {
      const name=i===0?'Приложение / Главная':'Приложение / Модалка';
      const result=await api('editChatInviteLink',{chat_id:group,invite_link:link,creates_join_request:true});
      if(result.invite_link!==link||result.creator?.id!==botId||result.creates_join_request!==true) throw new Error(`${name}: результат не подтверждён. Возможны частичные изменения; проверьте обе ссылки в Telegram.`);
      console.log(`${name}: адрес сохранён, заявки включены.`);
    }
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});

'use strict';
/* Чаты: сервер + Telegram-бот (без зависимостей, Node 18+) */
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const ON_RENDER=!!process.env.RENDER;
const PORT=+process.env.PORT||3000,HOST=process.env.HOST||(ON_RENDER?'0.0.0.0':'127.0.0.1');
const BOT_TOKEN=process.env.BOT_TOKEN||'',DEV=process.env.DEV==='1',TRUST_PROXY=process.env.TRUST_PROXY==='1'||ON_RENDER;
const SITE_URL=(process.env.SITE_URL||process.env.RENDER_EXTERNAL_URL||'').replace(/\/$/,'');
const UP_URL=process.env.UPSTASH_REDIS_REST_URL||'',UP_TOKEN=process.env.UPSTASH_REDIS_REST_TOKEN||'',UP_KEY='chaty:db';
const WEBHOOK=!!BOT_TOKEN&&/^https:\/\//.test(SITE_URL)&&process.env.POLLING!=='1';
const HOOK_SECRET=crypto.createHash('sha256').update('hook:'+BOT_TOKEN).digest('hex').slice(0,40),HOOK_PATH='/tg/'+HOOK_SECRET;
const DATA=process.env.DATA_FILE||path.join(__dirname,'data.json');
const FLAT=!fs.existsSync(path.join(__dirname,'public'));   // плоский режим: все файлы лежат рядом с server.js
const PUB=FLAT?__dirname:path.join(__dirname,'public');
const FLAT_OK=/^([\w.-]+\.(html|png|svg|wav|mp3|json)|sw\.js)$/i,FLAT_NO=new Set(['data.json','package.json','package-lock.json']);
const CODE_TTL=5*60e3,SIGNUP_TTL=30*60e3;
let BOT_USERNAME=process.env.BOT_USERNAME||'';
const SERVICE_NAME=process.env.SERVICE_NAME||'Vexis';
const SERVICE={id:'service',first:SERVICE_NAME,last:'',username:'',profiled:true};
const userById=id=>id==='service'?SERVICE:db.users[id];

/* ---------- хранилище ---------- */
let db={users:{},sessions:{},msgs:{},seq:0};
function norm(){db.gifts=db.gifts||{};db.gmeta=db.gmeta||{};db.gmeta.sold=db.gmeta.sold||{};db.gmeta.upg=db.gmeta.upg||{};db.gmeta.seq=db.gmeta.seq||0;db.sessmeta=db.sessmeta||{};db.users=db.users||{};db.sessions=db.sessions||{};db.msgs=db.msgs||{};db.seq=db.seq||0}
try{db=JSON.parse(fs.readFileSync(DATA,'utf8'))}catch(_){}
norm();
async function upstash(cmd){const r=await fetch(UP_URL,{method:'POST',headers:{Authorization:'Bearer '+UP_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(cmd)});
 if(!r.ok)throw new Error('upstash '+r.status);return(await r.json()).result}
async function loadRemote(){if(!UP_URL)return;try{const v=await upstash(['GET',UP_KEY]);if(v){db=JSON.parse(v);norm();console.log('База загружена из Upstash')}}catch(e){console.error('Upstash load:',e.message)}}
let saveT=null,remT=null,remBusy=false;
function writeLocal(){try{const tmp=DATA+'.tmp';fs.writeFileSync(tmp,JSON.stringify(db));fs.renameSync(tmp,DATA)}catch(e){console.error('save',e.message)}}
async function writeRemote(){if(!UP_URL||remBusy)return;remBusy=true;try{await upstash(['SET',UP_KEY,JSON.stringify(db)])}catch(e){console.error('Upstash save:',e.message)}remBusy=false}
function save(){clearTimeout(saveT);saveT=setTimeout(writeLocal,100);if(UP_URL){clearTimeout(remT);remT=setTimeout(writeRemote,2000)}}
async function flush(){clearTimeout(saveT);clearTimeout(remT);writeLocal();remBusy=false;await writeRemote()}
for(const sig of['SIGTERM','SIGINT'])process.on(sig,()=>{flush().finally(()=>process.exit(0))});
const codes=new Map(),signups=new Map(),hits=new Map();
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const rnd=()=>crypto.randomBytes(32).toString('hex');
const byPhone=p=>Object.values(db.users).find(u=>u.phone===p);
const byTg=id=>Object.values(db.users).find(u=>u.tg===id);
const fmt=p=>'+'+p.slice(0,3)+' '+p.slice(3,7)+' '+p.slice(7);
const pub=u=>({stars:GF?GF.ensure(u).stars:(u.stars||0),wear:GF?GF.wearOf(u):null,id:u.id,phone:u.phone,first:u.first||'',last:u.last||'',username:u.username||'',bio:u.bio||'',bd:u.bd||'',hideSeen:u.hideSeen?1:0});
function flood(key,max,win){const n=Date.now(),a=(hits.get(key)||[]).filter(t=>n-t<win);a.push(n);hits.set(key,a);return a.length>max}
setInterval(()=>{const n=Date.now();for(const[k,v]of codes)if(v.exp<n)codes.delete(k);for(const[k,v]of signups)if(v.exp<n)signups.delete(k);for(const[k,a]of hits)if(!a.length||n-a[a.length-1]>6e5)hits.delete(k)},6e4).unref();

function newPhone(){for(;;){const p='888'+String(crypto.randomInt(0,1e8)).padStart(8,'0');if(!byPhone(p))return p}}
function getOrCreate(tg,chat){let u=byTg(tg);
 if(!u){u={id:crypto.randomUUID(),tg,chat,phone:newPhone(),first:'',last:'',username:'',bio:'',bd:'',profiled:false,created:Date.now()};db.users[u.id]=u}
 else u.chat=chat;save();return u}
function issueCode(u){const code=String(crypto.randomInt(10000,100000));codes.set(u.phone,{code,exp:Date.now()+CODE_TTL,tries:0});return code}
const codeText=c=>`Код для входа: <code>${c}</code>\nДействует 5 минут. Никому его не говорите.`;

/* ---------- Telegram-бот ---------- */
async function tg(method,body){
 const r=await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
 const d=await r.json();if(!d.ok)throw new Error(d.description||'tg error');return d.result}
async function say(chat,text,extra){
 if(!BOT_TOKEN){console.log(`[bot -> ${chat}] ${text.replace(/<[^>]+>/g,'')}`);return}
 return tg('sendMessage',Object.assign({chat_id:chat,text,parse_mode:'HTML'},extra||{}))}
function kb(){const row=[{text:'🔑 Получить код',callback_data:'code'}];
 const rows=[row];if(/^https:\/\//.test(SITE_URL))rows.push([{text:'Открыть сайт',url:SITE_URL}]);return{reply_markup:{inline_keyboard:rows}}}
async function onUpdate(up){
 const m=up.message,cq=up.callback_query;
 if(cq){await tg('answerCallbackQuery',{callback_query_id:cq.id}).catch(()=>{});
  const u=getOrCreate(cq.from.id,cq.message.chat.id);return say(u.chat,codeText(issueCode(u)))}
 if(!m||!m.text||m.chat.type!=='private')return;
 const cmd=m.text.split(/[\s@]/)[0].toLowerCase(),u=getOrCreate(m.from.id,m.chat.id);
 if(cmd==='/code')return say(u.chat,codeText(issueCode(u)),kb());
 if(cmd==='/exit'){for(const h of Object.keys(db.sessions))if(db.sessions[h]===u.id)delete db.sessmeta[h],delete db.sessions[h];save();for(const r of[...(conns.get(u.id)||[])])r.end();return say(u.chat,'Все сеансы завершены. Чтобы войти снова, введите номер на сайте.')}
 await say(u.chat,`Ваш номер для входа:\n<code>${fmt(u.phone)}</code>\n\nВведите его на сайте. Код придёт в этот чат, а получить его сразу можно кнопкой ниже или командой /code.`,kb())}
async function poll(){
 let off=0;
 for(;;){try{const ups=await tg('getUpdates',{offset:off,timeout:30,allowed_updates:['message','callback_query']});
  for(const up of ups){off=up.update_id+1;onUpdate(up).catch(e=>console.error('update',e.message))}}
 catch(e){console.error('poll',e.message);await new Promise(r=>setTimeout(r,3000))}}}
async function startBot(){
 if(BOT_TOKEN&&WEBHOOK){const me=await tg('getMe');BOT_USERNAME=BOT_USERNAME||me.username;
  await tg('setWebhook',{url:SITE_URL+HOOK_PATH,secret_token:HOOK_SECRET,allowed_updates:['message','callback_query'],drop_pending_updates:false});
  await tg('setMyCommands',{commands:[{command:'start',description:'Получить номер для входа'},{command:'code',description:'Получить код'},{command:'exit',description:'Завершить все сеансы'}]}).catch(()=>{});
  console.log('Бот: @'+BOT_USERNAME+' (webhook)');return}
 if(!BOT_TOKEN){console.log('BOT_TOKEN не задан: коды выводятся в консоль'+(DEV?' (DEV)':''));return}
 const me=await tg('getMe');BOT_USERNAME=BOT_USERNAME||me.username;
 await tg('deleteWebhook').catch(()=>{});
 await tg('setMyCommands',{commands:[{command:'start',description:'Получить номер для входа'},{command:'code',description:'Получить код'},{command:'exit',description:'Завершить все сеансы'}]}).catch(()=>{});
 console.log('Бот: @'+BOT_USERNAME);poll()}


/* ---------- чаты: сообщения, присутствие, события ---------- */
const conns=new Map(),peers=new Map();           // userId -> Set(res) ; userId -> Set(peerId)
const ckey=(a,b)=>a<b?a+'|'+b:b+'|'+a;
function link(a,b){for(const[x,y]of[[a,b],[b,a]]){if(!peers.has(x))peers.set(x,new Set());peers.get(x).add(y)}}
function rebuildPeers(){peers.clear();for(const k of Object.keys(db.msgs)){const[a,b]=k.split('|');link(a,b)}}
rebuildPeers();
const online=id=>!!(conns.get(id)&&conns.get(id).size);
const peerPub=u=>u.id==='service'?{id:'service',first:SERVICE_NAME,last:'',username:'',online:false,seen:0,service:1}:({wear:GF?GF.wearOf(u):null,id:u.id,first:u.first||'',last:u.last||'',username:u.username||'',online:u.hideSeen?false:online(u.id),seen:u.hideSeen?0:(u.seen||0)});
function svc(uid,text){const m={id:++db.seq,from:'service',to:uid,text,ts:Date.now(),rp:null,rx:0,read:0};const k=ckey(uid,'service');(db.msgs[k]=db.msgs[k]||[]).push(m);link(uid,'service');save();emit(uid,'msg',{msg:mpub(m),peer:peerPub(SERVICE)})}
function pushMsg(from,to,extra){const m=Object.assign({id:++db.seq,from,to,text:'',ts:Date.now(),rp:null,rx:0,read:from===to?1:0},extra);const k=ckey(from,to);(db.msgs[k]=db.msgs[k]||[]).push(m);link(from,to);
 const fu=db.users[from],tu=db.users[to];if(fu&&fu.cleared&&fu.cleared[to])delete fu.cleared[to];if(tu&&tu.cleared&&tu.cleared[from])delete tu.cleared[from];
 save();const mp=mpub(m);if(from!==to)emit(to,'msg',{msg:mp,peer:peerPub(fu)});emit(from,'msg',{msg:mp,peer:peerPub(tu)});return m}
function device(req){const ua=req.headers['user-agent']||'';const os=/Android/.test(ua)?'Android':/iPhone|iPad/.test(ua)?'iOS':/Windows/.test(ua)?'Windows':/Mac OS/.test(ua)?'macOS':/Linux/.test(ua)?'Linux':'неизвестное устройство';const br=/Edg\//.test(ua)?'Edge':/OPR\//.test(ua)?'Opera':/Firefox\//.test(ua)?'Firefox':/Chrome\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'браузер';return br+', '+os}
const hasSession=id=>online(id)||Object.values(db.sessions).includes(id);
function emit(uid,ev,data){const set=conns.get(uid);if(!set)return;const chunk=`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`;for(const r of set)r.write(chunk)}
function presence(u){const d={id:u.id,online:u.hideSeen?false:online(u.id),seen:u.hideSeen?0:(u.seen||0)};for(const p of peers.get(u.id)||[])if(p!==u.id)emit(p,'presence',d)}
const STICKERS=new Set(['duck_saved','duck_cake']);
let GF=null;
const mpub=m=>({act:m.act||'',g:m.g||'',gs:m.g&&GF?GF.gsnap(m.g):null,id:m.id,from:m.from,to:m.to,text:m.text,st:m.st||'',ts:m.ts,rp:m.rp||null,rx:m.rx?1:0,read:m.read?1:0});
const visible=(u,peer,m)=>m.ts>((u.cleared||{})[peer]||0);
function openStream(req,res,u,sh){res.sh=sh;
 res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no','X-Content-Type-Options':'nosniff'});
 res.write('retry: 3000\nevent: ready\ndata: {}\n\n');
 if(!conns.has(u.id))conns.set(u.id,new Set());
 const set=conns.get(u.id),first=set.size===0;set.add(res);if(first)presence(u);
 const hb=setInterval(()=>res.write(': ping\n\n'),25000);
 req.on('close',()=>{clearInterval(hb);set.delete(res);if(!set.size){conns.delete(u.id);u.seen=Date.now();save();presence(u)}})}
function chatList(u){
 const out=[];
 for(const peerId of peers.get(u.id)||[]){const peer=userById(peerId);if(!peer)continue;
  const arr=(db.msgs[ckey(u.id,peerId)]||[]).filter(m=>visible(u,peerId,m));if(!arr.length)continue;
  const last=arr[arr.length-1];let unread=0;for(const m of arr)if(m.to===u.id&&!m.read)unread++;
  out.push({peer:peerPub(peer),last:mpub(last),unread})}
 return out.sort((a,b)=>b.last.ts-a.last.ts)}

/* ---------- валидация ---------- */
const RESERVED=['telegram','durov','admin','support','username','moderator','official','oceangram'];
function unameErr(v){if(!v)return null;if(/[^A-Za-z0-9_]/.test(v)||/^[0-9_]/.test(v)||v.length<5||v.length>32||/__/.test(v)||/_$/.test(v))return 'USERNAME_INVALID';return null}
const unameFree=(v,u)=>!RESERVED.includes(v.toLowerCase())&&!Object.values(db.users).some(x=>x.id!==u.id&&x.username&&x.username.toLowerCase()===v.toLowerCase());
function normPhone(s){let d=String(s||'').replace(/\D/g,'');if(d.length===8)d='888'+d;return/^888\d{8}$/.test(d)?d:null}
const clean=(s,n)=>String(s==null?'':s).replace(/[\u0000-\u001f]/g,' ').trim().slice(0,n);

/* ---------- HTTP ---------- */
const ip=req=>TRUST_PROXY?String(req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress:req.socket.remoteAddress;
function send(res,code,obj){const b=JSON.stringify(obj);res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(b)}
const fail=(res,code,e,extra)=>send(res,code,Object.assign({error:e},extra));
GF=require('./gifts')({getDb:()=>db,save,emit,send,fail,flood,peerPub,pushMsg,svc,crypto});
function body(req){return new Promise((ok,no)=>{let s='';req.on('data',c=>{s+=c;if(s.length>20000){no(new Error('big'));req.destroy()}});req.on('end',()=>{try{ok(s?JSON.parse(s):{})}catch(e){no(e)}});req.on('error',no)})}
function authUser(req){const m=/^Bearer (\w{64})$/.exec(req.headers.authorization||'');if(!m)return null;const id=db.sessions[sha(m[1])];return id&&db.users[id]||null}
function session(u,req){const t=rnd(),h=sha(t);db.sessions[h]=u.id;db.sessmeta[h]={dev:req?device(req):'',ip:req?ip(req):'',ts:Date.now(),last:Date.now()};save();return t}
const authHash=req=>{const m=/^Bearer (\w{64})$/.exec(req.headers.authorization||'');return m?sha(m[1]):null};
function dropSession(h){delete db.sessions[h];delete db.sessmeta[h];for(const set of conns.values())for(const r of[...set])if(r.sh===h)r.end()}

async function api(req,res,url){
 const p=url.pathname,me=authUser(req),I=ip(req),SH=me?authHash(req):null;
 if(GF&&(p.startsWith('/api/gifts')||p==='/api/market'||p.startsWith('/api/stars'))){const bb=req.method==='POST'?await body(req):null;if(await GF.route(req,res,url,me,bb))return}
 if(SH&&db.sessmeta[SH]&&Date.now()-db.sessmeta[SH].last>60000){db.sessmeta[SH].last=Date.now();save()}
 if(WEBHOOK&&p===HOOK_PATH&&req.method==='POST'){
  if(req.headers['x-telegram-bot-api-secret-token']!==HOOK_SECRET)return fail(res,403,'FORBIDDEN');
  const up=await body(req);res.writeHead(200);res.end();onUpdate(up).catch(e=>console.error('update',e.message));return}
 if(p==='/api/config'&&req.method==='GET')return send(res,200,{bot:BOT_USERNAME});
 if(DEV&&p==='/dev/user'&&req.method==='POST'){const u=getOrCreate(Date.now(),Date.now());return send(res,200,{phone:u.phone})}
 if(p==='/api/username'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const v=url.searchParams.get('u')||'';return send(res,200,{free:!unameErr(v)&&unameFree(v,me)})}
 if(p==='/api/me'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');return send(res,200,{user:pub(me)})}

 if(p==='/api/events'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');return openStream(req,res,me,SH)}
 if(p==='/api/chats'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');return send(res,200,{chats:chatList(me)})}
 if(p==='/api/chat'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const peer=userById(url.searchParams.get('peer')||'');if(!peer||!peer.profiled)return fail(res,404,'NOT_FOUND');
  const arr=(db.msgs[ckey(me.id,peer.id)]||[]).filter(m=>visible(me,peer.id,m)).slice(-300).map(mpub);
  return send(res,200,{peer:peerPub(peer),msgs:arr})}
 if(p==='/api/search'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');
  if(flood('q:'+me.id,60,6e4))return fail(res,429,'FLOOD');
  const q=clean(url.searchParams.get('q'),40).replace(/^@/,'').toLowerCase();if(q.length<2)return send(res,200,{users:[]});
  const hit=Object.values(db.users).filter(u=>u.id!==me.id&&u.profiled&&u.username&&u.username.toLowerCase().includes(q));
  hit.sort((a,b)=>(b.username.toLowerCase()===q)-(a.username.toLowerCase()===q)||(b.username.toLowerCase().startsWith(q))-(a.username.toLowerCase().startsWith(q))||a.username.length-b.username.length);
  return send(res,200,{users:hit.slice(0,20).map(peerPub)})}
 if(p==='/api/sessions'&&req.method==='GET'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const live=new Set();for(const r of conns.get(me.id)||[])if(r.sh)live.add(r.sh);
  const list=Object.keys(db.sessions).filter(h=>db.sessions[h]===me.id).map(h=>{const m=db.sessmeta[h]||{};return{id:h.slice(0,16),dev:m.dev||'Неизвестное устройство',ip:m.ip||'',ts:m.ts||0,last:m.last||0,current:h===SH,online:live.has(h)}});
  list.sort((a,b)=>(b.current-a.current)||b.last-a.last);return send(res,200,{sessions:list})}
 if(p==='/api/logout'&&req.method==='POST'){const m=/^Bearer (\w{64})$/.exec(req.headers.authorization||'');if(m){dropSession(sha(m[1]));save()}return send(res,200,{ok:1})}
 if(req.method!=='POST'&&req.method!=='PATCH')return fail(res,404,'NOT_FOUND');
 const b=await body(req);
 if(p==='/api/me'&&req.method==='PATCH'){if(!me)return fail(res,401,'UNAUTHORIZED');
  if(b.first!==undefined){const f=clean(b.first,64);if(!f)return fail(res,400,'FIRST_EMPTY');me.first=f}
  if(b.last!==undefined)me.last=clean(b.last,64);
  if(b.bio!==undefined)me.bio=clean(b.bio,140);
  if(b.bd!==undefined)me.bd=clean(b.bd,20);
  if(b.hideSeen!==undefined){me.hideSeen=b.hideSeen?1:0;presence(me)}
  if(b.username!==undefined){const v=clean(b.username,32);
   if(v!==me.username){if(v&&(unameErr(v)||!unameFree(v,me)))return fail(res,400,'USERNAME_INVALID');me.username=v}}
  save();return send(res,200,{user:pub(me)})}

 if(p==='/api/sessions/end'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const h=Object.keys(db.sessions).find(x=>db.sessions[x]===me.id&&x.slice(0,16)===String(b.id||''));if(!h||h===SH)return fail(res,400,'BAD_SESSION');dropSession(h);save();return send(res,200,{ok:1})}
 if(p==='/api/sessions/end_others'){if(!me)return fail(res,401,'UNAUTHORIZED');
  let n=0;for(const h of Object.keys(db.sessions))if(db.sessions[h]===me.id&&h!==SH){dropSession(h);n++}save();return send(res,200,{ended:n})}
 if(p==='/api/send'){if(!me)return fail(res,401,'UNAUTHORIZED');
  if(flood('m:'+me.id,40,6e4))return fail(res,429,'FLOOD');
  const to=db.users[String(b.to||'')];if(!to||!to.profiled)return fail(res,400,'BAD_PEER');const self=to.id===me.id;
  const text=String(b.text==null?'':b.text).replace(/\r\n/g,'\n').trim().slice(0,4096);const st=STICKERS.has(String(b.st||''))?String(b.st):'';if(!text&&!st)return fail(res,400,'EMPTY');
  let rp=null;if(b.rp&&typeof b.rp==='object')rp={n:clean(b.rp.n,64),t:clean(b.rp.t,200)};
  const m={id:++db.seq,from:me.id,to:to.id,text,ts:Date.now(),rp,rx:0,read:self?1:0};if(st)m.st=st;
  const k=ckey(me.id,to.id);(db.msgs[k]=db.msgs[k]||[]).push(m);link(me.id,to.id);
  if(me.cleared&&me.cleared[to.id])delete me.cleared[to.id];if(to.cleared&&to.cleared[me.id])delete to.cleared[me.id];
  save();const mp=mpub(m);
  if(!self)emit(to.id,'msg',{msg:mp,peer:peerPub(me)});emit(me.id,'msg',{msg:mp,peer:peerPub(to),cid:String(b.cid||'')});
  return send(res,200,{msg:mp})}
 if(p==='/api/read'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const peer=userById(String(b.peer||''));if(!peer)return fail(res,400,'BAD_PEER');
  let n=0;for(const m of db.msgs[ckey(me.id,peer.id)]||[])if(m.to===me.id&&!m.read){m.read=1;n++}
  if(n){save();emit(peer.id,'read',{by:me.id})}emit(me.id,'readsync',{peer:peer.id});return send(res,200,{ok:1})}
 if(p==='/api/typing'){if(!me)return fail(res,401,'UNAUTHORIZED');
  if(flood('t:'+me.id,30,1e4))return send(res,200,{ok:1});
  const peer=db.users[String(b.to||'')];if(peer&&peer.id!==me.id)emit(peer.id,'typing',{from:me.id});return send(res,200,{ok:1})}
 if(p==='/api/react'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const id=+b.id;for(const k of Object.keys(db.msgs)){if(!k.split('|').includes(me.id))continue;
   const m=db.msgs[k].find(x=>x.id===id);if(m){m.rx=b.on?1:0;save();const o=m.from===me.id?m.to:m.from;emit(o,'react',{id,on:m.rx,peer:me.id});return send(res,200,{ok:1})}}
  return fail(res,404,'NOT_FOUND')}
 if(p==='/api/chat/delete'){if(!me)return fail(res,401,'UNAUTHORIZED');
  const peer=userById(String(b.peer||''));if(!peer)return fail(res,400,'BAD_PEER');
  me.cleared=me.cleared||{};me.cleared[peer.id]=Date.now();save();return send(res,200,{ok:1})}
 if(p==='/api/auth/send'){
  if(flood('s:'+I,15,6e5))return fail(res,429,'FLOOD');
  const ph=normPhone(b.phone);if(!ph)return fail(res,400,'PHONE_INVALID');
  const u=byPhone(ph);if(!u)return fail(res,404,'PHONE_NOT_FOUND');
  if(flood('p:'+ph,6,6e5))return fail(res,429,'FLOOD');
  const code=issueCode(u);
  try{await say(u.chat,codeText(code))}catch(e){console.error('send',e.message);return fail(res,502,'BOT_FAIL')}
  if(hasSession(u.id))svc(u.id,`Код для входа: ${code}\n\nНе передавайте код никому, даже если его требуют от имени ${SERVICE_NAME}! Если вы не запрашивали код, просто проигнорируйте это сообщение.`);
  return send(res,200,{ok:1,length:5})}
 if(p==='/api/auth/verify'){
  if(flood('v:'+I,30,6e5))return fail(res,429,'FLOOD');
  const ph=normPhone(b.phone),u=ph&&byPhone(ph),c=ph&&codes.get(ph);
  if(!u||!c||c.exp<Date.now())return fail(res,400,'CODE_EXPIRED');
  const given=String(b.code||'').replace(/\D/g,'');
  const okc=given.length===5&&crypto.timingSafeEqual(Buffer.from(given),Buffer.from(c.code));
  if(!okc){if(++c.tries>=5){codes.delete(ph);return fail(res,400,'CODE_EXPIRED')}return fail(res,400,'CODE_INVALID')}
  codes.delete(ph);
  if(u.profiled){const had=hasSession(u.id);const tk=session(u,req);
   if(had)svc(u.id,`Новый вход\n\nМы обнаружили вход в ваш аккаунт с нового устройства.\n\nУстройство: ${device(req)}\nIP-адрес: ${I}\n\nЕсли это были не вы, отправьте боту команду /exit: все сеансы будут завершены.`);
   return send(res,200,{token:tk,user:pub(u)})}
  const t=rnd();signups.set(t,{id:u.id,exp:Date.now()+SIGNUP_TTL});return send(res,200,{signup:true,signupToken:t})}
 if(p==='/api/auth/signup'){
  const s=signups.get(String(b.signupToken||''));if(!s||s.exp<Date.now())return fail(res,400,'SIGNUP_EXPIRED');
  const first=clean(b.first,64);if(!first)return fail(res,400,'FIRST_EMPTY');
  const u=db.users[s.id];u.first=first;u.last=clean(b.last,64);u.profiled=true;signups.delete(String(b.signupToken));
  const tk2=session(u,req);svc(u.id,`Добро пожаловать в ${SERVICE_NAME}, ${u.first}! 👋\n\nЗдесь вы будете получать коды входа и уведомления о новых входах в аккаунт.\n\nНайдите друзей по @username в поиске и начните общение.`);
  return send(res,200,{token:tk2,user:pub(u)})}
 return fail(res,404,'NOT_FOUND')}

const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.json':'application/json','.wav':'audio/wav','.mp3':'audio/mpeg','.webp':'image/webp','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=http.createServer(async(req,res)=>{
 try{const url=new URL(req.url,'http://x');
  if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/dev/')||url.pathname.startsWith('/tg/'))return await api(req,res,url);
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);return res.end()}
  if(url.pathname==='/.well-known/assetlinks.json'&&process.env.ASSETLINKS){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-cache'});return res.end(process.env.ASSETLINKS)}
  let f=path.normalize(decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
  if(FLAT){const n=path.basename(f);f=FLAT_OK.test(n)&&!FLAT_NO.has(n)?path.join(PUB,n):path.join(PUB,'index.html')}else f=path.join(PUB,f);
  if(!f.startsWith(PUB+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){f=path.join(PUB,'index.html')}
  res.writeHead(200,{'Content-Type':path.basename(f)==='manifest.json'?'application/manifest+json':MIME[path.extname(f)]||'application/octet-stream','Cache-Control':/^gift_/.test(path.basename(f))?'public, max-age=604800':'no-cache','X-Content-Type-Options':'nosniff',...(path.extname(f)==='.json'&&/\bgzip\b/.test(req.headers['accept-encoding']||'')?{'Content-Encoding':'gzip'}:{})});
  const rs=fs.createReadStream(f);(path.extname(f)==='.json'&&/\bgzip\b/.test(req.headers['accept-encoding']||'')?rs.pipe(require('zlib').createGzip()):rs).pipe(res)}
 catch(e){if(!res.headersSent)send(res,e.message==='big'?413:400,{error:'BAD_REQUEST'});else res.end()}});
(async()=>{await loadRemote();rebuildPeers();server.listen(PORT,HOST,()=>{console.log(`http://${HOST}:${PORT}`+(UP_URL?' (Upstash)':' (локальный файл)'));startBot().catch(e=>console.error('bot',e.message));
  /* не даём бесплатному Render засыпать: запрос на свой публичный адрес раз в 8 минут */
  if(process.env.RENDER_EXTERNAL_URL){const self=process.env.RENDER_EXTERNAL_URL.replace(/\/$/,'')+'/api/config';setInterval(()=>{fetch(self).catch(()=>{})},8*60*1000)}})})();

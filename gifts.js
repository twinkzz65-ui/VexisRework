'use strict';
/* Подарки: каталог, звёзды, коллекционные (уникальные) подарки, маркет перепродажи */
module.exports=function(ctx){
const {save,emit,send,fail,flood,peerPub,pushMsg,crypto}=ctx;
const db=new Proxy({},{get:(_,k)=>ctx.getDb()[k],set:(_,k,v)=>{ctx.getDb()[k]=v;return true}});
const CONVERT=0.85,COMMISSION=0.2,PRICE_MIN=125,PRICE_MAX=35000,CONVERT_DAYS=90,TRANSFER_FEE=25,CLAIM=100,CLAIM_EVERY=864e5,WELCOME=500;
/* обычные подарки с ценами как в Telegram; a — имя анимации */
const REG=[['bear','🧸','Мишка',15],['heart','💝','Сердце',15],['box','🎁','Подарок',25],['rose','🌹','Роза',25],['cake','🎂','Торт',50],['bouquet','💐','Букет',50],['rocket','🚀','Ракета',50],['cup','🏆','Кубок',100],['ring','💍','Кольцо',100],['gem','💎','Алмаз',100]].map(a=>({id:a[0],e:a[1],n:a[2],p:a[3],lim:0,up:0,a:'gift_'+a[0]}));
/* сняты с продажи: остаются только у тех, кто их уже получил */
const OLD=[['lolipop','🍭','Леденец',15],['sakura','🌸','Сакура',25],['champ','🍾','Шампанское',50]].map(a=>({id:a[0],e:a[1],n:a[2],p:a[3],lim:0,up:0,off:1}));
const LIM=[['xbear','🧸','Новогодний мишка',50,10000,25],['duck','🦆','Утёнок',100,5000,50],['frog','🐸','Лягушонок',75,3000,40],['ball','🔮','Хрустальный шар',150,2000,75],['hat','🎩','Цилиндр',200,1500,100],['clover','🍀','Клевер',40,8000,20],['clock','🕰️','Часы',250,1000,125],['crown','👑','Корона',500,500,250]].map(a=>({id:a[0],e:a[1],n:a[2],p:a[3],lim:a[4],up:a[5]}));
const CAT=REG.concat(LIM),BYID={};CAT.concat(OLD).forEach(c=>BYID[c.id]=c);
const MODELS=[['Классика',300,''],['Лёд',250,'hue-rotate(160deg) saturate(1.2)'],['Токсик',200,'hue-rotate(90deg) saturate(1.4)'],['Закат',150,'hue-rotate(-40deg) saturate(1.5)'],['Призрак',80,'grayscale(1) brightness(1.3)'],['Неон',20,'hue-rotate(260deg) saturate(2.4) brightness(1.1)']].map(a=>({n:a[0],r:a[1],f:a[2]}));
const BACK=[['Изумруд',90,'#4dbd8a','#1f7a5a','#a8f0cf'],['Золото',50,'#e8c04a','#a87c1a','#fff0a8'],['Оникс',90,'#4a4b4f','#1b1b1d','#9a9ba0'],['Полночь',80,'#3a4a8a','#141c44','#9db0ff'],['Электрик',40,'#9a5cff','#4a1fb5','#d8c0ff'],['Камуфляж',70,'#7b8a4a','#3d4a1f','#c9d69a'],['Тёмный лес',70,'#2f6b45','#10301f','#8fd0a8'],['Перламутр',60,'#e6d9f2','#b59ed0','#ffffff'],['Кобальт',70,'#3d7bd8','#14397a','#a8cbff'],['Бордо',60,'#a63a4a','#4a0f1c','#ffb3c0'],['Космос',50,'#6a3a9a','#1a0f3a','#d0a8ff'],['Слоновая кость',60,'#f1ead8','#c9bd9a','#fffaf0'],['Рубин',40,'#e0405a','#7a0f25','#ffc0cc'],['Мята',60,'#6fe0c0','#1f9a80','#d0fff0'],['Лаванда',40,'#b89ae8','#6a4aa8','#efe4ff'],['Рассвет',20,'#ff9a5a','#b53a4a','#ffe0c0']].map(a=>({n:a[0],r:a[1],c1:a[2],c2:a[3],pc:a[4]}));
const SYMB=[['Искра',100,'✨'],['Звезда',90,'⭐'],['Сакура',80,'🌸'],['Клевер',80,'🍀'],['Огонь',70,'🔥'],['Снежинка',70,'❄️'],['Кристалл',60,'💎'],['Месяц',60,'🌙'],['Молния',60,'⚡'],['Шар',60,'🎈'],['Бабочка',50,'🦋'],['Гриб',50,'🍄'],['Планета',40,'🪐'],['Нота',40,'🎵'],['Радуга',30,'🌈'],['Корона',20,'👑']].map(a=>({n:a[0],r:a[1],e:a[2]}));
[MODELS,BACK,SYMB].forEach(L=>{const t=L.reduce((s,x)=>s+x.r,0);L.forEach(x=>x.r=Math.round(x.r/t*1000))});
const pick=L=>{const t=L.reduce((s,x)=>s+x.r,0);let r=crypto.randomInt(0,t);for(const x of L){if((r-=x.r)<0)return x}return L[0]};
const nm=id=>{const u=db.users[id];return u?(((u.first||'')+' '+(u.last||'')).trim()||('@'+u.username)):''};
const clean=(s,n)=>String(s==null?'':s).replace(/[\u0000-\u001f]/g,' ').trim().slice(0,n);
function ensure(u){if(typeof u.stars!=='number'){u.stars=WELCOME;u.tx=[{t:'Приветственный бонус',a:WELCOME,ts:Date.now()}];save()}return u}
function addStars(u,a,t){ensure(u);u.stars+=a;u.tx=[{t,a,ts:Date.now()}].concat(u.tx||[]).slice(0,50);save();emit(u.id,'stars',{stars:u.stars})}
function charge(u,a,t){ensure(u);if(u.stars<a)return false;addStars(u,-a,t);return true}
const left=c=>c.lim?Math.max(0,c.lim-(db.gmeta.sold[c.id]||0)):0;
const conv=c=>Math.floor(c.p*CONVERT);
function gsnap(id){const g=db.gifts[id];if(!g)return null;const c=BYID[g.gid];if(!c)return null;
 return{id:g.id,gid:g.gid,e:c.e,a:c.a||'',n:c.n,p:c.p,lim:c.lim,up:c.up,conv:conv(c),uni:g.uni||null,anon:g.anon?1:0,msg:g.msg||'',from:g.anon?'':g.from,fromName:g.anon?'':nm(g.from),owner:g.owner,ownerName:nm(g.owner),ownerUser:(db.users[g.owner]||{}).username||'',ts:g.ts,issued:db.gmeta.upg[g.gid]||0,convLeft:Math.max(0,g.ts+CONVERT_DAYS*864e5-Date.now()),orig:g.orig?{fromName:g.orig.from?nm(g.orig.from):'',toName:nm(g.orig.to),ts:g.orig.ts,msg:g.orig.msg}:null,hid:g.hid?1:0,pin:g.pin?1:0,sale:g.sale||0,pre:g.pre?1:0,wear:(db.users[g.owner]||{}).wear===g.id?1:0}}
const mine=u=>Object.values(db.gifts).filter(g=>g.owner===u.id);
const upd=g=>{const s=gsnap(g.id);for(const id of new Set([g.owner,g.from]))if(id)emit(id,'giftupd',{gift:s})};
const can=(g,u)=>g.owner===u.id||g.from===u.id||!g.hid||g.sale;
function wearOf(u){const g=u.wear&&db.gifts[u.wear];if(!g||g.owner!==u.id||!g.uni)return null;const c=BYID[g.gid];return{e:c.e,s:g.uni.symbol.e,c1:g.uni.backdrop.c1,c2:g.uni.backdrop.c2,t:c.n+' #'+g.uni.num}}

function market(q){
 let L=Object.values(db.gifts).filter(g=>g.uni&&g.sale>0);
 const col=q.get('gid')||'';const base=col?L.filter(g=>g.gid===col):L;
 const facets={model:{},backdrop:{},symbol:{}};base.forEach(g=>{for(const k of['model','backdrop','symbol']){const n=g.uni[k].n;facets[k][n]=(facets[k][n]||0)+1}});
 L=base;
 for(const k of['model','backdrop','symbol']){const v=(q.get(k)||'').split(',').filter(Boolean);if(v.length)L=L.filter(g=>v.includes(g.uni[k].n))}
 const so=q.get('sort')||'price';
 L.sort(so==='date'?(a,b)=>(b.lts||0)-(a.lts||0):so==='num'?(a,b)=>a.uni.num-b.uni.num:(a,b)=>a.sale-b.sale||a.uni.num-b.uni.num);
 const cols=LIM.map(c=>{const l=Object.values(db.gifts).filter(g=>g.uni&&g.sale>0&&g.gid===c.id);return{id:c.id,e:c.e,n:c.n,count:l.length,floor:l.length?Math.min(...l.map(g=>g.sale)):0}});
 const off=Math.max(0,+q.get('off')||0);
 return{items:L.slice(off,off+60).map(g=>gsnap(g.id)),total:L.length,facets,cols}}

/* перевод обычного подарка в коллекционный */
function makeUnique(g,c){const num=(db.gmeta.upg[c.id]||0)+1;db.gmeta.upg[c.id]=num;
 g.orig={from:g.anon?'':g.from,to:g.owner,ts:g.ts,msg:g.msg||''};g.uni={num,total:c.lim,model:pick(MODELS),backdrop:pick(BACK),symbol:pick(SYMB)};g.pre=0}
/* тираж распродан: все ещё не улучшенные подарки этого вида улучшаются бесплатно */
function soldOutUpgrade(c){if(!c.lim||!c.up||left(c)>0)return;
 const L=Object.values(db.gifts).filter(g=>g.gid===c.id&&!g.uni);if(!L.length)return;
 L.sort((a,b)=>a.ts-b.ts).forEach(g=>{makeUnique(g,c);upd(g)});save()}
function catalog(){LIM.forEach(soldOutUpgrade);
 const sale={};for(const g of Object.values(db.gifts))if(g.uni&&g.sale>0){const x=sale[g.gid]||(sale[g.gid]={n:0,floor:g.sale});x.n++;x.floor=Math.min(x.floor,g.sale)}
 return{gifts:CAT.map(c=>({id:c.id,e:c.e,a:c.a||'',n:c.n,p:c.p,lim:c.lim,up:c.up,left:c.lim?left(c):0,conv:conv(c),sale:(sale[c.id]||{}).n||0,floor:(sale[c.id]||{}).floor||0})),models:MODELS,backdrops:BACK,symbols:SYMB,rules:{commission:COMMISSION,fee:TRANSFER_FEE,convert:CONVERT,claim:CLAIM,min:PRICE_MIN,max:PRICE_MAX,days:CONVERT_DAYS}}}

async function route(req,res,url,me,b){
 const p=url.pathname,M=req.method;
 if(!(p.startsWith('/api/gifts')||p==='/api/market'||p.startsWith('/api/stars')))return false;
 if(!me){fail(res,401,'UNAUTHORIZED');return true}
 ensure(me);
 if(M==='GET'){
  if(p==='/api/stars'){send(res,200,{stars:me.stars,tx:me.tx||[],claimIn:Math.max(0,(me.claimAt||0)+CLAIM_EVERY-Date.now()),claim:CLAIM});return true}
  if(p==='/api/gifts/catalog'){send(res,200,catalog());return true}
  if(p==='/api/gifts/mine'){send(res,200,{gifts:mine(me).map(g=>gsnap(g.id)).sort((a,b)=>b.pin-a.pin||b.ts-a.ts)});return true}
  if(p==='/api/gifts/user'){const u=db.users[url.searchParams.get('u')||''];if(!u)return fail(res,404,'NOT_FOUND'),true;
   const own=u.id===me.id;send(res,200,{gifts:mine(u).filter(g=>own||!g.hid).map(g=>gsnap(g.id)).sort((a,b)=>b.pin-a.pin||b.ts-a.ts)});return true}
  if(p==='/api/gifts/get'){const g=db.gifts[url.searchParams.get('id')||''];if(!g||!can(g,me))return fail(res,404,'NOT_FOUND'),true;send(res,200,{gift:gsnap(g.id)});return true}
  if(p==='/api/market'){if(flood('mk:'+me.id,120,6e4))return fail(res,429,'FLOOD'),true;send(res,200,market(url.searchParams));return true}
  return false}
 if(M!=='POST')return false;
 b=b||{};
 if(p==='/api/stars/claim'){const wait=(me.claimAt||0)+CLAIM_EVERY-Date.now();if(wait>0)return fail(res,429,'WAIT',{wait}),true;me.claimAt=Date.now();addStars(me,CLAIM,'Бесплатные звёзды');send(res,200,{stars:me.stars,claimIn:CLAIM_EVERY});return true}
 if(p==='/api/gifts/send'){
  if(flood('gs:'+me.id,20,6e4))return fail(res,429,'FLOOD'),true;
  const c=BYID[String(b.gid||'')],to=db.users[String(b.to||'')];if(!c||c.off||!to||!to.profiled)return fail(res,400,'BAD_REQUEST'),true;
  if(c.lim&&left(c)<=0)return fail(res,400,'SOLD_OUT'),true;
  const up=!!b.upgrade&&c.up>0,cost=c.p+(up?c.up:0);
  if(!charge(me,cost,'Подарок: '+c.n))return fail(res,400,'NO_STARS',{need:cost}),true;
  if(c.lim)db.gmeta.sold[c.id]=(db.gmeta.sold[c.id]||0)+1;
  const g={id:'g'+(++db.gmeta.seq),gid:c.id,owner:to.id,from:me.id,anon:b.anon?1:0,msg:clean(b.msg,255),ts:Date.now(),pre:up?1:0};db.gifts[g.id]=g;save();
  pushMsg(me.id,to.id,{g:g.id});
  soldOutUpgrade(c);
  if(to.id!==me.id)ctx.svc(to.id,'Вам подарили «'+c.n+'» '+c.e+'\nОткройте чат, чтобы забрать подарок, конвертировать его в звёзды'+(c.up?' или улучшить до коллекционного':'')+'.');
  send(res,200,{gift:gsnap(g.id),stars:me.stars});return true}
 return false}

/* маршруты, где подарок может принадлежать не вам (покупка) */
async function route2(req,res,url,me,b){
 const p=url.pathname;if(req.method!=='POST')return false;
 if(!(p.startsWith('/api/gifts/')))return false;
 if(!me)return fail(res,401,'UNAUTHORIZED'),true;ensure(me);b=b||{};
 const g=db.gifts[String(b.id||'')];if(!g)return fail(res,404,'NOT_FOUND'),true;const c=BYID[g.gid];
 if(p==='/api/gifts/buy'){
  if(!g.uni||!g.sale)return fail(res,400,'NOT_FOR_SALE'),true;if(g.owner===me.id)return fail(res,400,'OWN'),true;
  const price=g.sale,seller=db.users[g.owner];
  if(!charge(me,price,'Покупка: '+c.n+' #'+g.uni.num))return fail(res,400,'NO_STARS',{need:price}),true;
  const got=Math.floor(price*(1-COMMISSION));if(seller){addStars(seller,got,'Продажа: '+c.n+' #'+g.uni.num);ctx.svc(seller.id,'Ваш подарок «'+c.n+' #'+g.uni.num+'» куплен за ⭐ '+price+'. Вы получили ⭐ '+got+'.')}
  const prev=g.owner;g.owner=me.id;g.sale=0;g.hid=0;g.pin=0;g.lts=0;g.from=prev;g.anon=0;g.msg='';save();upd(g);
  if(prev!==me.id)pushMsg(prev,me.id,{g:g.id,act:'buy'});
  send(res,200,{gift:gsnap(g.id),stars:me.stars});return true}
 if(g.owner!==me.id)return fail(res,403,'FORBIDDEN'),true;
 if(p==='/api/gifts/convert'){if(g.uni||g.conv)return fail(res,400,'BAD_STATE'),true;if(Date.now()-g.ts>CONVERT_DAYS*864e5)return fail(res,400,'EXPIRED'),true;addStars(me,conv(c),'Конвертация: '+c.n);delete db.gifts[g.id];save();emit(me.id,'giftgone',{id:g.id});if(g.from&&g.from!==me.id)emit(g.from,'giftupd',{gift:Object.assign(gsnap0(g,c),{gone:1})});send(res,200,{stars:me.stars});return true}
 if(p==='/api/gifts/upgrade'){if(g.uni||!c.up)return fail(res,400,'BAD_STATE'),true;
  const cost=g.pre?0:c.up;if(cost&&!charge(me,cost,'Улучшение: '+c.n))return fail(res,400,'NO_STARS',{need:cost}),true;
  makeUnique(g,c);save();upd(g);send(res,200,{gift:gsnap(g.id),stars:me.stars});return true}
 if(p==='/api/gifts/hide'){g.hid=b.hide?1:0;if(g.hid){g.pin=0;if(g.sale)return g.hid=0,fail(res,400,'ON_SALE'),true}save();upd(g);send(res,200,{gift:gsnap(g.id)});return true}
 if(p==='/api/gifts/pin'){if(b.pin){if(g.hid)return fail(res,400,'HIDDEN'),true;if(mine(me).filter(x=>x.pin).length>=6)return fail(res,400,'TOO_MANY'),true}g.pin=b.pin?1:0;save();upd(g);send(res,200,{gift:gsnap(g.id)});return true}
 if(p==='/api/gifts/sell'){if(!g.uni)return fail(res,400,'BAD_STATE'),true;const pr=Math.floor(+b.price);if(!(pr>=PRICE_MIN&&pr<=PRICE_MAX))return fail(res,400,'BAD_PRICE'),true;g.sale=pr;g.lts=Date.now();g.hid=0;save();upd(g);send(res,200,{gift:gsnap(g.id)});return true}
 if(p==='/api/gifts/unsell'){g.sale=0;g.lts=0;save();upd(g);send(res,200,{gift:gsnap(g.id)});return true}
 if(p==='/api/gifts/transfer'){if(!g.uni)return fail(res,400,'BAD_STATE'),true;const to=db.users[String(b.to||'')];if(!to||!to.profiled||to.id===me.id)return fail(res,400,'BAD_PEER'),true;
  if(!charge(me,TRANSFER_FEE,'Передача: '+c.n+' #'+g.uni.num))return fail(res,400,'NO_STARS',{need:TRANSFER_FEE}),true;
  const prev=g.owner;if(me.wear===g.id)me.wear=null;g.owner=to.id;g.from=prev;g.anon=0;g.msg='';g.sale=0;g.pin=0;g.hid=0;save();upd(g);pushMsg(prev,to.id,{g:g.id,act:'tr'});send(res,200,{gift:gsnap(g.id),stars:me.stars});return true}
 if(p==='/api/gifts/wear'){if(!g.uni)return fail(res,400,'BAD_STATE'),true;me.wear=b.wear?g.id:null;save();emit(me.id,'giftupd',{gift:gsnap(g.id)});send(res,200,{wear:wearOf(me)});return true}
 return false}
function gsnap0(g,c){return{id:g.id,gid:g.gid,e:c.e,n:c.n,p:c.p,lim:c.lim,up:c.up,conv:conv(c),uni:null,msg:'',ts:g.ts,owner:g.owner}}
return{ensure,route:async(req,res,url,me,b)=>{if(await route(req,res,url,me,b))return true;return route2(req,res,url,me,b)},gsnap,wearOf,CAT}};

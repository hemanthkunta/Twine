// Twine guest mode. Separate from the production database and auth service.
const ttl=3600000, token=/^[a-f0-9]{32}$/;
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
function result(data,status=200){return Response.json(data,{headers,status})}
export default {async fetch(req,{DB}){
 const u=new URL(req.url);
 if(u.pathname==='/')return new Response(page,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'"}})
 if(u.pathname!=='/api/chat')return result({},404);
 if(req.method!=='POST'||req.headers.get('content-type')!=='application/json'||(req.headers.has('origin')&&req.headers.get('origin')!==u.origin))return result({},403);
 try{
 const raw=await req.text();
 if(raw.length>4096)return result({},413);
 const {room,id,sender,body}=JSON.parse(raw);
 if(typeof room!=='string'||!token.test(room))return result({},400);
 const now=Date.now(),cut=now-ttl;
 if(body!==undefined){
 if(typeof body!=='string'||!body.trim()||body.length>500||![sender,id].every(k=>typeof k==='string'&&token.test(k)))return result({},400);
 const [,write]=await DB.batch([
 DB.prepare('DELETE FROM pilot WHERE created<=?').bind(cut),
 DB.prepare('INSERT OR IGNORE INTO pilot SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM pilot WHERE room=?)<100 AND NOT EXISTS(SELECT 1 FROM pilot WHERE room=? AND sender=? AND created>?) AND (SELECT count(*) FROM pilot WHERE created>?)<120').bind(room,id,sender,body.trim(),now,room,room,sender,now-700,now-60000)
 ]);
 if(!write.meta.changes&&!await DB.prepare('SELECT 1 FROM pilot WHERE room=? AND id=?').bind(room,id).first())return result({},429);
 }
 const data=await DB.prepare('SELECT id,sender,body,created FROM pilot WHERE room=? AND created>? ORDER BY created,rowid LIMIT 100').bind(room,cut).all();
 return result(data.results);
 }catch(e){return result({},e instanceof SyntaxError?400:503)}
}};
const page=String.raw`<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>Twine · Guest chat</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#efede5;color:#172f2d;font:15px/1.5 system-ui}button,input{font:inherit;border:0;border-radius:14px;padding:12px 17px}button,a{cursor:pointer;color:#155749;font-weight:650}button{background:#e1eee7}button:disabled{opacity:.6}button:hover{filter:brightness(.94)}a{text-underline-offset:3px}header,footer,.row,form{display:flex;align-items:center;gap:10px}header,footer{justify-content:space-between;width:min(94%,980px);margin:auto}header{height:76px}b.logo{font-size:26px;letter-spacing:-1.3px;display:flex;align-items:center;gap:9px}svg{width:38px}main{display:grid;grid-template-columns:290px 1fr;margin:auto;width:min(94%,980px);height:min(720px,calc(100dvh - 145px));min-height:415px;background:#fffefa;border-radius:26px;overflow:hidden;box-shadow:0 14px 50px #37383016}aside{background:#103f39;color:white;padding:30px 23px;display:flex;flex-direction:column;gap:16px}aside p{color:#c7ddd6;margin:0}h1{font:normal 38px/1.05 Georgia;letter-spacing:-1px;margin:0}.badge{font-size:11px;text-transform:uppercase;letter-spacing:1.6px;font-weight:750;color:#c4ec93}.primary{background:#c4ed93;color:#123b31}aside small{margin-top:auto;color:#c7ddd6}section{min-width:0;min-height:0;display:flex;flex-direction:column}.row{padding:18px 20px;border-bottom:1px solid #e6e8df}.row span{margin-left:auto;font-size:13px;color:#43695d}#feed{overflow:auto;flex:1;padding:20px;background:radial-gradient(#dee6db .7px,transparent .9px) 0 0/17px 17px}article{width:fit-content;max-width:86%;margin:10px 0;padding:10px 15px;border-radius:18px 18px 18px 3px;background:#e8eee9;overflow-wrap:anywhere;white-space:pre-wrap}article.mine{margin-left:auto;color:white;background:#166451;border-radius:18px 18px 3px 18px}article small{display:block;opacity:.83;font-size:11px;margin-bottom:3px}form{padding:14px}input{flex:1;min-width:0;background:#f2f3ef}form button{background:#155849;color:white}footer{font-size:13px;padding:15px 0}#notice{text-align:center;font-size:13px;color:#774310}#blank{text-align:center;color:#48645a;padding:40px 0}#blank strong{display:block;font:26px Georgia;color:#163e34;margin-bottom:9px}
@media(max-width:690px){header{height:52px}main{height:calc(100dvh - 105px);display:flex;flex-direction:column;border-radius:17px}aside{padding:12px;gap:8px;display:grid;grid-template-columns:1fr 1fr}aside h1,aside p,.badge{display:none}aside small{grid-column:1/-1;font-size:11px}section{flex:1}.row,form,#feed{padding:10px}button,input{font-size:16px;padding:10px}footer{font-size:12px}#blank{padding:12px 0}b.logo{font-size:22px}}
</style>
<header><b class=logo><svg viewBox="0 0 40 40" aria-hidden=true><rect width="40" height="40" rx="13" fill="#103f39"/><path d="M8 13C24 13 16 27 32 27M8 27C24 27 16 13 32 13" stroke="#c4ed93" fill="none" stroke-width="4" stroke-linecap="round"/></svg>Twine</b><a href="https://github.com/hemanthkunta/Twine/tree/hemanth/twine-isc-notice" target=_blank rel=noopener>View on GitHub ↗</a></header>
<main><aside><div class=badge>Guest demo</div><h1>One link.<br>One conversation.</h1><p>Invite someone or open the room in a second tab to play both sides. No account needed.</p><button class=primary id=copy>Copy invite link</button><button id=second>Open second tab</button><small>Anyone with the link can read and post. No end-to-end encryption. Use fictional details. Messages are visible for one hour and cleared on later writes.</small></aside>
<section><div class=row><b id=roomTitle>Guest room</b><span id=status role=status>Connecting…</span><button id=fresh>New room</button></div><div id=feed role=log aria-live=polite></div><div id=notice role=status></div><form><input aria-label="Message" placeholder="Write a message…" autocomplete=off maxlength=500 required><button>Send ↑</button></form></section></main>
<footer><span id=identity></span><a href="https://github.com/hemanthkunta/Twine/issues/new?title=%5BTwine%20guest%20demo%5D%20Feedback&amp;body=What%20worked%3F%20What%20could%20improve%3F%20Please%20omit%20chat%20content%20and%20invite%20links." target=_blank rel=noopener>Give feedback ↗</a></footer><script>
const $=s=>document.querySelector(s),uid=()=>crypto.randomUUID().replaceAll('-','');
let room=location.hash.slice(1);
if(!/^[0-9a-f]{32}$/.test(room)){room=uid();history.replaceState(null,'','#'+room)}
const sender=sessionStorage.twineGuest||uid();sessionStorage.twineGuest=sender;
const nameOf=id=>'Guest '+id.slice(0,5).toUpperCase();
$('#identity').textContent='You · '+nameOf(sender);
$('#roomTitle').textContent='Room '+room.slice(0,4).toUpperCase();
$('#copy').onclick=async()=>{try{await navigator.clipboard.writeText(location.href);$('#copy').textContent='Copied!';setTimeout(()=>$('#copy').textContent='Copy invite link',1700)}catch{prompt('Copy your invite link',location.href)}};
$('#second').onclick=()=>window.open(location.href,'_blank','noopener');
$('#fresh').onclick=()=>location.assign('#'+uid());
window.onhashchange=()=>location.reload();
// Same timestamp formatting as client/src/components/MessageArea.tsx.
const formatMessageTime = dateStr => new Date(dateStr).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
const feed=$('#feed'), input=$('input'),send=$('form button');
let previous='',sequence=0,applied=0,pending;
async function sync(message={}){
 const seq=++sequence;
 try{
 const res=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({room,...message}),signal:AbortSignal.timeout(9000)});
 if(res.status===429){$('#notice').textContent='Slow down or start a new room if this one has 100 messages.';return false}
 if(!res.ok)throw Error();
 const rows=await res.json();
 if(!Array.isArray(rows))throw Error();
 if(seq<applied)return true;
 applied=seq;$('#status').textContent='Connected';
 const signature=JSON.stringify(rows);
 if(signature===previous)return true;
 previous=signature;const nearEnd=feed.scrollHeight-feed.scrollTop-feed.clientHeight<90;
 feed.replaceChildren();
 if(!rows.length)feed.innerHTML='<div id=blank><strong>Say hello to start</strong>Send a message, then open a second tab to reply.</div>';
 for(const m of rows){
 const el=document.createElement('article'),label=document.createElement('small');
 const mine=m.sender===sender;if(mine)el.className='mine';
 label.textContent=(mine?'You':nameOf(m.sender))+' · '+formatMessageTime(m.created);
 el.append(label,document.createTextNode(m.body));feed.append(el);
 }
 if(nearEnd||message.body)feed.scrollTop=feed.scrollHeight;
 return true;
 }catch{if(seq>=applied)$('#status').textContent='Reconnecting';if(message.body)$('#notice').textContent='Send unconfirmed. Retry when connected.';return false}
}
$('form').onsubmit=async e=>{
 e.preventDefault();const body=input.value.trim();if(!body||send.disabled)return;
 if(pending?.body!==body)pending={body,sender,id:uid()};
 send.disabled=true;$('#notice').textContent='';
 if(await sync(pending)){if(input.value.trim()===body)input.value='';pending=null}
 send.disabled=false;input.focus()
};
let last=Date.now();document.onpointerdown=document.onkeydown=()=>last=Date.now();
async function poll(){if(!document.hidden&&Date.now()-last<600000)await sync();else if(!document.hidden)$('#status').textContent='Paused';setTimeout(poll,2500)}
document.onvisibilitychange=()=>{if(!document.hidden){last=Date.now();sync()}};
poll();
</script></html>`;

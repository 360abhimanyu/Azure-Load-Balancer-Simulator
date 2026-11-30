// Azure Load Balancer Simulator
// Simulates Azure Load Balancer, Application Gateway, Front Door and Traffic Manager.
'use strict';
(() => {
const $=id=>document.getElementById(id);
const CC=['#0078d4','#e3008c','#00a36c','#ff8c00','#7a4fd6','#8a6d00'];
const GC=['#0078d4','#8764b8','#00a3a3','#ca5010','#498205','#c239b3'];
const GEO=['NA','EU','AS'],GEON={NA:'N. America',EU:'Europe',AS:'Asia'};
const REG={eastus:{NA:20,EU:90,AS:210,s:'eus'},westeurope:{NA:85,EU:15,AS:160,s:'weu'},southeastasia:{NA:210,EU:165,AS:25,s:'sea'},westus2:{NA:35,EU:140,AS:150,s:'wus2'},uksouth:{NA:80,EU:12,AS:175,s:'uks'},japaneast:{NA:150,EU:220,AS:45,s:'jpe'}};
const T={
 lb:{name:'Load Balancer',tag:'Layer 4 · regional',abbr:'LB',fe:'20.51.12.40',probe:[5,2],rate:4,dur:[3,12],
   sub:'TCP and UDP flows hashed across VMs in one region. No TLS, no URL awareness.',
   about:'Hashes each new flow to a healthy VM. Probes come from 168.63.129.16. Existing TCP flows stay on a VM that fails its probe; they reset only if the VM stops.',
   outage:'Zone 1 outage',global:false},
 agw:{name:'Application Gateway',tag:'Layer 7 · regional',abbr:'AGW',fe:'agw-web · 20.51.12.41',probe:[30,3],rate:6,dur:[.5,2],
   sub:'HTTP reverse proxy: URL path rules send /api/* and /* to separate backend pools.',
   about:'Round robin within each backend pool. Cookie affinity (ApplicationGatewayAffinity) pins a client to one server. Portal default probe: every 30s, 3 failures.',
   outage:'Pool web down',global:false},
 afd:{name:'Front Door',tag:'Layer 7 · global edge',abbr:'AFD',fe:'app-ep.z01.azurefd.net',probe:[30,3],rate:6,dur:[.5,2],
   sub:'Global anycast edge: sends each request to the fastest healthy origins, split by weight.',
   about:'Lowest priority number wins; among those, origins within the latency sensitivity of the fastest share traffic by weight. Portal default probe interval is 100s; 30s here so failover is visible.',
   outage:'East US down',global:true},
 tm:{name:'Traffic Manager',tag:'DNS · global',abbr:'TM',fe:'app.trafficmanager.net',probe:[30,4],rate:4,dur:[2,6],
   sub:'DNS-based: answers with an endpoint, then clients connect to it directly.',
   about:'Clients cache the DNS answer for the TTL and keep using it even if that endpoint fails. Default probe: every 30s, 3 tolerated failures (degraded on the 4th).',
   outage:'East US down',global:true}
};
let type='lb',S,last=performance.now(),paused=false,ro;

function fnv(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return h>>>0}
function mk(name,label,group,o={}){return Object.assign({name,label,group,w:100,pri:1,running:true,app:true,up:true,fails:0,total:0,active:0,hits:[]},o)}
function vm(i){const z=((i-1)%3)+1;return mk('vm-'+i,'10.0.1.'+(3+i),'Zone '+z,{gi:z-1})}
function region(r,i){return mk(r,'app-'+REG[r].s+'.azurewebsites.net',r,{gi:i,pri:type==='tm'?i+1:1})}
function initial(){
  if(type==='lb')return [1,2,3,4].map(vm);
  if(type==='agw')return [mk('web-1','10.0.2.4','pool-web',{gi:0}),mk('web-2','10.0.2.5','pool-web',{gi:0}),mk('api-1','10.0.3.4','pool-api',{gi:1}),mk('api-2','10.0.3.5','pool-api',{gi:1})];
  return ['eastus','westeurope','southeastasia'].map(region);
}
function fresh(){
  const cl=[...Array(6)].map((_,i)=>({i,ip:'203.0.113.'+(10+i*7),geo:GEO[i%3],cookie:{},dns:null}));
  return {t:0,bs:initial(),cl,flows:[],pk:[],probes:[],dnsq:[],log:[],acc:0,nextProbe:0,fail:0,nid:5,seq:0,rr:{}};
}
function cfg(){return {mode:+$('mode').value,api:+$('api').value/100,aff:$('aff').checked,sens:+$('sens').value,tmm:$('tmm').value,ttl:+$('ttl').value,rate:+$('rate').value,clients:+$('clients').value,interval:+$('interval').value,thresh:+$('thresh').value,speed:+$('speed').value}}
function log(cls,msg){S.log.unshift({t:S.t,cls,msg});if(S.log.length>90)S.log.pop();logDirty=true}
const lat=(c,b)=>REG[b.name]?REG[b.name][c.geo]:0;

/* the routing brain: probability of each backend for one client */
function dist(c,k){
  const H=S.bs.filter(b=>b.up),m=new Map();
  const add=(arr,share,wt)=>{const sum=arr.reduce((a,b)=>a+wt(b),0);arr.forEach(b=>m.set(b,(m.get(b)||0)+share*(sum?wt(b)/sum:1/arr.length)))};
  if(type==='lb'){if(H.length)add(H,1,()=>1)}
  else if(type==='agw'){[['pool-web',1-k.api],['pool-api',k.api]].forEach(([p,sh])=>{const h=H.filter(b=>b.group===p);if(h.length&&sh)add(h,sh,()=>1)})}
  else if(type==='afd'){if(H.length){const mp=Math.min(...H.map(b=>b.pri));const cand=H.filter(b=>b.pri===mp);const ml=Math.min(...cand.map(b=>lat(c,b)));add(cand.filter(b=>lat(c,b)<=ml+k.sens),1,b=>b.w)}}
  else{const pool=H.length?H:S.bs;if(!pool.length)return m;
    if(k.tmm==='priority'){const mp=Math.min(...pool.map(b=>b.pri));add(pool.filter(b=>b.pri===mp),1,()=>1)}
    else if(k.tmm==='weighted')add(pool,1,b=>b.w);
    else{const ml=Math.min(...pool.map(b=>lat(c,b)));add(pool.filter(b=>lat(c,b)===ml),1,()=>1)}}
  return m;
}
function sample(m){let r=Math.random(),last=null;for(const [b,p] of m){last=b;if((r-=p)<=0)return b}return last}

function newReq(k){
  const c=S.cl[Math.floor(Math.random()*k.clients)];
  let b=null,desc='',proto='TCP',extra='';
  if(type==='lb'){
    proto=Math.random()<.75?'TCP':'UDP';const sp=49152+Math.floor(Math.random()*16000),dp=proto==='TCP'?443:3478;
    const H=S.bs.filter(b=>b.up);const key=k.mode===5?[c.ip,sp,T.lb.fe,dp,proto]:k.mode===3?[c.ip,T.lb.fe,proto]:[c.ip,T.lb.fe];
    b=H.length?H[fnv(key.join('|'))%H.length]:null;desc=`${c.ip}:${sp} → :${dp} ${proto}`;
  }else if(type==='agw'){
    const api=Math.random()<k.api,p=api?'pool-api':'pool-web',H=S.bs.filter(b=>b.up&&b.group===p);
    desc=`${c.ip} GET ${api?'/api/orders':'/index.html'}`;
    const ck=c.cookie[p];
    if(k.aff&&ck&&H.includes(ck)){b=ck;extra=' (affinity cookie)'}
    else if(H.length){S.rr[p]=(S.rr[p]||0)+1;b=H[S.rr[p]%H.length];if(k.aff)c.cookie[p]=b}
  }else if(type==='afd'){
    b=sample(dist(c,k));desc=`${c.ip} [${c.geo}] GET /`;if(b)extra=` (${lat(c,b)} ms)`;
  }else{
    desc=`${c.ip} [${c.geo}] connect`;
    if(c.dns&&c.dns.exp>S.t&&S.bs.includes(c.dns.b)){b=c.dns.b;extra=' (cached DNS)'}
    else{b=sample(dist(c,k));if(b){c.dns={b,exp:S.t+k.ttl};S.dnsq.push({c,t0:S.t});log('d',`DNS ${c.ip} → ${T.tm.fe} answers ${b.label} (TTL ${k.ttl}s)`)}}
  }
  if(!b){S.fail++;log('e',`${type==='lb'?'DROP':'502'} ${desc}: no healthy backend`);return}
  b.total++;b.hits.push(S.t);
  const ok=b.running&&b.app;
  S.pk.push({c,b,t0:S.t,err:!ok});
  if(!ok){S.fail++;log('e',`${desc} ⇒ ${b.name} ${b.running?'HTTP 503':'timeout'}${extra}`);return}
  b.active++;
  const [d0,d1]=T[type].dur;
  S.flows.push({c,b,end:S.t+d0+Math.random()*(d1-d0),next:S.t+.7});
  log('',`${desc} ⇒ ${b.name}${extra}`);
}

function step(dt){
  const k=cfg();S.t+=dt;
  S.acc+=k.rate*dt;while(S.acc>=1){S.acc--;newReq(k)}
  S.flows=S.flows.filter(f=>{
    if(S.t>=f.end){f.b.active=Math.max(0,f.b.active-1);return false}
    if(S.t>=f.next){f.next=S.t+.7;if(S.pk.length<260)S.pk.push({c:f.c,b:f.b,t0:S.t})}
    return true});
  S.pk=S.pk.filter(p=>S.t-p.t0<1.1);S.dnsq=S.dnsq.filter(p=>S.t-p.t0<.8);S.probes=S.probes.filter(p=>S.t-p.t0<.9);
  if(S.t>=S.nextProbe){S.nextProbe=S.t+k.interval;probe(k)}
}
function probe(k){
  S.bs.forEach(b=>{
    const ok=b.running&&b.app;S.probes.push({b,ok,t0:S.t});
    if(ok){b.fails=0;if(!b.up){b.up=true;log('g',`PROBE ${b.name} 200 OK: healthy, back in rotation`)}}
    else{b.fails++;
      if(b.up&&b.fails>=k.thresh){b.up=false;log('e',`PROBE ${b.name} failed ${b.fails}×: marked unhealthy`+(type==='lb'&&b.running&&b.active?`, ${b.active} existing flow(s) kept`:''))}
      else if(b.up)log('w',`PROBE ${b.name} ${b.running?'503':'timeout'} (${b.fails}/${k.thresh})`)}});
}
function stop(b){b.running=false;let n=0;S.flows=S.flows.filter(f=>{if(f.b===b){b.active--;n++;return false}return true});b.active=0;S.fail+=n;log('e',`${b.name} stopped: ${n} connection(s) reset`)}

/* drawing */
const svg=$('svg'),fig=$('fig');let G={};
function geom(){
  const W=fig.clientWidth,H=fig.clientHeight,k=cfg(),narrow=W<560;
  const cx=narrow?40:W*.1,lx=W*(narrow?.42:.44),vx=W-(narrow?64:W*.15),top=60,bot=H-34;
  G={W,H,narrow,lb:{x:lx,y:(top+bot)/2},vh:(bot-top)/Math.max(1,S.bs.length),
    cl:[...Array(k.clients)].map((_,i)=>({x:cx,y:top+(bot-top)*(i+.5)/k.clients})),
    vs:S.bs.map((b,i)=>({x:vx,y:top+(bot-top)/S.bs.length*(i+.5)}))};
}
function ruleLabel(k){return type==='lb'?{5:'5-tuple hash',2:'Client IP affinity',3:'Client IP + protocol'}[k.mode]:type==='agw'?`round robin · affinity ${k.aff?'on':'off'}`:type==='afd'?`latency ±${k.sens} ms · weighted`:`${k.tmm} · TTL ${k.ttl}s`}
function drawStatic(){
  geom();const {W,H,narrow,cl,vs,lb,vh}=G,k=cfg(),t=T[type],tm=type==='tm';let s='';
  s+=`<text x="${cl[0].x}" y="30" text-anchor="middle" font-weight="600">Clients</text><text x="${lb.x}" y="30" text-anchor="middle" font-weight="600">${narrow?t.abbr:t.name}</text><text x="${vs[0]?vs[0].x:W-60}" y="30" text-anchor="middle" font-weight="600">${type==='lb'||type==='agw'?'Backends':tm?'Endpoints':'Origins'}</text>`;
  cl.forEach(p=>s+=`<line x1="${p.x}" y1="${p.y}" x2="${lb.x}" y2="${lb.y}" stroke="var(--line)" stroke-width="1.5" ${tm?'stroke-dasharray="3 5"':''}/>`);
  if(tm)S.cl.slice(0,k.clients).forEach((c,i)=>{if(c.dns&&c.dns.exp>S.t){const j=S.bs.indexOf(c.dns.b);if(j>=0)s+=`<line x1="${cl[i].x}" y1="${cl[i].y}" x2="${vs[j].x}" y2="${vs[j].y}" stroke="${CC[i]}" stroke-width="1.5" opacity=".45"/>`}});
  else S.bs.forEach((b,i)=>{const p=vs[i],col=!b.up?'var(--bad)':(b.running&&b.app)?'var(--ok)':'var(--warn)';
    s+=`<line x1="${lb.x}" y1="${lb.y}" x2="${p.x}" y2="${p.y}" stroke="${col}" stroke-width="${1.5+Math.min(b.active,12)*.5}" ${b.up?'':'stroke-dasharray="5 5"'} opacity=".55"/>`});
  cl.forEach((p,i)=>{const c=S.cl[i];s+=`<g transform="translate(${p.x},${p.y})"><rect x="-22" y="-15" width="44" height="28" rx="3" fill="var(--bg)" stroke="${CC[i]}" stroke-width="2"/><rect x="-8" y="13" width="16" height="4" fill="${CC[i]}"/>
    <text y="4" text-anchor="middle" font-size="12" font-weight="600">${t.global?c.geo:''}</text><text y="34" text-anchor="middle" class="mono">.${10+i*7}</text></g>`});
  const lw=narrow?72:116;
  s+=`<g transform="translate(${lb.x},${lb.y})"><rect x="${-lw/2}" y="-40" width="${lw}" height="80" rx="${t.global?40:8}" fill="var(--az)"/>
   <text class="big" y="7" text-anchor="middle">${t.abbr}</text>
   <text y="60" text-anchor="middle" class="mono">${narrow?'':t.fe}</text><text y="-52" text-anchor="middle" class="mono">${ruleLabel(k)}</text></g>`;
  S.bs.forEach((b,i)=>{const p=vs[i],h=Math.min(48,vh-12),w=narrow?58:100;
    const col=!b.up?'var(--bad)':(b.running&&b.app)?'var(--ok)':'var(--warn)';
    const sub=type==='agw'?b.group:t.global?(narrow?REG[b.name].s:`w${b.w} · p${b.pri}`):b.group;
    s+=`<g transform="translate(${p.x},${p.y})" opacity="${b.running?1:.55}"><rect x="${-w/2}" y="${-h/2}" width="${w}" height="${h}" rx="4" fill="var(--bg)" stroke="${col}" stroke-width="2"/>
    <rect x="${-w/2}" y="${-h/2}" width="6" height="${h}" fill="${GC[b.gi%6]}"/>
    <text x="${-w/2+12}" y="${h>30?-3:4}" font-weight="600" font-size="${narrow||b.name.length>9?11:13}">${narrow&&t.global?REG[b.name].s:b.name}</text>
    ${h>30&&!(narrow&&t.global)?`<text x="${-w/2+12}" y="14" class="mono" font-size="11">${sub}</text>`:''}
    <circle cx="${w/2-8}" cy="${-h/2+8}" r="4.5" fill="${col}"/><text x="${w/2+6}" y="5" class="mono">${b.active}</text></g>`});
  s+=`<g id="dyn"></g>`;
  if(!narrow)s+=`<text x="${W-12}" y="${H-12}" text-anchor="end" class="mono">${tm?'dashed = DNS lookup · solid = cached answer':'dots = traffic, diamonds = probes'}</text>`;
  svg.innerHTML=s;
}
const L=(a,b,k)=>({x:a.x+(b.x-a.x)*k,y:a.y+(b.y-a.y)*k});
function drawDyn(){
  const d=svg.querySelector('#dyn');if(!d)return;let s='';const tm=type==='tm';
  S.pk.forEach(p=>{const k=(S.t-p.t0)/1.1,a=G.cl[p.c.i],b=G.vs[S.bs.indexOf(p.b)];if(!a||!b)return;
    const q=tm?L(a,b,k):k<.5?L(a,G.lb,k*2):L(G.lb,b,(k-.5)*2);
    s+=p.err?`<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="5" fill="none" stroke="var(--bad)" stroke-width="2.5"/>`:`<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="4.5" fill="${CC[p.c.i]}"/>`});
  S.dnsq.forEach(p=>{const k=(S.t-p.t0)/.8,a=G.cl[p.c.i];if(!a)return;const q=k<.5?L(a,G.lb,k*2):L(G.lb,a,(k-.5)*2);
    s+=`<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="4" fill="var(--bg)" stroke="var(--az)" stroke-width="2"/>`});
  S.probes.forEach(p=>{const k=(S.t-p.t0)/.9,b=G.vs[S.bs.indexOf(p.b)];if(!b||(k>=.5&&!p.ok))return;
    const q=k<.5?L(G.lb,b,k*2):L(b,G.lb,(k-.5)*2),x=q.x.toFixed(1),y=q.y.toFixed(1);
    s+=`<rect x="${x-4}" y="${y-4}" width="8" height="8" fill="none" stroke="${p.ok?'var(--ok)':'var(--bad)'}" stroke-width="2" transform="rotate(45 ${x} ${y})"/>`});
  d.innerHTML=s;
}

/* numbers table: structure rebuilt only when backends change, so number inputs keep focus */
let struct='',logDirty=true;
function renderPool(){
  const glob=T[type].global,key=type+S.bs.map(b=>b.name).join();
  if(key!==struct){struct=key;
    $('thead').innerHTML=`<tr><th>${type==='lb'?'VM':type==='agw'?'Server':type==='tm'?'Endpoint':'Origin'}</th><th>${type==='lb'?'Zone':type==='agw'?'Pool':'Region'}</th><th>Probe</th>${glob?'<th>Weight</th><th>Priority</th>':''}<th class="n">Requests</th><th class="n">Actual</th><th class="n">Expected</th><th>Share</th><th class="n">Req/s</th><th class="n">Active</th><th></th></tr>`;
    $('pool').innerHTML=S.bs.map((b,i)=>`<tr data-i="${i}"><td><b>${b.name}</b><br><span class="mono">${b.label}</span></td><td>${type==='lb'?b.group.slice(5):b.group}</td><td data-c="st"></td>
      ${glob?`<td><input type="number" min="0" max="1000" data-a="w" data-i="${i}" value="${b.w}" aria-label="Weight ${b.name}"></td><td><input type="number" min="1" max="1000" data-a="pri" data-i="${i}" value="${b.pri}" aria-label="Priority ${b.name}"></td>`:''}
      <td class="n" data-c="tot"></td><td class="n" data-c="act"></td><td class="n" data-c="exp"></td><td><div class="share"><i data-c="bar"></i><s data-c="tick"></s></div></td><td class="n" data-c="rps"></td><td class="n" data-c="on"></td>
      <td><div class="btns" style="flex-wrap:nowrap"><button data-a="pow" data-i="${i}"></button><button data-a="app" data-i="${i}"></button>${S.bs.length>1?`<button data-a="del" data-i="${i}" aria-label="Remove ${b.name}">✕</button>`:''}</div></td></tr>`).join('');
  }
  const k=cfg(),tot=S.bs.reduce((a,b)=>a+b.total,0),exp=new Map();
  S.cl.slice(0,k.clients).forEach(c=>dist(c,k).forEach((p,b)=>exp.set(b,(exp.get(b)||0)+p/k.clients)));
  const rows=$('pool').rows;
  S.bs.forEach((b,i)=>{const r=rows[i];if(!r)return;const q=c=>r.querySelector(`[data-c=${c}]`);
    b.hits=b.hits.filter(t=>S.t-t<10);
    const a=tot?b.total/tot*100:0,e=(exp.get(b)||0)*100;
    q('st').innerHTML=!b.running?'<span class="pill off">Stopped</span>':!b.up?'<span class="pill down">Unhealthy</span>':!b.app?`<span class="pill warnp">Failing ${b.fails}</span>`:'<span class="pill up">Healthy</span>';
    q('tot').textContent=b.total;q('act').textContent=a.toFixed(1)+'%';q('exp').textContent=e.toFixed(1)+'%';
    q('bar').style.width=a+'%';q('tick').style.left=`calc(${e}% - 1px)`;
    q('rps').textContent=(b.hits.length/Math.min(10,Math.max(1,S.t))).toFixed(1);q('on').textContent=b.active;
    const bp=r.querySelector('[data-a=pow]'),ba=r.querySelector('[data-a=app]');bp.textContent=b.running?'Stop':'Start';ba.textContent=b.app?'Break':'Fix';ba.disabled=!b.running});
}
function renderLog(){if(!logDirty)return;logDirty=false;
  $('log').innerHTML=S.log.slice(0,70).map(l=>`<li class="${l.cls}"><span class="t">${l.t.toFixed(1).padStart(6,' ')}s</span> ${l.msg.replace(/&/g,'&amp;').replace(/</g,'&lt;')}</li>`).join('')}
function kpis(){$('kTime').textContent=Math.floor(S.t)+'s';$('kActive').textContent=S.flows.length;$('kHealthy').textContent=S.bs.filter(b=>b.up).length+'/'+S.bs.length;$('kFail').textContent=S.fail}
function refresh(){renderPool();drawStatic();kpis();renderLog()}

/* controls */
const HINT={lb:k=>({5:'Source IP, source port, destination IP, destination port and protocol. Each new connection can land anywhere.',2:'Source and destination IP only: every flow from one client sticks to one VM while pool health is stable.',3:'Adds protocol: TCP and UDP from one client may land on different VMs.'})[k.mode],
 agw:k=>k.aff?'Each client gets a cookie per pool and returns to the same server until it is unhealthy.':'Requests rotate across healthy servers in the matched pool.',
 afd:k=>k.sens<75?'Each geography mostly uses its own nearest origin. Raise sensitivity above 75 ms to let Europe share East US.':'Wide window: clients share several origins by weight. Edit weights and priorities in the table.',
 tm:k=>({performance:'Each client gets the region with the lowest latency from where it is.',weighted:'Answers are spread by weight across healthy endpoints. Edit weights in the table.',priority:'Everyone gets the lowest priority number until it is degraded. Edit priorities in the table.'})[k.tmm]};
function outs(){const k=cfg();$('rateO').value=k.rate+'/s';$('clientsO').value=k.clients;$('intervalO').value=k.interval+'s';$('threshO').value=k.thresh;$('speedO').value=k.speed+'×';$('apiO').value=Math.round(k.api*100)+'%';$('sensO').value=k.sens+' ms';$('ttlO').value=k.ttl+'s';$('ruleHint').textContent=HINT[type](k)}
function setType(t){
  type=t;const d=T[t];
  $('tabs').querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.t===t));
  document.querySelectorAll('[data-for]').forEach(e=>e.hidden=e.dataset.for!==t);
  $('sub').textContent=d.sub;$('about').textContent=d.about;$('outage').textContent=d.outage;
  $('interval').value=d.probe[0];$('thresh').value=d.probe[1];$('rate').value=d.rate;
  $('poolTitle').textContent='Numbers by '+(t==='lb'?'VM':t==='agw'?'server':t==='tm'?'endpoint':'origin');
  S=fresh();struct='';outs();log('',`Switched to Azure ${d.name}`);
  for(let i=0;i<Math.round(60/0.05);i++)step(.05); // warm start so it opens mid-use
  refresh();
}
$('tabs').innerHTML=Object.entries(T).map(([k,v])=>`<button data-t="${k}" aria-pressed="false">${v.name}<small>${v.tag}</small></button>`).join('');
$('tabs').onclick=e=>{const b=e.target.closest('button');if(b&&b.dataset.t!==type)setType(b.dataset.t)};
['rate','clients','interval','thresh','speed','mode','api','aff','sens','tmm','ttl'].forEach(id=>$(id).addEventListener('input',()=>{outs();
  if(['mode','aff','tmm','sens'].includes(id)){log('w',`Rule updated: ${ruleLabel(cfg())}`);S.cl.forEach(c=>{c.cookie={}})}
  if(id==='interval')S.nextProbe=Math.min(S.nextProbe,S.t+cfg().interval);refresh()}));
$('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?'Resume':'Pause'};
$('addB').onclick=()=>{let b;
  if(type==='lb'){if(S.bs.length<8)b=vm(S.nid++)}
  else if(type==='agw'){if(S.bs.length<8){const api=S.bs.filter(x=>x.group==='pool-api').length<S.bs.filter(x=>x.group==='pool-web').length;const n=S.nid++;b=api?mk('api-'+n,'10.0.3.'+(3+n),'pool-api',{gi:1}):mk('web-'+n,'10.0.2.'+(3+n),'pool-web',{gi:0})}}
  else{const r=Object.keys(REG).find(r=>!S.bs.some(x=>x.name===r));if(r)b=region(r,Object.keys(REG).indexOf(r))}
  if(!b){log('w','Backend limit reached for this demo');return}
  S.bs.push(b);log('g',`${b.name} added (${b.group})`);refresh()};
$('outage').onclick=()=>{log('e',T[type].outage+' simulated');
  S.bs.filter(b=>b.running&&(type==='lb'?b.group==='Zone 1':type==='agw'?b.group==='pool-web':b.name==='eastus')).forEach(stop);refresh()};
$('appFail').onclick=()=>{const b=S.bs.find(b=>b.running&&b.app&&b.up);if(!b)return;b.app=false;log('w',`${b.name}: app now returns 503`);refresh()};
$('recover').onclick=()=>{S.bs.forEach(b=>{b.running=true;b.app=true});log('g','All backends running and fixed; waiting for next probe');refresh()};
$('reset').onclick=()=>{S.bs.forEach(b=>{b.total=0;b.hits=[]});S.fail=0;log('','Counters reset');refresh()};
$('pool').addEventListener('click',e=>{const el=e.target.closest('button');if(!el)return;const b=S.bs[+el.dataset.i];if(!b)return;
  if(el.dataset.a==='pow'){if(b.running)stop(b);else{b.running=true;log('g',`${b.name} started; waiting for probe`)}}
  else if(el.dataset.a==='app'){b.app=!b.app;log(b.app?'g':'w',`${b.name}: app ${b.app?'fixed':'now returns 503'}`)}
  else if(el.dataset.a==='del'){S.flows=S.flows.filter(f=>f.b!==b);S.pk=S.pk.filter(p=>p.b!==b);S.probes=S.probes.filter(p=>p.b!==b);S.bs.splice(+el.dataset.i,1);log('w',`${b.name} removed`)}
  refresh()});
$('pool').addEventListener('change',e=>{const el=e.target;if(el.tagName!=='INPUT')return;const b=S.bs[+el.dataset.i];if(!b)return;
  let v=Math.round(+el.value);if(!isFinite(v))v=el.dataset.a==='w'?100:1;v=Math.max(el.dataset.a==='w'?0:1,Math.min(1000,v));el.value=v;b[el.dataset.a]=v;
  log('w',`${b.name} ${el.dataset.a==='w'?'weight':'priority'} = ${v}`);refresh()});

/* loop */
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;let tick=0;
function frame(now){
  const dt=Math.min(.1,(now-last)/1000);last=now;
  if(!paused){let r=dt*cfg().speed;while(r>0){const h=Math.min(r,.05);step(h);r-=h}
    tick+=dt;if(tick>.4){tick=0;refresh()}
    if(!reduce)drawDyn()}
  requestAnimationFrame(frame);
}
ro=new ResizeObserver(()=>{drawStatic();drawDyn()});ro.observe(fig);
setType('lb');requestAnimationFrame(frame);
})();

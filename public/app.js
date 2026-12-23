'use strict';
const $=id=>document.getElementById(id);const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};const selected=new Set(),cards=new Map();let state=null,authId=null,proxyId=null,chatId=null,settingsDirty=false,settingsLoaded=false,seenEvent=0,clearBefore=0,first=true,busy=false,notify=false;
const say=(message,error=false)=>{$('notice').textContent=message;$('notice').className=error?'error':'';};
async function api(route,method='GET',body){const controller=new AbortController();
 const timeout=setTimeout(()=>controller.abort(),route.startsWith('/vpn/')||route==='/bots/start-selected'?45000:12000);
 try{
 const r=await fetch('/api'+route,{method,headers:{'x-dashboard-request':'1',...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',signal:controller.signal});let result;try{result=await r.json();}catch{throw Error('Dashboard connection failed.');}if(!r.ok)throw Error(result.error||'Request failed.');return result;
 }catch(e){
  if(controller.signal.aborted)throw Error(method==='GET'?'Dashboard timed out. Refreshing…':'Request timed out. Check the result before trying again.');
  throw e;
 }finally{clearTimeout(timeout);}
}
const account=id=>state?.accounts.find(a=>a.id===id);const url=(id,action='')=>'/accounts/'+encodeURIComponent(id)+(action?'/'+action:'');const button=(title,fn,cls)=>{const b=el('button',title,cls);b.type='button';b.addEventListener('click',()=>act(fn,b));return b;};
async function act(fn,b){if(b?.disabled)return;if(b)b.disabled=true;try{await fn();await refresh();}catch(e){say(e.message,true);}finally{if(b)b.disabled=false;if(state)render();}}
function fmtTime(seconds){seconds=Math.max(0,Math.floor(seconds||0));const d=Math.floor(seconds/86400),h=Math.floor(seconds/3600)%24,m=Math.floor(seconds/60)%60,s=seconds%60;return (d?d+'d ':'')+(h?h+'h ':'')+(m||h||d?m+'m ':'')+s+'s';}
const val=(n,suffix='')=>n==null?'—':n+suffix;const gb=n=>(n/1073741824).toFixed(2)+' GB';const statusLabel=s=>s.replaceAll('_',' ');
let activeEdition='java';try{if(localStorage.getItem('donut-edition')==='bedrock')activeEdition='bedrock';}catch{}
function setEdition(edition){activeEdition=edition;selected.clear();try{localStorage.setItem('donut-edition',edition);}catch{}render();}
function renderEditions(accounts){for(const [edition,id,count] of [['java','editionJava','javaCount'],['bedrock','editionBedrock','bedrockCount']]){$(id).setAttribute('aria-pressed',String(activeEdition===edition));$(count).textContent=accounts.filter(a=>(a.edition||'java')===edition).length;}}
const VPN_SLOT_CAPACITY=5;
function vpnSlotStats(interfaces,accounts){return Array.from({length:5},(_,i)=>{const name='tun'+i,entry=interfaces?.find(x=>x.name===name),assigned=accounts.filter(a=>a.vpnSlot===i+1);return {slot:i+1,name,present:!!entry?.present,addresses:entry?.addresses||[],assigned:assigned.length,free:Math.max(0,VPN_SLOT_CAPACITY-assigned.length),running:assigned.filter(a=>a.status!=='STOPPED').length};});}
function renderVpn(interfaces,accounts){const stats=vpnSlotStats(interfaces,accounts);$('vpnFreeSummary').textContent=stats.filter(s=>s.present&&s.free>0).length+' route-ready VPN slots with room / 5 total · '+stats.filter(s=>s.present&&s.free===0).length+' full · '+stats.filter(s=>!s.present).length+' not detected';const rows=stats.map(s=>{const row=el('div',undefined,'vpn-slot'),head=el('div',undefined,'row');head.append(el('strong','VPN '+s.slot+' / dmvpn'+s.slot),el('span',s.assigned>VPN_SLOT_CAPACITY?'Over capacity':!s.present?'Not detected':s.free===0?'Full':s.assigned?'Available':'Free (unassigned)','pill '+(!s.present?'offline':s.assigned?'wait':'online')));row.append(head,button('Manage VPN '+s.slot,()=>openVpnManage(s.slot)),el('p',s.addresses.length?'Tunnel address: '+s.addresses.join(' · '):'No local tunnel address','muted'),el('p',s.assigned+'/5 assigned · '+s.free+' free · '+s.running+' running/waiting profiles','muted'));return row;});$('vpnSlots').replaceChildren(...rows);}
function renderVpnSlotOptions(select,a,keepDraft=false){const stats=vpnSlotStats(state?.vpnInterfaces,state?.accounts||[]),draft=select.value;select.options[0].textContent='No assigned slot';select.options[0].disabled=false;for(const s of stats){const option=select.options[s.slot];option.textContent='VPN '+s.slot+' — '+s.assigned+'/5 assigned · '+s.free+' free'+(s.present?'':' · not detected');option.disabled=s.free===0&&a.vpnSlot!==s.slot;}const value=keepDraft?draft:String(a.vpnSlot||0);select.value=value;}

function visible(a){if((a.edition||'java')!==activeEdition)return false;const query=$('search').value.trim().toLowerCase(),filter=$('filter').value;return (!query||[a.name,a.email,a.edition||'java',a.player||a.signIn.player||''].some(t=>t.toLowerCase().includes(query)))&&(filter==='ALL'||a.status===filter);}
function makeCard(a){const id=a.id,root=el('article',undefined,'bot-card');const header=el('div',undefined,'row');const title=el('h3');const status=el('span',undefined,'pill');header.append(title,status);const detail=el('p',undefined,'muted detail');const sign=el('p',undefined,'muted');const grid=el('div',undefined,'statgrid');const cells={};for(const [k,label] of Object.entries({ping:'Ping',health:'Health / hunger',uptime:'Online this run',online:'Total online',offline:'Total offline',chunks:a.edition==='bedrock'?'Chunk packets received':'Loaded chunk columns',connections:'Connections / drops',retries:'Reconnect attempts (this run)',moves:'Corrections / deaths'})){const wrap=el('div');const v=el('b','—');wrap.append(el('small',label),v);grid.append(wrap);cells[k]=v;}
 const dist=el('div',undefined,'distance');const dlabel=el('label','Requested render distance (chunks)');const input=el('input');input.type='number';input.min=2;input.max=32;input.step=1;input.value=a.viewDistance;dlabel.append(input);let dirty=false;input.addEventListener('input',()=>dirty=true);const save=button('Apply',async()=>{const n=Number(input.value);if(!Number.isInteger(n)||n<2||n>32)throw Error('Choose 2–32 chunks.');const r=await api(url(id),'PATCH',{viewDistance:n});dirty=false;say(r.applied?'View distance saved.':'Saved; will apply on next spawn.');},'primary');dist.append(dlabel,save);
 const recovery=el('details',undefined,'recovery-settings');recovery.append(el('summary','Auto recovery & reconnect'));const homeLabel=el('label','Home command (blank = disabled)'),home=el('input');home.type='text';home.maxLength=256;home.placeholder='/home afk';home.value=a.homeCommand||'';home.autocomplete='off';homeLabel.append(home);const delayLabel=el('p','Command delay after spawn: 23–30 seconds (random)','muted');
 const recStatus=el('p',undefined,'muted');
 const protection=el('p',undefined,'maintenance-state');
 protection.setAttribute('role','status');
 protection.hidden=true;
 let recoveryDirty=false;
 home.addEventListener('input',()=>{recoveryDirty=true;});
 const saveRecovery=button('Save recovery settings',async()=>{
  await api(url(id),'PATCH',{homeCommand:home.value.trim()});
  recoveryDirty=false;
  say('Recovery settings saved.');
 },'primary');
 const farmActions=el('div',undefined,'row');
 const remember=button('Mark AFK spot',async()=>{
  if(!confirm('Is this bot at the correct farm now? Recovery will check this spot until you clear it, change the home or stop the bot.'))return;
  await api(url(id,'farm'),'POST',{action:'mark'});say('AFK spot marked for this run.');
 });
 const clearFarm=button('Clear mark',async()=>{await api(url(id,'farm'),'POST',{action:'clear'});say('AFK mark cleared.');});
 const retryFarm=button('Check home now',async()=>{await api(url(id,'farm'),'POST',{action:'retry'});say('Checking the saved destination.');});
 farmActions.append(remember,clearFarm,retryFarm);
 recovery.append(homeLabel,delayLabel,el('p','Use a direct command such as /home 3. Recovery continues through silent maintenance. If a selector opens, choose the destination manually. For a stricter check, mark the spot once while the bot is at the farm. The mark lasts until Stop or a home change.','muted'),saveRecovery,farmActions,recStatus);

 const sim=el('p',undefined,'sim');const lastDrop=el('p',undefined,'muted');const autoFix=el('p',undefined,'bedrock-repair');autoFix.hidden=true;const options=el('div',undefined,'row');const selLabel=el('label',undefined,'check'),sel=el('input');sel.type='checkbox';sel.addEventListener('change',()=>sel.checked?selected.add(id):selected.delete(id));selLabel.append(sel,document.createTextNode('Select'));const sneakLabel=el('label',undefined,'check'),sneak=el('input');sneak.type='checkbox';sneak.addEventListener('change',()=>act(async()=>{try{await api(url(id),'PATCH',{sneak:sneak.checked});}catch(e){sneak.checked=!sneak.checked;throw e;}}));sneakLabel.append(sneak,document.createTextNode('Hold sneak'));const inputLabel=el('label',undefined,'check'),bedInput=el('input');bedInput.type='checkbox';bedInput.addEventListener('change',()=>act(async()=>{try{await api(url(id),'PATCH',{bedrockInput:bedInput.checked});}catch(e){bedInput.checked=!bedInput.checked;throw e;}}));inputLabel.append(bedInput,document.createTextNode('Experimental stationary input (1.26.60)'));options.append(selLabel,sneakLabel,inputLabel);
 const vpnPlan=el('div',undefined,'vpn-plan');const vpnLabel=el('label','Required VPN slot'),vpnSelect=el('select');for(let i=0;i<=5;i++){const option=el('option',i?'VPN '+i:'No assigned slot');option.value=String(i);vpnSelect.append(option);}vpnLabel.append(vpnSelect);let vpnDirty=false;vpnSelect.addEventListener('change',()=>vpnDirty=true);const vpnSave=button('Save slot',async()=>{await api(url(id),'PATCH',{vpnSlot:Number(vpnSelect.value)||null});vpnDirty=false;say('VPN selection saved. The selected isolated worker will handle the connection.');});vpnPlan.append(vpnLabel,vpnSave,el('p','Start requires the selected isolated VPN worker and a verified route to your approved server.','muted'));
 const actions=el('div',undefined,'bot-actions');const start=button('Start',()=>api(url(id,'start'),'POST',{}),'primary');const stop=button('Stop',()=>api(url(id,'stop'),'POST',{}));const login=button('Microsoft sign-in',async()=>{const a=account(id);if(!a.signIn.busy&&a.status==='STOPPED'&&a.signIn.status!=='SIGNED_IN')await api(url(id,'sign-in'),'POST',{});openAuth(id);});const chat=button('Open chat',()=>openChat(id),'chat-action');const menu=button('Game menu',()=>openGameMenu(id));const playerView=button('Player view',()=>openPlayerView(id),'view-action');const proxy=button('Proxy',()=>openProxy(id));const rename=button('Rename',async()=>{const n=prompt('Profile name',account(id).name);if(n!==null)await api(url(id),'PATCH',{name:n});});const remove=button('Delete',async()=>{if(confirm('Delete this profile? Its private authentication cache remains on the host.')){await api(url(id),'DELETE',{});selected.delete(id);}},'danger');actions.append(chat,menu,playerView,start,stop,login,proxy,rename,remove);root.append(header,detail,sign,grid,dist,sim,lastDrop,autoFix,protection,recovery,vpnPlan,options,actions);$('accounts').append(root);
 return {root,update(a){vpnPlan.hidden=!!state?.lanMode;renderVpnSlotOptions(vpnSelect,a,vpnDirty);title.textContent=a.name;status.textContent=statusLabel(a.status);status.className='pill '+(a.status==='ONLINE'?'online':a.status==='STOPPED'?'offline':'wait');const bedrock=a.edition==='bedrock';detail.textContent=(bedrock?'BEDROCK':'JAVA')+' · '+a.email+' · '+(state?.lanMode?'Local network':a.proxy?'SOCKS5 configured':'Isolated VPN worker');sign.textContent=(a.player||a.signIn.player?(bedrock?'Xbox gamertag: ':'Minecraft IGN: ')+(a.player||a.signIn.player):a.status==='ONLINE'?(bedrock?'Xbox gamertag: awaiting profile':'Minecraft IGN: awaiting profile'):'Sign-in: '+statusLabel(a.signIn.status))+(a.retryAt?' · Retry in '+Math.max(0,Math.ceil((a.retryAt-(state.now||Date.now()))/1000))+'s':'');const s=a.stats;cells.ping.textContent=val(s.ping,' ms');cells.health.textContent=val(s.health)+' / '+val(s.food);cells.uptime.textContent=s.firstStartedAt==null?'—':fmtTime((s.runOnlineMs??s.onlineMs??0)/1000);cells.connections.textContent=s.connections+' / '+s.disconnects;cells.retries.textContent=s.runRetries+' / '+(a.reconnectLimit===-1?'Unlimited':a.reconnectLimit);const nextHome=s.homeNextAt!=null?Math.max(0,Math.ceil((s.homeNextAt-(state.now||Date.now()))/1000)):null;
 autoFix.hidden=!bedrock||!s.bedrockAutoFix;autoFix.textContent=autoFix.hidden?'':'Bedrock AutoFix · '+s.bedrockAutoFix;
 remember.disabled=retryFarm.disabled=a.status!=='ONLINE'||!a.homeCommand||recoveryDirty;
 clearFarm.hidden=!s.farmMarked&&!s.farmLearned;
 clearFarm.textContent=s.farmLearned?'Clear learned spot':'Clear mark';
 remember.textContent=s.farmMarked?'Replace AFK mark':'Mark AFK spot';
 protection.hidden=!s.maintenancePending&&!['attention','menu'].includes(s.homePhase);
 protection.textContent=(s.maintenancePending?'Home recovery · ':'')+(s.recoveryStatus||'')+(nextHome!=null?' Next check in '+nextHome+'s':'');
 recStatus.textContent=(s.farmMarked?'AFK spot marked · ':s.farmLearned?'AFK spot learned · ':'')+(s.homeMisses?'Unconfirmed attempts '+s.homeMisses+' · ':'')+(s.homeRetries?'Home retries '+s.homeRetries+' · ':'')+(a.homeCommand&&s.recoveryStatus==='Disabled'?'Saved; waiting for next connection':s.recoveryStatus);if(!recoveryDirty&&!recovery.contains(document.activeElement)){home.value=a.homeCommand||'';}cells.online.textContent=s.firstStartedAt==null?'—':fmtTime(s.onlineMs/1000);cells.offline.textContent=s.offlineMs==null?'—':fmtTime(s.offlineMs/1000);cells.chunks.textContent=val(bedrock?s.receivedChunks:s.loadedChunks);cells.moves.textContent=s.teleports+' / '+s.deaths;lastDrop.hidden=!s.lastDisconnect;lastDrop.textContent=s.lastDisconnect?'Last disconnect: '+s.lastDisconnect:'';if(!dirty&&document.activeElement!==input)input.value=a.viewDistance;sim.textContent='Saved '+a.viewDistance+' chunks · '+(a.viewWrite||'Client')+' '+val(a.sentViewDistance,' chunks')+' · Server reports '+(a.serverViewDistance==null?'unknown':a.serverViewDistance+' chunks')+(s.afkArea?' · '+s.afkArea.ready+' columns at player height · Farthest '+(s.afkArea.ready?s.afkArea.extent+' chunks':'pending'):'')+(bedrock?' · '+(a.bedrockInput?'Stationary input':'Head control only')+(s.inputRate==null?'':' · '+s.inputRate+' inputs/s'):'')+' · Simulation: '+(a.referenceSimulationDistance!=null?a.referenceSimulationDistance+' chunks (DonutSMP reference) · Reported: '+(a.simulationDistance==null?'Not reported':a.simulationDistance+' chunks'):(a.simulationDistance==null?'Not reported':a.simulationDistance+' chunks')+' (server controlled)');sel.checked=selected.has(id);sneak.checked=a.sneak;inputLabel.hidden=!bedrock;bedInput.checked=!!a.bedrockInput;bedInput.disabled=a.status!=='STOPPED'||state?.settings?.bedrock?.version!=='1.26.60';sneak.disabled=bedrock&&(!a.bedrockInput||state?.settings?.bedrock?.version!=='1.26.60');sneakLabel.hidden=false;start.disabled=a.status!=='STOPPED'||a.signIn.busy||(!state?.lanMode&&(!a.vpnSlot||!state?.vpnInterfaces?.some(v=>v.name==='tun'+(a.vpnSlot-1)&&v.present&&v.ready?.[a.edition]&&v.addresses?.length)));start.title=state?.lanMode?'Start on the permitted local network':!a.vpnSlot?'Select and save a VPN first':'Start in the selected isolated VPN worker';stop.disabled=a.status==='STOPPED'||a.status==='STOPPING';menu.disabled=!a.gameMenu||a.status!=='ONLINE';playerView.disabled=a.status!=='ONLINE';playerView.hidden=false;proxy.disabled=bedrock||a.status!=='STOPPED'||a.signIn.busy;proxy.hidden=true;remove.disabled=a.status!=='STOPPED'||a.signIn.busy;login.disabled=a.status!=='STOPPED'&&!a.signIn.busy;login.textContent=a.signIn.busy?'View sign-in':a.signIn.status==='SIGNED_IN'?'Account sign-in':'Microsoft sign-in';root.hidden=!visible(a);}};
}
function render(){if(!state)return;const {accounts,settings,resources,events}=state;renderEditions(accounts);$('navVpn').hidden=!!state.lanMode;renderVpn(state.vpnInterfaces,accounts);$('journalStatus').hidden=state.journalHealthy!==false;const ids=new Set(accounts.map(a=>a.id));for(const [id,c] of cards)if(!ids.has(id)){c.root.remove();cards.delete(id);selected.delete(id);}for(const a of accounts){if(!cards.has(a.id))cards.set(a.id,makeCard(a));cards.get(a.id).update(a);}$('emptyAccounts').hidden=accounts.some(visible);$('online').textContent=accounts.filter(a=>a.status==='ONLINE').length+' / '+accounts.length;$('waiting').textContent=accounts.filter(a=>['CONNECTING','RECONNECT_WAIT'].includes(a.status)).length+' connecting / waiting';$('cpu').textContent=val(resources.cpu,'%');$('cpuBar').value=resources.cpu||0;$('ram').textContent=gb(resources.ramUsed)+' / '+gb(resources.ramTotal);$('ramBar').value=resources.ramUsed/resources.ramTotal*100;$('uptime').textContent=fmtTime(resources.uptime);$('rss').textContent='Process: '+Math.round(resources.processRam/1048576)+' MiB';if(!settingsLoaded&&accounts.length===0)$('serverSettings').open=true;if(!settingsLoaded||!settingsDirty&&!$('settings').contains(document.activeElement)){$('host').value=settings.java.host;$('port').value=settings.java.port;$('version').value=settings.java.version;$('bedrockHost').value=settings.bedrock?.host||'127.0.0.1';$('bedrockPort').value=settings.bedrock?.port||19132;$('bedrockVersion').value=settings.bedrock?.version||'1.26.60';settingsLoaded=true;}if(first){seenEvent=Math.max(0,...events.map(e=>e.seq));first=false;}else{for(const e of events.filter(e=>e.seq>seenEvent&&e.kind==='disconnect')){say((account(e.id)?.name||'Bot')+': '+e.message);if(notify&&'Notification'in window&&Notification.permission==='granted')try{new Notification('Donut Manager',{body:(account(e.id)?.name||'Bot')+' disconnected.'});}catch{}}seenEvent=Math.max(seenEvent,0,...events.map(e=>e.seq));}const list=events.filter(e=>e.seq>clearBefore).map(e=>el('div',new Date(e.time).toLocaleTimeString()+' · '+(account(e.id)?.name||'System')+' · '+e.message,e.kind));$('events').replaceChildren(...(list.length?list:[el('div','No recent activity.')]));}
let sequence=0,stateApplied=0,menuApplied=0,focusedBot=null,menuPolling=false;
// Read just the selected bot while chat is open. A slow unrelated worker
// must not block a menu response. Ignore stale state from overlapping polls.
async function pollMenu(){
 const id=$('chatDialog').open?chatId:gameMenuId;
 if(!id||menuPolling||document.hidden)return;
 const request=++sequence;
 menuPolling=true;
 try{
  const data=await api(url(id,'menu'));
  if(request<stateApplied||id!==($('chatDialog').open?chatId:gameMenuId))return;
  const a=account(id);
  if(!a)return;
  menuApplied=request;focusedBot=id;
  a.status=data.status;
  a.gameMenu=data.gameMenu;
  if(chatId===id)chatControls();
  syncGameMenu();
 }catch{ /* The normal state poll handles worker outages. */ }
 finally{menuPolling=false;}
}
async function refresh(){if(busy)return;busy=true;try{const request=++sequence;
 const next=await api('/state');
 for(const a of next.accounts){
  const old=account(a.id);
  if(old&&a.id===focusedBot&&request<menuApplied){a.gameMenu=old.gameMenu;a.status=old.status;}
 }
 state=next;stateApplied=request;$('connection').textContent='Connected';$('connection').className='pill online';render();syncGameMenu();if($('authDialog').open)await refreshAuth();if($('chatDialog').open)await refreshChat().catch(e=>chatFeedback(e.message,true));}catch(e){$('connection').textContent='Disconnected';$('connection').className='pill offline';}finally{busy=false;}}
function openAuth(id){authId=id;$('authStatus').textContent='Requesting sign-in…';$('codeBox').hidden=true;if(!$('authDialog').open)$('authDialog').showModal();refreshAuth().catch(e=>say(e.message,true));}
async function refreshAuth(){const id=authId;if(!id)return;const r=await api(url(id,'sign-in'));if(authId!==id||!$('authDialog').open)return;$('authStatus').textContent='Status: '+statusLabel(r.status)+(r.player?' · '+r.player:'');$('codeBox').hidden=r.status!=='CODE';$('retryAuth').disabled=r.busy;if(r.status==='CODE'){$('code').textContent=r.code;$('authLink').href=r.url;}else $('code').textContent='';}
function openProxy(id){proxyId=id;const p=account(id).proxy;$('proxyEnabled').checked=!!p;$('proxyHost').value=p?.host||'';$('proxyPort').value=p?.port||1080;$('proxyUser').value='';$('proxyPass').value='';$('proxyHint').textContent=p?.authenticated?'Re-enter both credentials when saving an authenticated proxy. Empty fields remove authentication.':'';$('proxyDialog').showModal();}
let chatRequest=0,chatSignature='',chatSending=false,chatAtBottom=true;
function chatFeedback(message,error=false){const e=$('chatFeedback');e.textContent=message;e.hidden=!message;e.classList.toggle('error',error);}
function chatControls(){const a=account(chatId),online=a?.status==='ONLINE';
 const progress=a?.stats?.commandStatus||'';
 if(progress&&$('chatFeedback').textContent?.startsWith('Packet submitted locally'))chatFeedback('');
 $('commandState').textContent=progress;$('commandState').hidden=!progress;
 $('chatStatus').textContent=a?statusLabel(a.status):'UNAVAILABLE';$('chatStatus').className='pill '+(online?'online':a?.status==='STOPPED'?'offline':'wait');$('chatGameMenu').disabled=!online||!a?.gameMenu;$('chatGameMenu').textContent=a?.gameMenu?'Open game menu':'No menu received';$('chatSend').disabled=!online||chatSending;$('chatMessage').disabled=!online;$('chatMessage').placeholder=online?'Message or /command':'Bot is not online';}
function jumpLatest(){const log=$('chatLog');log.scrollTop=log.scrollHeight;chatAtBottom=true;$('chatLatest').hidden=true;}
function openChat(id){chatId=id;chatRequest++;chatSignature='';chatSending=false;chatAtBottom=true;$('chatTitle').textContent=account(id).name+' / Chat';$('chatCount').textContent='0 messages';$('chatLog').replaceChildren(el('div','Loading chat…','chat-empty'));$('chatMessage').value='';chatFeedback('');chatControls();$('chatLatest').hidden=true;$('chatDialog').showModal();refreshChat().catch(e=>chatFeedback(e.message,true));}
async function refreshChat(){const id=chatId;if(!id)return;const request=++chatRequest;chatControls();const r=await api(url(id,'chat'));if(id!==chatId||request!==chatRequest||!$('chatDialog').open)return;const log=$('chatLog'),signature=JSON.stringify(r.messages.map(m=>[m.seq,m.time,m.kind,m.message]));const hidden=account(id)?.stats?.hiddenDeaths||0;$('chatCount').textContent=r.messages.length+' messages'+(hidden?' · '+hidden+' death notices hidden':'');if(signature===chatSignature)return;const oldTop=log.scrollTop,oldHeight=log.scrollHeight,anchor=[...log.children].find(n=>n.dataset.seq&&n.offsetTop+n.offsetHeight>oldTop),anchorOffset=anchor?anchor.offsetTop-oldTop:0;chatSignature=signature;const rows=r.messages.map(m=>{const row=el('div',undefined,'chat-row '+(['outgoing','retry'].includes(m.kind)?'outgoing':'incoming'));row.dataset.seq=String(m.seq);const time=el('time',new Date(m.time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}),'chat-time');const message=el('div',undefined,'chat-content');if(m.kind==='outgoing'||m.kind==='retry')message.append(el('span',m.kind==='retry'?'AUTOFIX · MENU RETRY':'YOU · SENT LOCALLY','chat-direction'));message.append(el('div',m.message,'chat-text'));row.append(time,message);return row;});log.replaceChildren(...(rows.length?rows:[el('div','No messages yet. Messages from this bot will appear here.','chat-empty')]));if(chatAtBottom)jumpLatest();else{const next=anchor&&rows.find(n=>n.dataset.seq===anchor.dataset.seq);log.scrollTop=next?Math.max(0,next.offsetTop-anchorOffset):Math.max(0,oldTop+log.scrollHeight-oldHeight);$('chatLatest').hidden=false;}}
$('chatLog').addEventListener('scroll',()=>{const l=$('chatLog');chatAtBottom=l.scrollHeight-l.scrollTop-l.clientHeight<50;$('chatLatest').hidden=chatAtBottom;});$('chatLatest').addEventListener('click',jumpLatest);$('chatDialog').addEventListener('close',()=>{chatRequest++;chatId=null;chatSignature='';chatFeedback('');});

let manageSlot=0;
async function refreshVpnManage(){const slot=manageSlot;if(!slot)return;const r=await api('/vpn/admin');if(slot!==manageSlot)return;const info=r.slots.find(s=>s.slot===slot);const tunnel=info.tunnelState||'unreported',routeReady=!!state?.vpnInterfaces?.[slot-1]?.present; $('vpnManageStatus').textContent=(info.configured?'Configuration saved':'No configuration uploaded')+' · Worker: '+info.state+' · OpenVPN: '+tunnel+' · Route: '+(routeReady?'ready':'not ready')+(r.targets.java?' · Server approved: '+r.targets.java.host+' ('+(r.targets.java.addresses||[r.targets.java.host]).join(', ')+')':' · Save server settings first');$('vpnConnect').disabled=!info.configured||!r.targets.java||info.state==='activating'||tunnel==='activating'||(info.state==='active'&&routeReady&&['active','unreported'].includes(tunnel));$('vpnDisconnect').disabled=info.state==='inactive'&&['inactive','unreported'].includes(tunnel)&&['inactive','unreported',undefined].includes(info.networkState);}
async function openVpnManage(slot){manageSlot=slot;$('vpnUploadForm').reset();$('vpnManageTitle').textContent='OpenVPN '+slot;$('vpnManageStatus').textContent='Loading configuration…';$('vpnConnect').disabled=true;$('vpnDisconnect').disabled=true;$('vpnManageDialog').showModal();try{await refreshVpnManage();}catch(e){$('vpnManageStatus').textContent=e.message;}}
$('copyServerIp').addEventListener('click',()=>{$('bedrockHost').value=$('host').value;settingsDirty=true;});
$('vpnManageDialog').addEventListener('close',()=>{manageSlot=0;$('vpnUploadForm').reset();});
$('vpnUploadForm').addEventListener('submit',e=>{e.preventDefault();act(async()=>{const slot=manageSlot,file=$('vpnFile').files[0];if(!slot||!file||file.size>48000)throw Error('Choose a VPN profile smaller than 48 KB.');await api('/vpn/'+slot+'/upload','POST',{profile:await file.text(),username:$('vpnUsername').value,password:$('vpnPassword').value});$('vpnUploadForm').reset();say('VPN configuration saved. Connect when ready.');await refreshVpnManage();},$('vpnUpload'));});
$('vpnConnect').addEventListener('click',()=>act(async()=>{await api('/vpn/'+manageSlot+'/connect','POST',{});say('Connection requested. Refresh status until route-ready.');await refreshVpnManage();},$('vpnConnect')));
$('vpnDisconnect').addEventListener('click',()=>act(async()=>{if(!confirm('Disconnect this VPN and stop its assigned bots?'))return;await api('/vpn/'+manageSlot+'/disconnect','POST',{});say('Disconnect requested. Refresh status to confirm.');await refreshVpnManage();},$('vpnDisconnect')));
$('vpnRefresh').addEventListener('click',()=>act(refreshVpnManage,$('vpnRefresh')));
for(const b of document.querySelectorAll('[data-close]'))b.addEventListener('click',()=>$(b.dataset.close).close());$('settings').addEventListener('input',()=>settingsDirty=true);$('settings').addEventListener('submit',e=>{e.preventDefault();act(async()=>{await api('/settings','PUT',{java:{host:$('host').value,port:Number($('port').value),version:$('version').value.trim()},bedrock:{host:$('bedrockHost').value,port:Number($('bedrockPort').value),version:$('bedrockVersion').value},autoReconnect:true,owned:$('ownedServer').checked});settingsDirty=false;say(state?.lanMode?'Local server settings saved.':'Authorized server settings saved. Connect your VPN slots next.');});});$('editionJava').addEventListener('click',()=>setEdition('java'));$('editionBedrock').addEventListener('click',()=>setEdition('bedrock'));$('search').addEventListener('input',render);$('filter').addEventListener('change',render);$('selectAll').addEventListener('click',()=>{for(const a of state?.accounts||[])if(visible(a))selected.add(a.id);render();});$('startSelected').addEventListener('click',()=>act(async()=>{const ids=(state?.accounts||[]).filter(a=>visible(a)&&selected.has(a.id)).map(a=>a.id);if(!ids.length)throw Error('Select at least one visible profile.');const r=await api('/bots/start-selected','POST',{ids});const failures=r.results.filter(x=>!x.ok);say(failures.length?failures.length+' profile(s) could not start: '+failures[0].error:'Start requests sent.',!!failures.length);},$('startSelected')));$('stopAll').addEventListener('click',()=>act(async()=>{if(confirm('Stop all Java and Bedrock bots and scheduled reconnects?'))await api('/bots/stop-all','POST',{});},$('stopAll')));$('add').addEventListener('click',()=>{$('edition').value=activeEdition;$('addDialog').showModal();});$('addForm').addEventListener('submit',e=>{e.preventDefault();act(async()=>{const r=await api('/accounts','POST',{name:$('name').value,email:$('email').value,edition:$('edition').value});const addedEdition=$('edition').value;$('addDialog').close();$('addForm').reset();setEdition(addedEdition);openAuth(r.id);});});$('retryAuth').addEventListener('click',()=>act(()=>api(url(authId,'sign-in'),'POST',{}),$('retryAuth')));$('copyCode').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('code').textContent);say('Device code copied.');}catch{say('Select and copy the displayed code manually.',true);}});$('proxyForm').addEventListener('submit',e=>{e.preventDefault();act(async()=>{await api(url(proxyId),'PATCH',{proxy:$('proxyEnabled').checked?{host:$('proxyHost').value,port:Number($('proxyPort').value),username:$('proxyUser').value,password:$('proxyPass').value}:null});$('proxyPass').value='';$('proxyUser').value='';$('proxyDialog').close();say('Proxy preference saved.');});});$('proxyDialog').addEventListener('close',()=>{$('proxyPass').value='';$('proxyUser').value='';});$('chatForm').addEventListener('submit',async e=>{e.preventDefault();const id=chatId,input=$('chatMessage'),message=input.value.trim();if(!id||!message||chatSending||account(id)?.status!=='ONLINE')return;chatSending=true;chatControls();chatFeedback('');try{const r=await api(url(id,'chat'),'POST',{message});if(chatId!==id)return;if(input.value.trim()===message)input.value='';chatFeedback(r.status==='submitted'?'Packet submitted locally ('+(r.transportObserved?'RakNet · ':'')+r.packet+'). Await server response.':'No packet write observed. Check server chat and Activity; do not blindly resend.',r.status!=='submitted');chatAtBottom=true;void pollMenu();void refreshChat().catch(e=>{if(chatId===id)chatFeedback(e.message,true);});}catch(e){if(chatId===id)chatFeedback(e.message,true);}finally{if(chatId===id){chatSending=false;chatControls();}}});$('clear').addEventListener('click',()=>{clearBefore=seenEvent;render();});$('notifications').addEventListener('click',async()=>{if(!('Notification'in window)){say('Notifications unavailable in this browser.',true);return;}try{notify=(await Notification.requestPermission())==='granted';say(notify?'Notifications enabled while dashboard is open.':'Notification permission not granted.',!notify);}catch{say('Notifications unavailable in this browser.',true);}});refresh();setInterval(refresh,1500);setInterval(pollMenu,450);

let viewId=null,viewTimer=null,viewEpoch=0,viewAbort=null,worldRenderer=null;
let worldCanvas=$('worldCanvas'),dragView=null,viewRecovery=null;
let headEdit=null;
const angles=h=>'Yaw '+Math.round(h.yaw)+'° · Pitch '+Math.round(h.pitch)+'°';
function initHead(id){
 const a=account(id);
 headEdit={id,target:a?.head||a?.currentHead||null,writes:Promise.resolve(),rev:0};
 $('headStatus').textContent=a?.head?'Saved · '+angles(a.head):a?.currentHead?angles(a.currentHead):'Follow server';
}
function turnHead(key){
 const edit=headEdit,id=viewId;
 if(!id||edit?.id!==id||!$('viewDialog').open)return;
 const a=account(id),frame=worldRenderer?.last;
 const origin=edit.target||a?.currentHead||(frame&&{yaw:180-frame.yaw*180/Math.PI,pitch:-frame.pitch*180/Math.PI});
 if(key!=='Clear'&&(!origin||![origin.yaw,origin.pitch].every(Number.isFinite))){
  $('headStatus').textContent='Waiting for the player direction…';return;
 }
 const yaw=origin?.yaw+(key==='Left'?-15:key==='Right'?15:0);
 const head=key==='Clear'?null:{
  yaw:((yaw+180)%360+360)%360-180,
  pitch:key==='Level'?0:Math.max(-90,Math.min(90,origin.pitch+(key==='Up'?-10:key==='Down'?10:0)))
 };
 const rev=++edit.rev;
 edit.target=head;
 $('headStatus').textContent=head?'Saving · '+angles(head):'Clearing…';
 if(worldRenderer){worldRenderer.yawOffset=worldRenderer.pitchOffset=0;queueViewDraw();}
 // Serialize absolute directions, including rapid taps on a phone. Keep the
 // address of the profile that was selected when the button was pressed.
 edit.writes=edit.writes.then(async()=>{
  if(rev!==edit.rev)return;
  try{
   const r=await api(url(id),'PATCH',{head});
   const profile=account(id);if(profile)profile.head=head;
   if(edit!==headEdit||rev!==edit.rev)return;
   $('headStatus').textContent=!head?'Follow server':r.applied===false?'Saved · pending player update':'Saved · '+angles(head);
  }catch(e){
   if(edit!==headEdit||rev!==edit.rev)return;
   edit.target=account(id)?.head||null;
   $('headStatus').textContent='Save unconfirmed. '+e.message;
  }
 });
}
for(const key of ['Left','Up','Level','Down','Right','Clear'])$('head'+key).addEventListener('click',()=>turnHead(key));
window.addEventListener('keydown',e=>{
 if(!$('viewDialog').open||e.altKey||e.ctrlKey||e.metaKey||e.repeat||/^(SELECT|INPUT|TEXTAREA)$/i.test(e.target?.tagName))return;
 if(/^Arrow(Left|Up|Right|Down)$/.test(e.key)){e.preventDefault();turnHead(e.key.slice(5));}
});
function openPlayerView(id){
 viewId=id;initHead(id);
 $('viewTitle').textContent=(account(id)?.player||account(id)?.name||'Bot')+' / Player view';
 $('viewDialog').showModal();startWorldViewer();
}
function stopWorldViewer(){
 viewEpoch++;clearTimeout(viewTimer);viewAbort?.abort();dragView=null;
 const old=worldRenderer;worldRenderer=null;
 try{old?.dispose();}catch{/* A lost context can no longer free WebGL objects. */}
}
function replaceViewCanvas(){
 // Once a canvas has had WebGL, getContext('2d') on it will always fail.
 if(!worldCanvas.cloneNode)return;
 const next=worldCanvas.cloneNode(false);
 worldCanvas.replaceWith(next);worldCanvas=next;bindViewCanvas(next);
}
function startWorldViewer(){
 const retryGPU=viewRecovery?.cpu;
 stopWorldViewer();
 if(retryGPU)replaceViewCanvas();
 viewRecovery={began:performance.now(),cpu:false,failures:0,smallUntil:0,previewUntil:0};
 $('viewStatus').textContent='Loading nearby blocks…';
 $('viewMode').textContent=account(viewId)?.edition==='bedrock'?'BEDROCK':'JAVA';
 $('viewTime').textContent='';$('viewDialog').classList.remove('has-frame');
 startViewRenderer();
}
function startViewRenderer(){
 if(!$('viewDialog').open||!viewId)return;
 const epoch=viewEpoch;
 viewAbort=new AbortController();
 try{
  worldRenderer=new VanillaView.Renderer(worldCanvas,viewAbort.signal,viewRecovery.cpu);
  worldRenderer.yawOffset=viewRecovery.yaw||0;worldRenderer.pitchOffset=viewRecovery.pitch||0;
  pollPlayerView(epoch,viewRecovery.began);
 }catch{
  recoverGraphics();
 }
}
function recoverGraphics(){
 if(!$('viewDialog').open||!viewId)return;
 const r=viewRecovery;
 if(worldRenderer){r.yaw=worldRenderer.yawOffset;r.pitch=worldRenderer.pitchOffset;}
 const wait=r.cpu?Math.min(8000,500*2**Math.min(4,r.failures++)):0;
 stopWorldViewer();
 r.cpu=true;replaceViewCanvas();
 $('viewDialog').classList.remove('has-frame');
 $('viewStatus').textContent=wait?'AutoFix · restarting the viewer…':'AutoFix · switching to CPU rendering…';
 const epoch=viewEpoch;
 if(wait)viewTimer=setTimeout(()=>{if(epoch===viewEpoch)startViewRenderer();},wait);
 else startViewRenderer();
}
async function pollPlayerView(epoch,began){
 const current=()=>epoch===viewEpoch&&$('viewDialog').open;
 if(!current())return;
 const renderer=worldRenderer,r=viewRecovery,desired=Number($('viewRange').value)||16;
 const radius=(renderer.last||r.tryWide)&&!r.nearOnly&&Date.now()>=r.smallUntil?desired:16;
 const bundled=Date.now()>=r.previewUntil;
 if(desired>32)r.tryWide=true;
 let next=550;
 try{
  const query='?radius='+radius+(bundled?'&bundle=1&have='+renderer.have():'');
  const response=await fetch('/api'+url(viewId,'view')+query,{cache:'no-store',headers:{'x-dashboard-request':'1'},signal:AbortSignal.any([viewAbort.signal,AbortSignal.timeout(10000)])});
  const frame=await response.json();
  if(!current())return;
  if(!response.ok)throw Error(frame.error||'Could not load the player view.');
  if(!frame.known&&!frame.far?.sampled){
   $('viewStatus').textContent=frame.passiveView?'Passive view · waiting for server terrain…':'Waiting for nearby chunks…';
   next=frame.passiveView?1500:500;return;
  }
  if(!Array.isArray(frame.palette)||frame.palette.length>4096||!Array.isArray(frame.cells)||
     frame.n!==2*Math.min(32,radius)+1||frame.h!==32||frame.cells.length!==frame.n*frame.n*frame.h||
     !Array.isArray(frame.eye)||frame.eye.length!==3||!frame.eye.every(Number.isFinite))throw Error('Incomplete terrain frame.');
  try{
   await renderer.frame(frame);
  }catch(error){
   if(!current())return;
   if(error?.code==='PACK_MISS'){
    renderer.packKey='';throw error;
   }
   if(!renderer.software){recoverGraphics();return;}
   if(!frame.packKey){
    if(r.failures>=1){recoverGraphics();return;}
    throw error;
   }
   // A malformed texture pack must not stop the terrain. Retry the current
   // data immediately with previews, then request a fresh pack later.
   r.previewUntil=Date.now()+20000;
   renderer.packKey='';
   await renderer.frame({...frame,assets:undefined,packKey:''});
  }
  if(!current())return;
  r.failures=0;
  const textured=!!renderer.packKey;
  const first=renderer.firstMs===undefined;
  if(first){
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   if(!current())return;
   renderer.firstMs=Math.round(performance.now()-began);
   $('viewDialog').classList.add('has-frame');
   $('viewTime').textContent='First frame '+(renderer.firstMs/1000).toFixed(2)+' s';
  }
  if(first&&!textured){
   renderer.previewFirst=true;
   $('viewTime').textContent='Preview '+(renderer.firstMs/1000).toFixed(2)+' s';
  }else if(textured&&renderer.previewFirst){
   renderer.previewFirst=false;
   $('viewTime').textContent+=' · Textures '+((performance.now()-began)/1000).toFixed(2)+' s';
  }
  const missing=renderer.assets?.previewCount||0;
  const quality=!textured?(frame.preparing?'Preview · loading vanilla textures':'Terrain preview'):missing?'Vanilla + '+missing+' fallback textures':'Vanilla textures';
  $('viewMode').textContent=(frame.edition==='bedrock'?'BEDROCK ':'JAVA ')+(frame.protocol||frame.version);
  const loaded=Math.round(100*frame.known/frame.cells.length);
  const info=renderer.detail,fix=[];
  // A wider fetch cannot help if the current visible area already fits
  // inside the first frame. Resume the requested range as soon as it can.
  r.nearOnly=desired<=32&&info.reduced&&info.range<16;
  if(info.reduced)fix.push(radius>32?'full detail to '+info.range+' blocks':'nearby detail');
  else if(radius<desired&&Date.now()<r.smallUntil)fix.push('smaller request');
  if(r.cpu)fix.push('graphics recovery');
  if(frame.assetError||renderer.renewAt||r.previewUntil>Date.now())fix.push('retrying textures');
  const distance=radius>32?radius/16+' chunks requested':desired>32?'Preview · loading '+desired/16+' chunks':info.range+' blocks';
  const status=[quality,distance,loaded+(radius>32?'% near terrain':'% loaded'),renderer.software?'CPU':'WebGL'];
  if(radius>32)status.push(info.extent?'Distant terrain sampled to '+info.extent+' blocks':info.reduced?'Showing nearby blocks':'Waiting for distant terrain');
  if(radius>32&&frame.coverage)status.push(frame.coverage.columns+'/'+frame.coverage.total+' columns in view square');
  if(renderer.assets?.pack?.substitutions)status.push(renderer.assets.pack.substitutions+' alternative materials');
  if(frame.missingSections)status.push(frame.missingSections+' pending sections');
  if(frame.sentView!=null)status.push((frame.viewWrite||'Client')+' '+frame.sentView+' chunks');
  if(frame.serverView!=null)status.push('Server reports '+frame.serverView+' chunks');
  if(frame.inputRate!=null&&frame.edition==='bedrock')status.push(frame.inputRate+' inputs/s');
  if(fix.length)status.push('AutoFix · '+fix.join(', '));
  if(frame.passiveView)status.push('Passive view');
  if(frame.decodeWarnings)status.push('Some sections unavailable');
  $('viewStatus').textContent=status.join(' · ');
  next=radius!==desired&&!r.nearOnly&&Date.now()>=r.smallUntil?15:frame.preparing?450:frame.missingSections&&!frame.passiveView&&loaded<90?700:1200;
 }catch(error){
  if(!current())return;
  // Only retry this idempotent GET. Never replay commands, clicks or logins.
  r.failures=Math.min(6,r.failures+1);
  if(radius>16)r.smallUntil=Date.now()+10000;
  if(r.failures>=2&&bundled)r.previewUntil=Date.now()+15000;
  next=Math.min(8000,500*2**(r.failures-1));
  const reason=error.name==='TimeoutError'?'Viewer request timed out':String(error.message||'Viewer request failed').slice(0,120);
  $('viewStatus').textContent=reason+' · AutoFix retry in '+next/1000+' s'+(renderer.last?' · Last frame':'');
 }finally{if(current())viewTimer=setTimeout(()=>pollPlayerView(epoch,began),next);}
}
$('viewRange').addEventListener('change',()=>{if($('viewDialog').open)startWorldViewer();});
$('viewDialog').addEventListener('close',()=>{stopWorldViewer();viewId=null;headEdit=null;});
function queueViewDraw(){
 const renderer=worldRenderer;
 if(!renderer?.last||renderer.drawPending)return;
 renderer.drawPending=true;
 requestAnimationFrame(()=>{
  renderer.drawPending=false;
  if(renderer!==worldRenderer||!$('viewDialog').open)return;
  try{renderer.draw();}catch{recoverGraphics();}
 });
}
window.addEventListener('resize',queueViewDraw);
// Only the observer camera moves. No Minecraft movement or clicks.
function bindViewCanvas(canvas){
 canvas.addEventListener('webglcontextlost',e=>{
  if(canvas!==worldCanvas||!worldRenderer||worldRenderer.software)return;
  e.preventDefault();recoverGraphics();
 });
 canvas.addEventListener('pointerdown',e=>{
  if(!worldRenderer?.last)return;
  dragView={id:e.pointerId,x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);
 });
 canvas.addEventListener('pointermove',e=>{
  if(!dragView||dragView.id!==e.pointerId||!worldRenderer)return;
  worldRenderer.yawOffset-=(e.clientX-dragView.x)*.006;
  worldRenderer.pitchOffset=Math.max(-Math.PI,Math.min(Math.PI,worldRenderer.pitchOffset+(e.clientY-dragView.y)*.006));
  dragView.x=e.clientX;dragView.y=e.clientY;queueViewDraw();
 });
 for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,()=>dragView=null);
}
bindViewCanvas(worldCanvas);
$('resetView').addEventListener('click',()=>{
 if(worldRenderer){worldRenderer.yawOffset=0;worldRenderer.pitchOffset=0;queueViewDraw();}
});

// Dedicated dashboard views; polling and saved profiles remain shared.
function dashboardPage(page){
 const accounts=page==='accounts';$('serverSettings').hidden=!accounts;$('profiles').hidden=!accounts;document.querySelector('.metrics').hidden=!accounts;$('vpnStatus').hidden=page!=='vpn';$('activity').hidden=page!=='activity';
 $('pageHeading').textContent=accounts?'Fleet overview':page==='vpn'?'VPN configuration':'Activity & alerts';
 for(const [id,key] of [['navAccounts','accounts'],['navVpn','vpn'],['navActivity','activity']])$(id).setAttribute('aria-pressed',String(page===key));
}
for(const [id,page] of [['navAccounts','accounts'],['navVpn','vpn'],['navActivity','activity']])$(id).addEventListener('click',()=>dashboardPage(page));
dashboardPage('accounts');

// Menus are server-driven, not inferred from command text. All actions are manual.
let gameMenuId=null,gameMenuSignature='',gameMenuSending=false,gameMenuEpoch=0;
const hiddenMenus=new Map();
function openGameMenu(id){const a=account(id);if(!a?.gameMenu||a.status!=='ONLINE'){say('No supported game menu is open for this bot.',true);return;}hiddenMenus.delete(id);gameMenuId=id;gameMenuSignature='';gameMenuEpoch++;$('gameMenuStatus').textContent='';if(!$('gameMenuDialog').open)$('gameMenuDialog').showModal();syncGameMenu();}
function hideGameMenu(){const a=account(gameMenuId);if(a?.gameMenu)hiddenMenus.set(a.id,a.gameMenu.token);$('gameMenuDialog').close();gameMenuId=null;gameMenuEpoch++;gameMenuSignature='';}
function syncGameMenu(){
 if(!state)return;
 const d=$('gameMenuDialog');
 if(!d.open){
  // Avoid interrupting sign-in, config forms and the viewer; open on next poll.
  if([...document.querySelectorAll('dialog[open]')].some(x=>x.id!=='chatDialog'))return;
  const candidates=state.accounts.filter(a=>a.status==='ONLINE'&&a.gameMenu&&hiddenMenus.get(a.id)!==a.gameMenu.token);
  const a=$('chatDialog').open?candidates.find(x=>x.id===chatId):candidates[0];if(a)openGameMenu(a.id);return;
 }
 const a=account(gameMenuId),m=a?.gameMenu;if(a?.status!=='ONLINE'||!m){d.close();gameMenuId=null;gameMenuEpoch++;gameMenuSignature='';return;}
 const sig=JSON.stringify([a.id,m]);if(sig===gameMenuSignature)return;gameMenuSignature=sig;
 $('gameMenuAccount').textContent=(a.player||a.name)+' · '+a.edition.toUpperCase();$('gameMenuTitle').textContent=m.title;$('gameMenuContent').textContent=m.content|| (m.fields?'Edit the server-provided settings and submit.':'Select a button or slot from the current server menu.');
 const grid=$('gameMenuItems');const inventory=['java','bedrock-container'].includes(m.kind);grid.className=m.kind==='bedrock-container'?'game-menu-grid game-menu-bedrock-grid':inventory?'game-menu-grid':'game-menu-buttons';
 if(Array.isArray(m.fields)){renderGameFields(grid,a,m);$('gameMenuClose').disabled=gameMenuSending;return;}
 const items=inventory?m.slots:(m.buttons||[]).map((name,index)=>({name,index,disabled:m.disabled?.[index]}));
 grid.replaceChildren(...items.map(item=>{const b=el('button',undefined,'game-menu-item');b.type='button';if(!item.name&&m.kind==='bedrock-container')b.classList.add('game-menu-empty-slot');b.disabled=!item.name||!!item.disabled||gameMenuSending;b.append(el('span',item.name||'·'));if(item.name&&inventory){b.append(el('small','Slot '+item.index+' · '+item.item+' ×'+item.count));for(const line of item.lore||[])b.append(el('small',line));}b.addEventListener('click',()=>submitGameMenu(a.id,m,'click',item.index));return b;}));
 $('gameMenuClose').disabled=gameMenuSending||m.allowClose===false;
}
function renderGameFields(grid,a,m){
 const fields=m.fields.map(f=>{const row=el('label',f.text,'game-form-field');let input=null;
 if(f.type==='toggle'){input=el('input');input.type='checkbox';input.checked=f.default;}
 else if(f.type==='input'){input=el('input');input.type='text';input.maxLength=1000;input.value=f.default;input.placeholder=f.placeholder;}
 else if(['dropdown','step_slider'].includes(f.type)){input=el('select');f.options.forEach((name,index)=>{const o=el('option',name);o.value=String(index);input.append(o);});input.value=String(f.default);}
 else if(f.type==='slider'){input=el('input');input.type='number';input.min=f.min;input.max=f.max;input.step=f.step;input.value=f.default;}
 if(input){input.disabled=gameMenuSending;row.append(input);}return {f,row,input};});
 const submit=el('button','Submit settings','primary');submit.type='button';submit.disabled=gameMenuSending;submit.addEventListener('click',()=>{const values=fields.map(({f,input})=>!input?null:f.type==='toggle'?input.checked:f.type==='input'?input.value:Number(input.value));submitGameMenu(a.id,m,'submit',undefined,values);});grid.replaceChildren(...fields.map(f=>f.row),submit);
}
async function submitGameMenu(id,m,action,index,values){
 if(gameMenuSending||id!==gameMenuId||account(id)?.gameMenu?.token!==m.token)return;
 gameMenuSending=true;const epoch=gameMenuEpoch;for(const b of $('gameMenuItems').querySelectorAll('button'))b.disabled=true;$('gameMenuClose').disabled=true;
 $('gameMenuStatus').textContent='Submitting action…';
 try{await api(url(id,'menu'),'POST',{token:m.token,rev:m.rev,action,index,values});if(epoch===gameMenuEpoch)$('gameMenuStatus').textContent='Submitted locally. Waiting for server response.';if(typeof pollMenu==='function')await pollMenu();else await refresh();}
 catch(e){if(epoch===gameMenuEpoch)$('gameMenuStatus').textContent=e.message;}
 finally{gameMenuSending=false;gameMenuSignature='';syncGameMenu();}
}
$('chatGameMenu').addEventListener('click',()=>{if(chatId)openGameMenu(chatId);});
$('gameMenuHide').addEventListener('click',hideGameMenu);$('gameMenuDialog').addEventListener('cancel',e=>{e.preventDefault();hideGameMenu();});$('gameMenuClose').addEventListener('click',()=>{const a=account(gameMenuId);if(a?.gameMenu)submitGameMenu(a.id,a.gameMenu,'close');});

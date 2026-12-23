'use strict';

const {reasonText} = require('./diagnostics');
const Health = require('./session-health');
const RESPONSE_MS = 60000;
const SILENT_WAITS = [30000, 60000, 120000];
// Private to a running profile. The dashboard, logs and recovery journal
// must never contain raw positions. Drop the hint on a new manual run.
const Farm=require('./farm-check');
const {lastHomes}=Farm;
const RESET_INTERVAL=15*60*1000;
const distance=(a,b)=>a&&b?Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z):null;

// Only the saved travel command is eligible. No arbitrary chat, payments,
// manual commands or button clicks are ever replayed by this controller.
function eligible(command) {
  return /^\/(?:home|homes|warp)(?: +[a-z0-9_.-]{1,64})?$/i.test(command) &&
    !/ +(delete|remove|set|create|rename|confirm|buy|sell)$/i.test(command);
}

const smallCaps = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡxʏᴢ';
function classify(value) {
  const raw = reasonText(value).normalize('NFKC').toLowerCase()
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡʏᴢ]/g, c=>'abcdefghijklmnopqrstuvwxyz'[smallCaps.indexOf(c)])
    .replace(/[_\s]+/g,' ').trim();
  // System relays sometimes include player messages. Reject obvious chat prefixes.
  if (/^(?:\[[^\]]{1,30}\] *)?(?:<[^>]{1,25}>|[a-z0-9.]{1,20} (?:»|>|➜)|(?:from|to) )/.test(raw)) return '';
  if (/^(?!(?:server|system|error|donutsmp|maintenance):)[a-z0-9.]{1,20}: /.test(raw)) return '';
  if (/\b(?:maintenance|maintainance)\b/.test(raw)) {
    if (/\b(?:not (?:yet )?(?:over|complete|finished)|still (?:active|ongoing)|ends? in|until further notice)\b/.test(raw)) return 'blocked';
    if (/\b(?:no longer|out of|not (?:in|under)|has ended|ended|is over|is now over|completed|finished|is complete|maintenance complete|lifted|concluded|is off|back online)\b/.test(raw)) return 'open';
    if (/\b(?:starts? in|will (?:begin|start|be|enter)|scheduled for|will go|maintenance (?:starting |begins )?soon|begins? in)\b/.test(raw)) return 'notice';
    return 'blocked';
  }
  if (/\b(?:server|realm|world|region|shard|network|destination)s? (?:is |are |has |have )?(?:now )?(?:back online|back up|reopened|available again|online again)\b/.test(raw)) return 'open';
  if (/\b(?:server|world|region|realm|shard|destination|backend) (?:is |you are trying to (?:join|connect to) is )?(?:currently |temporarily |still )?(?:offline|unavailable|restarting|rebooting|down for upkeep)\b/.test(raw)) return 'blocked';
  if (/\b(?:finding (?:a )?random (?:location|spot)|(?:starting |performing |pending |automatic )?rtp(?:ing|ed)?(?: in progress| in \d+| complete| successful| now|[!.]|$)|randomly teleported|teleport(?:ing|ed)? (?:you )?to (?:a )?random (?:location|spot|place)|sent (?:you )?to (?:spawn|the lobby))\b/.test(raw)) return 'diverted';
  if (/\b(?:searching for (?:a )?random (?:location|spot)|random teleport|teleported (?:you )?to (?:spawn|lobby))\b/.test(raw)) return 'diverted';
  if (/\b(?:teleport(?:ation)? (?:was |has been )?(?:cancelled|canceled|failed|interrupted)|cannot teleport (?:right )?now|teleport cooldown|please wait \d+|you (?:must|need to) wait \d+|try again in \d+|already teleporting)\b/.test(raw)) return 'delay';
  if (/\b(?:could not|couldn't|unable to|failed to|not|never|cannot) (?:be |been |successfully )?(?:teleport|teleported)\b/.test(raw))return 'delay';
  if (/\b(?:will be teleported|being teleported|teleporting|teleport(?:ation)? (?:starts|begins) in)\b/.test(raw))return '';
  if (/\b(?:arrived (?:at )?(?:your )?(?:home|warp)|already (?:at|in) (?:the |your |this |that )?(?:destination|location|home|warp)|(?:teleported|sent|returned) (?:you )?(?:back )?(?:to )?(?:your |the )?(?:home|warp)|home teleport(?:ation)? (?:was )?(?:successful|completed)|commands\.teleport\.success)\b/.test(raw))return 'success';
  if (/\b(?:successfully teleported|you (?:have been |were )?teleported|teleported (?:you )?to (?:your |the )?(?:home|warp)|already (?:at|in) (?:your |this |that )?(?:home|warp)|arrived at (?:your )?home|teleport(?:ation)? (?:successful|complete|completed))\b/.test(raw)) return 'success';
  if (/\b(?:home (?:does not exist|not found|is not set)|no home (?:found|set)|unknown command|you (?:do not|don't) have permission|invalid home|cannot find (?:your )?home|you (?:do not|don't) have (?:a )?home|no permission|home .{1,35} (?:not found|does not exist))\b/.test(raw)) return 'invalid';
  return '';
}

function position(p) {
  return p && [p.x,p.y,p.z].every(Number.isFinite) ? {x:p.x,y:p.y,z:p.z} : null;
}

class HomeRecovery {
  constructor(manager,session) {
    this.m=manager;
    this.s=session;
    this.stat=manager.stat(session.id);
    if(!session.attempt)Farm.forget(this.stat);
    this.blocked=false;
    this.joinRtp=false;
    this.diverted=false;
    this.busyUntil=0;
    this.sentAt=null;
    this.noticeUntil=-1;
    this.nextAt=null;
    this.silent=0;this.unanswered=0;
    this.phase='idle';
  }
  forget(){Farm.forget(this.stat);}
  pin(action){
    if(!this.active())throw Error('Start this profile first.');
    const command=this.saved(),point=this.getPosition();
    if(action==='clear'){
      this.forget();this.m.checkpoint(this.s);return;
    }
    if(!eligible(command))throw Error('Save a direct home or warp command first.');
    if(action==='retry'){
      if(this.menuOpen())throw Error('Close the open menu first.');
      this.cancel();this.s.lastHomeCommand=command;this.silent=0;
      this.setPending(true);this.submit(false);return;
    }
    if(action!=='mark'||!point||this.rtpUntil>this.m.now())throw Error('Wait until the bot is standing at the farm.');
    this.s.lastHomeCommand=command;this.s.homeAttempted=true;
    Farm.mark(this,command,point);
    this.complete('At the marked AFK spot.');
    this.m.checkpoint(this.s);
  }
  menuOpen(){
    const s=this.s;
    return !!(s.gameMenuBusy||s.gameForm||s.bedContainer||s.javaDialog||s.client?.currentWindow);
  }
  rearm(reason,delay){
    if(!this.active()||!eligible(this.s.lastHomeCommand||'')||this.leftHome||this.menuSeen)return;
    this.cancel(true);this.setPending(true);this.silent=0;
    this.status('waiting',reason);
    this.schedule(delay,()=>this.submit(true));
  }
  hasTarget(){
    return !!Farm.get(this.stat)||!!this.s.lastHomeCommand&&lastHomes.get(this.stat)?.command===this.s.lastHomeCommand;
  }
  recentBlock(){return this.blocked&&this.m.now()-this.blockAt<150000;}
  reply(){
    this.unanswered=0;
  }
  active(){
    return this.m.sessions.get(this.s.id)===this.s && this.s.status==='ONLINE' &&
      !this.s.stopping && !!this.s.client;
  }
  fresh(){
    return this.sentAt!==null && this.m.now()-this.sentAt<=RESPONSE_MS;
  }
  direct(command){
    return eligible(command)&&/^\/(?:home|homes|warp) +\S+$/i.test(command);
  }
  // Ordinary travel checks share the session health clock. Maintenance
  // keeps its cancellable timer, never both on the same attempt.
  tick(){
    if(!this.active())return;
    const {m,s,stat}=this,now=m.now();
    // Continue to monitor an established destination after a late spawn
    // transfer. Manual travel always relinquishes control.
    if(this.phase==='done'&&this.hasTarget()&&!this.leftHome&&!this.menuOpen()&&this.getPosition()){
      if(this.atLastHome(s.lastHomeCommand)){
        this.awaySince=null;
        // Only promote an observed landing after it settles. Keep the
        // first landing as the centre, so minor corrections cannot move it.
        const landed=lastHomes.get(stat);
        if(landed&&!Farm.get(stat)&&now-this.learnedAt>=30000){
          Farm.mark(this,s.lastHomeCommand,landed.point,true);
          m.checkpoint(s);
        }
      }else if(!this.recentBlock()){
        this.awaySince??=now;
        if(now-this.awaySince>=30000)this.rearm('Away from the AFK spot. Checking home again.',5000);
      }
    }
    if(this.sentAt!=null&&this.phase==='verifying'&&this.unanswered>=4&&now-this.sentAt>=30000&&
       now>=this.busyUntil&&!this.recentBlock()&&!this.menuOpen()&&!this.menuSeen&&
       now-(stat.lastHomeReset??-Infinity)>=RESET_INTERVAL&&
       now-(s.repairState?.commandResetAt??-Infinity)>=300000){
      stat.lastHomeReset=now;
      if(s.repairState)s.repairState.commandResetAt=now;
      this.setPending(true);
      m.drop(s,'Four unanswered home attempts. Reconnecting this profile and resuming home recovery.');
      return;
    }
    // A late or lost timeout cannot orphan a recovery. Consume its token
    // first, so an eventual callback from the old timer does nothing.
    if(this.nextAt!=null&&now>=this.nextAt){
      if(s.homeTimer==null&&this.phase==='verifying')this.verify();
      else if(this.task&&now>=this.nextAt+5000){
        const task=this.task;this.clearTimer();task();
      }
    }else if(this.nextAt==null&&stat.maintenancePending&&s.homeAttempted&&
      !this.menuSeen&&['verifying','waiting','deferred'].includes(this.phase)){
      this.schedule(30000,()=>this.submit(true));
    }
  }
  track(){
    this.status('verifying','Checking for a home teleport.');
    const wait=SILENT_WAITS[Math.min(this.silent,SILENT_WAITS.length-1)];
    if(this.stat.maintenancePending&&this.silent>=SILENT_WAITS.length)
      this.status('verifying','Home still unconfirmed. Checking every two minutes.');
    if(this.stat.maintenancePending)this.schedule(wait,()=>this.verify());
    else this.nextAt=this.m.now()+wait;
  }
  otherRequest(){
    if(this.sentAt!=null)this.otherUntil=this.m.now()+25000;
  }
  menu(){
    if(this.otherUntil>this.m.now())return;
    if(this.sentAt==null||!this.active()||!eligible(this.s.lastHomeCommand||''))return;
    this.menuSeen=true;
    if(!this.stat.maintenancePending){
      this.nextAt=null;
      this.status('menu','Menu received. Check the destination before selecting.');
    }
  }
  manual(command){
    const {s,m}=this;
    // A user sending the configured destination takes over the scheduled
    // attempt. Arm only after a successful write and keep one verifier.
    const start=this.getPosition(),pending=this.stat.maintenancePending;
    const result=m.send(s.id,command,true);
    this.cancel(pending,true);this.unanswered=1;s.lastHomeCommand=command;s.homeAttempted=true;
    this.otherUntil=0;this.observed=this.origin=start;this.changedWorld=false;this.sentAt=m.now();this.silent=0;
    this.diverted=this.rtpUntil>m.now();this.track();
    return result;
  }
  saved(){
    return this.m.account(this.s.id).homeCommand||'';
  }
  setPending(on){
    if(this.stat.maintenancePending===on)return;
    this.stat.maintenancePending=on;
    if(this.active())this.m.checkpoint(this.s);
  }
  status(phase,text){
    this.phase=phase;
    this.stat.recoveryStatus=text;
  }
  clearTimer(){
    const {s,m}=this;
    s.homeToken=null;this.task=null;
    if(s.homeTimer!=null)m.cancel(s.homeTimer);
    s.homeTimer=null;
    this.nextAt=null;
  }
  cancel(preserve=false,keepWatch=false){
    if(!keepWatch&&this.sentAt!=null)this.s.commands?.cancelTravel();
    this.menuSeen=false;
    this.clearTimer();
    this.sentAt=null;this.unanswered=0;
    this.origin=null;this.observed=null;
    this.phase='idle';
    if(!preserve)this.setPending(false);
  }
  schedule(ms,task){
    this.clearTimer();
    const {s,m}=this,token=s.homeToken={};
    this.task=task;this.nextAt=m.now()+ms;
    s.homeTimer=m.schedule(()=>{
      if(s.homeToken!==token||!this.active())return;
      this.task=null;s.homeTimer=s.homeToken=null;
      this.nextAt=null;
      task();
    },ms);
  }
  start(seconds){
    const s=this.s;
    if(s.homeAttempted||s.homeTimer!=null)return;
    s.lastHomeCommand=this.saved();
    if(!s.lastHomeCommand){
      this.setPending(false);
      this.status('idle','Disabled');
      return;
    }
    if(!eligible(s.lastHomeCommand))this.setPending(false);
    else if(s.attempt>0||this.preSpawnBlock||this.joinRtp)this.setPending(true);
    this.status('scheduled','Scheduled in '+seconds+'s');
    this.schedule(seconds*1000,()=>this.submit(false));
  }
  observeDisconnect(message){
    if(this.phase==='done'&&eligible(this.s.lastHomeCommand||'')&&!this.leftHome&&!this.hasTarget()&&
       !(this.rtpUntil>this.m.now())&&this.m.now()-this.finishedAt>=10000){
      const point=this.getPosition();
      if(point)lastHomes.set(this.stat,{point,dimension:this.dimension(),command:this.s.lastHomeCommand});
    }
    if(this.blocked||classify(message)==='blocked'||this.noticeUntil>=this.m.now()){
      this.stat.maintenancePending=eligible(this.saved());
    }
    this.cancel(true);
    if(this.stat.maintenancePending)this.status('waiting','Maintenance detected. Waiting to reconnect.');
  }
  // Layer 1. Correlate trusted server feedback with a recent saved command.
  // A broadcast alone never sends a settled bot away from its AFK spot.
  message(value,signal=classify(value)){
    const {s,m}=this;
    if(m.sessions.get(s.id)!==s||s.stopping||s.status==='RECONNECT_WAIT')return;
    if(signal==='diverted'){
      this.rtpUntil=m.now()+30000;
      this.busyUntil=Math.max(this.busyUntil,this.rtpUntil);
      // A server can silently relocate a reconnecting bot even if no
      // maintenance announcement reached this particular session.
      if(this.phase==='done'&&!this.leftHome){
        // An RTP notice can trail its movement packet. Do not remember
        // a just-inferred landing if the server now identifies it as RTP.
        if(m.now()-this.learnedAt<=15000)lastHomes.delete(this.stat);
        this.rearm('Random teleport detected after arrival. Checking home again.',30000);
        return;
      }
      if(s.attempt>0&&!s.homeAttempted){
        this.joinRtp=true;
        if(eligible(s.lastHomeCommand||''))this.setPending(true);
      }
      if(this.sentAt!=null&&eligible(s.lastHomeCommand||'')){
        this.diverted=true;
        if(s.attempt>0&&eligible(s.lastHomeCommand||'')&&!this.menuSeen){
          this.setPending(true);
          if(s.homeTimer==null)this.schedule(30000,()=>this.verify());
        }
      }
      return;
    }
    if(!signal){
      if(this.fresh()&&/^(?:teleporting (?:you )?(?:in |to (?:your )?home)|you will be teleported|you are being teleported|do not move|don.t move)/i.test(reasonText(value))){
        this.reply();s.commands?.reply('Teleport is starting. Waiting for movement.','travel');
        const seconds=Number(reasonText(value).match(/(\d+)\s*(?:seconds?|s)\b/i)?.[1]||0);
        this.warmingUntil=m.now()+Math.min(seconds+3,300)*1000;
        if(seconds>0)this.busyUntil=Math.max(this.busyUntil,this.warmingUntil);
      }
      return;
    }
    if(signal==='notice')this.noticeUntil=m.now()+180000;
    // A confirmed freeze may last much longer than the notice window.
    // Latch it without sending anything to a bot already at its AFK spot.
    if(signal==='blocked'){this.blockAt=m.now();this.blocked=true;this.noticeUntil=Infinity;}
    if(signal==='open'){this.blocked=false;this.noticeUntil=-1;this.preSpawnBlock=false;}
    if(signal==='blocked'&&s.status==='CONNECTING')this.preSpawnBlock=true;
    if(!this.active()||!eligible(s.lastHomeCommand||''))return;
    if(signal==='notice')return;
    // Generic feedback for a later, unrelated menu request must not
    // terminate the stored home attempt or count as a successful return.
    if(this.otherUntil>m.now()&&['invalid','delay','success'].includes(signal)&&
       !/\b(?:teleport\w*|home|warp)\b/i.test(reasonText(value)))return;
    if(['delay','blocked','invalid'].includes(signal))this.reply();
    if(signal==='delay'&&this.fresh()){
      const wait=reasonText(value).match(/(\d{1,4})\s*(minutes?|mins?|m|seconds?|secs?|s)\b/i);
      const seconds=wait?Number(wait[1])*(/^m/i.test(wait[2])?60:1):0;
      this.busyUntil=m.now()+Math.min(3600000,Math.max(10000,(seconds+2)*1000));
      s.commands?.reply('Teleport delayed. Checking the saved destination.','travel');
      if(!this.stat.maintenancePending&&eligible(s.lastHomeCommand)){
        this.status('verifying','Teleport delayed. Waiting to retry.');
        this.nextAt=this.busyUntil;
      }
      return;
    }
    if(signal==='open'){
      this.reply();
      if(this.menuSeen||this.warmingUntil>m.now())return;
      if(this.stat.maintenancePending && ['waiting','verifying'].includes(this.phase) &&
          (this.nextAt==null||this.nextAt>m.now()+5000)){
        this.status('waiting','Maintenance ended. Returning home soon.');
        this.schedule(5000,()=>this.submit(true));
      }
      return;
    }
    if(signal==='blocked'){
      if(this.phase==='done'||this.menuSeen||this.phase==='idle'||(this.phase==='attention'&&!this.stat.maintenancePending))return;
      if(!s.homeAttempted){
        if(s.homeTimer!=null)this.setPending(true);
        return;
      }
      if(!this.fresh()&&!this.stat.maintenancePending&&this.phase!=='verifying')return;
      if(this.phase==='waiting' && this.nextAt!=null)return;
      this.silent=0;s.commands?.reply('Server maintenance. Home recovery is waiting.');
      if(!this.stat.maintenancePending)m.log(s.id,'Maintenance blocked home recovery. Staying connected.');
      this.setPending(true);
      this.status('waiting','Maintenance active. Waiting to retry home.');
      this.schedule(30000,()=>this.submit(true));
      return;
    }
    if(this.sentAt==null||!this.fresh()&&!this.stat.maintenancePending&&this.phase!=='verifying')return;
    if(signal==='success'){
      const explicit=/\b(?:home|warp)\b/i.test(reasonText(value));
      if(this.diverted&&!explicit)return;
      if(this.hasTarget()&&!this.atLastHome(s.lastHomeCommand)){
        if(this.nextAt!=null)this.status('verifying','Teleport reported. Waiting for the AFK spot.');
        return;
      }
      this.complete('Server reported teleport success.');
    }
    if(signal==='invalid'&&/\bunknown command\b/i.test(reasonText(value))&&this.stat.maintenancePending){
      this.status('waiting','Home command unavailable here. Rechecking after the server transition.');
      this.schedule(120000,()=>this.submit(true));
      return;
    }
    if(signal==='invalid'){
      this.cancel();
      s.commands?.reply('Server rejected this destination. Check the home and permissions.','travel');
      this.status('attention','Check the saved home or command permissions.');
      m.log(s.id,'Server rejected the saved destination. Check home settings.','warning');
    }
  }
  // Layer 2. A single cancellable timer per session handles the initial
  // request, maintenance replies and deferred sends while the menu is busy.
  submit(retry){
    if(!this.active())return;
    const {s,m}=this,current=this.saved();
    if(!current||(retry&&(!eligible(current)||current!==s.lastHomeCommand))){
      this.cancel();
      this.status('idle',current?'Saved for next connection':'Disabled');
      return;
    }
    if(this.checkArrival())return;
    if(this.menuSeen){
      this.cancel();this.status('menu','Menu received. Choose the destination manually.');return;
    }
    if(this.busyUntil>m.now()&&eligible(current)){
      this.status('deferred','Waiting for the current teleport or cooldown to finish.');
      this.schedule(this.busyUntil-m.now(),()=>this.submit(retry));
      return;
    }
    const wire=s.client._client;
    if(s.bedContainer?.closing||s.gameMenuBusy||(s.edition==='java'&&wire?.state&&wire.state!=='play')){
      this.status('deferred','Waiting for menu or play state');
      this.schedule(500,()=>this.submit(retry));
      return;
    }
    if(s.gameForm||s.bedContainer||s.javaDialog||s.client.currentWindow){
      this.status('menu','Menu open. Select or close it to continue.');
      this.schedule(3000,()=>this.submit(retry));
      return;
    }
    if(this.atLastHome(current)){
      s.homeAttempted=true;this.complete('Back at the previous AFK position.');return;
    }
    s.homeAttempted=true;
    s.lastHomeCommand=current;
    if(!eligible(current))this.setPending(false);
    this.otherUntil=0;this.observed=this.origin=this.getPosition();this.diverted=false;this.menuSeen=false;
    this.warmingUntil=0;this.changedWorld=false;
    this.sentAt=m.now();
    this.phase='submitting';
    this.unanswered=(this.unanswered||0)+1;
    if(retry)this.stat.homeRetries++;
    let result;
    try{ result=m.send(s.id,current,true); }
    catch{
      if(!this.active())return;
      this.status('attention','Submission failed');
      m.log(s.id,'Home command submission failed. Check chat and Activity.','warning');
    }
    if(!this.active()||this.phase==='waiting'||this.phase==='done'||this.menuSeen||!this.fresh())return;
    if(this.stat.maintenancePending||eligible(current)){
      this.track();
    }else if(result){
      this.status('sent',result.status==='submitted'?'Submitted (not server confirmed)':'Unverified submission');
    }
    if(result)m.log(s.id,retry?'Recovery retried the saved destination.':'Auto recovery command submitted.');
  }
  // Layer 3. Treat only server success or substantial movement of this bot
  // as evidence. Position stays in memory and is never sent to the dashboard.
  getPosition(){
    return this.s.edition==='bedrock'?this.lastPosition:position(this.s.client?.entity?.position);
  }
  dimension(){
    return this.s.edition==='java'?this.s.client?.game?.dimension:this.world;
  }
  atLastHome(command){
    if(this.rtpUntil>this.m.now())return false;
    if(Farm.get(this.stat))return Farm.matches(this,this.getPosition());
    const saved=lastHomes.get(this.stat);
    if(!saved||saved.command!==command||saved.dimension!==this.dimension()||
       this.rtpUntil>this.m.now())return false;
    const delta=distance(saved.point,this.getPosition());
    return delta!=null&&delta<=2;
  }
  checkArrival(){
    if(!this.active()||this.sentAt==null||!eligible(this.s.lastHomeCommand||''))return false;
    if(this.atLastHome(this.s.lastHomeCommand)){
      this.complete('Back at the previous AFK position.');return true;
    }
    if(this.diverted||this.hasTarget())return false;
    // Inspect the live Java entity too. Its position can update without a
    // forcedMove event. Compare consecutive observations, never total walking.
    if(this.s.edition==='java'){
      const point=this.getPosition(),prior=this.observed??this.origin;
      if(point)this.observed=point;
      if(distance(point,prior)>=64&&!this.changedWorld){
        this.complete('Player position jumped after the home command. Destination unverified.');return true;
      }
    }
    return false;
  }
  move(p,kind='ordinary'){
    const point=position(p),previous=this.observed??this.lastPosition;
    if(!point)return;
    this.lastPosition=point;this.observed=point;
    const forced=kind==='teleport'||kind==='reset';
    if(forced&&this.rtpUntil>this.m.now()){
      if(this.busyUntil===this.rtpUntil)this.busyUntil=this.m.now()+4000;
      this.rtpUntil=this.m.now()+4000;
    }
    if(!this.active()||this.sentAt==null||!eligible(this.s.lastHomeCommand||''))return;
    if(!this.fresh()&&!this.stat.maintenancePending&&this.phase!=='verifying')return;
    if(kind==='world'){this.changedWorld=true;return;}
    if(this.atLastHome(this.s.lastHomeCommand)){
      this.complete('Back at the previous AFK position.');return;
    }
    if(this.hasTarget()||this.diverted)return;
    const delta=distance(point,this.origin);
    const jump=distance(point,previous);
    if((kind==='teleport'&&(delta>=2||delta===null&&this.warmingUntil>0))||
       (kind==='reset'&&delta>=8)||
       (kind==='ordinary'&&jump>=64&&!this.changedWorld))
      this.complete('Teleport movement detected. Destination unverified.');
  }
  complete(message){
    const wasPending=this.stat.maintenancePending;
    const point=this.getPosition();
    // Capture the landing, never a later random position at disconnect.
    if(!this.hasTarget()&&point&&distance(this.origin,point)>=2){
      this.learnedAt=this.m.now();
      lastHomes.set(this.stat,{point,dimension:this.dimension(),command:this.s.lastHomeCommand});
    }
    this.finishedAt=this.m.now();this.awaySince=null;this.unanswered=0;
    this.cancel();
    this.blocked=false;this.noticeUntil=-1;this.busyUntil=0;this.rtpUntil=0;this.leftHome=false;this.diverted=false;
    this.status('done',message);
    this.s.commands?.reply(message,'travel');
    Health.afterMove(this.m,this.s);
    if(wasPending)this.m.log(this.s.id,'Maintenance recovery finished. '+message);
  }
  verify(){
    if(!this.active()||this.sentAt==null)return;
    this.nextAt=null;
    if(this.saved()!==this.s.lastHomeCommand){this.cancel();return;}
    if(this.checkArrival())return;
    if(!this.stat.maintenancePending&&!eligible(this.s.lastHomeCommand))return;
    if(this.busyUntil>this.m.now()){
      this.schedule(this.busyUntil-this.m.now(),()=>this.verify());return;
    }
    if(!this.menuSeen&&this.menuOpen()){
      this.status('deferred','Close the open menu to resume home recovery.');
      this.schedule(5000,()=>this.verify());return;
    }
    if(this.menuSeen){
      this.status('menu','Check the server menu. No automatic selection.');
      this.clearTimer();
      this.setPending(false);
      return;
    }
    if(!this.stat.maintenancePending&&this.silent>=1){
      this.setPending(true);
      this.m.log(this.s.id,'No home confirmation. Continuing recovery even without a maintenance announcement.','warning');
    }
    this.silent=Math.min(SILENT_WAITS.length,this.silent+1);
    this.submit(true);
  }
  attach(c,current){
    const on=(source,event,fn)=>source?.on(event,(...args)=>{if(current())fn(...args);});
    if(this.s.edition==='java'){
      on(c,'messagestr',(text,channel,component,sender)=>{
        if(channel==='chat'||channel===0||sender&&!/^0{8}(-0{4}){3}-0{12}$/.test(String(sender)))return;
        this.message(text);
      });
      on(c,'windowOpen',()=>this.menu());
      on(c,'forcedMove',()=>this.move(c.entity?.position,'teleport'));
      on(c,'move',()=>{if(this.sentAt!=null)this.move(c.entity?.position);});
      on(c._client,'packet',(p,meta)=>{
        if(['set_title_text','set_title_subtitle','action_bar','set_action_bar_text','system_chat'].includes(meta?.name))
          this.message(p?.text??p?.content??p?.message);
      });
    }else{
      on(c,'start_game',p=>{this.entityId=p.runtime_entity_id;this.world=p.dimension;this.lastPosition=position(p.player_position);});
      on(c,'move_player',p=>{
        const id=this.entityId??c.entityId;
        if(id!=null&&String(p.runtime_id)===String(id)){
          const teleport=p.mode==='teleport'||p.mode===2;
          if(teleport&&this.sentAt==null)this.s.commands?.reply('Teleport movement detected.','travel');
          this.move(p.position,teleport?'teleport':p.mode==='reset'||p.mode===1?'reset':'ordinary');
        }
      });
      on(c,'change_dimension',p=>{this.world=p.dimension;this.move(p.position,'world');});
      on(c,'correct_player_move_prediction',p=>{
        if(p.prediction_type==='player')this.move(p.position,'reset');
      });
      on(c,'set_title',p=>this.message(p?.text));
      on(c,'command_output',p=>{
        if(p?.origin?.request_id&&this.lastRequestId&&p.origin.request_id!==this.lastRequestId)return;
        for(const result of (Array.isArray(p?.output)?p.output:[]).slice(0,30))
          this.message([result.message_id,...(Array.isArray(result.parameters)?result.parameters:[])].join(' '));
      });
    }
  }
}
module.exports={HomeRecovery,classify,eligible};

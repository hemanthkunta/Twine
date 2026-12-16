// Only for the isolated Twine Device QA build. Never type into another app.
import {setTimeout as pause} from 'node:timers/promises';

export function deviceUI(phone,pkg) {
  if (pkg!=='app.twine.messaging.deviceqa') throw Error('Wrong test package');
  const shell=(...args)=>phone('shell',...args);
  function foreground() {
    if (!shell('dumpsys','window').split('\n').some(l=>l.includes('mCurrentFocus=') && l.includes(pkg+'/'))) {
      throw Error('Device QA must be unlocked and in front');
    }
  }
  async function find(label,exact=false) {
    const deadline=Date.now()+30000;
    while (Date.now()<deadline) {
      const xml=phone('exec-out','uiautomator','dump','/dev/tty');
      for (const [tag] of xml.matchAll(/<node [^>]*>/g)) {
        if (!tag.includes('package="'+pkg+'"')) continue;
        const fields=[...tag.matchAll(/(?:text|content-desc|resource-id)="([^"]*)"/g)].map(m=>m[1]);
        if (!fields.some(f=>exact ? f===label : f.toLowerCase().includes(label.toLowerCase()))) continue;
        const bounds=tag.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
        if (!bounds) continue;
        const [,x,y,r,b]=bounds.map(Number);
        if (r>x && b>y) return [String(Math.floor((x+r)/2)),String(Math.floor((y+b)/2))];
      }
      await pause(400);
    }
    throw Error('QA control not found: '+label);
  }
  async function tap(label,exact=false) {
    const point=await find(label,exact);
    foreground();
    shell('input','tap',...point);
    await pause(450);
  }
  async function login() {
    shell('am','start','-W','-n',pkg+'/app.twine.messaging.MainActivity');
    if (process.env.TWINE_QA_FORM==='1') {
      await tap('Username or phone number',true);
      foreground();
      shell('input','text','bob');
      shell('input','keyevent','ENTER');
      await pause(900);
      foreground();
      const xml=phone('exec-out','uiautomator','dump','/dev/tty');
      if (![...xml.matchAll(/<node [^>]*>/g)].some(([node])=>
        node.includes('package="'+pkg+'"') && node.includes('password="true"') && node.includes('focused="true"'))) {
        throw Error('Next did not focus the password');
      }
      foreground();
      shell('input','text','password123');
      await tap('login-submit');
      console.log('Submitted local password form');
      return;
    }
    await tap('Bob');
    console.log('Selected Bob demo account');
  }
  async function reply() {
    await tap('message-input');
    foreground();
    shell('input','text','TwineReply');
    await tap('send-button');
  }
  async function calls(page,granted) {
    if (process.env.TWINE_QA_CALLS!=='1') return;
    foreground();
    for (const permission of ['android.permission.RECORD_AUDIO','android.permission.CAMERA']) {
      shell('pm','grant',pkg,permission);
      granted.push(permission);
    }
    for (const mode of ['Voice','Video']) {
      console.log('Starting synthetic '+mode+' call');
      await page.getByTitle(mode+' Call (WebRTC)',{exact:true}).click({timeout:12000});
      try {
        await tap('Accept');
        await pause(2400);
        const ui=phone('exec-out','uiautomator','dump','/dev/tty');
        console.log('Phone call state', ['Incoming','Connecting','Connected','Call failed','Reconnecting'].find(status=>ui.includes(status)) ?? 'unknown');
        await page.waitForFunction(video=>{
          const audio=document.querySelector('[data-testid="call-remote-audio"]');
          const player=document.querySelector('[data-testid="call-remote-video"]');
          const live=[audio,player].some(el=>el?.srcObject?.getAudioTracks().some(t=>t.readyState==='live'&&!t.muted));
          return live && (!video || (player?.videoWidth>0 && player.readyState>=2));
        },mode==='Video',{timeout:25000});
        console.log('PASS '+mode+' call received live browser media');
        const route=await page.evaluate(async()=>{
          const stats=await window.qaPeer.getStats();
          const transport=[...stats.values()].find(s=>s.type==='transport'&&s.selectedCandidatePairId);
          const pair=stats.get(transport?.selectedCandidatePairId);
          if (!pair || pair.state!=='succeeded') throw Error('No active ICE pair');
          return [stats.get(pair.localCandidateId)?.candidateType,stats.get(pair.remoteCandidateId)?.candidateType];
        });
        console.log('Selected ICE route',...route);
        await tap('Mute');
        await tap('Unmute');
        console.log('PASS mute toggle');
        if (mode==='Video') {
          await tap('Turn camera off');
          await tap('Turn camera on');
          await find('Turn camera off');
          console.log('PASS camera toggle');
        }
      } finally {
        await page.getByTitle('End Call',{exact:true}).click({timeout:5000}).catch(()=>{});
      }
      await pause(1500);
    }
  }
  async function note() {
    foreground();
    if (/mInputShown=true/.test(shell('dumpsys input_method | grep mInputShown'))) shell('input','keyevent','BACK');
    await pause(500);
    await tap('Live note');
    await tap('Shared note');
    foreground();
    shell('input','text','DeviceNoteTest');
    await pause(2400);
    foreground();
    if (/mInputShown=true/.test(shell('dumpsys input_method | grep mInputShown'))) shell('input','keyevent','BACK');
    await tap('Shared whiteboard');
    const [x,y]=(await find('Shared drawing surface')).map(Number);
    foreground();
    shell('input','swipe',String(x-60),String(y-30),String(x+60),String(y+30),'550');
    await pause(1500);
    await tap('Close');
  }
  return {login,find,tap,reply,calls,note};
}

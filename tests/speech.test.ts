import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechSession, type SpeechContext, type SpeechView } from '../src/renderer/speechLifecycle';
import type { SpeechRequest } from '../src/shared/types';

const tick=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
function harness(){
  let context:SpeechContext={videoId:'abcdefghijk',playerVideoId:'abcdefghijk',page:'learn',recording:false};
  let view:SpeechView|undefined,serial=0;
  const spoken:SpeechRequest[]=[],calls:string[]=[];
  let pause:()=>Promise<void>=async()=>{};
  const session=new SpeechSession({context:()=>context,id:()=>`request-${++serial}`,changed:next=>view=next,
    pauseRecordings:()=>{calls.push('recordings:pause');},pauseVideo:()=>{calls.push('video:pause');return pause();},
    bridge:()=>({stopSpeech:async()=>{calls.push('speech:stop');},speak:async request=>{calls.push('speech:speak');spoken.push(request);}})});
  return {session,spoken,calls,get view(){return view!;},setContext:(patch:Partial<SpeechContext>)=>{context={...context,...patch};},setPause:(fn:()=>Promise<void>)=>pause=fn};
}
// Explicit barriers represent native replies; no real audio or network is mocked as acceptance.
test('word speech pauses video and recordings before pronunciation, independent of lookup',async()=>{
  const h=harness();await h.session.speak('recognize','voice-us');
  assert.equal(h.spoken.length,1);assert.equal(h.spoken[0].text,'recognize');assert.equal(h.spoken[0].voiceId,'voice-us');
  assert.ok(h.calls.indexOf('video:pause')<h.calls.indexOf('speech:speak'));
  assert.ok(h.calls.indexOf('recordings:pause')<h.calls.indexOf('speech:speak'));
  h.session.receive({requestId:h.spoken[0].requestId,status:'finished'});
  assert.equal(h.view.phase,'idle');assert.equal(h.calls.includes('video:play'),false);
});
test('a newer word replaces an older request still waiting for pause',async()=>{
  const h=harness();let release!:()=>void;h.setPause(()=>new Promise<void>(resolve=>release=resolve));
  const first=h.session.speak('old');await tick();h.setPause(async()=>{});
  await h.session.speak('new');release();await first;
  assert.deepEqual(h.spoken.map(item=>item.text),['new']);
  h.session.receive({requestId:'request-1',status:'cancelled'});
  assert.equal(h.view.requestId,'request-2','late cancellation cannot reset current speech');
});
test('closing lookup or resuming video cancels pending speech before late pause reply',async()=>{
  const h=harness();let release!:()=>void;h.setPause(()=>new Promise<void>(resolve=>release=resolve));
  const speech=h.session.speak('abandoned');await tick();await h.session.stop();release();await speech;
  assert.equal(h.spoken.length,0);assert.equal(h.view.phase,'idle');
});
test('navigation and recording contexts cannot produce late pronunciation',async()=>{
  for(const change of [{videoId:'lmnopqrstuv',playerVideoId:'lmnopqrstuv'},{page:'settings'},{recording:true}]){
    const h=harness();let release!:()=>void;h.setPause(()=>new Promise<void>(resolve=>release=resolve));
    const speech=h.session.speak('abandoned');await tick();h.setContext(change);release();await speech;
    assert.equal(h.spoken.length,0);
  }
});
test('pause failure prevents speech and reports an actionable error',async()=>{
  const h=harness();h.setPause(async()=>{throw Error('无法暂停视频');});await h.session.speak('word');
  assert.equal(h.spoken.length,0);assert.equal(h.view.phase,'idle');assert.equal(h.view.error,'无法暂停视频');
});
test('recording, mismatched video and overlong text never reach native speech',async()=>{
  const h=harness();h.setContext({recording:true});await h.session.speak('word');assert.match(h.view.error,/停止录音/);
  h.setContext({recording:false,playerVideoId:'other'});await h.session.speak('word');assert.match(h.view.error,/视频就绪/);
  h.setContext({playerVideoId:'abcdefghijk'});await h.session.speak('x'.repeat(4001));assert.match(h.view.error,/4,000/);
  assert.equal(h.spoken.length,0);
});

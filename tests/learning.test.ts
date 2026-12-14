import test from 'node:test';
import {computeCaptionSync} from '../src/core/captionTiming';
import assert from 'node:assert/strict';
import type { Caption } from '../src/shared/types';
import { acknowledgeSeek, compareDictation, createLearningState, currentCaptionIndex, editCaption, followCaption,
  jumpToCaption, leavePractice, notePlaybackIntent, onPlaybackTime, replayPractice, restoreCaption, revealSubtitle,
  setLearningPreferences, shiftCaptionTimes, startLoop, startPractice, stopLoop, subtitleVisibility, type LearningTransition } from '../src/core/learning';

const first:Caption={id:'a',start:1,end:3,text:'Keep learning every day.',translation:'每天坚持学习。',source:'youtube'};
const second:Caption={id:'b',start:4,end:6,text:'You can do it.',translation:'你可以做到。',source:'automatic'};
const completedSeek=(transition:LearningTransition,token='seek-1',time=transition.state.range!.start,paused=false)=>{
 const command=transition.commands.find(c=>c.type==='seek');
 assert.ok(command);
 return acknowledgeSeek(transition.state,command,{seekToken:token,time,paused});
};

test('caption timing handles exact boundaries, gaps, overlaps and invalid clocks',()=>{
 assert.equal(currentCaptionIndex([first,second],0),-1);
 assert.equal(currentCaptionIndex([first,second],1),0);
 assert.equal(currentCaptionIndex([first,second],3),-1);
 assert.equal(currentCaptionIndex([first,second],4),1);
 assert.equal(currentCaptionIndex([first,second],6),-1);
 assert.equal(currentCaptionIndex([first,second],NaN),-1);
 const long={...first,end:10};
 assert.equal(currentCaptionIndex([long,second],5),1);
 assert.equal(currentCaptionIndex([long,second],7),0);
});

test('sentence selection leaves a loop and plays onward without an end pause',()=>{
 const loop=startLoop(createLearningState(),first).state;
 const jump=jumpToCaption(loop,second);
 assert.equal(jump.state.range,undefined);
 assert.equal(jump.state.mode,'watch');
 assert.deepEqual(jump.commands,[{type:'seek',time:4,play:true}]);
 assert.deepEqual(onPlaybackTime(jump.state,6.2,false).commands,[]);
});

test('loop seeking ignores stale end frames and emits one seek per completed loop',()=>{
 let transition=startLoop(createLearningState(),first,second);
 assert.equal(transition.state.range?.end,6);
 assert.deepEqual(onPlaybackTime(transition.state,6.2,false,'old-seek').commands,[]);
 assert.equal(onPlaybackTime(transition.state,1.2,false,'old-seek').state.phase,'seeking');
 const firstAcknowledged=completedSeek(transition,'seek-1',1.2);
 assert.equal(firstAcknowledged.phase,'playing');
 transition=onPlaybackTime(firstAcknowledged,6,true,'seek-1',true);
 assert.deepEqual(transition.commands,[{type:'seek',time:1,play:true,stopAt:6}]);
 assert.equal(transition.state.phase,'seeking');
 assert.deepEqual(onPlaybackTime(transition.state,6.15,true,'seek-1',true).commands,[]);
 const acknowledged=completedSeek(transition,'seek-2',1.05);
 assert.deepEqual(onPlaybackTime(acknowledged,6.15,true,'seek-1',true).commands,[]);
 assert.deepEqual(onPlaybackTime(acknowledged,6.15,false).commands,[]);
 assert.deepEqual(onPlaybackTime(acknowledged,2,false,'seek-2').commands,[]);
 assert.deepEqual(onPlaybackTime(acknowledged,6,true,'seek-2',true).commands,[{type:'seek',time:1,play:true,stopAt:6}]);
 const exited=stopLoop(acknowledged);
 assert.equal(exited.state.range,undefined);
 assert.deepEqual(exited.commands,[{type:'play',clearStop:true}]);
});

test('a manually paused loop does not force replay and reverse ranges are rejected',()=>{
 const state=completedSeek(startLoop(createLearningState(),first));
 assert.deepEqual(onPlaybackTime(state,3,true,'seek-1').commands,[]);
 assert.throws(()=>startLoop(state,second,first));
});

test('loops use a native stopping boundary and never infer natural completion from a late clock alone',()=>{
 const started=startLoop(createLearningState(),first,second);
 assert.deepEqual(started.commands,[{type:'seek',time:1,play:true,stopAt:6}]);
 const acknowledged=completedSeek(started);
 assert.deepEqual(onPlaybackTime(acknowledged,6.3,false,'seek-1').commands,[]);
 assert.deepEqual(onPlaybackTime(acknowledged,6.3,true,'seek-1').commands,[]);
 assert.deepEqual(onPlaybackTime(acknowledged,6,true,'seek-1',true).commands,[{type:'seek',time:1,play:true,stopAt:6}]);
});

test('immediate user pause intent defeats in-flight boundary frames until an explicit resume',()=>{
 const started=startLoop(createLearningState(),first);
 const acknowledged=completedSeek(started,'loop-seek');
 // The native pause command has not run yet, but the user has already requested it.
 const manuallyPaused=notePlaybackIntent(acknowledged,{type:'pause'});
 assert.equal(manuallyPaused.manualPaused,true);
 for(const nativePaused of [false,true]) {
  assert.deepEqual(onPlaybackTime(manuallyPaused,3,nativePaused,'loop-seek',true).commands,[]);
 }
 const changedSpeed=notePlaybackIntent(manuallyPaused,{type:'rate',rate:0.75});
 assert.equal(changedSpeed.manualPaused,true);
 const resumed=notePlaybackIntent(changedSpeed,{type:'play'});
 assert.equal(resumed.manualPaused,false);
 // Middle-of-range resume continues normally, without seeking to its beginning.
 assert.deepEqual(onPlaybackTime(resumed,2,false,'loop-seek',false).commands,[]);
 // At its end, the native resume guard reports a genuine current endpoint.
 assert.deepEqual(onPlaybackTime(resumed,3,true,'loop-seek',true).commands,[{type:'seek',time:1,play:true,stopAt:3}]);
});

test('a seek receipt cannot clear newer manual pause intent or restart a stopped loop',()=>{
 const started=startLoop(createLearningState(),first);
 const requestedPause=notePlaybackIntent(started.state,{type:'pause'});
 const acknowledged=acknowledgeSeek(requestedPause,started.commands[0],{seekToken:'pending-seek',time:1,paused:false});
 assert.equal(acknowledged.phase,'playing');
 assert.equal(acknowledged.manualPaused,true);
 assert.deepEqual(onPlaybackTime(acknowledged,3,true,'pending-seek',true).commands,[]);
 const stopped=stopLoop(acknowledged);
 assert.deepEqual(stopped.commands,[{type:'play',clearStop:true}]);
 assert.equal(stopped.state.range,undefined);
 assert.equal(stopped.state.pendingSeek,undefined);
 assert.equal(stopped.state.seekToken,undefined);
 assert.deepEqual(onPlaybackTime(stopped.state,3,true,'pending-seek',true).commands,[]);
});

test('explicit clearStop intent removes the core range along with the native boundary',()=>{
 const state=completedSeek(startLoop(createLearningState(),first));
 const cleared=notePlaybackIntent(state,{type:'pause',clearStop:true});
 assert.equal(cleared.range,undefined);
 assert.equal(cleared.phase,'idle');
 assert.deepEqual(onPlaybackTime(cleared,3,true,'seek-1',true).commands,[]);
 const practice=startPractice(createLearningState(),'dictation',first).state;
 assert.equal(notePlaybackIntent(practice,{type:'pause'}),practice);
});

test('50 ms practice sentences finish even when 2x playback skips every in-range UI frame',()=>{
 const short={...first,id:'short',start:10,end:10.05};
 for(const mode of ['dictation','shadow','review'] as const){
  const started=startPractice(createLearningState({speed:2,subtitleMode:'both'}),mode,short);
  // A stale frame can happen to fall inside the target range, but it is not an ack.
  assert.equal(onPlaybackTime(started.state,10.02,false,'previous').state.phase,'seeking');
  const acknowledged=completedSeek(started,'short-current',10);
  const firstUIFrame=onPlaybackTime(acknowledged,10.2,false,'short-current');
  assert.equal(firstUIFrame.state.phase,'waiting');
  assert.deepEqual(firstUIFrame.commands,[{type:'pause'}]);
  assert.deepEqual(onPlaybackTime(firstUIFrame.state,10.3,false,'short-current').commands,[]);
 }
});

test('50 ms loop restarts once after a confirmed seek without requiring an in-range UI frame',()=>{
 const short={...first,id:'short',start:10,end:10.05};
 const started=startLoop(createLearningState({speed:2,subtitleMode:'both'}),short);
 const acknowledged=completedSeek(started,'loop-current',10);
 const ended=onPlaybackTime(acknowledged,10.05,true,'loop-current',true);
 assert.equal(ended.state.phase,'seeking');
 assert.deepEqual(ended.commands,[{type:'seek',time:10,play:true,stopAt:10.05}]);
 assert.deepEqual(onPlaybackTime(ended.state,10.05,true,'loop-current',true).commands,[]);
 const replayAcknowledged=completedSeek(ended,'loop-next',10);
 assert.deepEqual(onPlaybackTime(replayAcknowledged,10.05,true,'loop-current',true).commands,[]);
 assert.deepEqual(onPlaybackTime(replayAcknowledged,10.05,true,'loop-next',true).commands,[{type:'seek',time:10,play:true,stopAt:10.05}]);
});

test('late receipts for identical replay times cannot acknowledge a newer pending command',()=>{
 const started=startPractice(createLearningState(),'dictation',first);
 const replayed=replayPractice(started.state);
 assert.notEqual(started.state.pendingSeek,replayed.state.pendingSeek);
 const oldReceipt={seekToken:'old-request',time:1,paused:false};
 assert.equal(acknowledgeSeek(replayed.state,started.commands[0],oldReceipt),replayed.state);
 assert.equal(acknowledgeSeek(replayed.state,{...replayed.commands[0]},oldReceipt),replayed.state);
 assert.equal(acknowledgeSeek(replayed.state,replayed.commands[0],{...oldReceipt,time:NaN}),replayed.state);
 assert.equal(acknowledgeSeek(replayed.state,replayed.commands[0],{...oldReceipt,seekToken:''}),replayed.state);
 const acknowledged=completedSeek(replayed,'new-request',1);
 assert.equal(acknowledged.phase,'playing');
 assert.equal(acknowledged.pendingSeek,undefined);
 assert.deepEqual(onPlaybackTime(acknowledged,3.2,false,'old-request').commands,[]);
 assert.deepEqual(onPlaybackTime(acknowledged,3.2,false,'new-request').commands,[{type:'pause'}]);
 const exited=leavePractice(replayed.state).state;
 assert.equal(acknowledgeSeek(exited,replayed.commands[0],oldReceipt),exited);
});

test('native stopAt completion updates practice state even when the first UI frame is already paused',()=>{
 const short={...first,id:'short',start:10,end:10.05};
 const started=startPractice(createLearningState(),'shadow',short);
 const acknowledged=completedSeek(started,'native-stop',10);
 const stopped=onPlaybackTime(acknowledged,10.05,true,'native-stop');
 assert.equal(stopped.state.phase,'waiting');
 assert.deepEqual(stopped.commands,[]);
 // WebKit can complete playback before delivery of its seek receipt to the UI.
 const alreadyStopped=completedSeek(started,'native-stop',10.05,true);
 assert.equal(alreadyStopped.phase,'waiting');
 assert.deepEqual(onPlaybackTime(alreadyStopped,10.05,true,'native-stop').commands,[]);
});

test('every practice mode pauses once at the end, then supports an explicit replay',()=>{
 for(const mode of ['dictation','shadow','review'] as const){
  let transition=startPractice(startLoop(createLearningState(),second).state,mode,first);
  assert.equal(transition.state.range?.kind,'practice');
  assert.deepEqual(transition.commands,[{type:'seek',time:1,play:true,stopAt:3}]);
  transition=onPlaybackTime(completedSeek(transition),3,false,'seek-1');
  assert.deepEqual(transition.commands,[{type:'pause'}]);
  assert.equal(transition.state.phase,'waiting');
  assert.deepEqual(onPlaybackTime(transition.state,3.3,false,'seek-1').commands,[]);
  const replay=replayPractice(transition.state);
  assert.equal(replay.state.mode,mode);
  assert.deepEqual(replay.commands,[{type:'seek',time:1,play:true,stopAt:3}]);
 }
});

test('practice switches preserve original preferences; exit stays paused and restores them',()=>{
 const baseline=createLearningState({speed:0.75,subtitleMode:'english'});
 let state=startPractice(baseline,'dictation',first).state;
 state=setLearningPreferences(state,{speed:0.5,subtitleMode:'hidden'}).state;
 state=startPractice(state,'shadow',second).state;
 const exit=leavePractice(state);
 assert.equal(exit.state.speed,0.75);
 assert.equal(exit.state.subtitleMode,'english');
 assert.equal(exit.state.phase,'idle');
 assert.equal(exit.state.range,undefined);
 assert.equal(exit.state.restore,undefined);
 assert.deepEqual(exit.commands,[{type:'pause',clearStop:true},{type:'rate',rate:0.75}]);
 const jumped=jumpToCaption(state,first);
 assert.equal(jumped.state.speed,0.75);
 assert.equal(jumped.state.mode,'watch');
 assert.deepEqual(jumped.commands,[{type:'rate',rate:0.75},{type:'seek',time:1,play:true}]);
});

test('hidden subtitles and practice answers remain hidden in every row except the revealed sentence',()=>{
 let state=followCaption(createLearningState({speed:1,subtitleMode:'hidden'}),'a');
 state=revealSubtitle(state,'a','translation');
 assert.deepEqual(subtitleVisibility('hidden','a',state.reveal),{english:false,translation:true});
 assert.deepEqual(subtitleVisibility('hidden','b',state.reveal),{english:false,translation:false});
 assert.deepEqual(subtitleVisibility('both','a',undefined,'dictation'),{english:false,translation:false});
 assert.deepEqual(subtitleVisibility('both','a',undefined,'review'),{english:false,translation:false});
 state=followCaption(state,'b');
 assert.equal(state.reveal,undefined);
 assert.deepEqual(subtitleVisibility('hidden','a',state.reveal),{english:false,translation:false});
});

test('dictation accepts case and punctuation but does not accept empty submissions',()=>{
 assert.equal(compareDictation("Hello! It's a good day.","hello, it’s a good day").exact,true);
 const empty=compareDictation(first.text,'  ... ');
 assert.equal(empty.exact,false);assert.equal(empty.accuracy,0);
 assert.equal(empty.differences.filter(x=>x.kind==='missing').length,4);
 assert.equal(compareDictation('','').exact,false);
});

test('dictation alignment reports missing, extra and misspelled words independently',()=>{
 const missing=compareDictation('I want to learn English','I want learn English');
 assert.deepEqual(missing.differences.find(x=>x.kind==='missing'),{kind:'missing',expected:'to'});
 const extra=compareDictation('Keep learning','Keep really learning');
 assert.deepEqual(extra.differences.find(x=>x.kind==='extra'),{kind:'extra',actual:'really'});
 const spelling=compareDictation('Learn every day','Learn evry day');
 assert.deepEqual(spelling.differences.find(x=>x.kind==='substitution'),{kind:'substitution',expected:'every',actual:'evry'});
 assert.equal(spelling.correct,2);assert.equal(spelling.errors,1);
 assert.equal(spelling.exact,false);
});

test('successive subtitle edits retain the original source, text, translation and timing for restore',()=>{
 const edit=editCaption(first,{text:'Keep studying every day.',start:1.1});
 assert.equal(edit.source,'manual');assert.equal(edit.translationStale,true);
 const editAgain=editCaption(edit,{translation:'每天坚持用功。',end:3.4});
 assert.equal(editAgain.translationStale,false);
 assert.equal(editAgain.original?.text,first.text);
 assert.equal(editAgain.original?.start,first.start);
 const restored=restoreCaption(editAgain);
 assert.deepEqual(restored,{...first,translationStale:false});
 assert.equal(first.original,undefined);
 assert.equal(first.start,1);
});

test('timing shifts preserve earlier originals and reject invalid batches without mutating input',()=>{
 const edited=editCaption(first,{text:'Keep going every day.'});
 const original=JSON.stringify([edited,second]);
 const shifted=shiftCaptionTimes([edited,second],0.5,20);
 assert.equal(shifted[0].start,1.5);
 assert.equal(shifted[0].original?.text,first.text);
 assert.equal(shifted[0].translationStale,true);
 assert.equal(shifted[1].start,4.5);
 assert.deepEqual(restoreCaption(shifted[1]),{...second,translationStale:false});
 assert.throws(()=>shiftCaptionTimes([edited,second],-2));
 assert.throws(()=>shiftCaptionTimes([edited,second],2,7));
 assert.equal(JSON.stringify([edited,second]),original);
 assert.throws(()=>editCaption(first,{start:NaN}));
 assert.throws(()=>editCaption(first,{end:1}));
});

test('highlighting, loop and practice share unified playback bounds when estimated display tails overshoot',()=>{
 const firstAuto:Caption={id:'auto-1',start:10,end:18,text:'Short phrase.',translation:'短语。',source:'youtube',sentenceVersion:1,
  words:[{text:'Short',start:10,end:10.4,endEstimated:true},{text:'phrase.',start:10.5,end:18,endEstimated:true}]};
 const secondAuto:Caption={id:'auto-2',start:12,end:13.2,text:'Next short.',translation:'下一句。',source:'youtube',sentenceVersion:1,
  words:[{text:'Next',start:12,end:12.4,endEstimated:true},{text:'short.',start:12.5,end:13.2,endEstimated:true}]};
 const list=[firstAuto,secondAuto];
 // At 12.5s secondAuto is active; at 13.5s firstAuto's old 18s display tail must NOT revive highlight.
 assert.equal(currentCaptionIndex(list,12.5),1);
 assert.equal(currentCaptionIndex(list,13.5),-1);
 const looped=startLoop(createLearningState(),firstAuto,firstAuto,list,30);
 assert.equal(looped.state.range?.end,12);
 assert.deepEqual(looped.commands,[{type:'seek',time:10,play:true,stopAt:12}]);
 const practiced=startPractice(createLearningState(),'dictation',firstAuto,list,30);
 assert.equal(practiced.state.range?.end,12);
 // Standalone caption with a 7.5s display dwell caps stopAt near speech end (~10.5 + 2.4 = 12.9s) rather than 18s.
 const capped=startPractice(createLearningState(),'shadow',firstAuto,[firstAuto],30);
 assert.ok(capped.state.range!.end<13.5&&capped.state.range!.end>12.5);
});

test('restoreCaption restores original text and words without rolling back a later local sync offset',()=>{
 const base:Caption={id:'sync-after-edit',start:10,end:12,text:'Original words.',translation:'原译。',source:'youtube',sentenceVersion:1,
  words:[{text:'Original',start:10,end:10.8,endEstimated:true},{text:'words.',start:10.8,end:12,endEstimated:true}]};
 const handEdited=editCaption(base,{text:'Edited words.',translation:'手改译文。'});
 // User subsequently shifts the caption +0.5s via local sync.
 const synced:Caption={
  ...handEdited,
  start:10.5,
  end:12.5,
  timingAdjusted:true,
  userOffset:0.5,
  sourceTiming:{start:10,end:12,words:structuredClone(base.words)},
  words:base.words!.map(w=>({...w,start:w.start+0.5,end:w.end+0.5}))
 };
 const restored=restoreCaption(synced);
 assert.equal(restored.text,'Original words.');
 assert.equal(restored.translation,'原译。');
 assert.equal(restored.source,'youtube');
 assert.equal(restored.start,10.5,'Later +0.5s sync shift is preserved on text restore');
 assert.equal(restored.end,12.5);
 assert.equal(restored.timingAdjusted,true);
 assert.equal(restored.userOffset,0.5);
 assert.equal(restored.words?.[0].start,10.5);
});


test('manual time changes establish a new sync basis and restoring text preserves the exact later sync interval',()=>{
 const base:Caption={id:'manual-then-sync',start:10,end:14,text:'Original words.',translation:'原译。',source:'youtube',
  words:[{text:'Original',start:10,end:12},{text:'words.',start:12,end:14}]};
 const manual=editCaption(base,{text:'Edited text.',start:11,end:13});
 const synced=computeCaptionSync([manual],manual.id,manual.id,11.5,30).after[0];
 const restored=restoreCaption(synced);
 assert.equal(restored.start,11.5);assert.equal(restored.end,13.5);
 assert.equal(restored.sourceTiming?.start,11);assert.equal(restored.sourceTiming?.end,13);assert.equal(restored.userOffset,.5);
 assert.equal(restored.words?.[0].start,11.5);assert.equal(restored.words?.at(-1)?.end,13.5);
 assert.equal(restored.words?.[0].estimated,true,'Changed manual duration cannot retain exact acoustic precision');
 const again=computeCaptionSync([restored],restored.id,restored.id,12,30).after[0];
 assert.equal(again.start,12);assert.equal(again.end,14);assert.equal(again.userOffset,1);
});

test('restore after a local sync retains a contracted display tail instead of recreating overlap',()=>{
 const base:Caption={id:'edited-clamped',start:10,end:15,text:'Original words.',translation:'原译。',source:'youtube',
  words:[{text:'Original',start:10,end:10.4,endEstimated:true},{text:'words.',start:10.5,end:15,endEstimated:true}]};
 const edited=editCaption(base,{text:'Edited text.'});
 const synced:Caption={...edited,start:10.5,end:12,timingAdjusted:true,userOffset:.5,sourceTiming:{start:10,end:15}};
 const restored=restoreCaption(synced);
 assert.equal(restored.start,10.5);assert.equal(restored.end,12);
 assert.equal(restored.words?.[1].start,11);assert.equal(restored.words?.[1].end,12);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { RecordingPlaybackGate } from '../src/renderer/recordingPlayback';

function barrier(){let resolve!:()=>void;const promise=new Promise<void>(yes=>resolve=yes);return {promise,resolve};}
function fixture(gate=new RecordingPlaybackGate()){
  let valid=true,playing=true,plays=0,pauses=0;
  const speech=barrier(),video=barrier(),owner={};
  const request={owner,audio:{pause(){playing=false;pauses++;},async play(){plays++;playing=true;await gate.play(request);}},valid:()=>valid,
    stopSpeech:()=>speech.promise,pauseVideo:()=>video.promise};
  return {gate,request,speech,video,get playing(){return playing;},get plays(){return plays;},get pauses(){return pauses;},invalidate(){valid=false;}};
}
const tick=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};

test('recording remains paused until both video and speech stop, then reentrant play is allowed once',async()=>{
  const f=fixture(),pending=f.gate.play(f.request);
  assert.equal(f.playing,false,'native audio play is stopped synchronously');
  f.speech.resolve();await tick();assert.equal(f.plays,0);
  f.video.resolve();await pending;assert.equal(f.plays,1);assert.equal(f.playing,true);
  f.gate.interrupt();assert.equal(f.playing,false);
});
test('new word, original playback or recording interruption cannot allow a late audio start',async()=>{
  const f=fixture(),pending=f.gate.play(f.request);
  f.gate.interrupt();f.speech.resolve();f.video.resolve();await pending;
  assert.equal(f.plays,0);
});
test('a later recording replaces a pending request across independent players',async()=>{
  const gate=new RecordingPlaybackGate(),a=fixture(gate),b=fixture(gate);
  const first=gate.play(a.request),second=gate.play(b.request);
  a.speech.resolve();a.video.resolve();await first;assert.equal(a.plays,0);
  b.speech.resolve();b.video.resolve();await second;assert.equal(b.plays,1);
  gate.interrupt(a.request.owner);assert.equal(b.playing,true,'unmounting another recording must not stop current playback');
  gate.interrupt(b.request.owner);assert.equal(b.playing,false);
});
test('navigation, recording or unmount validity changes prevent late recording playback',async()=>{
  const f=fixture(),pending=f.gate.play(f.request);f.invalidate();f.speech.resolve();f.video.resolve();await pending;
  assert.equal(f.plays,0);assert.equal(f.playing,false);
});
test('bridge and media failures keep recordings paused and are surfaced',async()=>{
  const f=fixture();f.request.stopSpeech=async()=>{throw Error('cannot stop voice');};f.video.resolve();
  await assert.rejects(f.gate.play(f.request),/cannot stop voice/);assert.equal(f.playing,false);assert.equal(f.plays,0);
  const g=fixture();g.request.audio.play=async()=>{throw Error('cannot play recording');};g.speech.resolve();g.video.resolve();
  await assert.rejects(g.gate.play(g.request),/cannot play recording/);assert.equal(g.playing,false);
});
test('a delayed programmatic play event cannot restart a cancelled recording',async()=>{
  const f=fixture(),resumed=barrier();let events=0;
  f.request.audio.play=async()=>{await resumed.promise;events++;await f.gate.play(f.request);};
  const pending=f.gate.play(f.request);f.speech.resolve();f.video.resolve();await tick();
  const paused=f.pauses;f.gate.interrupt();resumed.resolve();await pending;
  assert.equal(events,1);assert.ok(f.pauses>paused);assert.equal(f.playing,false);
});

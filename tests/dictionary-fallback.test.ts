import test from 'node:test';
import assert from 'node:assert/strict';
import {DictionaryService} from '../src/main/dictionary';
import {DictionaryAudioSession} from '../src/renderer/dictionaryPlayback';
import type {DictionaryPronunciation} from '../src/shared/types';
const entry:DictionaryPronunciation={url:'https://api.dictionaryapi.dev/media/hello-us.mp3',accent:'us',source:'fixture'};
function setup(lookup:()=>Promise<DictionaryPronunciation[]>,reject=false){
 const calls:string[]=[];
 const session=new DictionaryAudioSession({
  preferred:'uk',lookup,allowed:()=>true,changed:()=>{},pause:async()=>{calls.push('pause');},interrupt:async()=>{},
  native:{speak:async(text,accent)=>{calls.push(accent+' '+text);},stop:async()=>{calls.push('stop');}},
  audio:()=>({play:async()=>{calls.push('audio');if(reject)throw Error();},pause:()=>{},onended:null,onerror:null})
 });
 return {session,calls};
}
test('timeout reads once and ignores a late recording',async()=>{
 let release!:(value:DictionaryPronunciation[])=>void;
 const {session,calls}=setup(()=>new Promise(resolve=>{release=resolve;}));
 await session.load('hello');release([entry]);await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls,['pause','uk hello']);
});
test('phrases bypass dictionary and stop on replacement, failed dictionary uses local voice',async()=>{
 let count=0;const {session,calls}=setup(async()=>{count++;throw Error('offline');});
 await session.load('hello world');await session.load('test');await session.stop();
 assert.equal(count,1);assert.deepEqual(calls,['pause','uk hello world','stop','pause','uk test','stop']);
});
test('audio rejection falls back once and allows local replay by accent',async()=>{
 const {session,calls}=setup(async()=>[entry],true);await session.load('hello');await session.play('uk');
 assert.deepEqual(calls,['pause','audio','us hello','stop','pause','uk hello']);
});
test('empty response falls back and closed session suppresses pending response',async()=>{
 let finish!:(value:DictionaryPronunciation[])=>void;
 const {session,calls}=setup(()=>new Promise(resolve=>{finish=resolve;}));
 const pending=session.load('first');await session.stop();finish([]);await pending;
 const next=session.load('second');finish([]);await next;
 assert.deepEqual(calls,['pause','pause','uk second']);
});
test('recording proxy rejects blocked, non-audio and oversized responses, caches valid bytes',async()=>{
 let calls=0;
 const d=new DictionaryService(async(input,init)=>{
  if(String(input)!==entry.url)return Response.json([{phonetics:[{audio:entry.url}]}]);
  assert.equal(init?.redirect,'error');calls++;
  if(calls===1)return new Response('forbidden',{status:403});
  if(calls===2)return new Response('<html>');
  if(calls===3)return new Response('ID3'+'X'.repeat(262144));
  return new Response('ID3 fixture');
 });
 for(let i=0;i<3;i++)assert.deepEqual(await d.recordings('hello'),[]);
 const results=await Promise.all([d.recordings('hello'),d.recordings('HELLO')]);
 assert.equal(calls,4);assert.deepEqual(results[0],results[1]);assert.match(results[0][0].url,/^data:audio\/mpeg;base64,/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { DictionaryAudioSession, type DictionaryAudioView } from '../src/renderer/dictionaryPlayback';
import { interruptSpeech, registerSpeechInterruption } from '../src/renderer/speechLifecycle';
import { captionDisplayText, captionLanguage, preparedCaptionList } from '../src/renderer/captionDisplay';
import type { DictionaryPronunciation, VideoRecord } from '../src/shared/types';
const entries:DictionaryPronunciation[]=[{accent:'uk',url:'https://dictionary.example.test/uk.mp3',source:'Dictionary fixture'},{accent:'us',url:'https://dictionary.example.test/us.mp3',source:'Dictionary fixture'}];
const tick=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return{promise,resolve};}
function fixture(lookup=async()=>entries,pause=async()=>{}){
 let allowed=true,view!:DictionaryAudioView;const played:string[]=[],stopped:string[]=[];
 const handles:{play:()=>Promise<void>;pause:()=>void;onended:((...args:any[])=>void)|null;onerror:((...args:any[])=>void)|null}[]=[];
 const session=new DictionaryAudioSession({lookup,pause,interrupt:async()=>{},allowed:()=>allowed,changed:next=>{view=next;},audio:url=>{const handle={play:async()=>{played.push(url);},pause:()=>{stopped.push(url);},onended:null,onerror:null};handles.push(handle);return handle;}});
 return{session,played,stopped,handles,setAllowed:(value:boolean)=>{allowed=value;},get view(){return view;}};
}
test('dictionary pronunciation uses the returned accent URLs and stops the old audio when switching',async()=>{
 const h=fixture();await h.session.load('hello');assert.deepEqual(h.played,[entries[1].url]);
 await h.session.play('uk');assert.deepEqual(h.played,[entries[1].url,entries[0].url]);assert.deepEqual(h.stopped,[entries[1].url]);
 h.handles.at(-1)!.onended?.();assert.equal(h.view.playing,false);
});
test('closing a lookup cancels a late dictionary response; cancelling pause prevents any late sound',async()=>{
 const response=deferred<DictionaryPronunciation[]>();const h=fixture(()=>response.promise);
 const loading=h.session.load('old');await h.session.stop();response.resolve(entries);await loading;assert.deepEqual(h.played,[]);
 const paused=deferred<void>();const second=fixture(async()=>entries,()=>paused.promise);const task=second.session.load('hello');await tick();await second.session.stop();paused.resolve();await task;assert.deepEqual(second.played,[]);
});
test('a later lookup replaces an in-flight older term and unavailable accents are not invented',async()=>{
 const old=deferred<DictionaryPronunciation[]>();let calls=0;const h=fixture(()=>++calls===1?old.promise:Promise.resolve([entries[0]]));
 const loading=h.session.load('old');await h.session.load('current');old.resolve(entries);await loading;
 assert.deepEqual(h.played,[entries[0].url]);await h.session.play('us');assert.equal(h.played.length,1);assert.equal(h.view.entries.length,1);
});
test('recording blocks dictionary playback and network/audio failures remain visible',async()=>{
 const h=fixture();h.setAllowed(false);await h.session.load('hello');assert.deepEqual(h.played,[]);
 const failed=fixture(async()=>{throw Error('Dictionary HTTP 503');});await failed.session.load('hello');assert.match(failed.view.error,/503/);
 const audio=fixture();await audio.session.load('hello');audio.handles[0].onerror?.();assert.match(audio.view.error,/未能播放/);assert.equal(audio.view.playing,false);
});
test('speech interruption stops both native speech and dictionary audio, excluding an initiating session',async()=>{
 let native=0,dictionary=0;const stop=async()=>{dictionary++;};const offNative=registerSpeechInterruption(async()=>{native++;});const offDictionary=registerSpeechInterruption(stop);
 try{await interruptSpeech(stop);assert.equal(native,1);assert.equal(dictionary,0);await interruptSpeech();assert.equal(native,2);assert.equal(dictionary,1);}finally{offNative();offDictionary();}
});
test('English display sentence case does not alter mixed-case names or Japanese',()=>{
 assert.equal(captionDisplayText('HELLO THERE. I LIKE AI.'),'Hello there. I like AI.');assert.equal(captionDisplayText('hello OpenAI. i agree.'),'Hello OpenAI. I agree.');assert.equal(captionDisplayText('こんにちは。世界。'),'こんにちは。世界。');assert.equal(captionLanguage('こんにちは。'),'ja');
});
test('progressive lessons expose only published bilingual prefix and retain legacy partials',()=>{
 const first={id:'one',start:0,end:181,text:'First.',translation:'第一句。',source:'automatic' as const};
 const second={...first,id:'two',start:181,end:362,translation:''};
 const video:VideoRecord={id:'abcdefghijk',url:'https://www.youtube.com/watch?v=abcdefghijk',title:'Explicit test fixture',captions:[first,second],position:0,speed:1,subtitleMode:'both',updatedAt:0,captionStatus:'translating',captionPreparedUntil:181};
 assert.deepEqual(preparedCaptionList(video),[first]);assert.deepEqual(preparedCaptionList({...video,captionPreparedUntil:0}),[]);assert.deepEqual(preparedCaptionList({...video,captionPreparedUntil:undefined}),[first,second]);
});

test('published manual captions remain editable after timing extensions and stale Chinese without revealing raw future windows',()=>{
 const original={text:'Published.',translation:'已发布中文',start:170,end:180,source:'automatic' as const};
 const moved={...original,id:'published-edited',start:185,end:195,source:'manual' as const,translationStale:true,original};
 const adjusted={...original,id:'time-adjusted',start:170,end:190,timingAdjusted:true};
 const outside={...original,id:'outside',start:200,end:210,source:'manual' as const};
 const pending={...moved,id:'raw-pending',pendingOrganization:true};
 const video:VideoRecord={id:'abcdefghijk',url:'https://www.youtube.com/watch?v=abcdefghijk',title:'Explicit manual-edit fixture',captions:[moved,adjusted,outside,pending],position:0,speed:1,subtitleMode:'both',updatedAt:0,captionStatus:'translating',captionPreparedUntil:180};
 assert.deepEqual(preparedCaptionList(video).map(c=>c.id),[moved.id,adjusted.id]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CaptionHistory} from '../src/backend/caption-history';
import {captionSnapshotToken} from '../src/core/captionTiming';
import {canUndoSynchronizedCaptions,synchronizeCaptions,undoSynchronizedCaptions} from '../src/backend/caption-sync';
import {parseCaptionText} from '../src/main/caption-normalization';
import {sentenceFromWords,wordsForCaption} from '../src/main/sentences';
import {LocalStore} from '../src/main/store';
import type {Caption,VideoRecord} from '../src/shared/types';
const row=(id:string,start:number):Caption=>({id,start,end:start+1,text:'Go now.',translation:'现在走。',source:'automatic',words:[{text:'Go',start,end:start+.4,cueId:id,endEstimated:true},{text:'now.',start:start+.5,end:start+1,cueId:id}],sentenceVersion:1});
function video():VideoRecord{return {id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Synthetic sync fixture',captions:[row('a',0),row('b',4),row('c',8)],position:4,speed:1,subtitleMode:'both',updatedAt:1,captionStatus:'ready',captionPipelineVersion:2};}
const request=(v:VideoRecord,ids:string[],targetTime:number)=>({snapshotToken:captionSnapshotToken(v.captions),captionIds:ids,anchorCaptionId:ids[0],targetTime,expected:v.captions.filter(c=>ids.includes(c.id)),duration:12});
test('local synchronization preserves text, translations, IDs and unrelated sentences while shifting word anchors',()=>{
 const v=video(),snapshot=structuredClone(v),{record,history}=synchronizeCaptions(v,request(v,['b'],5));
 assert.deepEqual(v,snapshot);assert.deepEqual(record.captions[0],v.captions[0]);assert.deepEqual(record.captions[2],v.captions[2]);
 const c=record.captions[1];assert.equal(c.start,5);assert.equal(c.end,6);assert.equal(c.text,v.captions[1].text);assert.equal(c.translation,v.captions[1].translation);assert.equal(c.source,'automatic');assert.equal(c.timingAdjusted,true);
 assert.deepEqual(c.words,v.captions[1].words!.map(w=>({...w,start:w.start+1,end:w.end+1})));assert.deepEqual(history.before,[v.captions[1]]);
});
test('the sync snapshot survives reordered WebKit keys and still rejects real caption changes', () => {
 const stored = video();
 const reordered = JSON.parse(JSON.stringify(stored, (_key, value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.keys(value).reverse().map(key => [key, value[key]]));
 })) as VideoRecord;
 const preview = request(reordered, ['b'], 5);
 assert.equal(synchronizeCaptions(stored, preview).record.captions[1].start, 5);
 stored.captions[2].words![0].end += .01;
 assert.throws(() => synchronizeCaptions(stored, preview), /字幕快照已发生修改/);
});
test('an explicit contiguous range shifts uniformly and does not include the rest of the video',()=>{
 const v=video(),r=synchronizeCaptions(v,request(v,['b','c'],3)).record;
 assert.deepEqual(r.captions[0],v.captions[0]);assert.deepEqual(r.captions.slice(1).map(c=>[c.id,c.start,c.end]),[['b',3,4],['c',7,8]]);
 assert.throws(()=>synchronizeCaptions(v,request(v,['a','c'],1)),/连续/);
});
test('stale edits, duplicated IDs and out-of-range or colliding anchors are rejected atomically',()=>{
 const v=video(),snapshot=structuredClone(v),stale=request(v,['b'],5);stale.expected=structuredClone(stale.expected);stale.expected[0].translation='old';
 assert.throws(()=>synchronizeCaptions(v,stale),/修改/);
 for(const time of [-1,NaN,12,8])assert.throws(()=>synchronizeCaptions(v,request(v,['b'],time)));
 assert.throws(()=>synchronizeCaptions(v,{...request(v,['b'],10),duration:20}),/越过/);
 assert.throws(()=>synchronizeCaptions(v,{...request(v,['b'],5),captionIds:['b','b']}));assert.deepEqual(v,snapshot);
});
test('undo restores only synchronized timing, preserves later Chinese edits, and refuses unsafe English or timing edits',()=>{
 const v=video(),r=synchronizeCaptions(v,request(v,['b'],5));r.record.captions[2].translation='new outside translation';
 r.record.captions[1].translation='new target translation';
 const undo=undoSynchronizedCaptions(r.record,r.history);
 assert.equal(undo.captions[1].start,v.captions[1].start);assert.equal(undo.captions[1].end,v.captions[1].end);
 assert.equal(undo.captions[1].timingAdjusted,undefined);assert.equal(undo.captions[1].translation,'new target translation');
 assert.equal(undo.captions[2].translation,'new outside translation');
 r.record.captions[1].text='changed target English';assert.throws(()=>undoSynchronizedCaptions(r.record,r.history),/修改|无法/);
});
test('synchronization and private undo evidence survive a store restart without touching saved sentences or recordings',()=>{
 const dir=mkdtempSync(join(tmpdir(),'echo-caption-sync-'));
 try{
  const store=new LocalStore(dir),v=video();
  v.captions[1]={...v.captions[1],text:'日本語AI',words:[
   {text:'日本語',start:4,end:4.4,cueId:'b'},{text:'AI',start:4.5,end:5,cueId:'b',joinLeft:true}
  ]};
  store.saveVideo(v);store.saveSentence({id:'saved-b',videoId:v.id,videoTitle:v.title,url:v.url,caption:v.captions[1],familiarity:'new',createdAt:1});
  store.saveRecording({id:'recording-b',videoId:v.id,captionId:'b',createdAt:1,duration:1,mimeType:'audio/wav'},new Uint8Array([1,2,3]));
  const original=store.snapshot(),history=new CaptionHistory(join(dir,'caption-history')),run=history.begin(v.id,'resync',v),r=synchronizeCaptions(v,request(v,['b'],5));
  run.sync(r.history);r.record.lastCaptionSync={id:run.id,captionIds:['b'],createdAt:2};run.record('final',r.record);store.saveVideo(r.record);
  const reopened=new LocalStore(dir);assert.deepEqual(reopened.snapshot().saved,original.saved);assert.deepEqual(reopened.snapshot().recordings,original.recordings);assert.deepEqual(reopened.readRecording('recording-b'),new Uint8Array([1,2,3]));
  const undo=undoSynchronizedCaptions(reopened.getVideo(v.id)!,new CaptionHistory(join(dir,'caption-history')).readSync(v.id,run.id));assert.deepEqual(undo.captions,v.captions);
  const shard=readdirSync(join(dir,'caption-history'))[0],sync=join(dir,'caption-history',shard,run.id,'sync.json');assert.equal(statSync(sync).mode&0o777,0o600);assert.equal(JSON.parse(readFileSync(sync,'utf8')).videoId,v.id);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('history addresses reject traversal and a failed archive leaves current lesson intact',()=>{
 const dir=mkdtempSync(join(tmpdir(),'echo-caption-history-'));
 try{const store=new LocalStore(dir),v=video();store.saveVideo(v);const before=readFileSync(join(dir,'state.json'),'utf8'),bad=join(dir,'bad-history');writeFileSync(bad,'occupied');assert.throws(()=>new CaptionHistory(bad));assert.equal(readFileSync(join(dir,'state.json'),'utf8'),before);const h=new CaptionHistory(join(dir,'history'));assert.throws(()=>h.readSync(v.id,'../../state'));assert.throws(()=>h.begin('../secret','resync'));}finally{rmSync(dir,{recursive:true,force:true});}
});

test('history snapshots retain transcript fields but discard unknown settings and URL query tokens',()=>{
 const dir=mkdtempSync(join(tmpdir(),'echo-history-projection-'));
 try{const v:any=video();v.url+='&token=fixture-url-secret';v.settings={apiKey:'fixture-settings-secret'};v.captions[0].transport={Authorization:'fixture-header-secret'};
  const run=new CaptionHistory(dir).begin(v.id,'prepare',v);run.record('final',v);
  const shard=readdirSync(dir)[0],files=readdirSync(join(dir,shard,run.id));
  for(const name of files){const contents=readFileSync(join(dir,shard,run.id,name),'utf8');assert.ok(!contents.includes('fixture-url-secret'));assert.ok(!contents.includes('fixture-settings-secret'));assert.ok(!contents.includes('fixture-header-secret'));assert.ok(contents.includes('Go now.'));}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('undo restores a pre-existing overlap without reverting unrelated text edits',()=>{
 const v=video();v.captions[0].end=4.5;
 const r=synchronizeCaptions(v,request(v,['b'],5));
 assert.deepEqual(r.history.outsideTiming,[{id:'a',start:0,end:4.5},{id:'c',start:8,end:9}]);
 r.record.captions[0]={...r.record.captions[0],translation:'Neighbour corrected after synchronization.'};
 const restored=undoSynchronizedCaptions(r.record,r.history);
 assert.deepEqual(restored.captions[1],v.captions[1]);
 assert.equal(restored.captions[0].end,4.5);
 assert.equal(restored.captions[0].translation,'Neighbour corrected after synchronization.');
});
test('undo refuses a newly changed or inserted neighbour that would conflict with the original interval',()=>{
 const v=video();v.captions[0].end=4.5;
 const r=synchronizeCaptions(v,request(v,['b'],5));
 const changed=structuredClone(r.record);changed.captions[0].end=4.25;
 assert.throws(()=>undoSynchronizedCaptions(changed,r.history),/越过|重叠|失效/);
 const inserted=structuredClone(r.record);inserted.captions.splice(1,0,row('new-neighbour',3.5));
 assert.throws(()=>undoSynchronizedCaptions(inserted,r.history),/越过|重叠|失效/);
 assert.deepEqual(r.record.captions[1].start,5);
});
test('undo remains compatible with old records without neighbour evidence and restores exact touching boundaries',()=>{
 const v=video();v.captions[0].end=4;
 const r=synchronizeCaptions(v,request(v,['b'],5));delete r.history.outsideTiming;
 assert.deepEqual(undoSynchronizedCaptions(r.record,r.history).captions,v.captions);
});
test('zero and sub-microsecond changes do not create a timing adjustment or replace undo history',()=>{
 const v=video(),snapshot=structuredClone(v);
 for(const target of [4,4+0.0000001,4-0.0000001])assert.throws(()=>synchronizeCaptions(v,request(v,['b'],target)),/没有变化/);
 assert.deepEqual(v,snapshot);
});
test('a floating-point anchor at the video start remains exactly zero and preserves timing precision flags',()=>{
 const v=video();v.captions=[{...row('fractional',.3),end:.7,words:[{text:'Go',start:.3,end:.5,estimated:true},{text:'now.',start:.5,end:.7,endEstimated:true}]}];
 const r=synchronizeCaptions(v,request(v,['fractional'],0));
 assert.equal(r.record.captions[0].start,0);assert.equal(r.record.captions[0].words![0].start,0);
 assert.equal(r.record.captions[0].words![0].estimated,true);assert.equal(r.record.captions[0].words![1].endEstimated,true);
 assert.ok(Math.abs(r.record.captions[0].end-.4)<1e-12);
 assert.deepEqual(undoSynchronizedCaptions(r.record,r.history).captions,v.captions);
});
test('an exact end-of-video anchor range is accepted while an overflowing word interval is rejected',()=>{
 const v=video();const valid=synchronizeCaptions(v,request(v,['c'],11));assert.equal(valid.record.captions[2].end,12);
 const invalid=structuredClone(v);invalid.captions[2].words![1].end=9.1;
 assert.throws(()=>synchronizeCaptions(invalid,request(invalid,['c'],11)),/超出/);
 assert.equal(invalid.captions[2].start,8);
});
test('two local synchronizations can be undone in sequence without altering unrelated sentences',()=>{
 const v=video(),first=synchronizeCaptions(v,request(v,['b'],5));
 first.record.lastCaptionSync={id:'first-sync',captionIds:['b'],createdAt:2};
 const second=synchronizeCaptions(first.record,request(first.record,['c'],10));
 second.record.lastCaptionSync={id:'second-sync',captionIds:['c'],createdAt:3};
 const once=undoSynchronizedCaptions(second.record,second.history);
 assert.deepEqual(once.lastCaptionSync,first.record.lastCaptionSync);assert.deepEqual(once.captions,first.record.captions);
 const twice=undoSynchronizedCaptions(once,first.history);
 assert.deepEqual(twice.captions,v.captions);assert.equal(twice.lastCaptionSync,undefined);
});

test('synthetic 7:45 single sentence shifts ±0.2s cleanly by contracting estimated display tails, preserves sourceTiming, and undoes cleanly',()=>{
 const raw=readFileSync(join(import.meta.dirname,'fixtures/captions/youtube-745.json3'),'utf8');
 const parsed=parseCaptionText(raw,'youtube','json3');
 const words=parsed.flatMap(c=>wordsForCaption(c));
 // Partition into the exact three touching sentences around 7:45 (464.395–471.395); note this validates sync mechanics, not independent acoustic ground truth.
 const ranges=[[0,8],[9,24],[25,words.length-1]] as const;
 const captions:Caption[]=ranges.map(([s,e])=>sentenceFromWords(words.slice(s,e+1),'youtube',parsed));
 for(let i=0;i<captions.length-1;i++)captions[i].end=Math.min(captions[i].end,captions[i+1].start);
 const lesson:VideoRecord={id:'fixture87dd',url:'https://www.youtube.com/watch?v=fixture87dd',title:'7:45 fixture',captions,position:464.395,speed:1,subtitleMode:'both',updatedAt:1,captionStatus:'ready',captionPipelineVersion:2};
 assert.equal(captions[0].end,captions[1].start);
 assert.equal(captions[1].start,464.395);
 assert.equal(captions[1].end,captions[2].start);

 // 1) Shift 7:45 single sentence 0.2s earlier (464.395 -> 464.195): contracts previous sentence's estimated tail only.
 const earlier=synchronizeCaptions(lesson,{snapshotToken:captionSnapshotToken(lesson.captions),captionIds:[captions[1].id],anchorCaptionId:captions[1].id,targetTime:464.195,expected:[structuredClone(captions[1])],duration:1500});
 assert.ok(Math.abs(earlier.record.captions[1].start-464.195)<1e-9);
 assert.ok(Math.abs((earlier.record.captions[1].userOffset??0)+0.2)<1e-9);
 assert.equal(earlier.record.captions[1].sourceTiming?.start,464.395);
 assert.ok(Math.abs(earlier.record.captions[0].end-464.195)<1e-9);
 assert.equal(earlier.record.captions[0].sourceTiming?.end,captions[0].end,'Neighbour sourceTiming stays untouched');
 assert.equal(earlier.record.captions[0].timingAdjusted,undefined);
 assert.deepEqual(undoSynchronizedCaptions(earlier.record,earlier.history).captions,captions);

 // 2) Shift 7:45 single sentence 0.2s later (464.395 -> 464.595): contracts its own estimated playback tail at next sentence start.
 const later=synchronizeCaptions(lesson,{snapshotToken:captionSnapshotToken(lesson.captions),captionIds:[captions[1].id],anchorCaptionId:captions[1].id,targetTime:464.595,expected:[structuredClone(captions[1])],duration:1500});
 assert.ok(Math.abs(later.record.captions[1].start-464.595)<1e-9);
 assert.equal(later.record.captions[1].end,captions[2].start);
 assert.equal(later.record.captions[1].sourceTiming?.end,captions[1].end,'Target sourceTiming stays untouched');
 assert.deepEqual(later.record.captions[2],captions[2]);
 assert.deepEqual(undoSynchronizedCaptions(later.record,later.history).captions,captions);

 // 3) Colliding with credible spoken word onsets in neighbours prompts expanding range.
 assert.throws(()=>synchronizeCaptions(lesson,{snapshotToken:captionSnapshotToken(lesson.captions),captionIds:[captions[1].id],anchorCaptionId:captions[1].id,targetTime:462.5,expected:[structuredClone(captions[1])],duration:1500}),/扩大所选范围/);
 assert.throws(()=>synchronizeCaptions(lesson,{snapshotToken:captionSnapshotToken(lesson.captions),captionIds:[captions[1].id],anchorCaptionId:captions[1].id,targetTime:465.6,expected:[structuredClone(captions[1])],duration:1500}),/扩大所选范围/);
});

test('range sync accepts any sentence within the selected range as anchorCaptionId',()=>{
 const v=video();
 const mid=synchronizeCaptions(v,{snapshotToken:captionSnapshotToken(v.captions),captionIds:['a','b','c'],anchorCaptionId:'b',targetTime:5,expected:structuredClone(v.captions),duration:15});
 assert.deepEqual(mid.record.captions.map(c=>[c.id,c.start,c.end]),[['a',1,2],['b',5,6],['c',9,10]]);
 const last=synchronizeCaptions(v,{snapshotToken:captionSnapshotToken(v.captions),captionIds:['a','b','c'],anchorCaptionId:'c',targetTime:9.5,expected:structuredClone(v.captions),duration:15});
 assert.deepEqual(last.record.captions.map(c=>[c.id,c.start,c.end]),[['a',1.5,2.5],['b',5.5,6.5],['c',9.5,10.5]]);
 assert.throws(()=>synchronizeCaptions(v,{snapshotToken:captionSnapshotToken(v.captions),captionIds:['b','c'],anchorCaptionId:'a',targetTime:2,expected:structuredClone(v.captions.slice(1)),duration:15}),/参数无效|锚点/);
});


test('preview is invalidated by any neighbour change before persistence, including a harmless translation edit',()=>{
 const v=video(),preview=request(v,['b'],5),snapshot=structuredClone(v);
 v.captions[0].translation='Neighbour Chinese was corrected after opening preview';
 assert.throws(()=>synchronizeCaptions(v,preview),/快照.*修改/);
 assert.equal(v.captions[1].start,snapshot.captions[1].start);
 assert.throws(()=>synchronizeCaptions(v,{...request(v,['b'],5),snapshotToken:undefined}),/快照/);
});

test('an upstream English or timing edit invalidates downstream chained sync undo, while Chinese edits do not',()=>{
 const v=video(),first=synchronizeCaptions(v,request(v,['b'],5));
 first.record.lastCaptionSync={id:'first',captionIds:['b'],createdAt:1};
 const second=synchronizeCaptions(first.record,request(first.record,['c'],10));
 second.record.lastCaptionSync={id:'second',captionIds:['c'],createdAt:2};
 const chinese=structuredClone(second.record);chinese.captions[1].translation='Updated Chinese';
 assert.equal(canUndoSynchronizedCaptions(chinese,second.history),true);
 for(const field of ['text','start'] as const){
  const edited=structuredClone(second.record);
  if(field==='text')edited.captions[1].text='Corrected upstream sentence.';else edited.captions[1].start=5.1;
  assert.equal(canUndoSynchronizedCaptions(edited,second.history),false);
  assert.throws(()=>undoSynchronizedCaptions(edited,second.history),/失效/);
 }
});

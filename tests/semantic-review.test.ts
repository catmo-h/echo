import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AppSettings,Caption,CaptionWord} from '../src/shared/types';
import {AIService} from '../src/main/ai';
import {CaptionService} from '../src/main/captions';
import {applyBoundaryReview,joinCaptionWords,projectLines,punctuatedWords,sentenceFromWords,wordsForCaption} from '../src/main/sentences';
import {readThrough,residualWords,unpublishedPart} from '../src/main/caption-windows';
import {completedTranslationMatcher} from '../src/backend/caption-progress';

// Deterministic protocol fixtures. Recorded real-video timings are checked separately.
const settings={apiBaseUrl:'http://127.0.0.1:3425',apiKey:'',chatModel:'fixture',proxyUrl:'',whisperModel:'tiny.en',transcriptionProvider:'local',ytDlpPath:'',ffmpegPath:'',whisperPath:'',transcriptionModel:''} as AppSettings;
const timed=(text:string)=>text.split(' ').map((text,i)=>({text,start:i,end:i+.8}));
const row=(words:CaptionWord[],id='raw'):Caption=>({id,source:'automatic',start:words[0].start,end:words.at(-1)!.end,words,text:joinCaptionWords(words),translation:''});
const reply=(body:object)=>Response.json({choices:[{message:{content:JSON.stringify(body)}}]});

test('review joins a separated object and separates answers, exclamations and narration without rewriting a word',async t=>{
 const words=timed("Peppa don't use the muddy water oh dear Peppa has thrown it Is everybody ready Yes");
 const original=row(words);let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{
  const data=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  calls++;
  if(!data.draft)return reply({lines:["Peppa don't use","the muddy","water","Oh dear, Peppa has thrown it.","Is everybody ready yes."]});
  assert.equal(data.draft.length,5);
  return reply({edits:[
   {from:0,to:2,lines:["Peppa, don't use the muddy water!"]},
   {from:3,to:3,lines:['Oh dear!','Peppa has thrown it.']},
   {from:4,to:4,lines:['Is everybody ready?','Yes!']}
  ]});
 });
 const result=await new AIService(()=>settings).organizeCaptions([original]);
 assert.deepEqual(result.map(c=>c.text),["Peppa, don't use the muddy water!",'Oh dear!','Peppa has thrown it.','Is everybody ready?','Yes!']);
 assert.equal(calls,2);
 assert.deepEqual(result.flatMap(c=>c.words!.map(w=>[w.start,w.end])),words.map(w=>[w.start,w.end]));
 assert.deepEqual(residualWords([original],result,5),[]);
});

test('a local boundary repair must keep the range, word order and occurrence counts',()=>{
 const words=timed('Go now go now Yes');
 const draft=projectLines(['Go now','go now','Yes'],words);
 for(const lines of [['Go now'],['Go now go now go now'],['Now go go now'],['Go now go away']]){
  assert.throws(()=>applyBoundaryReview(draft,{edits:[{from:0,to:1,lines}]},words.length,words));
 }
 assert.throws(()=>applyBoundaryReview(draft,{edits:[{from:1,to:2,sentences:[{start:2,end:3}]}]},5));
 assert.throws(()=>applyBoundaryReview(draft,{edits:[{from:0,to:0,sentences:[{start:0,end:1}]},{from:0,to:1,sentences:[]}]},5));
 const changed=row([...words.slice(1),words[0]]);
 assert.throws(()=>residualWords([row(words)],[changed],1),/接缝|复核/);
 const repaired=applyBoundaryReview(draft,{edits:[{from:0,to:1,lines:['Go now, go now!']}]},5,words);
 assert.equal(repaired[1],draft[2]);
});

test('speaker switches survive omitted or escaped display markers and punctuation cannot double numeric separators',()=>{
 const words=timed('Any questions >> Yes >> 11,000 features');
 const draft=projectLines(['Any questions?','&gt;&gt; Yes!','11,000 features.'],words);
 assert.deepEqual(draft.map(b=>joinCaptionWords(punctuatedWords(words,b))),['Any questions?','>> Yes!','>> 11,000 features.']);
});

test('a single rolling cue may cross several lookaheads and is published only once by word occurrence',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'echo-seam-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const stop of [184,216]){
  const words=[
   {text:'Opening.',start:.2,end:177},
   {text:'Please',start:178,end:179},
   {text:'bring',start:179,end:180},
   {text:'the',start:180,end:181},
   {text:'water.',start:stop-.8,end:stop},
   {text:'Yes!',start:stop+.1,end:stop+.7},
   {text:'Later.',start:358,end:359}
  ];
  const source={...row(words),pendingOrganization:true};
  const [head]=readThrough([source],195);
  assert.equal(head[0].words!.at(-1)!.text,stop===184?'Yes!':'the');
  const prefixes:Caption[][]=[],calls:number[]=[],translated:string[]=[],contexts:string[]=[];
  const service=new CaptionService({getSettings:()=>settings,getTracks:async()=>[],workDir:dir,onJob:()=>{},
   organize:async (rows,_signal,_id,context)=>{
    const tokens=rows.flatMap(wordsForCaption);calls.push(tokens.length);
    assert.ok(context.before||tokens[0].text==='Opening.');
    let first=0;const sentences:Caption[]=[];
    for(const [i,w] of tokens.entries())if(/[.!?]$/.test(w.text)||i===tokens.length-1){
     sentences.push(sentenceFromWords(tokens.slice(first,i+1),'automatic',[]));first=i+1;
    }
    return sentences;
   },translate:async()=>{throw Error('expected ID mapping');},
   translateRows:async (rows,before,_signal,after)=>{
    translated.push(...rows.map(c=>c.text));contexts.push(before+'/'+after);
    return rows.map(c=>({...c,translation:'译 '+c.id})).reverse();
   },
   onPartial:(_id,rows)=>prefixes.push(rows)
  });
  const result=await service.prepare('abcdefghijk',false,[source]);
  assert.equal(prefixes[0].at(-1)?.end,stop);
  assert.deepEqual(prefixes[0].map(c=>c.text),['Opening.','Please bring the water.']);
  assert.deepEqual(translated,['Opening.','Please bring the water.','Yes!','Later.']);
  assert.deepEqual(result.map(c=>c.translation),result.map(c=>'译 '+c.id));
  assert.ok(contexts[0].includes('Yes!')&&contexts[1].includes('bring the water'));
  assert.equal(prefixes.length,2);assert.equal(new Set(result.map(c=>c.id)).size,4);
  if(stop===216)assert.ok(calls.length>=4);
  assert.deepEqual(result.flatMap(c=>c.words!.map(w=>w.text)),words.map(w=>w.text));
 }
});

test('partial translations retain valid shuffled IDs and only retry missing or truncated rows',async t=>{
 const rows=['First.','Second.','Third.','Fourth.'].map((text,i)=>row(timed(text),'id-'+i));
 const requested:string[][]=[];
 t.mock.method(globalThis,'fetch',async(_url:any,init:any)=>{
  const d=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  assert.match(d.context,/Earlier/);assert.match(d.context,/Later/);
  requested.push(d.items.map((item:any)=>item.id));
  return requested.length===1?reply({items:[{id:'id-3',translation:'第四。'},{id:'id-0',translation:'第一。'},{id:'id-1',translation:'第…'}]}):
    reply({items:[{id:'id-2',translation:'第三。'},{id:'id-1',translation:'第二。'}]});
 });
 const out=await new AIService(()=>settings).translateBatch(rows,undefined,'Earlier.','Later.');
 assert.deepEqual(requested,[['id-0','id-1','id-2','id-3'],['id-1','id-2']]);
 assert.deepEqual(out.map(c=>c.translation),['第一。','第二。','第三。','第四。']);
 const reuse=completedTranslationMatcher(out);
 assert.equal(reuse([{...rows[0],text:'Changed.'}])[0].translation,'');
 assert.equal(reuse([{...rows[0],id:'other',start:5,end:6}])[0].translation,'');
});

import {selectSegmentation,refineSegmentation} from '../src/main/segmentation';
import {publicationCount} from '../src/main/caption-windows';

test('content chooses timed replies, explicit turns, punctuated prose or continuous speech independently for each window',()=>{
 const dialogue=timed('Is everybody ready Yes').map((w,i)=>({...w,...(i===2?{heardMark:'?'}:i===3?{heardMark:'!'}:{})}));
 const turns=timed('>> Where now >> Home');
 const prose=timed('Dr. Jones left. She returned.');
 const talk=timed('If you need help please call me before you leave');
 for(const [words,mode,text] of [
  [dialogue,'dialogue',['Is everybody ready?','Yes!']],
  [turns,'turns',['>> Where now','>> Home']],
  [prose,'punctuated',['Dr. Jones left.','She returned.']],
  [talk,'continuous',['If you need help please call me before you leave']]
 ] as const){
  const strategy=selectSegmentation(words);
  assert.equal(strategy,mode);
  const boundaries=refineSegmentation(words,[{start:0,end:words.length-1}],strategy);
  assert.deepEqual(boundaries.map(b=>joinCaptionWords(punctuatedWords(words,b))),text);
 }
});

test('short dialogue uses intonation and protects names, objects, titles and independent exclamations',()=>{
 const input=timed("Anna don't use the muddy water oh dear She has fallen Mr Hill called");
 input[4].start+=.15;
 const draft=projectLines(["Anna, don't use",'the muddy','water.','Oh dear, she has fallen.','Mr','Hill called.'],input);
 const lines=refineSegmentation(input,draft,'dialogue').map(b=>joinCaptionWords(punctuatedWords(input,b)));
 assert.deepEqual(lines,["Anna, don't use the muddy water!",'Oh dear!','She has fallen.','Mr Hill called.']);
});

test('the window holds an unconfirmed last phrase despite a pause or a model punctuation guess',()=>{
 const more=row(timed('water'));
 more.start=230;
 const fragment=sentenceFromWords([{text:'Give',start:179,end:180},{text:'the',start:181,end:182}],'automatic',[]);
 assert.equal(publicationCount([fragment],180,false,more),0);
 const guessed=sentenceFromWords([{text:'Give',start:179,end:180},{text:'the.',start:181,end:182}],'automatic',[]);
 assert.equal(publicationCount([guessed],180,false,more,fragment.words![1]),0);
 assert.equal(publicationCount([guessed],180,false,more,{text:'Yes!',start:181,end:182}),1);
 assert.equal(publicationCount([fragment],180,true),1);
});

test('fresh rolling reads trim published occurrences and keep an identical later word',()=>{
 const raw=row(timed('one yes yes four'));
 const [rest]=unpublishedPart(raw,1.8);
 assert.deepEqual(rest.words,raw.words?.slice(2));
 assert.equal(rest.text,'yes four');
 assert.deepEqual(unpublishedPart(raw,3.9),[]);
 assert.deepEqual(unpublishedPart({...raw,translation:'已定稿'},1.8)[0].text,raw.text);
});

test('a trailing turn marker in a proposed line starts the reply during review',()=>{
 const words=timed('>> All set? >> Yes!');
 const result=refineSegmentation(words,[{start:0,end:3},{start:4,end:4}],'turns');
 assert.deepEqual(result.map(b=>joinCaptionWords(punctuatedWords(words,b))),['>> All set?','>> Yes!']);
});

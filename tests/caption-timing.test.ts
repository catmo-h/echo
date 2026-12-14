import test from 'node:test';
import assert from 'node:assert/strict';
import {wordsForCaption,separatePunctuatedSentences,sentenceFromWords} from '../src/main/sentences';
import {normalizeCaptionCues,parseCaptionText} from '../src/main/captions';

// Synthetic text with the json3 shape confirmed in publicly fetched YouTube
// automatic subtitles: the first word's zero tOffsetMs is omitted, while later
// words have explicit offsets. No production user records are used here.
test('YouTube json3 implicit first zero retains later exact word timestamps',()=>{
 const event={tStartMs:10000,dDurationMs:4000,segs:[
  {utf8:'First.'},{utf8:' Second.',tOffsetMs:800},{utf8:' Third.',tOffsetMs:2500}
 ]};
 const implicit=parseCaptionText(JSON.stringify({events:[event]}),'automatic','json3');
 const explicit=parseCaptionText(JSON.stringify({events:[{...event,segs:[{...event.segs[0],tOffsetMs:0},...event.segs.slice(1)]}]}),'automatic','json3');
 assert.deepEqual(implicit.map(c=>[c.text,c.start]),[['First.',10],['Second.',10.8],['Third.',12.5]]);
 assert.deepEqual(implicit,explicit,'Omitted zero must preserve the same text, IDs and timing as explicit zero');
});

test('YouTube json3 overlapping windows do not push the next sentence behind its word offset',()=>{
 const events=[
  {tStartMs:20000,dDurationMs:6000,segs:[{utf8:'This'},{utf8:' is',tOffsetMs:100},{utf8:' ready.',tOffsetMs:200}]},
  {tStartMs:21000,dDurationMs:4000,segs:[{utf8:'Next'},{utf8:' sentence.',tOffsetMs:500},{utf8:' Continue.',tOffsetMs:1000}]}
 ];
 const captions=parseCaptionText(JSON.stringify({events}),'automatic','json3');
 assert.deepEqual(captions.map(c=>[c.text,c.start,c.end]),[['This is ready.',20,21],['Next sentence.',21,22],['Continue.',22,25]]);
});

test('YouTube json3 text without any word offsets retains its untimed fallback',()=>{
 const event={tStartMs:10000,dDurationMs:4000,segs:[{utf8:'One.'},{utf8:' Two.'}]};
 const captions=parseCaptionText(JSON.stringify({events:[event]}),'automatic','json3');
 assert.deepEqual(captions.map(c=>[c.text,c.start]),[['One.',10],['Two.',12]]);
});

test('YouTube json3 does not infer a missing noninitial offset from the initial-zero exception',()=>{
 const event={tStartMs:10000,dDurationMs:6000,segs:[{utf8:'One.',tOffsetMs:0},{utf8:' Two.'},{utf8:' Six.',tOffsetMs:1000}]};
 const captions=parseCaptionText(JSON.stringify({events:[event]}),'automatic','json3');
 assert.deepEqual(captions.map(c=>[c.text,c.start]),[['One.',10],['Two.',12],['Six.',14]]);
});

test('an untimed display window cannot push a following precise sentence behind its word timestamps',()=>{
 const captions=normalizeCaptionCues([
  {start:10,end:15.5,text:'>> Oh.'},
  {start:10.9,end:17.7,text:'I know. Wave now.',words:[
   {text:'I',start:10.9,end:11.2},{text:'know.',start:11.2,end:11.8},
   {text:'Wave',start:11.8,end:12.2},{text:'now.',start:12.2,end:13}
  ]}
 ],'automatic');
 assert.deepEqual(captions.map(c=>[c.text,c.start,c.end]),[['>> Oh.',10,10.9],['I know.',10.9,11.8],['Wave now.',11.8,13]]);
});

test('bounded generic estimates never delete a later repetition with its own word timestamps',()=>{
 const captions=normalizeCaptionCues([
  {start:10,end:16,text:'We will'},
  {start:11,end:17,text:'We will finish.',words:[
   {text:'We',start:11,end:11.2},{text:'will',start:11.2,end:11.4},{text:'finish.',start:11.4,end:12}
  ]}
 ],'automatic');
 assert.deepEqual(captions.map(c=>[c.text,c.start,c.end]),[['We will We will finish.',10,12]]);
});

test('an untimed following cue leaves the existing word estimation fallback unchanged',()=>{
 const captions=normalizeCaptionCues([{start:10,end:16,text:'One. Two.'},{start:14,end:17,text:'Next.'}],'automatic');
 assert.deepEqual(captions.map(c=>[c.text,c.start,c.end]),[['One.',10,13],['Two.',13,14],['Next.',14,17]]);
});


test('a merged json3 segment with only one measured onset gives split sentences independent estimated starts',()=>{
 const captions=parseCaptionText(JSON.stringify({events:[{tStartMs:10000,dDurationMs:4000,segs:[{utf8:'Hi. Bye.',tOffsetMs:0}]}]}),'automatic','json3');
 assert.deepEqual(captions.map(c=>c.text),['Hi.','Bye.']);
 assert.equal(captions[0].start,10);assert.ok(captions[1].start>captions[0].start);
 assert.equal(captions[0].words?.[0].estimated,undefined);
 assert.equal(captions[1].words?.[0].estimated,true);
 assert.equal(captions[0].end,captions[1].start);
});

test('Japanese full stops split untimed cues into distinct original sentences without introducing spaces',()=>{
 const captions=normalizeCaptionCues([{start:0,end:6,text:'こんにちは。世界です。'}],'bilibili');
 assert.deepEqual(captions.map(c=>c.text),['こんにちは。','世界です。']);
 assert.equal(captions[0].start,0);assert.ok(captions[1].start>0);
});


test('legacy saved coarse word anchors also receive independent sentence starts before regrouping',()=>{
 const caption={id:'legacy-coarse',start:10,end:14,text:'Hi. Bye.',translation:'',source:'youtube' as const,words:[
  {text:'Hi.',start:10,end:14,endEstimated:true},{text:'Bye.',start:10,end:14,estimated:true,endEstimated:true}
 ]};
 const words=wordsForCaption(caption),boundaries=separatePunctuatedSentences(words,[{start:0,end:1}]);
 const captions=boundaries.map(({start,end})=>sentenceFromWords(words.slice(start,end+1),'youtube',[caption]));
 assert.equal(captions.length,2);assert.equal(captions[0].start,10);assert.ok(captions[1].start>10);
 assert.equal(caption.words[1].start,10,'Re-estimation cannot mutate saved source evidence');
});

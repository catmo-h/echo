import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseCaptionDocument,parseCaptionText,normalizeCaptionCues} from '../src/main/caption-normalization';
import type {Caption} from '../src/shared/types';
import {validateVideo} from '../src/main/store';
const fixture=(name:string)=>readFileSync(new URL('./fixtures/captions/'+name,import.meta.url),'utf8');
const words=(caps:Caption[])=>caps.flatMap(c=>c.words||[]);
const text=(caps:Caption[])=>words(caps).map(w=>w.text).join(' ');

test('Japanese punctuation preserves measured word anchors and independent sentence starts',()=>{
 const tokens=['今日は','、','日本語','です','。','次','です','。'];
 const parsed=parseCaptionDocument(JSON.stringify({segments:[{start:0,end:4,text:'今日は、日本語です。次です。',words:tokens.map((word,i)=>({word,start:i*.5,end:i*.5+.4}))}]}),'automatic');
 assert.deepEqual(parsed.captions.map(c=>c.text),['今日は、日本語です。','次です。']);assert.deepEqual(parsed.captions.map(c=>c.start),[0,2.5]);
 assert.deepEqual(words(parsed.captions).map(w=>w.start),tokens.map((_,i)=>i*.5));assert.ok(words(parsed.captions).every(w=>!w.estimated));assert.deepEqual(parsed.normalization.warnings,[]);
});
test('Japanese mixed numbers and Latin acronyms retain measured token times across a long source cue',()=>{
 const tokens=['20','11','年','の','A','I','教育','です','。'],source=tokens.join('');
 const parsed=parseCaptionDocument(JSON.stringify({segments:[{start:0,end:18,text:source,words:tokens.map((word,i)=>({word,start:i*2,end:i*2+1.8}))}]}),'automatic');
 assert.equal(parsed.captions[0].text,source);assert.equal(words(parsed.captions).length,tokens.length);assert.deepEqual(words(parsed.captions).map(w=>w.start),tokens.map((_,i)=>i*2));
 assert.ok(words(parsed.captions).slice(1).every(w=>w.joinLeft));assert.ok(words(parsed.captions).every(w=>!w.estimated));
 const record={id:'abcdefghijk',url:'https://www.youtube.com/watch?v=abcdefghijk',title:'Synthetic Japanese timing test',captions:parsed.captions,position:0,speed:1,subtitleMode:'both',updatedAt:0};validateVideo(record);
 const invalid=structuredClone(record);(invalid.captions[0].words![1] as any).joinLeft='invalid';assert.throws(()=>validateVideo(invalid),/逐词时间/);
});

test('synthetic VTT display rows and JSON3 produce identical words and onsets around 7:45',()=>{
 const vtt=parseCaptionDocument(fixture('youtube-745.vtt'),'automatic'),json=parseCaptionDocument(fixture('youtube-745.json3'),'automatic');
 const focus=(caps:Caption[])=>words(caps).filter(w=>w.start>=464.395&&w.start<471.395).map(w=>({text:w.text,start:w.start}));
 assert.deepEqual(focus(vtt.captions),focus(json.captions));
 assert.equal(focus(vtt.captions).map(w=>w.text).join(' '),'Blue bridge cloud seed canvas robin autumn music morning river and morning garden stream mist robinwindow.');
 assert.equal(vtt.format,'vtt');assert.equal(json.format,'json3');assert.ok(vtt.normalization.removedDisplayWords>0);assert.equal(json.normalization.removedDisplayWords,0);
 assert.ok(words(vtt.captions).every(w=>w.endEstimated&&w.cueId));
});

test('distinct repeated source onsets survive overlapping JSON3 display durations',()=>{
 const caps=parseCaptionText(fixture('youtube-synthetic-repetitions.json3'),'automatic'),all=words(caps);
 assert.deepEqual(all.filter(w=>w.text==="there's").map(w=>w.start),[572.097,572.797]);
 assert.deepEqual(all.filter(w=>w.text==='and'&&w.start>944&&w.start<945).map(w=>w.start),[944.301,944.701]);
 assert.deepEqual(all.filter(w=>w.text==='more'&&w.start>944&&w.start<945).map(w=>w.start),[944.401,944.801]);
});

test('ordinary SRT, VTT and Bilibili retain real repeated speech despite display overlap',()=>{
 const srt='1\n00:00:00,000 --> 00:00:10,000\nGo now.\n\n2\n00:00:02,000 --> 00:00:03,000\nGo now.';
 for(const content of [srt,'WEBVTT\n\n'+srt])assert.equal(text(parseCaptionText(content)),'Go now. Go now.');
 const body={body:[{from:0,to:10,content:'Go now.'},{from:2,to:3,content:'Go now.'}]};
 assert.equal(text(parseCaptionText(JSON.stringify(body),'bilibili','bilibili-json')),'Go now. Go now.');
 const caps=normalizeCaptionCues([{start:0,end:10,text:'Go now.',words:[{text:'Go',start:0,end:.2},{text:'now.',start:.2,end:.6}]},{start:2,end:3,text:'Go now.',words:[{text:'Go',start:2,end:2.2},{text:'now.',start:2.2,end:2.6}]}]);
 assert.deepEqual(words(caps).map(w=>w.start),[0,.2,2,2.2]);
});

test('VTT preserves single-space empty rows and derives word starts from inline timestamps',()=>{
 const input='WEBVTT\nKind: captions\n\n00:00:00.000 --> 00:00:01.000\n \n[music]\n\n00:00:02.000 --> 00:00:03.000\n \nHello<00:00:02.500><c> world.</c>\n\n00:00:03.000 --> 00:00:03.010\nHello world.\n \n';
 const result=parseCaptionDocument(input);
 assert.equal(text(result.captions),'[music] Hello world.');
 assert.equal(words(result.captions).find(w=>w.text==='Hello')!.start,2);assert.equal(words(result.captions).find(w=>w.text==='world.')!.start,2.5);
 assert.ok(words(result.captions).filter(w=>w.text!=='[music]').every(w=>!w.estimated&&w.endEstimated));
 assert.equal(words(result.captions).find(w=>w.text==='[music]')!.estimated,true);
});

test('VTT punctuation refresh removes only the retained row while keeping a new repeated timed line',()=>{
 const input='WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n \nHello<00:00:01.500> world\n\n00:00:02.000 --> 00:00:02.010\nHello world.\n \n\n00:00:02.010 --> 00:00:03.000\nHello world.\nHello<00:00:02.500> world.\n\n00:00:03.000 --> 00:00:03.010\nHello world.\n \n\n00:00:03.010 --> 00:00:04.000\nHello world.\nworld.\n';
 const result=parseCaptionDocument(input);
 assert.equal(text(result.captions),'Hello world. Hello world. world.');
 assert.deepEqual(words(result.captions).filter(w=>w.text==='Hello').map(w=>w.start),[1,2.01]);
 assert.equal(words(result.captions).at(-1)!.start,3.01);
});

test('VTT display reconciliation has no hundred-word overlap limit',()=>{
 const line=Array.from({length:120},(_,i)=>'word'+i).join(' '),timed=line+'<00:00:01.500> tail';
 const input=`WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n \n${timed}\n\n00:00:02.000 --> 00:00:02.010\n${line} tail\n \n\n00:00:02.010 --> 00:00:03.000\n${line} tail\nNext<00:00:02.500> sentence.\n`;
 const result=parseCaptionDocument(input);assert.equal(words(result.captions).length,123);assert.equal(result.normalization.removedDisplayWords,242);
});

test('JSON3 window replacement, append fragments and distinct windows retain correct source text',()=>{
 const result=parseCaptionDocument(JSON.stringify({events:[
  {tStartMs:0,dDurationMs:1000,wWinId:1,segs:[{utf8:'Wrong.'}]},
  {tStartMs:0,dDurationMs:1000,wWinId:1,segs:[{utf8:'Right.'}]},
  {tStartMs:0,dDurationMs:1000,wWinId:2,segs:[{utf8:'Right.'}]},
  {tStartMs:2000,dDurationMs:1000,wWinId:1,segs:[{utf8:'Hel'}]},
  {tStartMs:2100,dDurationMs:900,wWinId:1,aAppend:1,segs:[{utf8:'lo'}]},
  {tStartMs:2300,dDurationMs:700,wWinId:1,aAppend:1,segs:[{utf8:' Hello.'}]},
  {tStartMs:3000,wWinId:1,aAppend:1,segs:[{utf8:'\n'}]},
  {tStartMs:3010,dDurationMs:1000,wWinId:1,aAppend:1,segs:[{utf8:'Again.'}]}
 ]}));
 assert.equal(text(result.captions),'Right. Right. Hello Hello. Again.');
 assert.equal(result.normalization.removedDisplayWords,1);assert.equal(result.normalization.joinedAppendFragments,1);
 assert.equal(words(result.captions).find(w=>w.text==='Hello')!.start,2);
});

test('JSON3 later identical speech in the same window is never treated as a replacement',()=>{
 const caps=parseCaptionText(JSON.stringify({events:[{tStartMs:0,dDurationMs:10000,wWinId:1,segs:[{utf8:'Go now.'}]},{tStartMs:2000,dDurationMs:1000,wWinId:1,segs:[{utf8:'Go now.'}]}]}));
 assert.equal(text(caps),'Go now. Go now.');assert.deepEqual(words(caps).filter(w=>w.text==='Go').map(w=>w.start),[0,2]);
});

test('a multiword source anchor keeps its coarse start and marks the noninitial word estimated',()=>{
 const json=parseCaptionText(JSON.stringify({events:[{tStartMs:1000,dDurationMs:3000,wWinId:1,segs:[{utf8:'a software',tOffsetMs:0},{utf8:' engineer.',tOffsetMs:1000}]}]}));
 assert.deepEqual(words(json).map(w=>[w.text,w.start,!!w.estimated,!!w.endEstimated]),[['a',1,false,true],['software',1+2/11,true,true],['engineer.',2,false,true]]);
});

test('an invalid individual ASR alignment never removes that word from the source text',()=>{
 const result=parseCaptionDocument(JSON.stringify({segments:[{start:0,end:3,text:'Keep all words.',words:[{word:'Keep',start:0,end:1},{word:'all',start:2,end:1},{word:'words.',start:2,end:3}]}]}),'automatic');
 assert.equal(text(result.captions),'Keep all words.');assert.ok(words(result.captions).every(w=>w.estimated));assert.ok(result.normalization.warnings.includes('invalid-word-times-fallback'));
});

test('VTT preserves source onsets in the ten-millisecond display transition allowance',()=>{
 const input='WEBVTT\n\n00:00:01.000 --> 00:00:01.990\nOne<00:00:02.000> two\n\n00:00:01.990 --> 00:00:02.000\nOne two\n \n';
 const result=parseCaptionDocument(input);assert.equal(text(result.captions),'One two');assert.deepEqual(words(result.captions).map(w=>w.start),[1,2]);assert.equal(result.normalization.warnings.includes('invalid-vtt-inline-times-fallback'),false);
});

test('spoken arrows and subtitle identifiers are not mistaken for timing headers or speech',()=>{
 const input='WEBVTT\n\nfirst-cue\n00:00:01.000 --> 00:00:02.000\nUse --> arrows.\n1 --> 2\n\nsecond-cue\n00:00:03.000 --> 00:00:04.000\nThen continue.\n';
 assert.equal(text(parseCaptionText(input)),'Use --> arrows. 1 --> 2 Then continue.');
});

test('a rolling display cannot consume the same words in another region or layout',()=>{
 for(const nextWindow of ['region:right','region:left position:80%']){
  const input=`WEBVTT\n\n00:00:00.000 --> 00:00:01.000 region:left\nHello<00:00:00.500> world\n\n00:00:01.000 --> 00:00:01.010 region:left\nHello world\n \n\n00:00:01.010 --> 00:00:02.000 ${nextWindow}\nHello world\nNew<00:00:01.500> speech.\n`;
  const result=parseCaptionDocument(input);
  assert.equal(text(result.captions),'Hello world Hello world New speech.');
  assert.equal(result.normalization.removedDisplayWords,2);
 }
});

test('interleaved independent regions each reconcile only their own display rows',()=>{
 const input='WEBVTT\n\n00:00:00.000 --> 00:00:01.000 region:left\nHello<00:00:00.500> world\n\n00:00:00.100 --> 00:00:01.100 region:right\nHello<00:00:00.600> world\n\n00:00:01.000 --> 00:00:01.010 region:left\nHello world\n \n\n00:00:01.100 --> 00:00:01.110 region:right\nHello world\n \n';
 const result=parseCaptionDocument(input);
 assert.equal(text(result.captions),'Hello world Hello world');
 assert.deepEqual(words(result.captions).filter(w=>w.text==='Hello').map(w=>w.start),[0,.1]);
 assert.equal(result.normalization.removedDisplayWords,4);
});

test('a new speaker saying the same words is not a retained display row',()=>{
 const input='WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v.first Alice>Hello<00:00:00.500> world\n\n00:00:01.000 --> 00:00:01.010\n<v.first Alice>Hello world\n \n\n00:00:01.010 --> 00:00:02.000\n<v.second Bob>Hello world\n<v.second Bob>New<00:00:01.500> speech.\n';
 const result=parseCaptionDocument(input);
 assert.equal(text(result.captions),'Hello world Hello world New speech.');
 assert.equal(result.normalization.removedDisplayWords,2);
});

test('a gap ends rolling-display inference so later unmarked repeated speech survives',()=>{
 for(const gapStart of ['00:00:01.050','00:00:10.000']){
  const input=`WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello<00:00:00.500> world\n\n00:00:01.000 --> 00:00:01.010\nHello world\n \n\n${gapStart} --> 00:00:11.000\nGo now.\n\n00:00:11.000 --> 00:00:12.000\nGo now.\nPlease go.\n`;
  const result=parseCaptionDocument(input);
  assert.equal(text(result.captions),'Hello world Go now. Go now. Please go.');
  assert.equal(result.normalization.removedDisplayWords,2);
 }
});

test('plain JSON and ASR code-like speech is not stripped as HTML markup',()=>{
 const original='Use <string> and x < y > z. Keep <b> literally.';
 const contents=[
  JSON.stringify({events:[{tStartMs:0,dDurationMs:10000,wWinId:1,segs:[{utf8:original}]}]}),
  JSON.stringify({body:[{from:0,to:10,content:original}]}),
  JSON.stringify({segments:[{start:0,end:10,text:original}]})
 ];
 for(const input of contents)assert.equal(text(parseCaptionText(input)),original);
 const vtt='WEBVTT\n\n00:00:00.000 --> 00:00:10.000\nUse <string> and x < y > z. <b>Keep</b> formatting.';
 assert.equal(text(parseCaptionText(vtt)),'Use <string> and x < y > z. Keep formatting.');
});

test('malformed ASR word content falls back to complete segment text without dropping speech',()=>{
 const result=parseCaptionDocument(JSON.stringify({segments:[{start:0,end:2,text:'Keep both.',words:[{start:0,end:1,word:'Keep'},{start:1,end:2,word:42}]}]}));
 assert.equal(text(result.captions),'Keep both.');
 assert.ok(result.normalization.warnings.includes('invalid-word-times-fallback'));
 assert.ok(words(result.captions).every(word=>word.estimated));
});

test('SRT dialogue starting with NOTE, STYLE or REGION is preserved while VTT metadata blocks are stripped',()=>{
 const srt='1\n00:00:01,000 --> 00:00:03,000\nNOTE to self: check this.\n\n2\n00:00:04,000 --> 00:00:05,500\nSTYLE matters.\n\n3\n00:00:06,000 --> 00:00:07,500\nREGION West.';
 assert.equal(text(parseCaptionText(srt,'automatic','srt')),'NOTE to self: check this. STYLE matters. REGION West.');
 const vtt='WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nSpoken line.\n\nNOTE translator comment\nshould not appear\n\n00:00:04.000 --> 00:00:05.000\nNext line.';
 assert.equal(text(parseCaptionText(vtt,'automatic','vtt')),'Spoken line. Next line.');
});

test('ASR word timestamps survive punctuation, casing and split-contraction differences from segment text',()=>{
 const payload={segments:[
  {start:0,end:2,text:'Hello, world!',words:[{word:'hello',start:0.1,end:0.5},{word:'world',start:0.7,end:1.4}]},
  {start:2.5,end:4.5,text:"Don't stop.",words:[{word:'don',start:2.6,end:2.8},{word:"'t",start:2.8,end:2.95},{word:'stop',start:3.1,end:3.7},{word:'.',start:3.7,end:3.75}]}
 ]};
 const doc=parseCaptionDocument(JSON.stringify(payload),'automatic');
 assert.equal(doc.normalization.warnings.includes('invalid-word-times-fallback'),false);
 assert.deepEqual(doc.captions.map(c=>c.text),['Hello, world!',"Don't stop."]);
 const all=words(doc.captions);
 assert.ok(all.every(w=>!w.estimated&&!w.endEstimated));
 assert.deepEqual(all.map(w=>[w.text,w.start,w.end]),[['Hello,',0.1,0.5],['world!',0.7,1.4],["Don't",2.6,2.95],['stop.',3.1,3.75]]);
});

test('VTT tracks row rollup, long top-row holds, 1-word rollups, and evicts scrolled-off rows so genuine 1-word repeats survive',()=>{
 const input=[
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:01.800',
  ' ',
  'Yes.',
  '',
  '00:00:01.800 --> 00:00:03.200',
  'Yes.',
  'okay<00:00:02.300> then',
  '',
  '00:00:03.200 --> 00:00:05.500',
  'okay then.',
  ' ',
  '',
  '00:00:05.500 --> 00:00:06.800',
  'okay then.',
  'Yes.',
  '',
  '00:00:06.800 --> 00:00:09.500',
  'Yes.',
  ' ',
  ''
 ].join('\n');
 const doc=parseCaptionDocument(input,'automatic');
 assert.equal(text(doc.captions),'Yes. okay then. Yes.');
 assert.deepEqual(words(doc.captions).filter(w=>w.text==='Yes.').map(w=>w.start),[1,5.5]);
});

test('JSON3 clears wWinId windows, deduplicates only exact-timestamp window prefixes, and interpolates whole-cue untimed paragraphs',()=>{
 const events=[
  {tStartMs:1000,dDurationMs:4000,wWinId:1,segs:[{utf8:'Hello'},{utf8:' world',tOffsetMs:500}]},
  {tStartMs:1500,dDurationMs:4000,wWinId:1,segs:[{utf8:'world,'},{utf8:' again.',tOffsetMs:600}]},
  {wWinId:1},
  {tStartMs:10000,dDurationMs:6000,wWinId:2,segs:[{utf8:'Welcome back everyone, today we build.'}]}
 ];
 const doc=parseCaptionDocument(JSON.stringify({events}),'youtube','json3');
 const firstWords=words(doc.captions).filter(w=>w.start<5);
 assert.deepEqual(firstWords.map(w=>[w.text,w.start]),[['Hello',1],['world,',1.5],['again.',2.1]]);
 const wholeCueWords=words(doc.captions).filter(w=>w.start>=10);
 assert.equal(wholeCueWords.length,6);
 assert.ok(wholeCueWords.every(w=>w.estimated===true));
 assert.ok(wholeCueWords[3].start>wholeCueWords[0].start,'Split clauses in untimed JSON3 cues receive distinct interpolated starts');
});

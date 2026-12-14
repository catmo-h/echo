import type {Caption,CaptionSource,CaptionWord} from '../shared/types';
import {captionTokens,joinCaptionWords,sentenceEnding} from './sentences';

export interface CaptionCue {start:number;end:number;text:string;words?:CaptionWord[];uncertain?:boolean;cueId?:string}
export type CaptionDocumentFormat='json3'|'vtt'|'srt'|'bilibili-json'|'asr-json'|'timedtext-xml'|'unknown';
export interface CaptionNormalization {
 version:2;inputCues:number;inputWords:number;outputWords:number;removedDisplayWords:number;joinedAppendFragments:number;
 preciseStarts:number;estimatedStarts:number;estimatedEnds:number;invalidCues:number;warnings:string[];
}
export interface ParsedCaptionDocument {captions:Caption[];format:CaptionDocumentFormat;normalization:CaptionNormalization}
interface WorkingCue extends CaptionCue {suppressed?:boolean}
const diagnostics=():CaptionNormalization=>({version:2,inputCues:0,inputWords:0,outputWords:0,removedDisplayWords:0,joinedAppendFragments:0,preciseStarts:0,estimatedStarts:0,estimatedEnds:0,invalidCues:0,warnings:[]});
function warn(d:CaptionNormalization,value:string){if(!d.warnings.includes(value))d.warnings.push(value);}
function finite(value:unknown):value is number{return typeof value==='number'&&Number.isFinite(value);}
function num(value:unknown,fallback=0){return finite(value)?value:fallback;}
function tokens(text:string){return captionTokens(text);}
function join(words:CaptionWord[]){return joinCaptionWords(words);}
export function decodeCaptionText(value:string,markup=true):string {
 // JSON/ASR text is already plain text. In cue markup, remove only recognized
 // formatting and timing tags; spoken code such as <string> must survive.
 const plain=markup?value.replace(/<br\s*\/?\s*>/gi,' ').replace(/<(?:\d{2,}:)?\d{2}:\d{2}\.\d{3}>/g,'').replace(/<\/?(?:b|i|u|ruby|rt|font|c|v|lang)(?:\.[\w-]+)*(?:\s+[^>]*)?>/gi,''):value;
 return plain.replace(/&#(x[\da-f]+|\d+);/gi,(_,n:string)=>{
  const c=n.toLowerCase().startsWith('x')?parseInt(n.slice(1),16):parseInt(n,10);
  return Number.isFinite(c)&&c>0&&c<=0x10ffff?String.fromCodePoint(c):'';
 }).replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi,(_,s:string)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ','#39':"'"}[s.toLowerCase()]||'')).replace(/\s+/g,' ').trim();
}
function time(value:string):number {
 const pieces=value.replace(',','.').split(':').map(Number);
 return pieces.some(n=>!Number.isFinite(n))?NaN:pieces.reduce((n,p)=>n*60+p,0);
}
function spanWords(text:string,start:number,end:number,cueId:string,preciseStart:boolean,preciseEnd=false):CaptionWord[]{
 const parts=tokens(text),length=parts.reduce((s,w)=>s+w.length+1,0)||1;let offset=0;
 return parts.map((text,index)=>{const s=start+(end-start)*offset/length;offset+=text.length+1;
  return {text,start:s,end:Math.max(s+.000001,start+(end-start)*offset/length),...(preciseStart&&index===0?{}:{estimated:true}),...(preciseEnd&&index===parts.length-1?{}:{endEstimated:true}),cueId};
 });
}
function wordCore(value:string):string {
 return value.normalize('NFKC').toLocaleLowerCase('en').replace(/’/g,"'").replace(/[^\p{L}\p{N}']+/gu,'');
}
function alignAsrWords(rawWords:CaptionWord[],cueText:string,id:string):CaptionWord[]|undefined {
 if(!rawWords.length)return undefined;
 for(let i=0;i<rawWords.length;i++){
  const w=rawWords[i];
  if(typeof w.text!=='string'||!w.text.trim()||!finite(w.start)||!finite(w.end)||w.start<0||w.end<w.start)return undefined;
  if(i>0&&w.start<rawWords[i-1].start)return undefined;
 }
 const normalizeEnd=(w:CaptionWord):CaptionWord=>({...w,cueId:w.cueId||id,...(w.end<=w.start?{end:w.start+.05,endEstimated:true}:{})});
 if(join(rawWords)===cueText)return rawWords.map(normalizeEnd);
 // Japanese ASR can split a number or Latin acronym into several measured
 // tokens. Keep their onsets and recover only the spaces from the source cue.
 if(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(cueText)&&rawWords.map(w=>w.text).join('').replace(/\s/g,'')===cueText.replace(/\s/g,'')){
  let cursor=0;
  const measured=rawWords.map((w,i)=>{
   const previous=cursor;while(/\s/.test(cueText[cursor]||'')&&cursor<cueText.length)cursor++;
   const from=cursor;
   for(const character of w.text.replace(/\s/g,'')){while(/\s/.test(cueText[cursor]||'')&&cursor<cueText.length)cursor++;cursor+=character.length;}
   return normalizeEnd({...w,text:cueText.slice(from,cursor),...(i&&from===previous?{joinLeft:true}:{})});
  });
  if(join(measured)===cueText)return measured;
 }
 const surface=tokens(cueText);
 if(!surface.length)return undefined;
 if(surface.length===rawWords.length&&surface.every((tok,i)=>{const a=wordCore(tok),b=wordCore(rawWords[i].text);return a.length>0&&a===b;})){
  return rawWords.map((w,i)=>normalizeEnd({...w,text:surface[i]}));
 }
 // Handle ASR engines that split contractions or standalone punctuation tokens in words[].
 const aligned:CaptionWord[]=[];let cursor=0;
 while(cursor<rawWords.length&&!wordCore(rawWords[cursor].text))cursor++;
 for(const tok of surface){
  const targetCore=wordCore(tok);
  if(!targetCore){
   if(aligned.length&&cursor<rawWords.length&&!wordCore(rawWords[cursor].text)){
    aligned[aligned.length-1].text+=tok;
    aligned[aligned.length-1].end=Math.max(aligned[aligned.length-1].end,rawWords[cursor].end);
    cursor++;continue;
   }
   return undefined;
  }
  if(cursor>=rawWords.length)return undefined;
  let combined='',start=rawWords[cursor].start,end=rawWords[cursor].end,used=0;
  while(cursor<rawWords.length&&combined.length<targetCore.length){
   const part=wordCore(rawWords[cursor].text);
   if(!part&&used===0)return undefined;
   combined+=part;end=Math.max(end,rawWords[cursor].end);cursor++;used++;
  }
  if(combined!==targetCore)return undefined;
  while(cursor<rawWords.length&&!wordCore(rawWords[cursor].text)){end=Math.max(end,rawWords[cursor].end);cursor++;}
  aligned.push(normalizeEnd({text:tok,start,end,cueId:id}));
 }
 return cursor===rawWords.length&&aligned.length?aligned:undefined;
}
function cueWords(cue:CaptionCue,id:string,d:CaptionNormalization):CaptionWord[]{
 if(cue.words?.length){
  const aligned=alignAsrWords(cue.words,cue.text,id);
  if(aligned)return aligned;
  // A partially invalid alignment is not permission to silently discard its words.
  warn(d,'invalid-word-times-fallback');
 }
 return spanWords(cue.text,cue.start,cue.end,id,false);
}
function captionsFromCues(cues:WorkingCue[],source:CaptionSource,d:CaptionNormalization):Caption[]{
 const sorted=cues.filter(c=>{const valid=!c.suppressed&&finite(c.start)&&finite(c.end)&&c.start>=0&&c.end>c.start&&!!c.text.trim();if(!c.suppressed&&!valid&&c.text.trim())d.invalidCues++;return valid;}).sort((a,b)=>a.start-b.start||a.end-b.end);
 const words:CaptionWord[]=[];
 for(let i=0;i<sorted.length;i++){
  const cue=sorted[i],following=sorted[i+1];
  // Bound estimates only; genuine word starts are never moved to hide overlap.
  const bounded=!cue.words?.length&&!!following?.words?.length&&following.start>cue.start&&following.start<cue.end;
  const next=cueWords(bounded?{...cue,end:following.start}:cue,cue.cueId||`cue-${i}`,d);
  if(cue.uncertain&&next.length)next[0]={...next[0],text:'[听不清] '+next[0].text};
  words.push(...next);
 }
 // Source formats often timestamp onsets only. Mark and bound inferred ends without
 // touching known ASR word ends or using overlapping display durations as dedup evidence.
 for(let i=0;i<words.length-1;i++)if(words[i].endEstimated&&words[i+1].start>words[i].start)words[i].end=Math.min(words[i].end,words[i+1].start);
 const results:Caption[]=[];let current:CaptionWord[]=[];
 const flush=()=>{if(!current.length)return;const start=current[0].start,end=Math.max(...current.map(w=>w.end)),text=join(current);if(text&&end>start)results.push({id:`c-${Math.round(start*1000)}-${results.length}`,start,end,text,translation:'',source,words:current});current=[];};
 for(const word of words){
  if(current.length&&(word.start<current[current.length-1].start||word.start-current[current.length-1].end>.9||current.length>=1000))flush();
  current.push(word);if(sentenceEnding(word.text))flush();
 }
 flush();
 for(let i=0;i<results.length-1;i++)if(results[i+1].start>results[i].start)results[i].end=Math.min(results[i].end,results[i+1].start);
 d.outputWords=words.length;d.estimatedStarts=words.filter(w=>w.estimated).length;d.preciseStarts=words.length-d.estimatedStarts;d.estimatedEnds=words.filter(w=>w.endEstimated).length;
 if(d.estimatedStarts)warn(d,'estimated-word-starts');
 return results;
}

/** Generic cue normalization has no rolling-display semantics. Identical speech in
 * different cues is retained even when their display intervals overlap. */
export function normalizeCaptionCues(cues:CaptionCue[],source:CaptionSource='youtube'):Caption[]{
 const d=diagnostics();d.inputCues=cues.length;d.inputWords=cues.reduce((n,c)=>n+tokens(c.text).length,0);
 return captionsFromCues(cues.map((c,i)=>({...c,cueId:c.cueId||`cue-${i}`})),source,d);
}

function json3Cues(events:any[],d:CaptionNormalization):WorkingCue[]{
 const cues:WorkingCue[]=[];
 const windows=new Map<string,{anchor:number;end:number;raw:string;cues:WorkingCue[]}>();
 for(let index=0;index<events.length;index++){
  const e=events[index];if(!e||!Array.isArray(e.segs)){if(e&&(e.wWinId!==undefined||e.id!==undefined))windows.delete(String(e.wWinId??e.id));continue;}
  d.inputCues++;
  const raw=e.segs.map((s:any)=>typeof s?.utf8==='string'?s.utf8:'').join(''),text=decodeCaptionText(raw,false);
  const windowId=e.wWinId===undefined?undefined:String(e.wWinId),previous=windowId===undefined?undefined:windows.get(windowId);
  if(!text){if(e.aAppend===1&&previous)previous.raw+=raw;else if(windowId!==undefined&&e.aAppend!==1)windows.delete(windowId);continue;}
  d.inputWords+=tokens(text).length;
  if(!finite(e.tStartMs)||e.tStartMs<0){d.invalidCues++;continue;}
  const start=e.tStartMs/1000,end=start+Math.max(.05,num(e.dDurationMs,num(events[index+1]?.tStartMs,e.tStartMs+3000)-e.tStartMs)/1000),id=`json3-${windowId??'event'}-${index}`;
  const segments=e.segs.filter((s:any)=>typeof s?.utf8==='string'&&s.utf8.trim());
  const offsetsValid=segments.every((s:any,i:number)=>(finite(s.tOffsetMs)&&s.tOffsetMs>=0||i===0&&s.tOffsetMs===undefined)&&(i===0||num(s.tOffsetMs)>=num(segments[i-1].tOffsetMs)));
  // Multi-word single-segment cues without tOffsetMs are whole-cue captions: leave words undefined so cueWords interpolates with estimated=true.
  const hasWordTimes=offsetsValid&&(segments.some((s:any)=>finite(s.tOffsetMs))||(windowId!==undefined&&(segments.length>1||tokens(text).length<=2)));
  let words:CaptionWord[]|undefined;
  if(hasWordTimes){words=segments.flatMap((s:any,i:number)=>{const at=(e.tStartMs+num(s.tOffsetMs))/1000,next=i+1<segments.length?(e.tStartMs+num(segments[i+1].tOffsetMs))/1000:end;return spanWords(decodeCaptionText(s.utf8,false),at,Math.max(at+.03,next),id,true);});}
  else if(!offsetsValid)warn(d,'invalid-json3-offsets-fallback');
  const cue:WorkingCue={start,end,text,words,cueId:id};
  if(windowId!==undefined){
   if(e.aAppend===1&&previous){
    // aAppend appends characters to that window; do not text-deduplicate actual
    // repetitions. A split partial word is joined using the source whitespace.
    const last=previous.cues.at(-1),firstWords=words||spanWords(text,start,end,id,false),lastWords=last&&(last.words||cueWords(last,last.cueId!,d));
    if(last&&lastWords?.length&&firstWords.length&&!/\s$/.test(previous.raw)&&!/^\s/.test(raw)){
     const a=lastWords.at(-1)!,b=firstWords.shift()!;a.text+=b.text;a.end=Math.max(a.end,b.end);a.endEstimated=true;last.words=lastWords;last.text=join(lastWords);last.end=Math.max(last.end,a.end);cue.words=firstWords;cue.text=join(firstWords);d.joinedAppendFragments++;
    }
    previous.raw+=raw;previous.end=Math.max(previous.end,end);previous.cues.push(cue);
   }else{
    // Replacing the same window at the same timestamp revises an existing display
    // frame. A later timestamp is new speech unless prefix words share the exact same absolute word start in this active window.
    if(previous&&Math.abs(previous.anchor-start)<.000001){
     for(const old of previous.cues){if(!old.suppressed){old.suppressed=true;d.removedDisplayWords+=tokens(old.text).length;}}
     windows.set(windowId,{anchor:start,end,raw,cues:[cue]});
    }else if(previous&&start<previous.end&&cue.words?.length){
     const activeWords=previous.cues.filter(old=>!old.suppressed).flatMap(old=>old.words||[]);
     let matchStart=-1;
     for(let p=0;p<activeWords.length;p++){
      if(Math.abs(activeWords[p].start-cue.words[0].start)<=.002&&wordCore(activeWords[p].text)===wordCore(cue.words[0].text)){matchStart=p;break;}
     }
     if(matchStart>=0){
      let shared=0;
      while(matchStart+shared<activeWords.length&&shared<cue.words.length){
       const oldWord=activeWords[matchStart+shared],newWord=cue.words[shared];
       if(Math.abs(oldWord.start-newWord.start)>.002||wordCore(oldWord.text)!==wordCore(newWord.text))break;
       oldWord.text=newWord.text;shared++;
      }
      if(shared>0){
       for(const old of previous.cues)if(!old.suppressed&&old.words?.length)old.text=join(old.words);
       d.removedDisplayWords+=shared;
       const remaining=cue.words.slice(shared);
       if(!remaining.length){cue.suppressed=true;}
       else{cue.words=remaining;cue.start=remaining[0].start;cue.end=Math.max(end,...remaining.map(w=>w.end));cue.text=join(remaining);}
      }
     }
     const kept=[...previous.cues.filter(old=>!old.suppressed),...(cue.suppressed?[]:[cue])];
     windows.set(windowId,{anchor:start,end:Math.max(previous.end,end),raw,cues:kept});
    }else{
     windows.set(windowId,{anchor:start,end,raw,cues:[cue]});
    }
   }
  }
  cues.push(cue);
 }
 return cues;
}
interface VttCue {start:number;end:number;lines:string[];id:string;inline:boolean;window:string;session:number}
const inlinePattern=/<((?:\d{2,}:)?\d{2}:\d{2}\.\d{3})>/g;
const cueTimingPattern=/^\s*((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3})(?:[ \t]+(.*))?$/;
function hasInline(line:string){return new RegExp(inlinePattern.source).test(line);}
function lineContext(line:string){return [...line.matchAll(/<(v|lang)(?:\.[\w-]+)*\s+([^>]*)>/gi)].map(match=>`${match[1].toLowerCase()}:${match[2].trim()}`).join('|');}
function inlineWords(line:string,cue:VttCue,id:string,d:CaptionNormalization):CaptionWord[]{
 const chunks:{text:string;start:number}[]=[];let start=cue.start,last=0,match:RegExpExecArray|null;const re=new RegExp(inlinePattern.source,'g');let valid=true;
 while((match=re.exec(line))){const text=decodeCaptionText(line.slice(last,match.index));if(text)chunks.push({text,start});const next=time(match[1]);if(!finite(next)||next<start||next<cue.start||next>cue.end+.051)valid=false;start=next;last=match.index+match[0].length;}
 const tail=decodeCaptionText(line.slice(last));if(tail)chunks.push({text:tail,start});
 if(!valid){warn(d,'invalid-vtt-inline-times-fallback');return spanWords(decodeCaptionText(line),cue.start,cue.end,id,false);}
 return chunks.flatMap((chunk,i)=>spanWords(chunk.text,chunk.start,Math.max(chunk.start+.000001,chunks[i+1]?.start??cue.end),id,true));
}
function vttCues(content:string,isVtt:boolean,d:CaptionNormalization):WorkingCue[]{
 const frames:VttCue[]=[];
 const displayKey=(text:string)=>tokens(text).map(w=>w.toLowerCase().replace(/^["'“‘(\[]+|[.,!?;:"'”’)\]]+$/g,'')).join(' ');
 const lines=content.replace(/\r/g,'').split('\n'),headers=lines.flatMap((line,index)=>cueTimingPattern.test(line)?[index]:[]);
 for(let h=0;h<headers.length;h++){
  const index=headers[h],next=headers[h+1]??lines.length;d.inputCues++;
  const match=lines[index].match(cueTimingPattern);if(!match){d.invalidCues++;continue;}
  // YouTube uses a single-space placeholder (' ') for an empty on-screen row. Pop only
  // zero-length cue separator lines so both leading and trailing empty display rows survive.
  let last=next;if(next<lines.length&&next>index+2&&lines[next-1].trim()&&!lines[next-2].trim())last=next-1;
  let body=lines.slice(index+1,last);
  const note=isVtt?body.findIndex((line,i)=>/^(?:NOTE(?: |$)|STYLE$|REGION$)/.test(line)&&(!i||!body[i-1].trim())):-1;
  if(note>=0)body=body.slice(0,note);
  while(body.length&&body.at(-1)!.length===0)body.pop();
  const start=time(match[1]),end=time(match[2]);d.inputWords+=body.reduce((n,line)=>n+tokens(decodeCaptionText(line)).length,0);
  if(!finite(start)||!finite(end)||start<0||end<=start){d.invalidCues++;continue;}
  // Regions and cue layout identify independent displays. A retained left-hand
  // row must never consume matching speech in a different region or position.
  const window=(match[3]||'').trim().split(/\s+/).filter(Boolean).sort().join(' ');
  frames.push({start,end,lines:body,id:`${isVtt?'vtt':'srt'}-${frames.length}`,inline:body.some(hasInline),window,session:0});
 }
 const touch=(a:VttCue,b:VttCue)=>b.start>=a.start&&b.start<=a.end+.001;
 // Recognize rolling updates per uninterrupted display session, not once for
 // the entire file. A later ordinary cue sequence cannot inherit that license.
 const lastInWindow=new Map<string,VttCue>(),rollingSessions=new Set<number>();let session=0;
 for(const frame of frames){
  const previous=lastInWindow.get(frame.window),adjacent=previous&&touch(previous,frame);
  frame.session=adjacent?previous.session:session++;
  if(isVtt&&adjacent){
   const inlineRollup=previous.inline&&frame.lines.some(line=>{
    const decoded=decodeCaptionText(line);
    return !hasInline(line)&&!!decoded&&previous.lines.some(old=>hasInline(old)&&lineContext(old)===lineContext(line)&&displayKey(decodeCaptionText(old))===displayKey(decoded));
   });
   // Single-word rollup cues carry no inline <timestamp> tag, but exhibit explicit 2-row
   // bottom-to-top geometry: [' ', word] followed immediately by [word, ' '] or [word, nextLine].
   const singleWordGeometry=previous.lines.length>=2&&!previous.lines[0].trim()&&!!decodeCaptionText(previous.lines[1])
    &&frame.lines.length>=2&&!hasInline(frame.lines[0])&&!!decodeCaptionText(frame.lines[0])
    &&lineContext(previous.lines[1])===lineContext(frame.lines[0])
    &&displayKey(decodeCaptionText(previous.lines[1]))===displayKey(decodeCaptionText(frame.lines[0]));
   if(inlineRollup||singleWordGeometry)rollingSessions.add(frame.session);
  }
  lastInWindow.set(frame.window,frame);
 }
 const cues:WorkingCue[]=[];
 const displays=new Map<number,{key:string;cue:WorkingCue}[]>();
 for(let i=0;i<frames.length;i++){
  const frame=frames[i];
  if(!rollingSessions.has(frame.session)){const text=decodeCaptionText(frame.lines.join(' '));if(frame.inline){const words=frame.lines.filter(l=>decodeCaptionText(l)).flatMap((line,j)=>inlineWords(line,frame,`${frame.id}-line-${j}`,d));cues.push({start:frame.start,end:frame.end,text:join(words),words,cueId:frame.id});}else cues.push({start:frame.start,end:frame.end,text,cueId:frame.id});continue;}
  const retained=new Map<string,{entries:{key:string;cue:WorkingCue}[];index:number}>();
  for(const entry of displays.get(frame.session)||[]){const group=retained.get(entry.key)||{entries:[],index:0};group.entries.push(entry);retained.set(entry.key,group);}
  const nextDisplay:{key:string;cue:WorkingCue}[]=[];
  const textLines=frame.lines.map(line=>decodeCaptionText(line));
  for(let j=0;j<frame.lines.length;j++){
   const line=frame.lines[j],text=textLines[j];if(!text)continue;
   const key=lineContext(line)+'\0'+displayKey(text),copies=retained.get(key);
   // A plain row currently occupying an upper row (another text or blank placeholder row exists below it)
   // or a brief transition frame is a retained display copy; rows that scrolled off are evicted automatically.
   const hasRowBelow=j+1<frame.lines.length;
   const retainedPosition=hasRowBelow||frame.end-frame.start<=.051;
   if(!hasInline(line)&&copies&&copies.index<copies.entries.length&&retainedPosition){
    const entry=copies.entries[copies.index++],updated=tokens(text);
    // A punctuation/case refresh of the same displayed row changes no spoken words.
    if(entry.cue.words?.length===updated.length){entry.cue.words.forEach((w,k)=>w.text=updated[k]);entry.cue.text=join(entry.cue.words);}
    nextDisplay.push(entry);d.removedDisplayWords+=updated.length;continue;
   }
   const id=`${frame.id}-line-${j}`,words=hasInline(line)?inlineWords(line,frame,id,d):spanWords(text,frame.start,frame.end,id,true);
   const cue={start:frame.start,end:frame.end,text:join(words),words,cueId:id};cues.push(cue);nextDisplay.push({key,cue});
  }
  displays.set(frame.session,nextDisplay);
 }
 return cues;
}

export function parseCaptionDocument(content:string,source:CaptionSource='youtube',format?:string):ParsedCaptionDocument{
 const d=diagnostics(),unbom=content.replace(/^\uFEFF/,''),text=unbom.trim();let detected:CaptionDocumentFormat='unknown',cues:WorkingCue[]=[];
 if(!text)return {captions:[],format:detected,normalization:d};
 if(format==='bilibili-json'&&!text.startsWith('{'))throw new Error('Bilibili 字幕格式不正确');
 if(text.startsWith('{')||text.startsWith('[')||format==='json3'){
  let data:any;try{data=JSON.parse(text);}catch{throw new Error('字幕 JSON 无法解析');}
  if(!data||typeof data!=='object')throw new Error('字幕 JSON 缺少逐句时间信息');
  if(format==='bilibili-json'||Array.isArray(data.body)){
   detected='bilibili-json';if(!Array.isArray(data.body))throw new Error('Bilibili 字幕缺少逐句时间信息');
   for(const s of data.body){d.inputCues++;if(!s||typeof s.content!=='string'||!finite(s.from)||!finite(s.to)||s.from<0||s.to<=s.from){d.invalidCues++;continue;}const text=decodeCaptionText(s.content,false);d.inputWords+=tokens(text).length;cues.push({start:s.from,end:s.to,text,cueId:`bilibili-${d.inputCues-1}`});}
  }else if(Array.isArray(data.events)){detected='json3';cues=json3Cues(data.events,d);}
  else{
   detected='asr-json';const segments=Array.isArray(data)?data:(data.segments||data.transcription);if(!Array.isArray(segments))throw new Error('字幕缺少逐句时间信息');
   for(const s of segments){d.inputCues++;if(!s||typeof s!=='object'){d.invalidCues++;continue;}const start=finite(s.start)?s.start:num(s.offsets?.from,NaN)/1000,end=finite(s.end)?s.end:num(s.offsets?.to,NaN)/1000,text=decodeCaptionText(String(s.text||''),false),id=`asr-${d.inputCues-1}`;d.inputWords+=tokens(text).length;
    const words=Array.isArray(s.words)?s.words.map((w:any)=>({start:num(w?.start,NaN),end:num(w?.end,NaN),text:decodeCaptionText(typeof w?.word==='string'?w.word:typeof w?.text==='string'?w.text:'',false),cueId:id})):undefined;cues.push({start,end,text,words,uncertain:!!s.uncertain,cueId:id});}
  }
 }else if(text.startsWith('<')){
  detected='timedtext-xml';const re=/<text\b[^>]*\bstart="([\d.]+)"[^>]*\bdur="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;let match:RegExpExecArray|null;
  while((match=re.exec(text))){d.inputCues++;const start=Number(match[1]),text=decodeCaptionText(match[3]);d.inputWords+=tokens(text).length;cues.push({start,end:start+Number(match[2]),text,cueId:`xml-${d.inputCues-1}`});}
 }else{detected=/^WEBVTT(?:\s|$)/.test(text)||format==='vtt'?'vtt':'srt';cues=vttCues(unbom.replace(/^\s+/,'').replace(/[\r\n]+$/,''),detected==='vtt',d);}
 return {captions:captionsFromCues(cues,source,d),format:detected,normalization:d};
}
export function parseCaptionText(content:string,source:CaptionSource='youtube',format?:string):Caption[]{return parseCaptionDocument(content,source,format).captions;}

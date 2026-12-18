import {createHash} from 'node:crypto';
import type {Caption,CaptionWord} from '../shared/types';

export interface SentenceBoundary {start:number;end:number;mark?:string;commas?:number[];capitals?:number[]}
export const MIN_SENTENCE_PAUSE_SECONDS=0.9;

const abbreviations=/^(?:Mr|Mrs|Ms|Dr|Prof|St|Ave|Blvd|Rd|Mt|Ft|vs|v|etc|al|Jr|Sr|Inc|Ltd|Co|Corp|Dept|Univ|Vol|No|Fig|Eq|Sec|Approx|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.$/i;
export function sentenceEnding(text:string):boolean {
 const word=text.replace(/^["'“‘(\[{「『（]+/g,'').replace(/["'”’\])}」』）]+$/g,'');
 if(!word||/\.\.\.$|…$/.test(word)||/^\d+(?:\.\d+)*\.$/.test(word))return false;
 if(abbreviations.test(word)||/^(?:[A-Za-z]+\.){2,}$/.test(word)||/^[A-Z]\.$/.test(word))return false;
 return /[.!?。！？]$/.test(word);
}
function countQuoteDelta(text:string):number {
 const opens=(text.match(/“|^"|(?<=\s)"/g)||[]).length;
 const closes=(text.match(/”|"(?=$|[,.;:!?)\]}])/g)||[]).length;
 return opens-closes;
}
/** Preserve explicit complete sentences even when a model groups several of
 * them. Abbreviation periods, numbered items, ellipses, lowercase continuations and short quoted spans are not forced cuts. */
export function separatePunctuatedSentences(words:readonly CaptionWord[],boundaries:SentenceBoundary[]):SentenceBoundary[]{
 return boundaries.flatMap(boundary=>{
  const result:SentenceBoundary[]=[];let start=boundary.start,quoteDepth=0;
  for(let i=start;i<boundary.end;i++){
   quoteDepth=Math.max(0,quoteDepth+countQuoteDelta(words[i].text));
   if(words[i+1].text==='>>'&&i+1<boundary.end){
    result.push({start,end:i});start=i+1;quoteDepth=0;continue;
   }
   if(!sentenceEnding(words[i].text))continue;
   let end=i;
   while(end<boundary.end&&/^[”’\])}」』）]+$/.test(words[end+1].text))end++;
   if(end===boundary.end)break;
   const nextWord=words[end+1].text;
   // Do not override the model when the next token begins with a lowercase continuation (e.g. "Yahoo! for") or inside a short unclosed quote.
   if(/^["'“‘(\[]*[a-z]/.test(nextWord)&&!/[?？]["'”’)]*$/.test(words[i].text))continue;
   if(quoteDepth>0)continue;
   result.push({start,end});start=end+1;i=end;quoteDepth=0;
  }
  result.push({start,end:boundary.end});
  return result.map(part=>{
   const scoped:SentenceBoundary={...part};
   if(part.end===boundary.end&&boundary.mark)scoped.mark=boundary.mark;
   for(const key of ['commas','capitals'] as const){
    const indices=boundary[key]?.filter(i=>i>=part.start&&i<=part.end);
    if(indices?.length)scoped[key]=indices;
   }
   return scoped;
  });
 });
}

export function captionTokens(text:string):string[] {
 return text.match(/[^\s。！？]+(?:[。！？]+[」』”’）]*)?|[。！？]+[」』”’）]*/gu)||[];
}

export function joinCaptionWords(words:readonly CaptionWord[]):string {
 return words.map((w,i)=>(i&&!w.joinLeft?' ':'')+w.text).join('').replace(/([\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。！？「」『』（）]) (?=[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。！？「」『』（）])/gu,'$1').replace(/\s+([,.!?;:])/g,'$1').replace(/\s+/g,' ').trim();
}

/** Old lessons only retained cue times. Keep those estimates explicitly labelled. */
export function wordsForCaption(caption:Caption):CaptionWord[]{
 if(caption.words?.length&&joinCaptionWords(caption.words)===caption.text){
  const words=structuredClone(caption.words);
  // Older coarse segments assigned every estimated token the same measured
  // onset. Give those tokens independent starts before sentence grouping too.
  for(let first=0;first<words.length;){
   let last=first+1;
   while(last<words.length&&words[last].estimated&&words[last].start===words[first].start)last++;
   if(last-first>1){
    const start=words[first].start,end=Math.min(caption.end,words[last]?.start??Math.max(...words.slice(first,last).map(w=>w.end)));
    const length=words.slice(first,last).reduce((n,w)=>n+w.text.length+1,0);let offset=0;
    for(let i=first;i<last;i++){
     const word=words[i],at=start+(end-start)*offset/length;offset+=word.text.length+1;
     word.start=at;word.end=Math.max(at+.000001,start+(end-start)*offset/length);word.endEstimated=true;
    }
   }
   first=last;
  }
  return words;
 }
 const tokens=captionTokens(caption.text),length=tokens.reduce((n,w)=>n+w.length+1,0)||1;
 let offset=0;
 return tokens.map(text=>{const start=caption.start+(caption.end-caption.start)*offset/length;offset+=text.length+1;return {text,start,end:caption.start+(caption.end-caption.start)*offset/length,estimated:true,endEstimated:true,cueId:caption.id};});
}

/** Model output contains only inclusive token boundaries, never replacement text or times. */
export function validateSentenceBoundaries(value:unknown,count:number):SentenceBoundary[]{
 const invalid=()=>new Error('模型断句结果未连续覆盖全部原词，请重试。');
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>k!=='sentences'))throw invalid();
 const sentences=(value as {sentences?:unknown}).sentences;
 if(!Array.isArray(sentences)||!sentences.length||sentences.length>count)throw invalid();
 let next=0;
 for(const item of sentences){
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['start','end','mark','commas','capitals'].includes(k))||!Number.isInteger(item.start)||!Number.isInteger(item.end)||item.start!==next||item.end<item.start||item.end>=count)throw invalid();
  if(item.mark!==undefined&&(typeof item.mark!=='string'||!/^([.?!。！？]|[!?]{2})?$/.test(item.mark)))throw invalid();
  for(const indices of [item.commas,item.capitals]){
   if(indices!==undefined&&(!Array.isArray(indices)||indices.length>count||indices.some(i=>!Number.isInteger(i)||i<item.start||i>item.end)))throw invalid();
  }
  next=item.end+1;
 }
 if(next!==count)throw invalid();
 return sentences as SentenceBoundary[];
}

/** Convert model punctuation into a partition. The original text and times
 * remain authoritative, including repeated words and untranslated names. */
export function projectLines(lines:unknown,words:CaptionWord[],start=0,end=words.length-1):SentenceBoundary[]{
 const invalid=()=>new Error('模型断句结果未连续覆盖全部原词，请重试。');
 if(!Array.isArray(lines)||!lines.length||lines.length>end-start+1)throw invalid();
 const core=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
 let at=start;
 const result:SentenceBoundary[]=[];
 for(const raw of lines){
  if(typeof raw!=='string'||!raw.trim()||at>end)throw invalid();
  const line=raw.replace(/&gt;/gi,'>').replace(/&lt;/gi,'<').replace(/&amp;/gi,'&').replace(/&(?:apos|#39);/gi,"'");
  const b:SentenceBoundary={start:at,end:at};
  const target=core(line);
  let length=0,offset=0;
  const chars=Array.from(line);
  do{
   if(at>end)throw invalid();
   const original=words[at].text,token=core(original);
   if(!target.startsWith(token,length))throw invalid();
   if(!token){
    if(!line.includes(original)&&original!=='>>')throw invalid();
    if(line.includes(original))offset+=Array.from(original).length;
   }else{
    while(offset<chars.length&&!core(chars[offset]))offset++;
    if(/^[A-Z]/.test(chars[offset]||'')&&/^[a-z]/.test(original))(b.capitals??=[]).push(at);
    let n=0;
    while(offset<chars.length&&n<token.length)n+=core(chars[offset++]).length;
    if(chars[offset]===','&&length+token.length<target.length&&!/^,/.test(words[at+1]?.text||''))(b.commas??=[]).push(at);
   }
   length+=token.length;b.end=at++;
  }while(length<target.length);
  const mark=line.trim().match(/([.!?。！？])["'”’」』）)]*$/)?.[1];
  if(mark)b.mark=mark;
  result.push(b);
 }
 if(at!==end+1)throw invalid();
 return result;
}

// Review edits replace whole adjacent spans. Coordinates are inclusive word
// indices in the original request, so one edit cannot shift the next one.
export function applyBoundaryReview(initial:SentenceBoundary[],reply:Record<string,unknown>,count:number,words?:CaptionWord[]):SentenceBoundary[]{
 if(!Array.isArray(reply.edits)||reply.edits.length>initial.length)throw new Error('句界复核格式无效。');
 const result:SentenceBoundary[]=[];let cursor=0;
 for(const edit of reply.edits){
  if(!edit||!Number.isInteger(edit.from)||!Number.isInteger(edit.to)||edit.from<cursor||edit.to<edit.from||edit.to>=initial.length)throw new Error('句界复核范围无效。');
  const sentences=words&&edit.lines?projectLines(edit.lines,words,initial[edit.from].start,initial[edit.to].end):edit.sentences;
  if(!Array.isArray(sentences)||!sentences.length||sentences[0]?.start!==initial[edit.from].start||
    sentences.at(-1)?.end!==initial[edit.to].end)throw new Error('句界复核改变了原词范围。');
  result.push(...initial.slice(cursor,edit.from),...sentences);cursor=edit.to+1;
 }
 return validateSentenceBoundaries({sentences:result.concat(initial.slice(cursor))},count);
}

// All surface changes are made here. No model-generated word or time is accepted.
export function punctuatedWords(words:CaptionWord[],boundary:SentenceBoundary):CaptionWord[]{
 const selected=words.slice(boundary.start,boundary.end+1);
 const vocative=boundary.commas?.includes(boundary.start)||selected[0].text.endsWith(',');
 const warning=vocative&&/^(?:don't|stop|watch|beware|run|hurry)$/i.test(selected[1]?.text||'');
 const mark=warning&&boundary.mark==='.'?'!':boundary.mark;
 return selected.map((word,i)=>{
  const index=boundary.start+i;
  let text=word.text;
  if(boundary.capitals?.includes(index)||(i===0&&boundary.mark))text=text.replace(/^([“"'(]*)([a-z])/,(_,quote,letter)=>quote+letter.toUpperCase());
  if(index===boundary.end&&mark&&!/[\]】]$/.test(text)){
   if(!sentenceEnding(text)||/[?!！？]/.test(mark))text=text.replace(/[,，;:。.!?！？]*(["'”’」』）)]*)$/,mark+'$1');
  }else if(boundary.commas?.includes(index)&&!/[.,;:!?，。！？]$/.test(text))text+=',';
  return text===word.text?word:{...word,text};
 });
}

export function sentenceFromWords(words:CaptionWord[],source:Caption['source'],previous:Caption[]):Caption{
 const text=joinCaptionWords(words),start=words[0].start,end=Math.max(...words.map(w=>w.end));
 if(!text||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw new Error('原字幕时间无效，无法按句整理。');
 const old=previous.find(c=>c.text===text&&c.start===start&&c.end===end&&c.source===source);
 if(old)return {...structuredClone(old),words:structuredClone(words),sentenceVersion:1};
 const digest=createHash('sha256').update(JSON.stringify([source,words])).digest('hex').slice(0,24);
 return {...(words.some(w=>w.needsReview)?{needsReview:true}:{}),id:`s1-${digest}`,start,end,text,translation:'',source,words:structuredClone(words),sentenceVersion:1};
}

/** Never restructure a corrected/recorded span, including any legacy overlapping row. */
export function protectedCaptionIds(captions:Caption[],recorded:ReadonlySet<string>=new Set()):Set<string>{
 const protectedRows=captions.filter(c=>c.source==='manual'||!!c.original||c.timingAdjusted||recorded.has(c.id));
 return new Set(captions.filter(c=>protectedRows.some(p=>c.id===p.id||c.start<p.end&&c.end>p.start)).map(c=>c.id));
}

/** Re-generation keeps user-owned intervals intact before semantic grouping. */
export function retainProtectedCaptions(next:Caption[],previous:Caption[],recorded:ReadonlySet<string>=new Set()):Caption[]{
 const protectedRows=previous.filter(c=>c.source==='manual'||!!c.original||c.timingAdjusted||recorded.has(c.id));
 if(!protectedRows.length)return next;
 const result:Caption[]=[];
 for(const caption of next){
  if(protectedRows.some(p=>p.id===caption.id&&p.text===caption.text&&p.start===caption.start&&p.end===caption.end))continue;
  let run:CaptionWord[]=[];
  const flush=()=>{if(run.length){const row=sentenceFromWords(run,caption.source,[caption]);delete row.sentenceVersion;result.push(row);run=[];}};
  for(const word of wordsForCaption(caption)){
   if(protectedRows.some(p=>word.start<p.end&&word.end>p.start))flush();else run.push(word);
  }
  flush();
 }
 return [...result,...structuredClone(protectedRows)].sort((a,b)=>a.start-b.start);
}

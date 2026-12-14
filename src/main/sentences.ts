import {createHash} from 'node:crypto';
import type {Caption,CaptionWord} from '../shared/types';

export interface SentenceBoundary {start:number;end:number}
export interface SentenceLimits {softWords:number;softSeconds:number;hardWords:number;hardSeconds:number}
export const MIN_SENTENCE_PAUSE_SECONDS=0.9;
export const DEFAULT_SENTENCE_LIMITS:Readonly<SentenceLimits>=Object.freeze({softWords:24,softSeconds:7,hardWords:50,hardSeconds:12});
export function sentenceLimits(patch:Partial<SentenceLimits>={}):SentenceLimits {
 const value={...DEFAULT_SENTENCE_LIMITS,...patch};
 if(![value.softWords,value.hardWords].every(v=>Number.isInteger(v)&&v>0)||![value.softSeconds,value.hardSeconds].every(v=>Number.isFinite(v)&&v>0)||value.softWords>value.hardWords||value.softSeconds>value.hardSeconds)throw new Error('阅读片段长度设置无效。');
 return value;
}

/** An estimated display tail is not evidence of a long spoken word. Start
 * anchors remain useful; an available following anchor bounds estimated ends. */
export function readingSpanSeconds(words:readonly CaptionWord[],start:number,end:number):number {
 let latest=words[start].start;
 for(let i=start;i<=end;i++){
  const word=words[i],estimatedEnd=word.endEstimated??word.estimated??false;
  const endpoint=estimatedEnd?Math.min(word.end,i<end?words[i+1].start:word.start):word.end;
  latest=Math.max(latest,word.start,endpoint);
 }
 return Math.max(0,latest-words[start].start);
}
export function exceedsSentenceLimit(words:readonly CaptionWord[],boundary:SentenceBoundary,limits:SentenceLimits):boolean {
 return boundary.end-boundary.start+1>limits.hardWords||readingSpanSeconds(words,boundary.start,boundary.end)>limits.hardSeconds+0.001;
}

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
   if(!sentenceEnding(words[i].text))continue;
   let end=i;
   while(end<boundary.end&&/^[”’\])}」』）]+$/.test(words[end+1].text))end++;
   if(end===boundary.end)break;
   const nextWord=words[end+1].text;
   // Do not override the model when the next token begins with a lowercase continuation (e.g. "Yahoo! for") or inside a short unclosed quote.
   if(/^["'“‘(\[]*[a-z]/.test(nextWord))continue;
   if(quoteDepth>0&&i-start+1<DEFAULT_SENTENCE_LIMITS.softWords)continue;
   result.push({start,end});start=end+1;i=end;quoteDepth=0;
  }
  result.push({start,end:boundary.end});return result;
 });
}

const strongClauseStarts=/^(?:but|so|because|although|though|while|whereas|however|which|when|whenever|where|wherever|whether|if|unless|until|since|therefore|then|after|before|once|instead|otherwise|meanwhile)$/i;
const coordClauseFollowers=/^(?:i|you|we|they|he|she|it|there|this|that|these|those|then|so|if|when|while|because|also|now|still|even|how|what|why|who|one|every|each|all|most|many|some|no|our|my|your|their|his|her|its|in|on|at|for|with|by|from|after|before|during|without|instead)$/i;
function cutScore(words:readonly CaptionWord[],start:number,end:number,target:number):number {
 const current=words[end],next=words[end+1],afterNext=words[end+2],count=end-start+1;
 let score=-Math.abs(count-target)*1.4;
 const hasComma=/[,—–]["'”’)]*$/.test(current.text);
 if(sentenceEnding(current.text))score+=100;
 else if(/[;:]["'”’)]*$/.test(current.text))score+=50;
 else if(hasComma)score+=28;
 if(next){
  const cleanNext=next.text.replace(/^["'“‘(]+|[,.;:!?]+$/g,'');
  const cleanAfter=afterNext?.text.replace(/^["'“‘(]+|[,.;:!?]+$/g,'')||'';
  const cleanAfterBase=cleanAfter.replace(/(?:'s|'re|'ve|'ll|'d|n't)$/i,'');
  const twoWordClause=/^(?:even though|as soon|in order|so that|rather than|such that)$/i.test(`${cleanNext} ${cleanAfter}`);
  const coordClause=/^(?:and|or)$/i.test(cleanNext)&&(hasComma||coordClauseFollowers.test(cleanAfterBase));
  if(strongClauseStarts.test(cleanNext)||twoWordClause||coordClause)score+=25;
  else if(/^that$/i.test(cleanNext)&&count>=8)score+=14;
  if(!(current.endEstimated??current.estimated??false)){
   score+=Math.min(30,Math.max(0,next.start-current.end)*30);
  }else if(!current.estimated&&!next.estimated&&next.start-current.start>=1.1){
   // Weak onset-gap cue when only word starts are measured; never treated as exact silence.
   score+=Math.min(12,(next.start-current.start-0.8)*8);
  }
  if(current.cueId&&next.cueId&&current.cueId!==next.cueId)score+=4;
 }
 return score;
}

/** Last resort after semantic retry: cut only between immutable words, prefer
 * punctuation, pauses and clause starts near the soft reading target. */
export function splitReadableBoundary(words:readonly CaptionWord[],boundary:SentenceBoundary,limits:SentenceLimits):SentenceBoundary[]{
 const result:SentenceBoundary[]=[];let start=boundary.start;
 while(start<=boundary.end){
  const remaining={start,end:boundary.end};
  if(!exceedsSentenceLimit(words,remaining,limits)){result.push(remaining);break;}
  let maximum=start-1;
  for(let end=start;end<=boundary.end&&end-start<limits.hardWords;end++){
   if(readingSpanSeconds(words,start,end)>limits.hardSeconds+0.001)break;
   maximum=end;
  }
  if(maximum<start)throw new Error('单个词的可信时间跨度过长，无法保留词时间并分成阅读片段。请先修正该词时间。');
  let target=Math.min(limits.softWords,maximum-start+1);
  for(let end=start;end<=maximum;end++)if(readingSpanSeconds(words,start,end)>=limits.softSeconds){target=Math.min(target,end-start+1);break;}
  const minimum=start+Math.max(0,Math.min(3,target-1));
  let chosen=Math.min(maximum,start+target-1),score=-Infinity;
  for(let end=minimum;end<=maximum;end++){
   // Avoid a one- or two-word tail when a slightly earlier safe cut exists.
   const tail=boundary.end-end;
   const value=cutScore(words,start,end,target)-(tail>0&&tail<3?20:0);
   if(value>score){score=value;chosen=end;}
  }
  result.push({start,end:chosen});start=chosen+1;
 }
 return result;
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
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!['start','end'].includes(k))||!Number.isInteger(item.start)||!Number.isInteger(item.end)||item.start!==next||item.end<item.start||item.end>=count)throw invalid();
  next=item.end+1;
 }
 if(next!==count)throw invalid();
 return sentences as SentenceBoundary[];
}

export function sentenceFromWords(words:CaptionWord[],source:Caption['source'],previous:Caption[]):Caption{
 const text=joinCaptionWords(words),start=words[0].start,end=Math.max(...words.map(w=>w.end));
 if(!text||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)throw new Error('原字幕时间无效，无法按句整理。');
 const old=previous.find(c=>c.text===text&&c.start===start&&c.end===end&&c.source===source);
 if(old)return {...structuredClone(old),words:structuredClone(words),sentenceVersion:1};
 const digest=createHash('sha256').update(JSON.stringify([source,words])).digest('hex').slice(0,24);
 return {id:`s1-${digest}`,start,end,text,translation:'',source,words:structuredClone(words),sentenceVersion:1};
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

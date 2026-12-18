import type {Caption,CaptionWord} from '../shared/types';
import {MIN_SENTENCE_PAUSE_SECONDS,sentenceEnding,wordsForCaption,sentenceFromWords} from './sentences';

export const CAPTION_WINDOW_SECONDS=180;

export function closesCaptionWindow(row:Caption,boundary:number,next?:Caption):boolean {
 if(row.end<boundary)return false;
 const text=row.text.trim();
 const tail=text.split(/\s+/).at(-1)||'';
 const terminal=sentenceEnding(tail)&&!/(?:\.\s+){2}\.[\s"'”’）)]*$/.test(text);
 // A pause is measured between real source cues, so it requires lookahead.
 return terminal||!!next&&next.start-row.end>=MIN_SENTENCE_PAUSE_SECONDS;
}

/** Advance the three-minute boundary to the next complete source sentence. */
export function captionWindows(rows:readonly Caption[],seconds=CAPTION_WINDOW_SECONDS,startAt=0):Caption[][] {
 const result:Caption[][]=[];let start=0,boundary=startAt+seconds;
 for(let i=0;i<rows.length;i++){
  if(!closesCaptionWindow(rows[i],boundary,rows[i+1]))continue;
  result.push(rows.slice(start,i+1));start=i+1;boundary=rows[i].end+seconds;
 }
 if(start<rows.length)result.push(rows.slice(start));return result;
}

/** Only a contiguous bilingual prefix is ready, never an out-of-order later batch. */
export function preparedUntil(rows:readonly Caption[]):number {
 let end=0;for(const row of rows){if(!row.translation.trim()||row.translationStale)break;end=Math.max(end,row.end);}return end;
}

export const CAPTION_LOOKAHEAD_SECONDS=15;

export function fixedSentence(c:Caption):boolean {
 return !!(c.sentenceVersion||c.translation.trim()||c.translationStale||c.original||c.source==='manual'||c.timingAdjusted);
}

function fragment(c:Caption,words:CaptionWord[]):Caption {
 const row=sentenceFromWords(words,c.source,[]);
 delete row.sentenceVersion;
 return {...row,pendingOrganization:true,...(c.audioChecked?{audioChecked:true}:{})};
}

/** Select a bounded acoustic/semantic input even when an unpunctuated
 * platform cue extends far beyond the lookahead. This is never a publication cut. */
export function readThrough(rows:Caption[],horizon:number):[Caption[],Caption[]] {
 const head:Caption[]=[];
 for(const [index,c] of rows.entries()){
  if(c.start>=horizon)return [head,rows.slice(index)];
  if(c.end>horizon&&!fixedSentence(c)){
   // Leave a long following cue intact when the preceding source sentence
   // already closes the window. The following text is still supplied as context.
   const last=head.at(-1);
   if(last&&(!c.words||c.words.slice(1).every(w=>w.estimated))&&closesCaptionWindow(last,horizon-CAPTION_LOOKAHEAD_SECONDS,c))return [head,rows.slice(index)];
   const words=c.words;
   const split=words?.findIndex(w=>w.start>=horizon)??-1;
   if(words&&split>0)return [[...head,fragment(c,words.slice(0,split))],[fragment(c,words.slice(split)),...rows.slice(index+1)]];

  }
  head.push(c);
 }
 return [head,[]];
}

/** Reuse the exact uncommitted word occurrences. A timestamp may belong
 * to two words, so filtering a rolling cue by end time loses or repeats speech. */
export function residualWords(source:Caption[],organized:Caption[],take:number):Caption[]{
 const words=source.flatMap(wordsForCaption),grouped=organized.flatMap(wordsForCaption);
 const core=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[,，。.!?！？;:]+$/u,'').replace(/[,，。.!?！？;:]+(?=["'”’」』）)]*$)/u,'');
 if(grouped.some((w,i)=>i>0&&w.start<grouped[i-1].start)||words.length!==grouped.length||words.some((w,i)=>core(w.text)!==core(grouped[i].text)||w.start!==grouped[i].start||w.end!==grouped[i].end)){
  throw new Error('句界复核发现漏词、重复、词序或时间变化，已保留上批字幕。');
 }
 let used=organized.slice(0,take).reduce((n,c)=>n+wordsForCaption(c).length,0);
 for(let i=0;i<source.length;i++){
  if(!used)return source.slice(i);
  const row=source[i],tokens=wordsForCaption(row);
  if(used<tokens.length){
   if(fixedSentence(row))throw new Error('不能拆开已定稿字幕。');
   return [fragment(row,tokens.slice(used)),...source.slice(i+1)];
  }
  used-=tokens.length;
 }
 return [];
}

// Reacquiring a stream can return one rolling cue that already straddled the
// published cutoff. Only trim a fresh read. The saved uncommitted suffix has
// already been partitioned by occurrence and may legitimately share a time.
export function unpublishedPart(row:Caption,until:number):Caption[] {
 if(until<=0||row.start>=until||fixedSentence(row))return [row];
 const words=wordsForCaption(row);
 const at=words.findIndex(w=>w.start>=until-.001);
 if(at<0)return [];
 return at===0?[row]:[fragment(row,words.slice(at))];
}

export function publicationCount(rows:Caption[],target:number,final:boolean,next?:Caption,sourceLast?:CaptionWord):number {
 for(let i=0;i<rows.length;i++){
  const row=rows[i],after=rows[i+1]??next;
  if(row.end<target)continue;
  // A pause alone cannot close the unfinished last group of a semantic pass.
  // The next token may be its object, even after a long silence.
  if(row.sentenceVersion&&row.words?.length){
   if(i+1<rows.length)return i+1;
   // A model can punctuate a truncated phrase at the read limit. An actual
   // terminator, a speaker change or another read must confirm the last group.
   const knownEnd=sourceLast&&(sentenceEnding(sourceLast.text)||sourceLast.heardMark);
   if(final||knownEnd&&closesCaptionWindow(row,target)||next?.words?.[0]?.text==='>>')return i+1;
  }else if(closesCaptionWindow(row,target,after))return i+1;
 }
 return final?rows.length:0;
}

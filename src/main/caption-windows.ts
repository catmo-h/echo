import type {Caption} from '../shared/types';
import {MIN_SENTENCE_PAUSE_SECONDS,sentenceEnding} from './sentences';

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

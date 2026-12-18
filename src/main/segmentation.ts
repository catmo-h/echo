import type {CaptionWord} from '../shared/types';
import {sentenceEnding, separatePunctuatedSentences, type SentenceBoundary} from './sentences';

export type SegmentationStrategy='dialogue'|'turns'|'punctuated'|'continuous';
export const strategyInstructions:Record<SegmentationStrategy,string>={
 dialogue:'短对话。结合语调 heardMark 和实测停顿检查每一个短回应、重复呼喊和画外音。重复介绍不同人物应分开。独立感叹和后续动作或提问分开。跨音效的一个动作仍是一句。不要凭单次停顿拆句。',
 turns:'多人交谈。把 >> 当作后面说话人的开头，不能让它单独成句。分别保留提问、插话、简短回应。保留说话人的口语重复。',
 punctuated:'原文已有句末标点。优先沿用完整句界，保留引语、缩略词和姓名。只补缺少的标点，纠正明确的误断。',
 continuous:'连续讲述。以完整命题为单位，保留条件、列举、解释和从句。口头填充词、换气和字幕块结束不代表句末。'
};
const turn=(w:CaptionWord)=>w.text==='>>';
const response=/^(?:yes|no|yep|nope|yeah|okay|ok|sure|right|ready|absolutely|mhm|wow|hooray|hurray|はい|いいえ)[,.!?。！？]*$/i;
const interrogative=/^(?:can|could|is|are|does|do|will|would|where|what|who|why|when|how|did|have|has|should)\b/i;
function gap(a:CaptionWord,b:CaptionWord):number {
 return (a.endEstimated??a.estimated)||b.estimated?0:Math.max(0,b.start-a.end);
}

/** Re-evaluate per window. Use acoustic ends only for measured pauses.
 * A talk can switch to Q&A without a change of track or video metadata. */
export function selectSegmentation(words:readonly CaptionWord[]):SegmentationStrategy {
 let turns=0,terminals=0,pauses=0,replies=0,questions=0;
 for(const [i,w] of words.entries()){
  if(turn(w))turns++;
  if(sentenceEnding(w.text))terminals++;
  if(i&&gap(words[i-1],w)>=.42)pauses++;
  if(response.test(w.text))replies++;
  if(w.heardMark==='?'||/[?？]$/.test(w.text))questions++;
 }
 if(turns>=2)return 'turns';
 if((questions&&replies&&Math.max(pauses,questions,replies)*16>=words.length)||
    pauses>=3&&pauses*10>=words.length&&(replies||questions))return 'dialogue';
 if(terminals>=2&&terminals*32>=words.length)return 'punctuated';
 return 'continuous';
}

function part(b:SentenceBoundary,start:number,end:number,mark?:string):SentenceBoundary{
 const result:SentenceBoundary={start,end};
 if(mark)result.mark=mark;
 for(const key of ['commas','capitals'] as const){
  const indices=b[key]?.filter(i=>start<=i&&i<=end);
  if(indices?.length)result[key]=indices;
 }
 return result;
}

// A turn marker sometimes lands on the wrong side of a draft boundary.
// Move just that index to the following utterance before source-based splitting.
export function sourceBoundaries(words:CaptionWord[],draft:SentenceBoundary[],strategy:SegmentationStrategy):SentenceBoundary[]{
 if(strategy!=='turns'&&strategy!=='punctuated')return draft;
 const aligned=draft.map((b,i)=>{
  const start=i&&turn(words[b.start-1])&&draft[i-1].start<b.start-1?b.start-1:b.start;
  const end=i+1<draft.length&&b.end>b.start&&turn(words[b.end])?b.end-1:b.end;
  return start===b.start&&end===b.end?b:part(b,start,end,b.mark);
 });
 // Explicit speaker changes and existing punctuation are independent
 // candidate boundaries. Review them in context before any translation.
 return separatePunctuatedSentences(words,aligned);
}

/** Supplement the semantic pass with corroborated *local* evidence. Do not
 * threshold elapsed sentence time, average length or application line width. */
export function refineSegmentation(words:CaptionWord[],draft:SentenceBoundary[],strategy:SegmentationStrategy):SentenceBoundary[]{
 const segments=strategy==='turns'||strategy==='punctuated'
    ?sourceBoundaries(words,draft,strategy):separatePunctuatedSentences(words,draft);
 const result:SentenceBoundary[]=[];
 function append(next:SentenceBoundary){
  const prev=result.at(-1);
  if(prev){
   const last=words[prev.end],first=words[next.start];
   // An orphan speaker marker belongs with its utterance. An unfinished
   // determiner or title is never a boundary, even across a noisy pause.
   const leadingReply=strategy==='dialogue'&&prev.start===prev.end&&/^(?:yes|no|yeah)$/i.test(last.text)&&
     !last.heardMark&&gap(last,first)<.18&&/^[A-Z][a-z]+$/.test(first.text)&&!response.test(first.text)&&!interrogative.test(first.text);
   const strandedModifier=strategy==='dialogue'&&prev.end>prev.start&&next.start===next.end&&
     /^(?:the|an?|my|our|your|their|his|its)$/i.test(words[prev.end-1].text)&&
     /(?:y|ful|ous|ive|ish|able|ible|less|al|ic|ed|ing)$/i.test(last.text)&&
     /^[a-z]/.test(first.text)&&!last.heardMark&&!response.test(first.text)&&!interrogative.test(first.text);
   const attach=leadingReply||strandedModifier||turn(last)||(!turn(first)&&!sentenceEnding(last.text)&&
     (/^(?:the|an|my|your|our|their|his|its|mr\.?|mrs\.?|ms\.?|dr\.?)$/i.test(last.text)||
      /^(?:a|an|the|my|your|our|their|his|its)$/i.test(first.text)&&
      /^(?:use|take|wash|bring|hold|open|close|turn|give|read|find|need|want|see|get|make|check)$/i.test(last.text)&&!last.heardMark));
   if(attach){
    const merged:SentenceBoundary={start:prev.start,end:next.end};
    if(next.mark)merged.mark=next.mark;
    for(const key of ['commas','capitals'] as const){
     const values=[...prev[key]||[],...next[key]||[]];
     if(values.length)merged[key]=values;
    }
    if(leadingReply)(merged.commas??=[]).unshift(prev.end);
    result[result.length-1]=merged;return;
   }
  }
  result.push(next);
 }
 for(const b of segments){
  let start=b.start;
  for(let i=b.start;i<b.end;i++){
   const last=words[i],next=words[i+1];
   const pause=gap(last,next);
   let mark:string|undefined;
   if(strategy==='dialogue'){
    const prompt=interrogative.test(words[start].text);
    if(last.heardMark==='?'&&(pause>=.18||response.test(next.text))||
      prompt&&response.test(next.text)&&pause>=.4)mark='?';
    else if(last.heardMark&&pause>=.45&&!/^(?:and|but|or|to|of|the|a|an|for|with|in|that|if|my|your|our|its)$/i.test(last.text)
            &&(!/^(?:and|but|or|because|which|that|who|while|when|if|as|so|to|of)$/i.test(next.text)||/^this$/i.test(words[start].text)&&/^this$/i.test(words[i+2]?.text||'')))mark=last.heardMark;
    else if(/^oh$/i.test(words[start].text)&&i===start+1&&/^(?:dear|no|wow)[,!]?$/i.test(last.text)
         && /^(?:he|she|it|they|we|[A-Z][a-z]+)$/.test(next.text))mark='!';
    else if(i-start<=2&&response.test(last.text)&&interrogative.test(next.text)&&pause>.22)mark='!';
   }
   if(mark){append(part(b,start,i,mark));start=i+1;}
  }
  const last=words[b.end];
  if(strategy==='dialogue'&&start+1===b.end&&/^oh$/i.test(words[start].text)&&/^(dear|no|wow)$/i.test(last.text)){
   append(part(b,start,b.end,'!'));continue;
  }
  const preferIntonation=strategy==='dialogue'&&last.heardMark&&/[?!]/.test(last.heardMark)&&
      (b.mark==='.'||!b.mark||response.test(last.text)&&start===b.end);
  append(part(b,start,b.end,preferIntonation?last.heardMark:b.mark));
 }
 return result;
}

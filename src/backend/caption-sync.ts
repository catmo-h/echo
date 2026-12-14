import {isDeepStrictEqual} from 'node:util';
import type {Caption,CaptionSyncRequest,VideoRecord} from '../shared/types';
import {captionSnapshotToken,computeCaptionSync} from '../core/captionTiming';
import {validateVideo} from '../main/store';
import type {SyncHistory} from './caption-history';

const EPSILON=0.000001;

function restoreRowTiming(current:Caption,targetBefore:Caption,expectedAfter:Caption):Caption {
 if(current.text!==expectedAfter.text||current.start!==expectedAfter.start||current.end!==expectedAfter.end||!isDeepStrictEqual(current.words,expectedAfter.words)){
  throw Error('所选字幕原文或时间已发生修改，无法安全撤销本次同步。');
 }
 // Exact fast path when neither Chinese translation nor edit metadata changed after sync.
 if(current.translation===expectedAfter.translation&&current.translationStale===expectedAfter.translationStale&&current.source===expectedAfter.source&&isDeepStrictEqual(current.original,expectedAfter.original)){
  return structuredClone(targetBefore);
 }
 // Preserve Chinese translation edits made after synchronization while reverting only this timing adjustment.
 const restored:Caption={
  ...structuredClone(current),
  start:targetBefore.start,
  end:targetBefore.end,
 };
 if(targetBefore.words!==undefined)restored.words=structuredClone(targetBefore.words);else delete restored.words;
 if(targetBefore.sourceTiming!==undefined)restored.sourceTiming=structuredClone(targetBefore.sourceTiming);else delete restored.sourceTiming;
 if(targetBefore.userOffset!==undefined)restored.userOffset=targetBefore.userOffset;else delete restored.userOffset;
 if(targetBefore.timingAdjusted!==undefined)restored.timingAdjusted=targetBefore.timingAdjusted;else delete restored.timingAdjusted;
 if(restored.original&&restored.original.start===expectedAfter.start&&restored.original.end===expectedAfter.end){
  restored.original={
   ...restored.original,
   start:targetBefore.start,
   end:targetBefore.end,
   ...(targetBefore.words!==undefined?{words:structuredClone(targetBefore.words)}:{}),
   ...(targetBefore.sourceTiming!==undefined?{sourceTiming:structuredClone(targetBefore.sourceTiming)}:{}),
   ...(targetBefore.userOffset!==undefined?{userOffset:targetBefore.userOffset}:{}),
   ...(targetBefore.timingAdjusted!==undefined?{timingAdjusted:targetBefore.timingAdjusted}:{}),
  };
  if(targetBefore.words===undefined)delete restored.original.words;
  if(targetBefore.sourceTiming===undefined)delete restored.original.sourceTiming;
  if(targetBefore.userOffset===undefined)delete restored.original.userOffset;
  if(targetBefore.timingAdjusted===undefined)delete restored.original.timingAdjusted;
 }
 return restored;
}

export function synchronizeCaptions(video:VideoRecord,value:unknown):{record:VideoRecord;history:SyncHistory}{
 const r=value as CaptionSyncRequest;
 if(!r||typeof r!=='object'||Object.keys(r).some(k=>!['snapshotToken','captionIds','anchorCaptionId','targetTime','expected','duration'].includes(k))||!Array.isArray(r.captionIds)||!r.captionIds.length||r.captionIds.length>100000||new Set(r.captionIds).size!==r.captionIds.length||!r.captionIds.every(id=>typeof id==='string')||typeof r.anchorCaptionId!=='string'||!r.captionIds.includes(r.anchorCaptionId)||!Array.isArray(r.expected)||r.expected.length!==r.captionIds.length||!Number.isFinite(r.targetTime)||r.targetTime<0)throw Error('重新同步参数无效。');
 if(typeof r.snapshotToken!=='string'||r.snapshotToken!==captionSnapshotToken(video.captions))throw Error('字幕快照已发生修改，请重新打开同步预览。');
 if(r.duration!==undefined&&(!Number.isFinite(r.duration)||r.duration<=0||r.targetTime>=r.duration))throw Error('同步位置超出视频时长。');
 const first=video.captions.findIndex(c=>c.id===r.captionIds[0]);
 if(first<0||!r.captionIds.every((id,i)=>video.captions[first+i]?.id===id)||!r.expected.every((c,i)=>c?.id===r.captionIds[i]))throw Error('请选择连续的字幕范围。');
 const before=video.captions.slice(first,first+r.captionIds.length);
 if(!isDeepStrictEqual(before,r.expected))throw Error('所选字幕已发生修改，请重新打开同步预览。');
 const anchor=before.find(c=>c.id===r.anchorCaptionId)!;
 const shift=r.targetTime-anchor.start;
 if(Math.abs(shift)<EPSILON)throw Error('字幕时间没有变化，无需重新同步。');

 const computed=computeCaptionSync(video.captions,r.captionIds[0],r.captionIds[r.captionIds.length-1],r.targetTime,r.duration,r.anchorCaptionId);
 const next:VideoRecord={...video,captions:computed.nextCaptions,updatedAt:Date.now()};
 validateVideo(next);
 const selected=new Set(r.captionIds);
 const clampedIds=new Set(computed.clampedNeighbours.map(n=>n.before.id));
 const outsideTiming=video.captions.filter(c=>!selected.has(c.id)&&!clampedIds.has(c.id)).map(({id,start,end})=>({id,start,end}));
 return {
  record:next,
  history:{
   videoId:video.id,
   before:structuredClone(computed.before),
   after:structuredClone(computed.after),
   ...(computed.clampedNeighbours.length?{clampedNeighbours:structuredClone(computed.clampedNeighbours)}:{}),
   outsideTiming,
   dependencies:structuredClone(video.captions.filter(c=>!selected.has(c.id)&&!clampedIds.has(c.id))),
   previousSync:video.lastCaptionSync
  }
 };
}

export function undoSynchronizedCaptions(video:VideoRecord,history:SyncHistory):VideoRecord {
 if(history.videoId!==video.id)throw Error('同步记录不属于当前视频。');
 const currentById=new Map(video.captions.map(c=>[c.id,c]));
 for(const expected of history.dependencies||[]){
  const current=currentById.get(expected.id);
  if(!current||current.text!==expected.text||current.start!==expected.start||current.end!==expected.end||!isDeepStrictEqual(current.words,expected.words))throw Error('同步所依赖的字幕原文或时间已修改，旧同步记录已失效。');
 }
 const ids=new Set(history.after.map(c=>c.id));
 if(ids.size!==history.after.length||history.before.length!==history.after.length||history.before.some((c,i)=>c.id!==history.after[i].id))throw Error('同步范围无效。');
 const first=video.captions.findIndex(c=>c.id===history.after[0]?.id),last=video.captions.findIndex(c=>c.id===history.after.at(-1)?.id);
 if(first<0||last-first+1!==history.after.length||!history.after.every((c,i)=>video.captions[first+i]?.id===c.id))throw Error('所选字幕顺序已变化，无法安全撤销同步。');

 const restoredSelected=history.before.map((old,index)=>restoreRowTiming(video.captions[first+index],old,history.after[index]));
 const clampedMap=new Map<string,Caption>();
 for(const item of history.clampedNeighbours||[]){
  const currentNeighbour=video.captions.find(c=>c.id===item.after.id);
  if(!currentNeighbour)throw Error('邻接字幕已变化，无法安全撤销同步。');
  clampedMap.set(item.before.id,restoreRowTiming(currentNeighbour,item.before,item.after));
 }

 const originalOutside=new Map(history.outsideTiming?.map(c=>[c.id,c]));
 const originalRelation=(c:Caption)=>{const old=originalOutside.get(c.id);return !!old&&old.start===c.start&&old.end===c.end;};
 const candidateCaptions=video.captions.map(c=>clampedMap.get(c.id)||c);
 const untouched=candidateCaptions.filter(c=>!ids.has(c.id)&&!clampedMap.has(c.id));

 if(
  candidateCaptions.slice(0,first).some(c=>!clampedMap.has(c.id)&&!originalRelation(c)&&restoredSelected.some(changed=>changed.start<c.end-EPSILON))||
  candidateCaptions.slice(last+1).some(c=>!clampedMap.has(c.id)&&!originalRelation(c)&&restoredSelected.some(changed=>changed.end>c.start+EPSILON))
 )throw Error('撤销后会越过已变更的邻近字幕，无法安全撤销同步。');

 if(restoredSelected.some(c=>untouched.some(other=>!originalRelation(other)&&c.start<other.end-EPSILON&&c.end>other.start+EPSILON))){
  throw Error('撤销后会与已变更的邻近字幕重叠，无法安全撤销同步。');
 }

 const replacements=new Map<string,Caption>([
  ...restoredSelected.map(c=>[c.id,c] as const),
  ...clampedMap.entries()
 ]);
 const next:VideoRecord={
  ...video,
  captions:video.captions.map(c=>replacements.get(c.id)||c).sort((a,b)=>a.start-b.start),
  updatedAt:Date.now()
 };
 if(history.previousSync)next.lastCaptionSync=history.previousSync;else delete next.lastCaptionSync;
 validateVideo(next);
 return next;
}

export function canUndoSynchronizedCaptions(video:VideoRecord,history:SyncHistory|undefined):boolean {
 if(!video.lastCaptionSync||!history)return false;
 try{undoSynchronizedCaptions(video,history);return true;}catch{return false;}
}

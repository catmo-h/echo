import {chmodSync,existsSync,mkdirSync,readFileSync,statSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {atomicWrite} from '../main/store';
import {isVideoId,videoURL} from '../shared/video';
import type {Caption,CaptionSourceTiming,CaptionWord,VideoRecord} from '../shared/types';

function pick(value:any,keys:string[]):any{return Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));}
function wordSnapshot(w:CaptionWord):CaptionWord{return pick(w,['text','start','end','estimated','endEstimated','joinLeft','cueId','needsReview','heardMark']);}
function sourceTimingSnapshot(s:CaptionSourceTiming):CaptionSourceTiming{
 const result=pick(s,['start','end']);
 if(s.words)result.words=s.words.map(wordSnapshot);
 return result;
}
function captionSnapshot(c:Caption):Caption {
 const result=pick(c,['id','start','end','text','translation','source','sentenceVersion','timingAdjusted','userOffset','imported','translationStale','pendingOrganization','needsReview','audioChecked']);
 if(c.words)result.words=c.words.map(wordSnapshot);
 if(c.sourceTiming)result.sourceTiming=sourceTimingSnapshot(c.sourceTiming);
 if(c.original){
  const orig=pick(c.original,['text','translation','start','end','source','sentenceVersion','timingAdjusted','userOffset','imported']);
  if(c.original.words)orig.words=c.original.words.map(wordSnapshot);
  if(c.original.sourceTiming)orig.sourceTiming=sourceTimingSnapshot(c.original.sourceTiming);
  result.original=orig;
 }
 return result;
}
function videoSnapshot(v:VideoRecord):VideoRecord {
 const result=pick(v,['id','title','position','speed','subtitleMode','updatedAt','captionStatus','captionPipelineVersion','captionRevisionId','captionPreparedUntil','captionSourceComplete','captionLanguage']);
 result.url=videoURL(v.id);result.captions=v.captions.map(captionSnapshot);
 if(v.lastCaptionSync)result.lastCaptionSync=pick(v.lastCaptionSync,['id','captionIds','createdAt']);
 return result;
}

export interface SyncHistory {
 videoId:string;
 before:Caption[];
 after:Caption[];
 clampedNeighbours?:{before:Caption;after:Caption}[];
 outsideTiming?:{id:string;start:number;end:number}[];
 dependencies?:Caption[];
 previousSync?:VideoRecord['lastCaptionSync'];
}
/** Private local provenance. Callers supply transcript data, never transport headers or settings. */
export class CaptionHistory {
 constructor(private directory:string){mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);}
 private directoryFor(videoId:string,id:string){
  if(!isVideoId(videoId)||!/^[a-f0-9-]{36}$/.test(id))throw Error('字幕历史标识无效。');
  return join(this.directory,createHash('sha256').update(videoId).digest('hex'),id);
 }
 begin(videoId:string,kind:'prepare'|'organize'|'import'|'resync'|'undo-sync'|'continue'|'rollback',previous?:VideoRecord):CaptionHistoryRun {
  if(previous&&previous.id!==videoId)throw Error('字幕历史的视频不匹配。');
  const id=randomUUID(),directory=this.directoryFor(videoId,id);mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);
  const run=new CaptionHistoryRun(id,directory);run.record('begin',{videoId,kind,createdAt:Date.now(),previous:previous?videoSnapshot(previous):null});return run;
 }
 readSync(videoId:string,id:string):SyncHistory {
  const file=join(this.directoryFor(videoId,id),'sync.json');
  if(!existsSync(file)||statSync(file).size>64*1024*1024)throw Error('找不到可撤销的同步记录。');
  const value=JSON.parse(readFileSync(file,'utf8')) as SyncHistory;
  if(value.videoId!==videoId||!Array.isArray(value.before)||!Array.isArray(value.after))throw Error('同步记录无法读取。');
  return value;
 }
 tryReadSync(videoId:string,id:string):SyncHistory|undefined {
  try{return this.readSync(videoId,id);}catch{return undefined;}
 }
}
export class CaptionHistoryRun {
 private sequence=0;
 constructor(readonly id:string,private directory:string){}
 record(stage:string,data:unknown){
  if(!/^[a-z0-9-]{1,40}$/.test(stage))throw Error('字幕诊断阶段无效。');
  this.write(`${String(this.sequence++).padStart(6,'0')}-${stage}.json`,stage==='final'?videoSnapshot(data as VideoRecord):data);
 }
 sync(data:SyncHistory){
  this.write('sync.json',{
   videoId:data.videoId,
   before:data.before.map(captionSnapshot),
   after:data.after.map(captionSnapshot),
   ...(data.clampedNeighbours?.length?{clampedNeighbours:data.clampedNeighbours.map(item=>({before:captionSnapshot(item.before),after:captionSnapshot(item.after)}))}:{}),
   ...(data.dependencies?{dependencies:data.dependencies.map(captionSnapshot)}:{}),
   ...(data.previousSync?{previousSync:pick(data.previousSync,['id','captionIds','createdAt'])}:{}),
   ...(data.outsideTiming?{outsideTiming:data.outsideTiming.map(c=>pick(c,['id','start','end']))}:{})
  });
 }
 private write(name:string,value:unknown){
  const data=JSON.stringify(value);if(Buffer.byteLength(data)>64*1024*1024)throw Error('字幕历史记录过大，原字幕仍然保留。');
  try{atomicWrite(join(this.directory,name),data);}
  catch{throw Error('无法保存字幕来源记录，请检查磁盘空间；原字幕仍然保留。');}
 }
}

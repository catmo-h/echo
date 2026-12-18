import {chmodSync,closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,readdirSync,renameSync,statSync,unlinkSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {Caption,VideoRecord} from '../shared/types';
import {isVideoId} from '../shared/video';
import {atomicWrite,validateVideo} from '../main/store';

export type DraftSlot = 'progress' | 'repair';
type StoredSlot = DraftSlot | 'rollback';
interface DraftTransaction {version:1;phase:'prepared'|'committed';priorStateHash:string|null;rollback:boolean;files:{name:string;pending:string;existed:boolean}[];}


/** Only caption text/timing and lesson preferences are checkpointed: never audio,
 * model configuration, browser credentials or responses from upstream services. */
export class CaptionDrafts {
 constructor(private directory:string){mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);this.recoverTransactions();}
 private stateHash():string|null {
  const state=join(dirname(this.directory),'state.json');
  return existsSync(state)?createHash('sha256').update(readFileSync(state)).digest('hex'):null;
 }
 private flushDirectory(){const fd=openSync(this.directory,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
 private recoverTransactions(){
  for(const name of readdirSync(this.directory).filter(name=>/^transaction-[a-f0-9-]{36}\.json$/.test(name))){
   const file=join(this.directory,name);let transaction:DraftTransaction;
   try{
    if(statSync(file).size>65536)throw Error('size');transaction=JSON.parse(readFileSync(file,'utf8'));
    if(transaction.version!==1||!['prepared','committed'].includes(transaction.phase)||typeof transaction.rollback!=='boolean'||!(transaction.priorStateHash===null||/^[a-f0-9]{64}$/.test(transaction.priorStateHash))||!Array.isArray(transaction.files)||transaction.files.length>3||transaction.files.some(item=>!item||!(/^[a-f0-9]{64}(?:\.(?:repair|rollback))?\.json$/).test(item.name)||!item.pending.startsWith(item.name+'.')||!(/^[a-f0-9]{64}(?:\.(?:repair|rollback))?\.json\.[a-f0-9-]{36}\.pending$/).test(item.pending)||typeof item.existed!=='boolean'))throw Error('format');
   }catch{throw Error('字幕事务记录无法读取，当前字幕和恢复备份仍然保留。');}
   if(transaction.phase==='committed'||this.stateHash()!==transaction.priorStateHash)this.finishTransaction(file,transaction);
   else this.restoreTransaction(file,transaction);
  }
 }
 private restoreTransaction(file:string,transaction:DraftTransaction){
  for(const item of [...transaction.files].reverse()){
   const active=join(this.directory,item.name),pending=join(this.directory,item.pending);
   if(existsSync(pending)){
    if(existsSync(active))unlinkSync(active);renameSync(pending,active);
   }else if(transaction.rollback&&!item.existed&&item.name.endsWith('.rollback.json')&&existsSync(active))unlinkSync(active);
  }
  this.flushDirectory();unlinkSync(file);this.flushDirectory();
 }
 private finishTransaction(file:string,transaction:DraftTransaction){
  try{for(const item of transaction.files){const pending=join(this.directory,item.pending);if(existsSync(pending))unlinkSync(pending);}this.flushDirectory();unlinkSync(file);this.flushDirectory();}catch{/* Retry post-commit cleanup on next launch; active state already committed. */}
 }

 private file(id:string,slot:StoredSlot='progress'){
  if(!isVideoId(id))throw Error('字幕缓存的视频标识无效。');
  const hash=createHash('sha256').update(id).digest('hex');
  return join(this.directory,slot==='repair'?`${hash}.repair.json`:slot==='rollback'?`${hash}.rollback.json`:`${hash}.json`);
 }
 read(id:string,slot:DraftSlot='progress'):VideoRecord|undefined {
  return this.readStored(id,slot,'未完成字幕缓存无法读取，学习记录仍然保留。请使用“修复字幕来源与重复”或重新生成字幕。');
 }
 private readStored(id:string,slot:StoredSlot,errorMessage:string):VideoRecord|undefined {
  const file=this.file(id,slot);if(!existsSync(file))return undefined;
  try {
   if(statSync(file).size>64*1024*1024)throw Error('too large');
   const record:unknown=JSON.parse(readFileSync(file,'utf8'));validateVideo(record);
   if(record.id!==id||(slot==='rollback'?!record.captions.length:record.captionStatus!=='translating'))throw Error('identity');
   return record;
  }catch{throw Error(errorMessage);}
 }
 save(record:VideoRecord,slot:DraftSlot='progress'){
  this.writeFile(record,slot);
 }
 private writeFile(record:VideoRecord,slot:StoredSlot){
  validateVideo(record);this.writeJSON(this.file(record.id,slot),record);
 }
 private writeJSON(file:string,value:unknown){
  const data=JSON.stringify(value);if(Buffer.byteLength(data)>64*1024*1024)throw Error('字幕缓存过大。');
  atomicWrite(file,data);
 }
 saveRollback(record:VideoRecord){
  const clean={...structuredClone(record)};delete clean.hasCaptionRollback;
  this.writeFile(clean,'rollback');
 }
 hasRollback(id:string):boolean {
  try{return existsSync(this.file(id,'rollback'));}catch{return false;}
 }
 readRollback(id:string):VideoRecord|undefined {
  return this.readStored(id,'rollback','修复前字幕备份无法读取，当前学习记录保持不变。');
 }
 /** Stage obsolete checkpoints without deleting their bytes. A failed state
  * commit restores every active checkpoint and the previous rollback backup. */
 commitReplacement<T>(id:string,commit:()=>T,options:{rollback?:VideoRecord;removeRollback?:boolean;slots?:DraftSlot[]}={}):T {
  const slots:StoredSlot[]=[...(options.slots||['progress','repair'])];
  if(options.rollback||options.removeRollback)slots.push('rollback');
  const names=slots.map(slot=>basename(this.file(id,slot)));
  for(const name of names){const file=join(this.directory,name);if(existsSync(file)&&!statSync(file).isFile())throw Error('字幕缓存路径被其他文件占用，原字幕与备份仍然保留。');}
  const transaction:DraftTransaction={version:1,phase:'prepared',priorStateHash:this.stateHash(),rollback:!!options.rollback,files:names.map(name=>({name,pending:name+'.'+randomUUID()+'.pending',existed:existsSync(join(this.directory,name))}))};
  const journal=join(this.directory,'transaction-'+randomUUID()+'.json');
  this.writeJSON(journal,transaction);this.flushDirectory();
  let result:T;
  try{
   for(const item of transaction.files)if(item.existed)renameSync(join(this.directory,item.name),join(this.directory,item.pending));
   this.flushDirectory();
   if(options.rollback){this.saveRollback(options.rollback);this.flushDirectory();}
   result=commit();
  }catch(error){this.restoreTransaction(journal,transaction);throw error;}
  // The state rename is authoritative even if the process stops before this
  // marker: startup compares its hash to the pre-transaction disk state.
  transaction.phase='committed';
  try{this.writeJSON(journal,transaction);this.flushDirectory();}catch{return result;}
  this.finishTransaction(journal,transaction);
  return result;
 }
 removeRollback(id:string){
  const file=this.file(id,'rollback');if(existsSync(file))unlinkSync(file);
 }
 remove(id:string,slot:DraftSlot|'all'='all'){
  const slots:DraftSlot[]=slot==='all'?['progress','repair']:[slot];
  for(const item of slots){const file=this.file(id,item);if(existsSync(file))unlinkSync(file);}
 }
}

export function isManuallyEdited(caption:Readonly<Caption>):boolean {
 return caption.source==='manual'||!!caption.timingAdjusted||!!caption.original;
}

export function mergeManualCaptions(next:Caption[],old:Caption[],edits?:Map<string,Caption>):Caption[]{
 const result=structuredClone(next);
 const preserved=new Map(old.filter(isManuallyEdited).map(c=>[c.id,c]));
 for(const [id,caption] of edits||[])preserved.set(id,caption);
 for(const edited of preserved.values()){
  let index=result.findIndex(c=>c.id===edited.id);
  if(index<0&&edited.original)index=result.findIndex(c=>Math.abs(c.start-edited.original!.start)<.5&&c.text===edited.original!.text);
  if(index>=0)result[index]=structuredClone(edited);else result.push(structuredClone(edited));
 }
 return result.sort((a,b)=>a.start-b.start);
}

/** Match all batches in one run against the same saved set of finished translations. */
export function completedTranslationMatcher(previous:Caption[]|undefined):(rows:Caption[])=>Caption[]{
 if(!previous?.length)return rows=>rows;
 const byId=new Map<string,Caption>(),byOccurrence=new Map<string,string>();
 const occurrence=(c:Caption)=>JSON.stringify([c.source,c.start,c.end,c.text]);
 for(const caption of previous){
  if(!caption.translation.trim()||caption.translationStale)continue;
  byId.set(caption.id,caption);
  byOccurrence.set(occurrence(caption),caption.translation);
 }
 return rows=>rows.map(caption=>{
  if(caption.translation.trim()||caption.translationStale||caption.source==='manual')return caption;
  const saved=byId.get(caption.id);
  const translation=saved?.text===caption.text?saved.translation:byOccurrence.get(occurrence(caption));
  return translation?{...caption,translation}:caption;
 });
}

/** A renderer progress save can be older than the most recent translation batch. */
export function preserveFinishedTranslations(incoming:VideoRecord,current:VideoRecord|undefined):VideoRecord {
 if(!current)return incoming;
 const byId=new Map(current.captions.map(c=>[c.id,c]));
 const captions=incoming.captions.map(c=>{
  const latest=byId.get(c.id);
  return !c.translation&&!c.translationStale&&c.source!=='manual'&&latest?.translation&&latest.text===c.text&&latest.start===c.start&&latest.end===c.end?{...c,translation:latest.translation}:c;
 });
 const captionStatus=incoming.captionStatus==='translating'&&current.captionStatus==='ready'&&captions.every(c=>c.translation||c.translationStale)?'ready':incoming.captionStatus;
 return {...incoming,captions,...(captionStatus?{captionStatus}:{})};
}

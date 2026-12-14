import {createServer} from 'node:http';
import {join,resolve,extname,sep} from 'node:path';
import {homedir} from 'node:os';
import {readFile,stat,mkdir,realpath,chmod} from 'node:fs/promises';
import {createCipheriv,createDecipheriv,createHmac,randomBytes,randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {setGlobalDispatcher,EnvHttpProxyAgent} from 'undici';
import {LocalStore,validateVideo} from '../main/store';
import {CaptionDrafts,isManuallyEdited,mergeManualCaptions,preserveFinishedTranslations,type DraftSlot} from './caption-progress';
import {DictionaryService} from '../main/dictionary';
import {AIService} from '../main/ai';
import {listAvailableModels,testTextModel} from '../main/model-service';
import {detectLocalProvider,testSpeechModel} from './model-settings';
import {preparedUntil} from '../main/caption-windows';
import {CaptionService,parseCaptionDocument} from '../main/captions';
import {MediaRuntime} from '../main/media-runtime';
import {MediaUpdates} from './media-updates';
import {CaptionHistory,type CaptionHistoryRun} from './caption-history';
import {canUndoSynchronizedCaptions,synchronizeCaptions,undoSynchronizedCaptions} from './caption-sync';
import {protectedCaptionIds,retainProtectedCaptions} from '../main/sentences';
import type {AppSettings,CaptionJob,Caption,CaptionTrack,VideoRecord,ResolvedVideoMetadata} from '../shared/types';
import {detachTextProvider} from '../shared/model-settings';
import {isVideoId,parseVideoKey,videoURL} from '../shared/video';

const dataDir=resolve(process.env.TINGJU_DATA_DIR||join(homedir(),'Library','Application Support','听句'));
const frontendDir=resolve(process.env.TINGJU_FRONTEND_DIR||join(__dirname,'renderer'));
const mediaDir=resolve(process.env.TINGJU_MEDIA_DIR||join(__dirname,'..','.media'));
awaitMain().catch(error=>{process.stdout.write(JSON.stringify({event:'fatal',error:safeError(error)})+'\n',()=>process.exit(1));});

function send(value:unknown){process.stdout.write(JSON.stringify(value)+'\n');}
function safeError(error:unknown):string{return error instanceof Error?error.message.slice(0,1000):'操作失败，请重试。';}
function videoId(value:unknown):string{if(!isVideoId(value))throw new Error('视频地址无效，请选择 YouTube、Bilibili 或腾讯视频。');return value;}
function fallbackTitle(id:string):string{return ({youtube:'YouTube 视频',bilibili:'Bilibili 视频',tencent:'腾讯视频'})[parseVideoKey(id)!.provider];}
function text(value:unknown,max=12000):string{if(typeof value!=='string'||value.length>max)throw new Error('文本内容无效或过长。');return value;}
function caption(value:unknown):Caption{
 const c=value as Caption;
 if(!c||typeof c.id!=='string'||typeof c.text!=='string'||c.text.length>12000||!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start<0||c.end<=c.start)throw new Error('字幕内容无效。');
 return c;
}
function secretCodec(){
 const raw=process.env.TINGJU_SECRET_KEY;delete process.env.TINGJU_SECRET_KEY;
 if(!raw)return undefined;
 const key=Buffer.from(raw,'base64');if(key.length!==32)throw new Error('本机安全存储密钥无效。');
 return {
  mediaKey:createHmac('sha256',key).update('echo/media-runtime/v1').digest(),
  encrypt(value:string){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64');},
  decrypt(value:string){const packed=Buffer.from(value,'base64');if(packed.length<28)throw new Error('密钥存储已损坏。');const decipher=createDecipheriv('aes-256-gcm',key,packed.subarray(0,12));decipher.setAuthTag(packed.subarray(12,28));return Buffer.concat([decipher.update(packed.subarray(28)),decipher.final()]).toString('utf8');}
 };
}

async function awaitMain(){
 await mkdir(dataDir,{recursive:true,mode:0o700});await chmod(dataDir,0o700);
 const codec=secretCodec();
 const store=new LocalStore(dataDir,codec);
 const media=new MediaRuntime(dataDir,mediaDir,codec?.mediaKey);
 const updates=new MediaUpdates(dataDir,media,()=>!!store.getSettings().ytDlpPath);
 const settings=()=>{const saved=store.getSettings();return {...saved,proxyUrl:saved.proxyUrl||process.env.TINGJU_PROXY_URL||''};};
 function configureProxy(){const p=settings().proxyUrl;setGlobalDispatcher(new EnvHttpProxyAgent({httpProxy:p||undefined,httpsProxy:p||undefined,noProxy:'127.0.0.1,localhost,::1'}));}
 configureProxy();
 const hostRequests=new Map<string,{resolve:(data:any)=>void;reject:(error:Error)=>void}>();
 function host<T>(method:'captionTracks'|'fetchCaptions',args:unknown[],signal?:AbortSignal):Promise<T>{
  if(signal?.aborted)return Promise.reject(new Error('已取消'));
  const id=randomUUID();return new Promise((resolve,reject)=>{
   let settled=false;
   const cleanup=()=>{if(settled)return false;settled=true;clearTimeout(timer);hostRequests.delete(id);signal?.removeEventListener('abort',abort);return true;};
   const succeed=(data:T)=>{if(cleanup())resolve(data);};
   const fail=(error:Error)=>{if(cleanup())reject(error);};
   const abort=()=>fail(new Error('已取消'));
   const timer=setTimeout(()=>fail(new Error('视频页面响应超时，请重试。')),40000);
   hostRequests.set(id,{resolve:succeed,reject:fail});signal?.addEventListener('abort',abort,{once:true});
   if(signal?.aborted){abort();return;}send({event:'hostRequest',id,method,args});
  });
 }
 const ai=new AIService(settings),dictionary=new DictionaryService();
 const resolvedMetadata=new Map<string,ResolvedVideoMetadata>();
 const drafts=new CaptionDrafts(join(dataDir,'caption-drafts'));
 const history=new CaptionHistory(join(dataDir,'caption-history'));
 const runs=new Map<string,{sourceComplete?:boolean;preparedUntil?:number;completion?:CaptionJob;preserveComplete:boolean;draftSlot:DraftSlot;pipelineVersion?:2;title:string;edits:Map<string,Caption>;history:CaptionHistoryRun}>();

 function sanitizeSyncState(record:VideoRecord):VideoRecord {
  let next=record;
  if(next.lastCaptionSync){
   const syncHistory=history.tryReadSync(next.id,next.lastCaptionSync.id);
   if(!canUndoSynchronizedCaptions(next,syncHistory)){next={...next};delete next.lastCaptionSync;}
  }
  const hasRollback=drafts.hasRollback(next.id);
  if(hasRollback&&next.hasCaptionRollback!==true)next={...next,hasCaptionRollback:true};
  else if(!hasRollback&&next.hasCaptionRollback!==undefined){next={...next};delete next.hasCaptionRollback;}
  return next;
 }

 function lessonRecord(id:string,rows:Caption[],status:'translating'|'ready'):VideoRecord {
  const latest=store.getVideo(id,isManuallyEdited),run=runs.get(id),resolved=resolvedMetadata.get(id);
  const pipelineVersion=run?run.pipelineVersion:(latest?.captionPipelineVersion);
  const merged=mergeManualCaptions(rows,latest?.captions||[],run?.edits);
  const base:VideoRecord={
   id,
   url:videoURL(id),
   title:resolved?.title||run?.title||latest?.title||fallbackTitle(id),
   captions:merged,
   position:latest?.position||0,
   speed:latest?.speed||1,
   subtitleMode:latest?.subtitleMode||'both',
   captionStatus:status,
   captionPreparedUntil:run?.preparedUntil??preparedUntil(merged),
   captionSourceComplete:status==='ready'||run?.sourceComplete!==false,
   captionLanguage:merged.some(c=>/[\u3040-\u30ff]/.test(c.text))?'ja':'en',
   ...(pipelineVersion===2?{captionPipelineVersion:2}:{}),
   ...(run?.history.id||latest?.captionRevisionId?{captionRevisionId:run?.history.id||latest?.captionRevisionId}:{}),
   ...(latest?.lastCaptionSync?{lastCaptionSync:latest.lastCaptionSync}:{}),
   updatedAt:Date.now()
  };
  return sanitizeSyncState(base);
 }
 function saveCaptionProgress(id:string,rows:Caption[],sourceComplete:boolean,until:number,publish:boolean){
  const run=runs.get(id);if(!run)return;
  run.sourceComplete=sourceComplete;
  run.preparedUntil=until;
  const record=lessonRecord(id,rows,'translating');
  if(!publish)drafts.save(record,run.draftSlot);
  // A repair stays in its own draft until it can replace the complete lesson.
  else if(!run.preserveComplete){store.saveVideo(record);send({event:'video',data:record});}
 }
 function publishedPrefix(video:VideoRecord|undefined){
  if(video?.captionStatus!=='translating'||!video.captionPreparedUntil)return undefined;
  const until=video.captionPreparedUntil;
  return {until,captions:video.captions.filter(c=>!c.pendingOrganization&&(c.original?.end??c.sourceTiming?.end??c.end)<=until+0.001&&(c.translation.trim()||c.translationStale||c.source==='manual'))};
 }
 const service=new CaptionService({getSettings:settings,getTracks:(id,signal)=>host<CaptionTrack[]>('captionTracks',[id],signal),
  getDownloader:()=>media.command(),
  onMetadata:metadata=>resolvedMetadata.set(metadata.videoId,metadata),
  onPartial:(id,rows,complete,until)=>saveCaptionProgress(id,rows,complete,until,true),
  onCheckpoint:(id,rows,complete,until)=>saveCaptionProgress(id,rows,complete,until,false),
  onJob:job=>{
   const run=runs.get(job.videoId);
   if(job.status==='complete'&&run)run.completion=job;
   else send({event:'job',data:job});
  },workDir:join(dataDir,'processing'),mediaDir,
  translate:(value,context,signal)=>ai.translate(value,context,signal),
  organize:async(rows,signal,id)=>{
   const recorded=store.recordedCaptionIds(id);
   const start=Math.min(...rows.map(c=>c.start)),end=Math.max(...rows.map(c=>c.end)),ids=new Set(rows.map(c=>c.id));
   const previous=store.getVideo(id,c=>ids.has(c.id)||c.start<end&&c.end>start)?.captions||[];
   return ai.organizeCaptions(retainProtectedCaptions(rows,previous,recorded),signal,recorded,event=>{
    signal.throwIfAborted();
    runs.get(id)?.history.record('sentence-'+event.kind,event);
   },AbortSignal.timeout(20000));
  },
  translateBatch:async(values,context,signal)=>{const rows=values.map((value,i)=>({id:`caption-${i}`,start:i,end:i+1,text:value,translation:'',source:'automatic' as const}));return (await ai.translateBatch(rows,signal,context)).map(c=>c.translation);},
  fetchText:(url,signal)=>host<string>('fetchCaptions',[url],signal),
  onEvidence:(id,event)=>{const run=runs.get(id);if(!run)throw Error('找不到字幕处理任务。');run.history.record(event.stage,event.data);}
 });
 const pending=new Map<string,Promise<VideoRecord>>();
 let organization:{videoId:string;controller:AbortController}|undefined;
 const cancelOrganization=()=>organization?.controller.abort();
 const cancelCaptionRuns=(videoId?:string)=>{
  service.cancel(videoId);
  for(const id of runs.keys()){
   if(videoId!==undefined&&videoId!==id)continue;
   const completion=runs.get(id)?.completion;
   if(completion)send({event:'job',data:{...completion,status:'cancelled',stage:'字幕处理已取消'}});
   pending.delete(id);
   runs.delete(id);
   resolvedMetadata.delete(id);
  }
 };
 const commitCaptionRun=(id:string,context:unknown,rows:Caption[],options?:Parameters<CaptionDrafts['commitReplacement']>[2])=>{
  const run=runs.get(id);
  if(!run||run!==context)throw new DOMException('字幕处理已取消','AbortError');
  let record:VideoRecord;
  try{
   record=drafts.commitReplacement(id,()=>{
    const next=lessonRecord(id,rows,'ready');
    run.history.record('final',next);
    store.saveVideo(next);
    return next;
   },options);
  }catch(error){
   if(run.completion)send({event:'job',data:{...run.completion,status:'error',stage:'字幕保存失败',error:'无法保存完整字幕，请重试。'}});
   throw error;
  }
  send({event:'video',data:record});
  if(run.completion)send({event:'job',data:run.completion});
  return record;
 };
 const finishCaptionRun=(id:string,task:Promise<VideoRecord>,context:unknown)=>{
  if(pending.get(id)===task)pending.delete(id);
  if(runs.get(id)===context){runs.delete(id);resolvedMetadata.delete(id);}
 };

 const organizeExisting=async(value:unknown,importedRows?:Caption[],importedEvidence?:unknown):Promise<VideoRecord>=>{
  const id=videoId(value),existing=store.getVideo(id);
  if(pending.has(id))throw new Error('当前视频正在处理字幕，请完成或取消后重试。');
  if(!existing?.captions.length&&!importedRows?.length)throw new Error('请先为这个视频生成字幕。');
  if(!importedRows&&existing?.captionPipelineVersion!==2&&!existing?.captions.every(c=>c.imported))throw new Error('这份旧字幕缺少可靠的原始来源，请使用“修复字幕来源与重复”重新读取。');
  const initial:VideoRecord=existing||{id,url:videoURL(id),title:fallbackTitle(id),captions:[],position:0,speed:1,subtitleMode:'both',updatedAt:Date.now()};
  cancelOrganization();cancelCaptionRuns();
  const controller=new AbortController(),operation={videoId:id,controller},signal=controller.signal;
  const job={id:randomUUID(),videoId:id,status:'running' as const,stage:'正在按完整句子整理英文'};
  const archive=history.begin(id,importedRows?'import':'organize',existing);
  if(importedEvidence)archive.record('source',importedEvidence);
  organization=operation;
  send({event:'job',data:job});
  const task=(async()=>{
   const recorded=store.recordedCaptionIds(id),protectedIds=protectedCaptionIds(initial.captions,recorded);
   const input=importedRows?retainProtectedCaptions(importedRows,initial.captions,recorded):initial.captions;
   archive.record('parsed',{captions:input});
   try{
    const rows=await ai.organizeCaptions(input,signal,recorded,event=>archive.record('sentence-'+event.kind,event));
    signal.throwIfAborted();
    send({event:'job',data:{...job,stage:'正在为整理后的句子生成中文'}});
    const untranslated=rows.filter(c=>!c.translation.trim()&&!c.translationStale&&!protectedIds.has(c.id));
    const translated=await ai.translateBatch(untranslated,signal);
    signal.throwIfAborted();
    const byId=new Map(translated.map(c=>[c.id,c]));
    const latest=store.getVideo(id)||initial;
    if(JSON.stringify(latest.captions)!==JSON.stringify(initial.captions))throw new Error('字幕在整理期间发生修改，已保留你的修改，请重新按句整理。');
    const rawRecord:VideoRecord={
     ...latest,
     captions:rows.map(c=>{const row=byId.get(c.id)||c;return importedRows&&!protectedIds.has(row.id)?{...row,imported:true}:row;}),
     captionStatus:'ready',
     captionPipelineVersion:2,
     captionRevisionId:archive.id,
     updatedAt:Date.now()
    };
    const record=drafts.commitReplacement(id,()=>{
     const next=sanitizeSyncState(rawRecord);
     archive.record('final',next);store.saveVideo(next);return next;
    },{...(existing?.captions.length?{rollback:existing}:{})});
    send({event:'video',data:record});
    send({event:'job',data:{...job,status:'complete',stage:importedRows?'字幕已导入':'已按完整句子整理',progress:1}});
    return record;
   }catch(error){
    if(importedRows&&!signal.aborted){
     const latest=store.getVideo(id);
     const hasExistingCourse=!!latest?.captions.length;
     const fallbackCaptions=input.map(c=>protectedIds.has(c.id)?c:{...c,imported:true,pendingOrganization:true});
     const fallbackRecord:VideoRecord=sanitizeSyncState({
      ...(latest||initial),
      captions:fallbackCaptions,
      captionStatus:'translating',
      captionPipelineVersion:2,
      captionRevisionId:archive.id,
      updatedAt:Date.now()
     });
     // An import is one bilingual transaction, even for a previously empty
     // course. A failed translation keeps only a resumable candidate draft.
     archive.record('import-draft',fallbackRecord);drafts.save(fallbackRecord,'repair');
     const msg=`${safeError(error)}（${hasExistingCourse?'原有双语字幕已保留，':''}导入字幕已另存草稿，可稍后继续生成中文）`;
     send({event:'job',data:{...job,status:'error',stage:hasExistingCourse?'字幕导入未完成中文，原双语字幕已保留':'字幕导入未完成中文，已保存草稿',error:msg}});
     throw new Error(msg);
    }
    send({event:'job',data:{...job,status:signal.aborted?'cancelled':'error',stage:signal.aborted?'按句整理已取消，原字幕仍然保留':'按句整理失败，原字幕仍然保留',...(signal.aborted?{}:{error:safeError(error)})}});
    if(signal.aborted)throw new DOMException('按句整理已取消，原字幕仍然保留','AbortError');
    throw error;
   }finally{if(organization===operation)organization=undefined;}
  })();
  pending.set(id,task);try{return await task;}finally{if(pending.get(id)===task)pending.delete(id);}
 };

 const runCaptions=async(id:string,existing:VideoRecord|undefined,{
  resume,force=false,preserveComplete=false,title='',continuation=false
 }:{resume?:VideoRecord;force?:boolean;preserveComplete?:boolean;title?:string;continuation?:boolean}):Promise<VideoRecord>=>{
  const draftSlot:DraftSlot=preserveComplete?'repair':'progress';
  const pipelineVersion:2|undefined=resume?resume.captionPipelineVersion:2;
  const context={preserveComplete,draftSlot,pipelineVersion,title:resume?.title||existing?.title||title,edits:new Map<string,Caption>(),
   history:history.begin(id,continuation?'continue':'prepare',continuation?existing||resume:existing)};
  if(resume)context.history.record('resume',{sourceRevision:resume.captionRevisionId||null,captions:resume.captions});
  if(!continuation)cancelCaptionRuns();
  runs.set(id,context);
  const task=(async()=>{
   const rows=await service.prepare(id,force,resume?.captions,resume?.captionSourceComplete!==false,preserveComplete?undefined:publishedPrefix(existing));
   if(preserveComplete&&existing){
    const latest=store.getVideo(id);
    if(JSON.stringify(latest?.captions)!==JSON.stringify(existing.captions))throw new Error('字幕在修复期间发生修改，已保留你的修改，请重新执行修复。');
    return commitCaptionRun(id,context,rows,{rollback:latest||existing});
   }
   return commitCaptionRun(id,context,rows,continuation?{slots:['progress']}:undefined);
  })();
  pending.set(id,task);
  try{return await task;}finally{finishCaptionRun(id,task,context);}
 };

 const handlers:Record<string,(...args:any[])=>unknown>={
  snapshot:()=>{
   const snap=store.snapshot();
   return {...snap,videos:snap.videos.map(sanitizeSyncState)};
  },
  saveVideo:(v,mode)=>{
   if(mode!==undefined&&mode!=='progress')throw Error('保存方式无效。');
   if(mode==='progress'&&v&&typeof v==='object'&&!Object.hasOwn(v,'captions'))return store.saveVideoProgress(v);
   validateVideo(v);const stored=store.getVideo(v.id),current=stored?sanitizeSyncState(stored):undefined;
   if(mode==='progress'&&current){const next=sanitizeSyncState({...current,position:v.position,speed:v.speed,subtitleMode:v.subtitleMode,updatedAt:v.updatedAt});store.saveVideo(next);return next;}
   const incomingHistory=v.lastCaptionSync?history.tryReadSync(v.id,v.lastCaptionSync.id):undefined;
   const obsoleteSync=!!(current&&!current.lastCaptionSync&&v.lastCaptionSync&&incomingHistory&&!canUndoSynchronizedCaptions({...current,lastCaptionSync:v.lastCaptionSync},incomingHistory));
   if(current&&((v.lastCaptionSync?.id!==current.lastCaptionSync?.id&&v.lastCaptionSync?.id!==stored?.lastCaptionSync?.id&&!obsoleteSync)||v.captionRevisionId!==current.captionRevisionId))throw Error('字幕版本或同步时间已经更新，请重新打开编辑窗口后保存。');
   if(organization?.videoId===v.id&&JSON.stringify(v.captions)!==JSON.stringify(current?.captions))cancelOrganization();
   const preserved=preserveFinishedTranslations(v,current),run=runs.get(v.id),changes=new Map<string,Caption>();
   const oldById=new Map(current?.captions.map(c=>[c.id,c]));
   for(const c of preserved.captions){const old=oldById.get(c.id);if(!old||JSON.stringify(c)!==JSON.stringify(old)){changes.set(c.id,structuredClone(c));run?.edits.set(c.id,structuredClone(c));}}
   if(run?.preserveComplete&&changes.size){cancelCaptionRuns(v.id);drafts.remove(v.id,'repair');}
   else if(changes.size)drafts.remove(v.id,'repair');
   const progressDraft=drafts.read(v.id,'progress');
   const submittedIds=new Set(preserved.captions.map(c=>c.id));
   const next=sanitizeSyncState(current&&current.captionRevisionId&&preserved.captionRevisionId===current.captionRevisionId
    ?{...preserved,captionStatus:current.captionStatus,captionPreparedUntil:current.captionPreparedUntil,captionSourceComplete:current.captionSourceComplete,
      captions:[...preserved.captions,...current.captions.filter(c=>!submittedIds.has(c.id))].sort((a,b)=>a.start-b.start)}
    :preserved);
   store.saveVideo(next);
   if(progressDraft)drafts.save({...progressDraft,captions:mergeManualCaptions(progressDraft.captions,next.captions,changes)},'progress');
   return next;
  },
  saveSentence:(s)=>store.saveSentence(s),
  removeSentence:(id)=>store.removeSentence(id),
  saveSettings:(s)=>{store.saveSettings(s);configureProxy();},
  detectLocalProvider,
  listModels:listAvailableModels,
  testTextModel,
  testSpeechModel,
  importLocalProvider:async()=>{
   const {baseUrl,apiKey}=await detectLocalProvider();
   const current=store.getSettings();
   const updated={...current,apiBaseUrl:baseUrl,apiKey,modelPanel:detachTextProvider(current)};
   store.saveSettings(updated);return updated;
  },
  continueTranslation:async(value)=>{
   const id=videoId(value);
   if(pending.has(id))return pending.get(id);
   const existing=store.getVideo(id),progressDraft=drafts.read(id,'progress');
   const target=progressDraft||existing;
   if(!target?.captions.length)throw new Error('请先为这个视频生成字幕。');
   cancelOrganization();cancelCaptionRuns();
   return runCaptions(id,existing,{resume:target,continuation:true});
  },
  prepareVideo:async(value,force=false,metadata?:{title?:string})=>{
   const id=videoId(value),existing=store.getVideo(id);
   if(pending.has(id))return pending.get(id);
   cancelOrganization();
   if(force!==true&&force!==false)throw Error('字幕生成选项无效。');
   const repairDraft=force?undefined:drafts.read(id,'repair');
   const progressDraft=force?undefined:drafts.read(id,'progress');
   if(existing?.captions.length&&existing.captionStatus!=='translating'&&!force&&!repairDraft&&!progressDraft){
    const clean=sanitizeSyncState(existing);
    send({event:'video',data:clean});return clean;
   }
   if(force)drafts.remove(id,'all');
   // Continuation fixes existing sentences, timestamps and IDs across both legacy and v2 lessons.
   const usingRepairDraft=!force&&!!repairDraft;
   const candidate=usingRepairDraft?repairDraft:(progressDraft||(existing?.captionStatus==='translating'?existing:undefined));
   const resume=!force&&candidate?.captions.length?candidate:undefined;
   const preserveComplete=!!existing?.captions.length&&(force===true||usingRepairDraft||existing.captionStatus!=='translating');
   const title=typeof metadata?.title==='string'?metadata.title.slice(0,500):'';
   return runCaptions(id,existing,{resume,force:force===true,preserveComplete,title});
  },
  organizeCaptions:organizeExisting,
  rollbackCaptions:(value)=>{
   const id=videoId(value),current=store.getVideo(id);if(!current)throw Error('找不到这个视频。');
   if(pending.has(id)||organization?.videoId===id)throw Error('请先完成或取消字幕处理，再回退字幕。');
   const previous=drafts.readRollback(id);
   if(!previous)throw Error('没有可回退的修复前字幕版本。');
   const previousIds=new Set(previous.captions.map(c=>c.id));
   if([...store.recordedCaptionIds(id)].some(captionId=>!previousIds.has(captionId)))throw Error('新字幕已有跟读录音，为避免丢失录音关联，已停止回退。');
   const archive=history.begin(id,'rollback',current);
   const restored:VideoRecord=sanitizeSyncState({
    ...structuredClone(previous),
    position:current.position,
    speed:current.speed,
    subtitleMode:current.subtitleMode,
    updatedAt:Date.now()
   });
   delete restored.hasCaptionRollback;
   drafts.commitReplacement(id,()=>{archive.record('final',restored);store.saveVideo(restored);},{removeRollback:true});
   send({event:'video',data:restored});return restored;
  },
  resyncCaptions:(value,request)=>{
   const id=videoId(value),current=store.getVideo(id);if(!current)throw Error('找不到这个视频。');
   if(pending.has(id)||current.captionStatus==='translating')throw Error('请先完成或取消字幕处理，再重新同步。');
   const sanitizedCurrent=sanitizeSyncState(current);
   const result=synchronizeCaptions(sanitizedCurrent,request),archive=history.begin(id,'resync',sanitizedCurrent);
   const record={...result.record,lastCaptionSync:{id:archive.id,captionIds:result.history.after.map(c=>c.id),createdAt:Date.now()}};
   archive.sync(result.history);archive.record('final',record);store.saveVideo(record);send({event:'video',data:record});return record;
  },
  undoCaptionSync:(value,revision)=>{
   const id=videoId(value),current=store.getVideo(id);if(!current)throw Error('找不到这个视频。');
   if(pending.has(id)||current.captionStatus==='translating')throw Error('请先完成或取消字幕处理，再撤销同步。');
   if(typeof revision!=='string'||current.lastCaptionSync?.id!==revision)throw Error('最近同步记录已变化，请重新打开字幕菜单。');
   const record=undoSynchronizedCaptions(current,history.readSync(id,revision)),archive=history.begin(id,'undo-sync',current);
   archive.record('final',record);store.saveVideo(record);send({event:'video',data:record});return record;
  },
  cancelJob:()=>{cancelOrganization();cancelCaptionRuns();},
  dictionaryPronunciations:(term)=>dictionary.pronunciations(text(term,200)),
  lookup:(term,c,context)=>ai.lookup(text(term,200),caption(c),text(context)),
  explain:(c,context)=>ai.explain(caption(c),text(context)),
  translate:(value,context='')=>ai.translate(text(value),text(context)),
  saveRecording:(meta,bytes)=>{
   if(!Array.isArray(bytes)||bytes.length>20*1024*1024||bytes.some(b=>!Number.isInteger(b)||b<0||b>255))throw new Error('录音数据无效或过大。');
   store.saveRecording(meta,Uint8Array.from(bytes));
   const lesson=store.getVideo(meta.videoId),run=runs.get(meta.videoId);
   const appending=run&&!run.preserveComplete&&lesson?.captionStatus==='translating'&&lesson.captions.some(c=>c.id===meta.captionId);
   if(!appending)cancelCaptionRuns(meta.videoId);
   drafts.remove(meta.videoId,'repair');
   if(lesson?.captionStatus!=='translating')drafts.remove(meta.videoId,'progress');
   if(organization?.videoId===meta.videoId)cancelOrganization();
  },
  readRecording:(id)=>Array.from(store.readRecording(id)),
  removeRecording:(id)=>store.removeRecording(id),
  dependencies:()=>service.dependencies(),
  mediaUpdate:(...args:unknown[])=>{
   const [action]=args;
   if(args.length!==1||(action!=='status'&&action!=='auto'&&action!=='check'&&action!=='install'))throw Error('组件更新操作无效。');
   return updates.request(action);
  },
  importCaptionFile:async(value,file)=>{
   const id=videoId(value),p=text(file,4096),info=await stat(p);if(!info.isFile()||info.size>10*1024*1024)throw new Error('请选择 10 MB 以内的字幕文件。');
   if(!['.vtt','.srt','.json'].includes(extname(p).toLowerCase()))throw new Error('不支持这个字幕格式。');
   const content=await readFile(p,'utf8'),document=parseCaptionDocument(content,'automatic',extname(p).slice(1));
   const rows=document.captions.map(c=>({...c,imported:true}));
   if(!rows.length)throw new Error('字幕文件没有可识别的句子。');
   return organizeExisting(id,rows,{content,format:document.format,normalization:document.normalization,provenance:{route:'import'}});
  }
 };
 const input=createInterface({input:process.stdin,crlfDelay:Infinity});
 input.on('line',line=>{
  if(line.length>110*1024*1024){send({event:'error',error:'请求数据过大。'});return;}
  let message:any;try{message=JSON.parse(line);}catch{return;}
  if(!message||typeof message!=='object'||Array.isArray(message)){send({event:'error',error:'无效请求。'});return;}
  if(typeof message.hostResponse==='string'){
   const p=hostRequests.get(message.hostResponse);if(!p)return;
   if(message.error)p.reject(new Error(String(message.error)));else p.resolve(message.result);return;
  }
  const id=message.id;
  if((typeof id!=='string'&&typeof id!=='number')||typeof message.method!=='string'||!Object.hasOwn(handlers,message.method)||!Array.isArray(message.args)){send({id,error:'不支持的操作。'});return;}
  Promise.resolve().then(()=>handlers[message.method](...message.args)).then(result=>send({id,result:result??null}),error=>send({id,error:safeError(error)}));
 });
 const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.json':'application/json'};
 const server=createServer(async(req,res)=>{
  try{
   if(!['GET','HEAD'].includes(req.method||'')){res.writeHead(405).end();return;}
   if(req.headers.host!==`127.0.0.1:${(server.address() as {port:number}).port}`){res.writeHead(403).end();return;}
   const u=new URL(req.url||'/','http://127.0.0.1');
   const file=resolve(frontendDir,'.'+decodeURIComponent(u.pathname==='/'?'/index.html':u.pathname));
   if(!file.startsWith(frontendDir+sep)||!mime[extname(file)]){res.writeHead(403).end();return;}
   const realRoot=await realpath(frontendDir),realFile=await realpath(file);
   if(!realFile.startsWith(realRoot+sep)){res.writeHead(403).end();return;}
   const data=await readFile(realFile);
   res.writeHead(200,{'Content-Type':mime[extname(file)],'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(self)','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://i.ytimg.com; media-src 'self' blob: data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'"});
   res.end(req.method==='HEAD'?undefined:data);
  }catch{res.writeHead(404).end('Not found');}
 });
 let stopping=false;
 const stop=()=>{if(stopping)return;stopping=true;cancelOrganization();cancelCaptionRuns();for(const p of [...hostRequests.values()])p.reject(new Error('应用已关闭。'));hostRequests.clear();input.close();server.close();setTimeout(()=>process.exit(0),300).unref();};
 handlers.shutdown=()=>{setImmediate(stop);return null;};
 input.on('close',stop);process.on('SIGTERM',stop);process.on('SIGINT',stop);
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 if(stopping){server.close();return;}
 const address=server.address() as {port:number};send({event:'ready',port:address.port});
}

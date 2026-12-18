import {spawn, type ChildProcess} from 'node:child_process';
import {Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {access, mkdir, mkdtemp, open, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {AppSettings, Caption, CaptionJob, CaptionSource, CaptionTrack, CaptionWord, Dependencies, ResolvedVideoMetadata} from '../shared/types';
import {parseVideoKey,videoURL} from '../shared/video';
import {resolveBilibiliVideo} from './bilibili';
import {completedTranslationMatcher} from '../backend/caption-progress';
import {CAPTION_WINDOW_SECONDS,CAPTION_LOOKAHEAD_SECONDS,captionWindows,closesCaptionWindow,readThrough,residualWords,publicationCount,fixedSentence,unpublishedPart} from './caption-windows';
import type {SentenceContext} from './ai';
import {wordsForCaption,sentenceFromWords} from './sentences';
import {transcribeGemini} from './online-asr';
import {requestTimedTranscription} from './speech-providers';
import {speechConnection} from '../shared/model-settings';
import {DownloadDiagnostics,DownloadError,type DownloaderKind} from './media-errors';
export {transcriptionEndpoint} from './online-asr';
import {parseCaptionText,parseCaptionDocument} from './caption-normalization';
export {parseCaptionText,parseCaptionDocument,normalizeCaptionCues} from './caption-normalization';
export type {ParsedCaptionDocument,CaptionNormalization,CaptionDocumentFormat} from './caption-normalization';

interface MediaManifest {version:number;python:string;ytDlp:string;ffmpeg:string;worker:string;modelDir:string;defaultModel:string}
interface RunningJob {job:CaptionJob;controller:AbortController;children:Set<ChildProcess>;subtitleFailure?:DownloadError}
interface MediaStage {command:string;args:string[];label?:string;downloader?:DownloaderKind}
interface AudioPart {file:string;duration:number;offset:number}
export interface CaptionServiceOptions {
 getSettings:()=>AppSettings;
 getDownloader?:()=>Promise<{command:string;prefix:string[]}|undefined>;
 getTracks:(videoId:string,signal?:AbortSignal)=>Promise<CaptionTrack[]>;
 getCookies?:(url:string)=>Promise<string>;
 onJob:(job:CaptionJob)=>void;
 onMetadata?:(metadata:ResolvedVideoMetadata)=>void;
 onPartial?:(videoId:string,captions:Caption[],sourceComplete:boolean,preparedUntil:number)=>void;
 onCheckpoint?:(videoId:string,captions:Caption[],sourceComplete:boolean,preparedUntil:number)=>void;
 workDir:string;
 mediaDir?:string;
 translate:(text:string,context?:string,signal?:AbortSignal)=>Promise<string>;
 translateBatch?:(texts:string[],context?:string,signal?:AbortSignal)=>Promise<string[]>;
 translateRows?:(rows:Caption[],context:string,signal:AbortSignal,after:string)=>Promise<Caption[]>;
 verifyAudio?:boolean;
 protect?:(captions:Caption[],videoId:string)=>Caption[];
 organize?:(captions:Caption[],signal:AbortSignal,videoId:string,context:SentenceContext)=>Promise<Caption[]>;
 fetchText?:(url:string,signal:AbortSignal)=>Promise<string>;
 fetchImpl?:typeof fetch;
 /** Transcript provenance only. Never pass cookies, signed URLs or credentials. */
 onEvidence?:(videoId:string,event:{stage:'source'|'parsed';data:unknown})=>void;
}

const TRANSLATION_BATCH=12,TRANSLATION_CONCURRENCY=3;
function abortError(){return new DOMException('字幕处理已取消','AbortError');}
function checkAbort(run:RunningJob){if(run.controller.signal.aborted)throw abortError();}
async function pcmDuration(file:string):Promise<number>{
 const handle=await open(file,'r');
 try{
  const size=(await handle.stat()).size,header=Buffer.alloc(12);
  await handle.read(header,0,12,0);
  if(header.toString('ascii',0,4)!=='RIFF'||header.toString('ascii',8,12)!=='WAVE')throw new Error('音频片段格式无效');
  let position=12,byteRate=0;
  while(position+8<=size){
   const chunk=Buffer.alloc(8);await handle.read(chunk,0,8,position);
   const type=chunk.toString('ascii',0,4),length=chunk.readUInt32LE(4);
   if(type==='fmt '){
    if(length<16)throw new Error('音频片段格式无效');
    const format=Buffer.alloc(16);await handle.read(format,0,16,position+8);
    if(format.readUInt16LE(0)!==1)throw new Error('音频片段不是 PCM 格式');
    byteRate=format.readUInt32LE(8);
   }
   if(type==='data'){
    const duration=Math.min(length,size-position-8)/byteRate;
    if(!byteRate||!Number.isFinite(duration)||duration<=0)throw new Error('音频片段时长无效');
    return duration;
   }
   position+=8+length+(length%2);
  }
  throw new Error('音频片段缺少声音数据');
 }finally{await handle.close();}
}
function toNumber(n:unknown,fallback=0):number{return typeof n==='number'&&Number.isFinite(n)?n:fallback;}

export function isCaptionURL(value:string):boolean {
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&(u.hostname==='youtube.com'||u.hostname.endsWith('.youtube.com'))&&u.pathname==='/api/timedtext';}catch{return false;}
}
export function isBilibiliCaptionURL(value:string):boolean {
 try{
  const u=new URL(value);
  return u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&(!u.port||u.port==='443')&&
   /^(?:aisubtitle|i[0-2])\.hdslb\.com$/.test(u.hostname)&&/^\/bfs\/(?:subtitle|ai_subtitle)\/[A-Za-z0-9/_-]+\.json$/.test(u.pathname);
 }catch{return false;}
}
function validateProxy(value:string):string|undefined {
 if(!value.trim())return undefined;
 let u:URL;try{u=new URL(value);}catch{throw new Error('代理地址无效');}
 if(!['http:','https:','socks5:','socks5h:'].includes(u.protocol)||u.username||u.password)throw new Error('请使用不含账号密码的 HTTP 或 SOCKS5 代理地址');
 return u.toString();
}
async function exists(file:string){try{await access(file,constants.X_OK);return true;}catch{return false;}}
async function resolveExecutable(configured:string,fallbacks:string[]):Promise<string|undefined>{
 if(configured){if(path.isAbsolute(configured)&&await exists(configured))return configured;throw new Error('设置中的媒体工具路径不存在或不可执行');}
 for(const f of fallbacks){if(path.isAbsolute(f)&&await exists(f))return f;}
 return undefined;
}
function pathsFor(name:string):string[]{return (process.env.PATH||'').split(path.delimiter).filter(Boolean).map(p=>path.join(p,name));}

export class CaptionService {
 private active?:RunningJob;
 private readonly request:typeof fetch;
 constructor(private readonly options:CaptionServiceOptions){this.request=options.fetchImpl||fetch;}
 private emit(run:RunningJob,stage:string,progress?:number){
  checkAbort(run);run.job={...run.job,stage,progress,status:'running'};this.options.onJob({...run.job});
 }
 cancel(videoId?:string):void {
  const run=this.active;if(!run||videoId!==undefined&&run.job.videoId!==videoId||run.controller.signal.aborted)return;
  run.controller.abort();
  if(run.job.status==='running'){
   run.job={...run.job,status:'cancelled',stage:'字幕处理已取消'};
   this.options.onJob({...run.job});
  }
  for(const child of run.children)this.kill(child);
 }
 private kill(child:ChildProcess){
  if(!child.pid||child.exitCode!==null||child.signalCode!==null)return;
  try{process.platform==='win32'?child.kill('SIGTERM'):process.kill(-child.pid,'SIGTERM');}catch{try{child.kill();}catch{}}
  const timer=setTimeout(()=>{if(child.exitCode!==null||child.signalCode!==null)return;try{process.platform==='win32'?child.kill('SIGKILL'):process.kill(-child.pid!,'SIGKILL');}catch{}},1500);timer.unref();
 }
 private async manifest():Promise<MediaManifest|undefined>{
  const candidates=[this.options.mediaDir||process.env.TINGJU_MEDIA_DIR||path.join(process.cwd(),'.media')].filter((v):v is string=>!!v);
  for(const candidate of candidates){try{const d=JSON.parse(await readFile(path.join(candidate,'manifest.json'),'utf8'));if(d.version===1){for(const field of ['python','ytDlp','ffmpeg','worker','modelDir'])d[field]=path.resolve(candidate,d[field]);return d;}}catch{}}
  return undefined;
 }
 private async tools(){
  const s=this.options.getSettings(),m=await this.manifest();
  const override=s.ytDlpPath?undefined:await this.options.getDownloader?.();
  return {
   ytDlp:await resolveExecutable(override?.command??s.ytDlpPath,[...(m?[m.ytDlp]:[]),...pathsFor('yt-dlp')]),
   prefix:override?.prefix,
   downloader:s.ytDlpPath?'custom' as const:'managed' as const,
   ffmpeg:await resolveExecutable(s.ffmpegPath,[...(m?[m.ffmpeg]:[]),...pathsFor('ffmpeg')]),
   whisper:await resolveExecutable(s.whisperPath,pathsFor('whisper-cli')),
   manifest:m&&await exists(m.python)?m:undefined
  };
 }
 async dependencies():Promise<Dependencies>{
  try{
   const t=await this.tools();const details:string[]=[];
   if(!t.ytDlp)details.push('尚未安装音频获取工具 yt-dlp');
   if(!t.ffmpeg)details.push('尚未安装音频处理工具 FFmpeg');
   if(!t.whisper&&!t.manifest)details.push('尚未安装本地语音识别引擎');
   return {ytDlp:!!t.ytDlp,ffmpeg:!!t.ffmpeg,whisper:!!(t.whisper||t.manifest),details};
  }catch(e){return {ytDlp:false,ffmpeg:false,whisper:false,details:[e instanceof Error?e.message:'媒体工具设置无效']};}
 }
 private mediaEnvironment():NodeJS.ProcessEnv {
  const proxy=validateProxy(this.options.getSettings().proxyUrl);
  return {...process.env,HF_HUB_DISABLE_TELEMETRY:'1',...(proxy?{HTTP_PROXY:proxy,HTTPS_PROXY:proxy,http_proxy:proxy,https_proxy:proxy}: {})};
 }
 private run(command:string,args:string[],run:RunningJob,onLine?:(line:string)=>void,downloader?:DownloaderKind):Promise<string>{
  checkAbort(run);
  const env=this.mediaEnvironment();
  return new Promise((resolve,reject)=>{
   let output='',pending='',settled=false;
   const child=spawn(command,args,{shell:false,detached:process.platform!=='win32',cwd:this.options.workDir,stdio:['ignore','pipe','pipe'],env});
   run.children.add(child);
   const finish=(error?:Error)=>{if(settled)return;settled=true;run.children.delete(child);run.controller.signal.removeEventListener('abort',abort);if(error)reject(error);else resolve(output);};
   const abort=()=>{this.kill(child);finish(abortError());};
   run.controller.signal.addEventListener('abort',abort,{once:true});
   child.stdout.setEncoding('utf8');
   child.stdout.on('data',(chunk:string)=>{
    output=(output+chunk).slice(-1_000_000);pending+=chunk;
    const lines=pending.split(/\r?\n/);pending=lines.pop()||'';
    if(onLine&&!run.controller.signal.aborted)for(const line of lines)onLine(line);
   });
   const diagnostics=downloader?new DownloadDiagnostics(downloader):undefined;
   if(diagnostics)child.stderr.setEncoding('utf8').on('data',chunk=>diagnostics.push(chunk));
   else child.stderr.resume();
   child.once('error',()=>finish(new Error('无法启动媒体工具，请检查工具设置。')));
   child.once('close',code=>{
    if(run.controller.signal.aborted)finish(abortError());
    else if(code!==0)finish(diagnostics?.failure('视频下载失败，请检查视频可访问性、网络和工具版本。',run.subtitleFailure)
      ??new Error(`${path.basename(command)} 处理失败，请检查视频可访问性、网络和工具版本`));
    else finish();
   });
   if(run.controller.signal.aborted)abort();
  });
 }
 private async pipeMedia(
  stages:MediaStage[],run:RunningJob,onLine:(line:string)=>void,spoolPath?:string
 ):Promise<void>{
  checkAbort(run);const env=this.mediaEnvironment();
  if(stages.length<2)throw new Error('音频处理流水线配置无效。');
  const spool=spoolPath?await open(spoolPath,'wx+',0o600):undefined;
  try{
   checkAbort(run);
   await new Promise<void>((resolve,reject)=>{
    let settled=false,closed=0,pending='',written=0,downloadComplete=false,downloadClosed=false,reader:Readable|undefined;
    const cwd=spoolPath?path.dirname(spoolPath):this.options.workDir;
    const children=stages.map(stage=>spawn(stage.command,stage.args,{shell:false,detached:process.platform!=='win32',cwd,stdio:['pipe','pipe','pipe'],env}));
    const finish=(error?:Error)=>{
     if(settled)return;settled=true;
     run.controller.signal.removeEventListener('abort',abort);
     reader?.destroy();
     if(error){for(const child of children)this.kill(child);reject(error);}else resolve();
    };
    const abort=()=>finish(abortError());
    const failed=(index:number,reason:string,diagnostics?:DownloadDiagnostics)=>{
     const label=stages[index].label||`第 ${index+1} 阶段`;
     const message=`音频处理流程中断（${label}，${reason}），请重试。`;
     finish(diagnostics?.failure(message,run.subtitleFailure)??new Error(message));
    };
    children.forEach((child,index)=>{
     run.children.add(child);
     child.stdin.on('error',()=>failed(index,'输入中断'));
     child.stdout.on('error',()=>failed(index,'输出中断'));
     const source=stages[index].downloader;
     const diagnostics=source?new DownloadDiagnostics(source):undefined;
     if(diagnostics)child.stderr.setEncoding('utf8').on('data',chunk=>diagnostics.push(chunk));
     else child.stderr.resume();
     child.once('error',()=>failed(index,'无法启动'));
     child.once('close',(code,signal)=>{
      run.children.delete(child);
      if(index===0)downloadClosed=true;
      if(run.controller.signal.aborted)abort();
      else if(code!==0)failed(index,code===null?(signal||'进程中断'):`退出码 ${code}`,code===null?undefined:diagnostics);
      else if(++closed===children.length)finish();
     });
    });
    if(spool){
     const bufferDownload=async()=>{
      for await(const data of children[0].stdout){
       if(settled)return;
       const chunk=Buffer.from(data);
       if(written+chunk.length>2*1024**3)throw new Error('audio too large');
       let offset=0;
       while(!settled&&offset<chunk.length){
        const {bytesWritten}=await spool.write(chunk,offset,chunk.length-offset,written);
        if(!bytesWritten)throw new Error('audio write failed');
        written+=bytesWritten;offset+=bytesWritten;
       }
      }
      downloadComplete=true;
     };
     async function* bufferedAudio(){
      let offset=0;
      while(!settled){
       if(offset>=written){
        // Delay EOF until the downloader's exit status and stderr are known.
        // Otherwise FFmpeg may report an empty input before the original error.
        if(downloadComplete&&downloadClosed)return;
        await delay(40);continue;
       }
       const bytes=Buffer.allocUnsafe(Math.min(128*1024,written-offset));
       const {bytesRead}=await spool!.read(bytes,0,bytes.length,offset);
       if(!bytesRead)throw new Error('audio read failed');
       offset+=bytesRead;yield bytes.subarray(0,bytesRead);
      }
     }
     void bufferDownload().catch(()=>failed(0,'音频暂存失败'));
     reader=Readable.from(bufferedAudio(),{objectMode:false});
     reader.on('error',()=>failed(1,'音频暂存读取失败'));
     reader.pipe(children[1].stdin);
    }
    for(let i=spool?2:1;i<children.length;i++)children[i-1].stdout.pipe(children[i].stdin);
    children[0].stdin.end();
    const output=children.at(-1)!.stdout;output.setEncoding('utf8');
    output.on('data',(chunk:string)=>{
     if(settled)return;pending+=chunk;
     if(pending.length>1_000_000){finish(new Error('语音识别返回内容过大，已停止处理。'));return;}
     const lines=pending.split(/\r?\n/);pending=lines.pop()||'';
     if(!run.controller.signal.aborted){try{for(const line of lines)onLine(line);}catch{finish(new Error('无法处理语音识别结果，已停止音频流程。'));}}
    });
    run.controller.signal.addEventListener('abort',abort,{once:true});
    if(run.controller.signal.aborted)abort();
   });
  }finally{await spool?.close();}
 }
 private async loadTrack(track:CaptionTrack,run:RunningJob):Promise<Caption[]>{
  const bilibili=parseVideoKey(run.job.videoId)?.provider==='bilibili';
  if(!(bilibili?isBilibiliCaptionURL(track.baseUrl):isCaptionURL(track.baseUrl)))throw new Error('字幕地址不在允许的平台范围内');
  const url=new URL(track.baseUrl);if(!bilibili)url.searchParams.set('fmt','json3');
  let text:string;
  if(this.options.fetchText)text=await this.options.fetchText(url.href,run.controller.signal);
  else{
   // Bilibili account cookies must stay in the native browser, never go to its subtitle CDN.
   const cookie=bilibili?undefined:await this.options.getCookies?.(url.href);
   const response=await this.request(url,{headers:cookie?{Cookie:cookie}:undefined,signal:run.controller.signal,redirect:'error'});
   if(!response.ok)throw new Error(`字幕请求失败 (${response.status})`);
   text=await response.text();
  }
  checkAbort(run);if(text.length>10_000_000)throw new Error('字幕文件过大');
  if(!text.trim())return [];
  return this.parseSource(text,track.kind==='asr'||track.languageCode==='ai-en'?'automatic':bilibili?'bilibili':'youtube',bilibili?'bilibili-json':track.format,run,{route:'platform',language:track.languageCode,kind:track.kind||'',provider:bilibili?'bilibili':'youtube'});
 }
 private evidence(run:RunningJob,stage:'source'|'parsed',data:unknown){
  checkAbort(run);
  try{this.options.onEvidence?.(run.job.videoId,{stage,data});}catch{const error=new Error('无法保留字幕来源记录，请检查磁盘空间后重试。');error.name='CaptionEvidenceError';throw error;}
 }
 private parseSource(content:string,source:CaptionSource,format:string|undefined,run:RunningJob,provenance:Record<string,unknown>):Caption[]{
  this.evidence(run,'source',{content,format:format||'auto',source,provenance});
  const document=parseCaptionDocument(content,source,format);
  this.evidence(run,'parsed',document);return document.captions;
 }
 private downloaderArgs(s:AppSettings,prefix:string[]=[]):string[]{
  // Player incompatibility is reported as a warning before the generic error.
  const args=[...prefix,'--ignore-config','--no-playlist','--no-progress','--no-cache-dir','--socket-timeout','30','--retries','2'];
  const proxy=validateProxy(s.proxyUrl);if(proxy)args.push('--proxy',proxy);
  // Use the bundled standalone Node runtime for yt-dlp's JavaScript challenge resolver.
  args.push('--js-runtimes',`node:${process.execPath}`);
  return args;
 }
 private async downloadCaptions(videoId:string,dir:string,run:RunningJob):Promise<Caption[]>{
  const t=await this.tools();if(!t.ytDlp)return [];
  const provider=parseVideoKey(videoId)!.provider,bilibili=provider==='bilibili',tencent=provider==='tencent';
  this.emit(run,'正在读取视频原文字幕',0.08);
  const manual=new Set<string>(),automatic=new Set<string>();let extractedId:string|undefined;
  const originalEnglish=new Map<string,{format:string;sourceLanguage:string}>();
  // The selected track metadata is consumed in memory only; never persist its signed URL.
  // yt-dlp prints it before downloading, so a later failed language cannot hide a good track.
  const args=[...this.downloaderArgs(this.options.getSettings(),t.prefix),'--skip-download','--no-simulate','--ignore-errors','--write-subs','--write-auto-subs','--sub-langs',bilibili||tencent?'ja,ja-.*,ai-ja,en,en-.*,ai-en':'en-orig,en,en-US,en-GB','--sub-format',bilibili||tencent?'srt/vtt':'json3/vtt/srt',
   '--print','video:TJ_MANUAL:%(subtitles)l','--print','video:TJ_AUTO:%(automatic_captions)l','--print','video:TJ_ID:%(id)s','--print','video:TJ_REQUESTED:%(requested_subtitles)j','-o',path.join(dir,'captions'),'--',videoURL(videoId)];
  try{await this.run(t.ytDlp,args,run,line=>{
   if(line.startsWith('TJ_REQUESTED:')){
    try{const requested=JSON.parse(line.slice('TJ_REQUESTED:'.length));for(const [language,value] of Object.entries(requested||{})){
     const selected=value as {url?:string;ext?:string};if(!selected?.url||!selected.ext||!['json3','vtt','srt'].includes(selected.ext))continue;
     const u=new URL(selected.url),lang=u.searchParams.get('lang');
     if(isCaptionURL(u.href)&&u.searchParams.get('v')===videoId&&lang&&/^en(?:-[A-Za-z0-9]+)*$/i.test(lang)&&!u.searchParams.has('tlang'))originalEnglish.set(language,{format:selected.ext,sourceLanguage:lang});
    }}catch{}return;
   }
   const match=/^TJ_(MANUAL|AUTO|ID):(.*)$/.exec(line);if(!match)return;
   if(match[1]==='ID'){extractedId=match[2].trim();return;}
   const languages=match[1]==='MANUAL'?manual:automatic;
   for(const lang of match[2].split(',').map(s=>s.trim()))if(/^(?:(?:en|ja)(?:-[A-Za-z0-9-]+)?|ai-(?:en|ja))$/.test(lang))languages.add(lang);
  },t.downloader);}catch(error){checkAbort(run);if(error instanceof DownloadError)run.subtitleFailure=error;}
  const ref=parseVideoKey(videoId)!;
  if(extractedId&&extractedId!==(bilibili?`${ref.id}_p${ref.page}`:ref.id)&&!(bilibili&&ref.page===1&&extractedId===ref.id))return [];
  const candidates=(await readdir(dir)).flatMap(file=>{
   const match=/^captions\.([A-Za-z0-9-]+)\.(json3|vtt|srt)$/.exec(file);if(!match)return [];
   const language=match[1];if(!manual.has(language)&&!automatic.has(language))return [];
   const source:CaptionSource=/^ai-/.test(language)||!manual.has(language)?'automatic':provider;
   // An English display label is not evidence of original English speech. Both
   // manual and ASR entries must identify the selected, untranslated video track.
   if(!bilibili&&!tencent&&originalEnglish.get(language)?.format!==match[2])return [];
   return [{file,source,language}];
  }).sort((a,b)=>Number(a.source==='automatic')-Number(b.source==='automatic')||Number(/^(ja|ai-ja)/.test(b.language))-Number(/^(ja|ai-ja)/.test(a.language))||Number(b.language==='en-orig')-Number(a.language==='en-orig')||a.file.localeCompare(b.file));
  // The keys are printed before downloads; a later failed language need not discard a good earlier file.
  for(const {file,source,language} of candidates){try{const caps=this.parseSource(await readFile(path.join(dir,file),'utf8'),source,path.extname(file).slice(1),run,{route:'yt-dlp',language,originalEnglish:originalEnglish.has(language),...(originalEnglish.has(language)?{sourceLanguage:originalEnglish.get(language)!.sourceLanguage}:{}),provider});if(caps.length)return caps;}catch(error){checkAbort(run);if((error as Error).name==='CaptionEvidenceError')throw error;}}
  return [];
 }
 private async transcribe(videoId:string,dir:string,run:RunningJob,onChunk?:(rows:Caption[])=>Promise<void>,startAt=0):Promise<Caption[]>{
  const s=this.options.getSettings(),t=await this.tools(),language=parseVideoKey(videoId)?.provider==='youtube'?'en':'auto';
  if(!t.ytDlp)throw new Error('没有可用字幕，且尚未安装 yt-dlp；请先完成本地媒体工具安装');
  if(s.transcriptionProvider==='local'&&!t.manifest&&!t.whisper)throw new Error('没有可用字幕，且尚未安装本地语音识别引擎；请先完成本地媒体工具安装');
  if((s.transcriptionProvider==='api'||t.whisper)&&!t.ffmpeg)throw new Error('语音识别需要 FFmpeg，请先完成媒体工具安装');
  const video=videoURL(videoId),downloadArgs=[...this.downloaderArgs(s,t.prefix),'-f','bestaudio/best','--max-filesize','2G'];
  const source:MediaStage={command:t.ytDlp,label:'下载音频',downloader:t.downloader,args:[...downloadArgs,'-o','-','--',video]};
  if(s.transcriptionProvider==='api'){
   const local=s.fallbackToLocalASR&&(t.whisper||t.manifest)?this.localPartRecognizer(dir,t,s,language):undefined;
   return this.transcribeAPI(source,dir,t.ffmpeg!,run,onChunk,local);
  }
  if(t.whisper)return this.transcribeParts(source,dir,t.ffmpeg!,run,1,this.localPartRecognizer(dir,t,s,language),onChunk);
  const streaming=!!t.ffmpeg;
  let audio='';
  if(!streaming){
   this.emit(run,'正在获取视频音频',0.12);
   const args=[...downloadArgs,'-o',path.join(dir,'audio.%(ext)s'),'--',video];
   await this.run(t.ytDlp,args,run,undefined,t.downloader);
   const media=(await readdir(dir)).find(f=>f.startsWith('audio.')&&!/\.(part|ytdl)$/.test(f));
   if(!media)throw new Error('未取得可供识别的音频；视频可能无法访问');
   audio=path.join(dir,media);
  }
  const bundledResume=startAt>0;
  const output=path.join(dir,'transcription.json');let localPublication=Promise.resolve(),localBuffer:Caption[]=[],localFailure:unknown;
  const publishLocal=(line:string)=>{try{const d=JSON.parse(line);if(d.segment&&onChunk){localBuffer.push(...parseCaptionText(JSON.stringify({segments:[d.segment]}),'automatic'));if(d.segment.end>=CAPTION_WINDOW_SECONDS){const rows=localBuffer;localBuffer=[];localPublication=localPublication.then(()=>onChunk(rows));localPublication.catch(error=>{localFailure=error;for(const child of run.children)this.kill(child);});}}if(d.stage==='transcribe')this.emit(run,'正在识别原声语音',0.25+Math.min(1,toNumber(d.progress))*0.45);}catch{}};
  this.emit(run,'正在加载本地语音模型，首次使用可能需要下载',0.25);
  const m=t.manifest!;
  const worker=this.localWorkerArgs(m,s,language,streaming?'-':audio,output);
  if(bundledResume)worker.push('--start-at',String(startAt));
  let recognition:Promise<unknown>;
  if(streaming){
   const durationFile=path.join(dir,'source-duration.txt');worker.push('--duration-file',durationFile);
   this.emit(run,'正在获取音频并分段识别',0.12);
   recognition=this.pipeMedia([
    {...source,args:[...downloadArgs,'--no-simulate','--print-to-file','%(duration)s',durationFile,'-o','-','--',video]},
    {command:t.ffmpeg!,label:'解码音频',args:['-nostdin','-hide_banner','-loglevel','error','-i','pipe:0','-ar','16000','-ac','1','-c:a','pcm_s16le','-f','s16le','pipe:1']},
    {command:m.python,label:'本地语音识别',args:worker}
   ],run,publishLocal,path.join(dir,'audio.spool'));
  }else recognition=this.run(m.python,worker,run,publishLocal);
  await recognition.catch(async error=>{await localPublication;throw error;});
  await localPublication;if(localFailure)throw localFailure;if(localBuffer.length&&onChunk)await onChunk(localBuffer);
  checkAbort(run);const caps=this.parseSource(await readFile(output,'utf8'),'automatic',undefined,run,{route:'local-asr',model:s.whisperModel||'tiny.en'});
  if(!caps.length&&!bundledResume)throw new Error('未识别到清晰的语音，请更换视频或检查音频');
  return caps;
 }
 private localWorkerArgs(manifest:MediaManifest,s:AppSettings,language:'en'|'auto',input:string,output:string):string[]{
  const configuredModel=s.whisperModel||manifest.defaultModel||'tiny.en';
  const model=language==='auto'?configuredModel.replace(/\.en$/,''):configuredModel;
  if(!/^(tiny|base|small|medium|large(?:-v[123])?|turbo)(?:\.en)?$/.test(model)&&!path.isAbsolute(model))throw new Error('本地语音模型名称无效');
  return ['-I','-B',manifest.worker,'--input',input,'--output',output,'--model',model,'--language',language,'--model-dir',manifest.modelDir,'--model-cache-dir',path.join(this.options.workDir,'models')];
 }
 private localPartRecognizer(dir:string,tools:{whisper?:string;manifest?:MediaManifest},s:AppSettings,language:'en'|'auto'){
  return async(part:AudioPart,index:number,run:RunningJob):Promise<Caption[]>=>{
   const input=path.join(dir,part.file);
   const provenance={route:'local-asr',chunk:index,offset:part.offset};
   if(tools.whisper){
    if(!path.isAbsolute(s.whisperModel))throw new Error('whisper.cpp 需要设置本地模型文件的绝对路径');
    const output=path.join(dir,`whisper-${index}`);
    await this.run(tools.whisper,['-m',s.whisperModel,'-f',input,'-l',language,'-oj','-of',output],run);
    return this.parseSource(await readFile(`${output}.json`,'utf8'),'automatic',undefined,run,provenance);
   }
   const manifest=tools.manifest!;
   const output=path.join(dir,`local-transcription-${index}.json`);
   await this.run(manifest.python,this.localWorkerArgs(manifest,s,language,input,output),run);
   return this.parseSource(await readFile(output,'utf8'),'automatic',undefined,run,provenance);
  };
 }
 private async transcribeParts(
  media:string|MediaStage,dir:string,ffmpeg:string,run:RunningJob,parallel:number,
  recognize:(part:AudioPart,index:number,partRun:RunningJob)=>Promise<Caption[]>,onChunk?:(rows:Caption[])=>Promise<void>
 ):Promise<Caption[]> {
  checkAbort(run);
  const controller=new AbortController(),partRun={...run,controller},signal=controller.signal;
  const files=new Readable({objectMode:true,read(){}});
  let failure:unknown,reportFailure!:()=>void;
  const failed=new Promise<void>(resolve=>{reportFailure=resolve;});
  const fail=(error:unknown)=>{
   if(failure!==undefined)return;
   failure=error;controller.abort();files.destroy();reportFailure();
  };
  const abort=()=>fail(abortError());run.controller.signal.addEventListener('abort',abort,{once:true});
  const receive=(line:string)=>{if(!signal.aborted&&/^chunk-\d+\.wav$/.test(line))files.push(line);};
  const args=['-nostdin','-hide_banner','-loglevel','error','-i',typeof media==='string'?media:'pipe:0','-map','0:a:0','-ar','16000','-ac','1','-c:a','pcm_s16le','-f','segment','-segment_time','45','-reset_timestamps','1','-segment_list_type','flat','-segment_list','pipe:1','-y',path.join(dir,'chunk-%04d.wav')];
  this.emit(run,'正在获取音频并分段识别',0.22);
  const decoding=typeof media==='string'?this.run(ffmpeg,args,partRun,receive):this.pipeMedia([media,{command:ffmpeg,args,label:'解码音频'}],partRun,receive,path.join(dir,'audio.spool'));
  const decoded=decoding.then(()=>{if(!signal.aborted)files.push(null);},fail);
  if(run.controller.signal.aborted)abort();
  async function* parts(){
   let offset=0,index=0;
   for await(const file of files){
    signal.throwIfAborted();
    const duration=await pcmDuration(path.join(dir,file));
    yield {index:index++,part:{file,duration,offset}};
    offset+=duration;
   }
  }
  const iterator=parts(),results:Caption[][]=[];
  let nextChunk=0,done=0,publication=Promise.resolve();
  try{
   const workers=Promise.all(Array.from({length:parallel},async()=>{
    try{
     for(let entry=await iterator.next();!entry.done;entry=await iterator.next()){
      signal.throwIfAborted();const {index,part}=entry.value;
      const caps=await recognize(part,index,partRun);signal.throwIfAborted();
      if(caps.some(c=>c.start<0||c.end>part.duration+0.5))throw new Error('语音识别时间戳超出音频片段范围，请重试或更换模型');
      results[index]=caps.map(c=>({...c,id:`c-${Math.round((c.start+part.offset)*1000)}-${index}-${c.id}`,start:c.start+part.offset,end:c.end+part.offset,...(c.words?{words:c.words.map(w=>({...w,start:w.start+part.offset,end:w.end+part.offset}))}:{})}));
      await rm(path.join(dir,part.file),{force:true});signal.throwIfAborted();
      while(onChunk&&results[nextChunk]){const rows=results[nextChunk++];publication=publication.then(()=>{signal.throwIfAborted();return onChunk(rows);});}
      await publication;signal.throwIfAborted();
      this.emit(run,`已识别 ${++done} 个音频片段`,0.25);
     }
    }catch(error){fail(error);}
   }));
   // A provider can ignore abort. Report the first failure while late responses are discarded.
   await Promise.race([workers,failed]);
   await decoded;
   checkAbort(run);
   if(failure!==undefined)throw failure;
   const captions=results.flat();
   if(!captions.length)throw new Error('未识别到清晰的语音，请更换视频或检查音频');
   return captions;
  }finally{
   run.controller.signal.removeEventListener('abort',abort);
  }
 }
 private async transcribeAPI(
  media:string|MediaStage,dir:string,ffmpeg:string,run:RunningJob,onChunk?:((rows:Caption[])=>Promise<void>),
  fallback?:((part:AudioPart,index:number,run:RunningJob)=>Promise<Caption[]>)
 ):Promise<Caption[]> {
  const s=this.options.getSettings(),asr=speechConnection(s),language=parseVideoKey(run.job.videoId)?.provider==='youtube'?'en':'auto';
  if(!asr.baseUrl&&!fallback)throw new Error('请先在设置中配置语音识别服务地址');
  let usingLocal=false;
  return this.transcribeParts(media,dir,ffmpeg,run,fallback?1:2,async(part,index,partRun)=>{
   if(usingLocal)return fallback!(part,index,partRun);
   const signal=partRun.controller.signal;
   const audio=new Uint8Array(await readFile(path.join(dir,part.file)));
   signal.throwIfAborted();
   const protocol=s.transcriptionProtocol??'openai';
   const model=asr.model||(protocol==='gemini'?'gemini-2.5-flash':protocol==='openai'?'whisper-1':'');
   const provenance={route:'online-asr',model,chunk:index,offset:part.offset};
   const request={...asr,model,audio,duration:part.duration,language,signal,fetchImpl:this.request} as const;
   try{
    if(!asr.baseUrl)throw new Error('请先在设置中配置语音识别服务地址');
    if(audio.length>24_000_000)throw new Error('语音片段超出上传大小限制');
    if(protocol==='gemini'){
     const captions=await transcribeGemini({...request,onTranscript:payload=>this.evidence(partRun,'source',{format:'gemini-asr',payload,provenance})});
     this.evidence(partRun,'parsed',{captions,chunk:index,offset:part.offset});
     return captions;
    }
    const payload=await requestTimedTranscription(protocol,{...request,filename:part.file});
    const captions=this.parseSource(JSON.stringify(payload),'automatic',undefined,partRun,provenance);
    if(captions.some(c=>c.start<0||c.end>part.duration+0.5))throw new Error('语音识别时间戳超出音频片段范围，请重试或更换模型');
    return captions;
   }catch(error){
    signal.throwIfAborted();
    if(!fallback)throw error;
    usingLocal=true;
    this.emit(run,'在线识别失败，正在切换到本机识别',0.25);
    return fallback(part,index,partRun);
   }
  },onChunk);
 }
 /** One decoder per job. The file is private to this job, consumed in
  * bounded PCM slices, and removed on every exit including cancellation. */
 private platformReader(dir:string,run:RunningJob){
  const settings=this.options.getSettings();
  let decoding:Promise<void>|undefined,finished=false,failure:unknown;
  const pcm=path.join(dir,'verification.pcm');
  const job=path.join(dir,'verification.json'),output=path.join(dir,'verified.json');
  const read=async(rows:Caption[],from:number,until:number):Promise<Caption[]>=>{
   checkAbort(run);
   const t=await this.tools(),manifest=t.manifest;
   const words=rows.flatMap(wordsForCaption);
   const manual=rows[0].source!=='automatic';
   const markUnverified=()=>{
    this.emit(run,'本机校对工具不可用，原文已标为待核对');
    return rows.map(c=>({...c,audioChecked:true,needsReview:true,words:wordsForCaption(c).map(w=>({...w,needsReview:true}))}));
   };
   if(!manifest||!t.ffmpeg||!t.ytDlp||!await exists(path.dirname(manifest.worker)))return markUnverified();
   if(!decoding){
    const source:MediaStage={command:t.ytDlp,downloader:t.downloader,label:'下载原声',
     args:[...this.downloaderArgs(settings,t.prefix),'-f',parseVideoKey(run.job.videoId)?.provider==='youtube'?'bestaudio[language^=en]/bestaudio/best':'bestaudio/best','--max-filesize','2G','-o','-','--',videoURL(run.job.videoId)]};
    const decode:MediaStage={command:t.ffmpeg,label:'解码原声',args:['-nostdin','-hide_banner','-loglevel','error','-i','pipe:0','-map','0:a:0','-ar','16000','-ac','1','-c:a','pcm_s16le','-f','s16le','-y',pcm]};
    decoding=this.pipeMedia([source,decode],run,()=>{}).catch(error=>{failure=error;}).finally(()=>{finished=true;});
   }
   this.emit(run,manual?'正在检查原声中缺少字幕的片段':'正在用本地 Whisper 对照原声',.35);
   while(!finished){
    checkAbort(run);
    if((await stat(pcm).catch(()=>({size:0}))).size>=Math.ceil(until*32000))break;
    await delay(100,undefined,{signal:run.controller.signal});
   }
   checkAbort(run);
   if(failure)throw failure;
   const available=(await stat(pcm)).size/32000;
   if(available<=from||until<=from)throw new Error('原声音频未覆盖这一批字幕，已保留上次进度。');
   const language=parseVideoKey(run.job.videoId)?.provider==='youtube'?'en':'auto';
   const start=Math.max(0,from),end=Math.min(available,until);
   await writeFile(job,JSON.stringify({manual,words,start,end}),{mode:0o600});
   const args=this.localWorkerArgs(manifest,settings,language,pcm,output);
   await this.run(manifest.python,[...args,'--proofread',job],run);
   checkAbort(run);
   const result=JSON.parse(await readFile(output,'utf8'));
   const verified:CaptionWord[]=result.words;
   if(!Array.isArray(verified)||!verified.length||verified.some((w,i)=>!w||typeof w.text!=='string'||!w.text.trim()||
     !Number.isFinite(w.start)||!Number.isFinite(w.end)||w.start<0||w.end<=w.start||i>0&&verified[i-1].start>w.start)){
    throw new Error('原声校对没有返回有序的逐词时间，已保留上次进度。');
   }
   this.evidence(run,'parsed',{route:'local-proofread',manual,start,end,...result});
   const staged=sentenceFromWords(verified,rows[0].source,[]);
   delete staged.sentenceVersion;
   return [{...staged,pendingOrganization:true,audioChecked:true}];
  };
  return {read,close:async()=>{if(decoding){for(const child of run.children)this.kill(child);await decoding;}}};
 }

 private async organizeWindow(rows:Caption[],run:RunningJob,context:SentenceContext):Promise<Caption[]>{
  const grouped:Caption[]=[];let pending:Caption[]=[];
  const flush=async()=>{
   if(!pending.length)return;
   this.emit(run,'正在按语义断句并复核相邻句子',.63);
   grouped.push(...await this.options.organize!(pending,run.controller.signal,run.job.videoId,context));
   checkAbort(run);pending=[];
  };
  for(const row of rows){
   if(fixedSentence(row)){await flush();grouped.push(row);}
   else if(row.source==='automatic'&&!row.imported&&row.words?.some(w=>w.end-w.start>12)){
    // A long silence attached to one ASR token is an uncertain end, never a sentence cut.
    pending.push({...row,words:row.words.map(w=>w.end-w.start>12?{...w,endEstimated:true}:w)});
   }else pending.push(row);
  }
  await flush();
  if(!grouped.length)throw new Error('整理后没有可用字幕，请重试。');
  return grouped.map(({pendingOrganization,audioChecked,...row})=>row);
 }

 private async prepareWindow(
  window:Caption[],run:RunningJob,completed:Caption[],tail:Caption[],checkpoint:(rows:Caption[])=>void
 ):Promise<Caption[]> {
  const signal=run.controller.signal;
  checkAbort(run);
  if(!window.length)throw Error('整理后没有可用字幕，请重试。');
  checkpoint(window);
  const pending=window.map((row,index)=>({row,index})).filter(({row})=>!row.translation.trim()&&!row.translationStale);
  const batchSize=this.options.translateRows||this.options.translateBatch?TRANSLATION_BATCH:1;
  let cursor=0,translated=0,failed=false;
  const worker=async()=>{
   while(!failed&&cursor<pending.length){
    checkAbort(run);
    const batch=pending.slice(cursor,cursor+batchSize);cursor+=batch.length;
    const index=batch[0].index,prior=window.slice(Math.max(0,index-2),index);
    const context=[...completed.slice(-2),...prior].slice(-2).map(c=>c.text).join(' ');
    try{
     const next=batch.at(-1)!.index+1;
     const after=window.slice(next,next+2).concat(tail.slice(0,2)).slice(0,2).map(c=>c.text).join(' ').slice(0,1200);
     const translations=this.options.translateRows
      ?await this.options.translateRows(batch.map(b=>b.row),context,signal,after).then(rows=>{
       const byId=new Map(rows.map(c=>[c.id,c]));
       if(byId.size!==batch.length||rows.length!==batch.length)throw new Error('翻译编号不完整。');
       return batch.map(({row})=>{const translated=byId.get(row.id);if(translated?.text!==row.text)throw new Error('待翻译的原文已变更。');return translated.translation;});
      })
      :this.options.translateBatch
      ?await this.options.translateBatch(batch.map(({row})=>row.text),context,signal)
      :[await this.options.translate(batch[0].row.text,context,signal)];
     checkAbort(run);
     if(failed)return;
     if(translations.length!==batch.length||translations.some(t=>!t.trim()))throw new Error('翻译结果不完整，请重试');
     batch.forEach(({row},i)=>row.translation=translations[i].trim());
     translated+=batch.length;
     if(translated<pending.length)checkpoint(window);
    }catch(error){failed=true;throw error;}
   }
  };
  await Promise.all(Array.from({length:Math.min(TRANSLATION_CONCURRENCY,Math.ceil(pending.length/batchSize))},worker));
  checkAbort(run);
  return window;
 }
 async prepare(videoId:string,force=false,resumeCaptions?:Caption[],sourceComplete=true,published?:{captions:Caption[];until:number}):Promise<Caption[]>{
  const ref=parseVideoKey(videoId);if(!ref)throw new Error('视频编号无效');
  this.cancel();const run:RunningJob={job:{id:randomUUID(),videoId,status:'running',stage:'正在读取字幕'},controller:new AbortController(),children:new Set()};this.active=run;
  let dir:string|undefined,reader:ReturnType<CaptionService['platformReader']>|undefined;
  try{
   await mkdir(this.options.workDir,{recursive:true});dir=await mkdtemp(path.join(this.options.workDir,'captions-'));this.emit(run,'正在读取字幕',0.02);
   let captions:Caption[]=!force&&sourceComplete&&resumeCaptions?.length?structuredClone(resumeCaptions):[];
   if(captions.length&&(captions.some(c=>!c||typeof c.id!=='string'||!c.id||typeof c.text!=='string'||!c.text.trim()||typeof c.translation!=='string'||!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start<0||c.end<=c.start||!['youtube','bilibili','tencent','automatic','manual'].includes(c.source)||(['youtube','bilibili','tencent'].includes(c.source))&&c.source!==ref.provider)||new Set(captions.map(c=>c.id)).size!==captions.length))throw new Error('暂存字幕格式不正确，请重新生成字幕。');
   const metadata=ref.provider==='bilibili'?await resolveBilibiliVideo(videoId,run.controller.signal,this.request):undefined;
   checkAbort(run);if(metadata)this.options.onMetadata?.(metadata);
   const completed=structuredClone(!force?published?.captions||[]:[]);
   const reuseTranslations=completedTranslationMatcher(force?undefined:resumeCaptions);
   const publishedIds=new Set(completed.map(c=>c.id));
   let prepared=completed.length?published!.until:0;
   let recoveredThrough=prepared;
   const oldTail=!force&&!sourceComplete?resumeCaptions?.filter(c=>!publishedIds.has(c.id)&&c.end>prepared)||[]:[];
   const remaining=(rows:Caption[])=>rows.filter(c=>!publishedIds.has(c.id)&&(prepared===0||c.end>prepared+0.001))
    .flatMap(row=>sourceComplete?[row]:unpublishedPart(row,prepared));
   const validateTimeline=(rows:Caption[])=>{
    // Bili's part metadata reports duration in whole seconds.
    if(metadata?.duration&&rows.some(c=>c.start>=metadata.duration!+1||c.end>metadata.duration!+2)){
     throw new Error('字幕时间超出当前 Bilibili 分 P 的时长，请重新生成或导入对应分 P 的字幕。');
    }
   };
   const markPending=(rows:Caption[])=>rows.map(c=>fixedSentence(c)?c:{...c,pendingOrganization:true});
   const buffer:Caption[]=[];
   let horizon=prepared+CAPTION_WINDOW_SECONDS+CAPTION_LOOKAHEAD_SECONDS;
   let verifiedUntil=prepared;
   const checkpoint=(rows:Caption[],complete:boolean)=>{
    checkAbort(run);
    if(!this.options.onCheckpoint)return;
    const unseen=complete?[]:oldTail.filter(c=>c.start>=recoveredThrough);
    this.options.onCheckpoint(videoId,structuredClone([...completed,...rows,...unseen]),complete,prepared);
   };
   const publish=async(rows:Caption[],tail:Caption[],complete:boolean)=>{
    validateTimeline(rows);
    const seen=new Set<string>();
    for(const row of rows){
     if(publishedIds.has(row.id)||seen.has(row.id))throw Error('批次接缝包含重复句，已保留上批字幕。');
     seen.add(row.id);
    }
    if(!rows.length||rows[0].start<(completed.at(-1)?.start??0))throw Error('批次接缝顺序无效，已保留上批字幕。');
    const window=await this.prepareWindow(rows,run,completed,tail,part=>checkpoint([...part,...tail],complete));
    checkAbort(run);
    completed.push(...window);
    for(const c of window)publishedIds.add(c.id);
    prepared=Math.max(prepared,...window.map(c=>c.end));
    horizon=prepared+CAPTION_WINDOW_SECONDS+CAPTION_LOOKAHEAD_SECONDS;
    checkpoint(tail,complete);
    this.options.onPartial?.(videoId,structuredClone(completed),complete,prepared);
    const minutes=Math.floor(prepared/60).toString().padStart(2,'0');
    const seconds=Math.floor(prepared%60).toString().padStart(2,'0');
    this.emit(run,`字幕已准备到 ${minutes}:${seconds}`,complete?completed.length/(completed.length+tail.length):undefined);
   };
   // Both platform tracks and streaming ASR use this queue. The uncommitted
   // lookahead is always a suffix of the proofread words, never a second copy.
   const drain=async(complete:boolean,platform:boolean)=>{
    while(buffer.length){
     checkAbort(run);
     const target=prepared+CAPTION_WINDOW_SECONDS;
     const last=buffer.at(-1)!;
     if(!complete&&(last.end<horizon||!last.words&&last.start<horizon&&!closesCaptionWindow(last,target)))return;
     if(fixedSentence(buffer[0])){
      const end=buffer.findIndex(c=>!fixedSentence(c));
      const fixed=buffer.slice(0,end<0?undefined:end);
      const batch=captionWindows(fixed,CAPTION_WINDOW_SECONDS,prepared)[0];
      buffer.splice(0,batch.length);await publish(batch,buffer,complete);continue;
     }
     if(buffer[0].start>=horizon)horizon=buffer[0].start+CAPTION_LOOKAHEAD_SECONDS;
     let [source,tail]=readThrough(buffer,horizon);
     const atEnd=complete&&!tail.length;
     validateTimeline(source);
     checkpoint([...source,...tail],complete);
     if(platform&&reader){
      const pending=source.findIndex(c=>!fixedSentence(c)&&!c.audioChecked&&!c.imported);
      if(pending!==-1){
       const checked=source.slice(0,pending);
       let rest=source.slice(pending);
       const first=rest[0].start;
       if(pending)verifiedUntil=Math.max(verifiedUntil,source[pending-1].end);
       // A long silence or a resumed draft does not require an unbounded decode.
       let from=Math.max(verifiedUntil,first-200,0);
       while(rest.length){
        if(fixedSentence(rest[0])||rest[0].audioChecked||rest[0].imported){
         const preserved=rest.shift()!;checked.push(preserved);from=Math.max(from,preserved.end);continue;
        }
        from=Math.max(from,rest[0].start-200);
        const breakAt=rest.findIndex(c=>fixedSentence(c)||c.audioChecked||c.imported);
        const end=Math.min(from+240,horizon,tail[0]?.start??Infinity,breakAt<0?Infinity:rest[breakAt].start);
        const [slice,left]=readThrough(rest.slice(0,breakAt<0?undefined:breakAt),end);
        if(!slice.length)throw Error('原声校对的时间范围无效。');
        const acousticEnd=Math.min(end,left[0]?.start??Infinity);
        checked.push(...await reader.read(slice,from,acousticEnd));
        rest=left.concat(breakAt<0?[]:rest.slice(breakAt));from=acousticEnd;
       }
       verifiedUntil=from;source=checked;
      }
     }
     source=this.options.protect?.(source,videoId)??source;
     checkpoint([...source,...tail],complete);
     const context={before:completed.slice(-2).map(c=>c.text).join(' '),after:tail[0]?.text.slice(0,280)||'',hasMore:!atEnd};
     const grouped=await this.organizeWindow(source,run,context);
     const take=publicationCount(grouped,target,atEnd,tail[0],source.at(-1)?.words?.at(-1));
     if(!take){
      buffer.splice(0,buffer.length,...source,...tail);
      horizon+=CAPTION_LOOKAHEAD_SECONDS;
      continue;
     }
     const suffix=residualWords(source,grouped,take);
     buffer.splice(0,buffer.length,...suffix,...tail);
     await publish(reuseTranslations(grouped.slice(0,take)),buffer,complete);
    }
   };
   let streamed=false;
   if(!captions.length){
   const tracks=(await this.options.getTracks(videoId,run.controller.signal)).filter(t=>{
    if(!(ref.provider==='youtube'?/^(?:en(?:-|$)|ai-en$)/i:/^(?:(?:en|ja)(?:-|$)|ai-(?:en|ja)$)/i).test(t.languageCode)||t.provider&&t.provider!==ref.provider||t.videoId&&t.videoId!==videoId)return false;
    if(ref.provider==='bilibili')return t.provider==='bilibili'&&t.videoId===videoId&&t.cid===metadata?.cid&&t.format==='bilibili-json'&&isBilibiliCaptionURL(t.baseUrl);
    if(!isCaptionURL(t.baseUrl)||t.format&&t.format!=='json3')return false;
    const languageURL=new URL(t.baseUrl);if(languageURL.searchParams.has('tlang'))return false;
    const sourceLanguage=languageURL.searchParams.get('lang');if(sourceLanguage&&!/^en(?:-|$)/i.test(sourceLanguage))return false;
    // A SPA navigation can leave the previous video's player response in memory briefly.
    // The requested job must never ingest a signed track that names a different video.
    const trackVideoId=new URL(t.baseUrl).searchParams.get('v');
    return !trackVideoId||trackVideoId===videoId;
   }).sort((a,b)=>Number(/^(ja|ai-ja)/.test(b.languageCode))-Number(/^(ja|ai-ja)/.test(a.languageCode))||Number(a.kind==='asr'||a.languageCode==='ai-en')-Number(b.kind==='asr'||b.languageCode==='ai-en'));
   checkAbort(run);
   for(const track of tracks){try{captions=await this.loadTrack(track,run);if(captions.length)break;}catch(error){checkAbort(run);if((error as Error).name==='CaptionEvidenceError')throw error;}}
   if(!captions.length)captions=await this.downloadCaptions(videoId,dir,run);
   if(!captions.length){
    this.emit(run,'未取得可用原文字幕，正在准备语音识别',0.11);
    let received=0;
    const accept=async(rows:Caption[],final=false)=>{
     checkAbort(run);received+=rows.length;
     if(rows.length)recoveredThrough=Math.max(recoveredThrough,rows.at(-1)!.end);
     buffer.push(...markPending(remaining(rows)));
     if(this.options.organize)await drain(final,false);
     else {
      const windows=captionWindows(buffer,CAPTION_WINDOW_SECONDS,prepared);
      if(!final&&windows.at(-1)?.at(-1)!.end!<prepared+CAPTION_WINDOW_SECONDS)windows.pop();
      for(const window of windows){buffer.splice(0,window.length);await publish(reuseTranslations(window),buffer,final);}
     }
    };
    captions=await this.transcribe(videoId,dir,run,accept,prepared);
    if(received){await accept([],true);streamed=true;}
   }
   }
   checkAbort(run);
   validateTimeline(captions);
   if(!streamed){
    const raw=remaining(captions);
    const organize=!!this.options.organize&&(!resumeCaptions?.length||force||!sourceComplete||raw.some(c=>c.pendingOrganization));
    if(organize){
     if(this.options.verifyAudio)reader=this.platformReader(dir,run);
     buffer.push(...markPending(raw));
     await drain(true,true);
    }else{
     const ready=reuseTranslations(raw);
     let consumed=0;
     for(const window of captionWindows(ready,CAPTION_WINDOW_SECONDS,prepared)){
      consumed+=window.length;
      await publish(window,ready.slice(consumed),true);
     }
    }
   }
   checkAbort(run);
   run.job={...run.job,status:'complete',stage:'字幕全部准备完成',progress:1};
   this.options.onJob({...run.job});
   return completed;
  }catch(e){
   const cancelled=run.controller.signal.aborted||(e instanceof Error&&e.name==='AbortError');run.controller.abort();
   const alreadyReported=run.job.status==='cancelled';
   run.job={...run.job,status:cancelled?'cancelled':'error',stage:cancelled?'字幕处理已取消':'字幕处理失败',error:cancelled?undefined:(e instanceof Error?e.message:'处理失败，请重试')};
   if(!cancelled&&e instanceof DownloadError)run.job.failure=e.failure;
   if(this.active===run&&!alreadyReported)this.options.onJob({...run.job});
   if(cancelled)throw abortError();throw e;
  }finally{
   if(this.active===run)this.active=undefined;
   for(const child of run.children)this.kill(child);
   await reader?.close();
   // A cancelled process may briefly retain a file handle; cleanup is best-effort and local to this job.
   if(dir)await rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
 }
}

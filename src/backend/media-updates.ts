import {createHash} from 'node:crypto';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import type {MediaUpdateAction,MediaUpdateStatus} from '../shared/types';
import type {MediaRuntime} from '../main/media-runtime';
import {atomicWrite} from '../main/store';

const CHECK_INTERVAL=24*60*60*1000;
const INDEX='https://pypi.org/pypi/';
const MAX_METADATA=5*1024*1024;
const MAX_DOWNLOADER=12*1024*1024,MAX_EJS=2*1024*1024;
type Runtime=Pick<MediaRuntime,'inspect'|'install'>;
type Wheel={version:string;url:string;sha256:string;size:number};
type Project='yt-dlp'|'yt-dlp-ejs';
type Cache={checkedAt:number;latestVersion:string};
type JSONMap=Record<string,unknown>;
class InvalidRelease extends Error {}
function ensure(valid:unknown):asserts valid {if(!valid)throw new InvalidRelease();}
function map(v:unknown):JSONMap {
 ensure(v&&typeof v==='object'&&!Array.isArray(v));
 return v as JSONMap;
}
function stable(version:unknown):version is string {
 if(typeof version!=='string'||!/^20\d\d\.\d{1,2}\.\d{1,2}$/.test(version))return false;
 const [year,month,day]=version.split('.').map(Number);
 return month>=1&&month<=12&&day>=1&&day<=new Date(Date.UTC(year,month,0)).getUTCDate();
}
function newer(candidate:string,current:string){
 const date=(s:string)=>s.split('.').reduce((value,part)=>value*100+Number(part),0);
 return date(candidate)>date(current);
}

// In particular, never turn a URL from the renderer, an error, or the local cache into a download.
function wheel(metadata:unknown,project:Project,expected?:string):Wheel {
 const data=map(metadata),info=map(data.info),version=info.version;
 ensure(info.name===project&&typeof version==='string'&&info.yanked===false);
 ensure(expected?version===expected:stable(version));
 const file=project.replaceAll('-','_')+'-'+version+'-py3-none-any.whl';
 ensure(Array.isArray(data.urls));
 const entries=data.urls.filter(entry=>map(entry).filename===file);
 ensure(entries.length===1);
 const artifact=map(entries[0]),hash=map(artifact.digests).sha256;
 const {url,size}=artifact;
 ensure(artifact.packagetype==='bdist_wheel'&&artifact.yanked===false);
 ensure(typeof size==='number'&&Number.isSafeInteger(size)&&size>0&&size<=(expected?MAX_EJS:MAX_DOWNLOADER));
 ensure(typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash));
 ensure(typeof url==='string'&&url.endsWith('/'+file)&&
  /^https:\/\/files\.pythonhosted\.org\/packages\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}$/.test(url.slice(0,-file.length-1)));
 return {version,url,size,sha256:hash};
}

function pinnedEjs(metadata:unknown) {
 const deps=map(map(metadata).info).requires_dist;
 ensure(Array.isArray(deps));
 const versions=new Set<string>();
 for(const dep of deps) {
  if(typeof dep!=='string')continue;
  const match=/^yt[-_]dlp[-_]ejs\s*==\s*(\d{1,4}\.\d{1,4}\.\d{1,4})(?:\s*;\s*extra\s*==\s*["'](?:default|pin)["'])?\s*$/i.exec(dep);
  if(match)versions.add(match[1]);
 }
 ensure(versions.size===1);
 return [...versions][0];
}

async function bounded(fetcher:typeof fetch,url:string,limit:number,timeout:number):Promise<Buffer>{
 const response=await fetcher(url,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(timeout)});
 if(!response.ok||!response.body||response.redirected||Number(response.headers.get('content-length'))>limit){
  await response.body?.cancel().catch(()=>{});
  if(response.ok)throw new InvalidRelease();
  throw new Error('fetch');
 }
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let length=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   length+=value.length;
   if(length>limit){await reader.cancel().catch(()=>{});throw new InvalidRelease();}
   chunks.push(value);
  }
 }finally{reader.releaseLock();}
 return Buffer.concat(chunks,length);
}
async function metadata(fetcher:typeof fetch,path:string):Promise<unknown>{
 const bytes=await bounded(fetcher,INDEX+path+'/json',MAX_METADATA,12_000);
 try{return JSON.parse(bytes.toString('utf8'));}catch{throw new InvalidRelease();}
}
async function download(fetcher:typeof fetch,artifact:Wheel){
 const bytes=await bounded(fetcher,artifact.url,artifact.size,45_000);
 ensure(bytes.length===artifact.size&&createHash('sha256').update(bytes).digest('hex')===artifact.sha256);
 return bytes;
}

export class MediaUpdates {
 private readonly cacheFile:string;
 private pending?:Promise<MediaUpdateStatus>;
 private installing=false;
 private last:MediaUpdateStatus={state:'idle',currentVersion:''};
 constructor(dataDir:string,private runtime:Runtime,private customPath:()=>boolean,private fetcher:typeof fetch=fetch){
  this.cacheFile=join(dataDir,'media-version-check.json');
 }
 private custom():MediaUpdateStatus{
  return {state:'custom',currentVersion:'',message:'正在使用自定义视频获取程序，请手动维护该程序。'};
 }
 private async cached():Promise<Cache|undefined> {
  try{
   if((await stat(this.cacheFile)).size>512)return;
   const {checkedAt,latestVersion}=JSON.parse(await readFile(this.cacheFile,'utf8'));
   const age=Date.now()-checkedAt;
   if(stable(latestVersion)&&Number.isSafeInteger(checkedAt)&&age>=0&&age<CHECK_INTERVAL)return {checkedAt,latestVersion};
  }catch{/* A missing or damaged cache is just a cache miss. */}
 }
 async request(action:MediaUpdateAction):Promise<MediaUpdateStatus> {
  if(this.customPath())return this.custom();
  if(action==='status')return {...this.last};
  if(this.pending) {
   if(action==='install'&&!this.installing){
    await this.pending;
    return this.request('install');
   }
   const result=await this.pending;
   return action==='install'?result:{...this.last};
  }
  this.installing=action==='install';
  this.last={...this.last,state:this.installing?'installing':'checking',message:undefined};
  this.pending=this.run(action).then(result=>{
   const {updated,...status}=result;
   this.last=status;
   return result;
  }).finally(()=>{this.pending=undefined;this.installing=false;});
  return this.pending;
 }
 private async run(action:Exclude<MediaUpdateAction,'status'>):Promise<MediaUpdateStatus>{
  let currentVersion='',latestVersion:string|undefined,recovered=false,phase:'check'|'download'|'install'='check';
  try{
   const local=await this.runtime.inspect();
   currentVersion=local.version;recovered=!!local.recovered;
   if(!stable(currentVersion))return {state:'failed',currentVersion:'',message:'无法读取内置视频获取组件，请检查应用是否完整。'};
   this.last={...this.last,currentVersion};
   const cached=action==='auto'?await this.cached():undefined;
   let release:Wheel|undefined,info:unknown;
   if(cached)latestVersion=cached.latestVersion;
   else{
    info=await metadata(this.fetcher,'yt-dlp');
    release=wheel(info,'yt-dlp');
    latestVersion=release.version;
    try{atomicWrite(this.cacheFile,JSON.stringify({checkedAt:Date.now(),latestVersion}));}catch{/* Checking also works without a cache. */}
   }
   if(this.customPath())return this.custom();
   const status={currentVersion,latestVersion};
   if(recovered&&action!=='install')return {...status,state:'recovered',message:'已自动恢复到可用的视频获取组件。'};
   if(!newer(latestVersion,currentVersion))return {...status,state:'current',message:'视频获取组件已是最新版本。'};
   if(action!=='install'||!release)return {...status,state:'available',message:'有新版视频获取组件可用。'};
   // Re-read the registry on every explicit install. Cached version hints never authorize a package.
   phase='download';
   const ejsVersion=pinnedEjs(info);
   const ejsWheel=wheel(await metadata(this.fetcher,'yt-dlp-ejs/'+ejsVersion),'yt-dlp-ejs',ejsVersion);
   const ytDlp=await download(this.fetcher,release);
   const ejs=await download(this.fetcher,ejsWheel);
   if(this.customPath())return this.custom();
   phase='install';
   await this.runtime.install({version:release.version,ejsVersion,ytDlp,ejs,ytDlpSha256:release.sha256,ejsSha256:ejsWheel.sha256});
   const activated=await this.runtime.inspect();
   currentVersion=activated.version;
   ensure(stable(currentVersion)&&!activated.recovered&&!newer(latestVersion,currentVersion));
   if(this.customPath())return this.custom();
   return {state:'current',currentVersion,latestVersion,updated:true,message:'视频获取组件已更新。'};
  }catch(error){
   if(this.customPath())return this.custom();
   if(recovered&&phase==='check')return {state:'recovered',currentVersion,message:'已恢复到可用的视频获取组件，暂时无法检查新版。'};
   const message=error instanceof InvalidRelease?'版本信息或安装包校验失败，未启用该更新。':
    phase==='install'?'更新未通过本机验证，已保留可用版本。':
    phase==='download'?'组件下载失败，已保留当前版本。请检查网络或代理。':'暂时无法检查组件更新，请检查网络或代理。';
   return {state:'failed',currentVersion,latestVersion,message};
  }
 }
}

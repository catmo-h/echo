import {constants} from 'node:fs';
import {access, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile} from 'node:fs/promises';
import {createHash, createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';

interface PackageInfo { version:string; ejsVersion:string; ytDlpSha256:string; ejsSha256:string }
interface MediaPackage extends PackageInfo { ytDlp:Buffer; ejs:Buffer }
interface Release extends PackageInfo { directory:string; mac:string }
interface Index { active:Release; previous?:Release }
interface Bundle { python:string; helper:string; version:string }

const run = promisify(execFile);
const sha256 = (value:Buffer) => createHash('sha256').update(value).digest('hex');
const maxBytes = 16 * 1024 * 1024;
const environment = {PATH:'/usr/bin:/bin:/usr/sbin:/sbin', LANG:'en_US.UTF-8'};
const runOptions = {timeout:15000, maxBuffer:8192, env:environment, encoding:'utf8'} as const;

function dateVersion(version:string) {
 if (typeof version !== 'string' || !/^20\d\d\.\d{1,2}\.\d{1,2}$/.test(version)) return 0;
 const [year, month, day] = version.split('.').map(Number);
 const time = Date.UTC(year,month-1,day), date = new Date(time);
 return month >= 1 && month <= 12 && day > 0 && date.getUTCDate() === day ? time : 0;
}
function valid(info:PackageInfo) {
 return dateVersion(info.version) && typeof info.ejsVersion === 'string' &&
  /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/.test(info.ejsVersion) &&
  [info.ytDlpSha256,info.ejsSha256].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s));
}
async function privateDirectory(dir:string) {
 const s = await lstat(dir);
 if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o077)) throw new Error('组件目录权限无效。');
}
async function limitedFile(file:string, limit:number) {
 const f = await open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
 try {
  const s=await f.stat();
  if (!s.isFile() || s.size <= 0 || s.size > limit || s.nlink !== 1) throw new Error('组件文件无效。');
  return await f.readFile();
 } finally { await f.close(); }
}

/** Keep the signed app read-only. Only the backend knows the domain-separated index key. */
export class MediaRuntime {
 private root:string;
 private bundled?:Promise<Bundle|undefined>;
 private tested = new Set<string>();
 private recovered = false;
 private queue:Promise<void> = Promise.resolve();

 constructor(dataDir:string, private mediaDir:string, private mediaKey?:Buffer) {
  this.root=path.resolve(dataDir,'media-components');
 }

 private serial<T>(task:()=>Promise<T>):Promise<T> {
  const result=this.queue.then(task);
  this.queue=result.then(()=>{},()=>{});
  return result;
 }
 private async bundle():Promise<Bundle|undefined> {
  if (!this.bundled) this.bundled=(async()=>{
   const base=await realpath(this.mediaDir);
   const manifest=JSON.parse(await readFile(path.join(base,'manifest.json'),'utf8'));
   if (manifest.version!==1 || typeof manifest.python!=='string' || path.isAbsolute(manifest.python)) return;
   const python=await realpath(path.join(base,manifest.python));
   const helper=await realpath(path.join(base,'media-runtime.py'));
   if (![python,helper].every(p=>p.startsWith(base+path.sep))) return;
   await access(python,constants.X_OK);
   const {stdout}=await run(python,['-I','-B',helper,'bundled'],runOptions);
   const version=stdout.trim();
   if (dateVersion(version)) return {python,helper,version};
  })().catch(()=>undefined);
  return this.bundled;
 }
 private mac(item:PackageInfo & {directory:string}) {
  const values=[item.directory,item.version,item.ejsVersion,item.ytDlpSha256,item.ejsSha256];
  return createHmac('sha256',this.mediaKey!).update(JSON.stringify(values)).digest('hex');
 }
 private authentic(entry?:Release):entry is Release {
  return !!entry && !!valid(entry) && typeof entry.directory==='string' && /^release-[A-Za-z0-9]{6}$/.test(entry.directory) &&
   typeof entry.mac==='string' && /^[a-f0-9]{64}$/.test(entry.mac) &&
   timingSafeEqual(Buffer.from(entry.mac,'hex'),Buffer.from(this.mac(entry),'hex'));
 }
 private prefix(b:Bundle, r:Release, action:'check'|'run') {
  return ['-I','-B',b.helper,action,path.join(this.root,r.directory),r.version,r.ejsVersion,r.ytDlpSha256,r.ejsSha256];
 }

 private async verify(b:Bundle, item:Release) {
  const directory=path.join(this.root,item.directory);
  await privateDirectory(directory);
  // Re-hash both files even after the import check has been cached. The
  // launcher repeats this just before zipimport to reject a replaced pair.
  for (const [file,digest] of [['yt_dlp.whl',item.ytDlpSha256],['yt_dlp_ejs.whl',item.ejsSha256]]) {
   if (sha256(await limitedFile(path.join(directory,file),maxBytes))!==digest) throw new Error('组件校验失败。');
  }
  if (this.tested.has(item.mac)) return;
  const {stdout}=await run(b.python,this.prefix(b,item,'check'),runOptions);
  if (dateVersion(stdout.trim())!==dateVersion(item.version)) throw new Error('组件启动检查失败。');
  this.tested.add(item.mac);
 }
 private async activate(next:Index) {
  const temp=path.join(this.root,'.index-'+randomUUID());
  try {
   await writeFile(temp,JSON.stringify(next),{mode:0o600,flag:'wx',flush:true});
   await rename(temp,path.join(this.root,'active.json'));
  } finally { await rm(temp,{force:true}).catch(()=>{}); }
 }
 private async select(b:Bundle):Promise<Index|undefined> {
  if (this.mediaKey?.length!==32) return;
  const pointer=path.join(this.root,'active.json');
  try { await privateDirectory(this.root); }
  catch (error) {
   if ((error as NodeJS.ErrnoException).code!=='ENOENT') this.recovered=true;
   return;
  }
  let index:Index;
  try { index=JSON.parse((await limitedFile(pointer,8192)).toString('utf8')); }
  catch (error) {
   if ((error as NodeJS.ErrnoException).code!=='ENOENT') this.recovered=true;
   return;
  }
  for (const item of [index?.active,index?.previous]) {
   if (!this.authentic(item)) continue;
   if (dateVersion(item.version)<=dateVersion(b.version)) break;
   try { await this.verify(b,item); } catch { continue; }
   if (item===index.active) return index;
   this.recovered=true;
   await this.activate({active:item}).catch(()=>{});
   return {active:item};
  }
  if (!this.authentic(index?.active) || dateVersion(index.active.version)>dateVersion(b.version)) this.recovered=true;
  await rm(pointer,{force:true}).catch(()=>{});
  return;
 }

 inspect():Promise<{version:string; recovered?:boolean}> {
  return this.serial(async()=>{
   const b=await this.bundle();
   if (!b) return {version:''};
   const current=await this.select(b), recovered=this.recovered;
   this.recovered=false;
   return {version:current?.active.version??b.version,...(recovered ? {recovered:true} : {})};
  });
 }

 command():Promise<{command:string;prefix:string[]}|undefined> {
  return this.serial(async()=>{
   const b=await this.bundle();
   if (!b) return;
   const index=await this.select(b);
   if (index) return {command:b.python,prefix:this.prefix(b,index.active,'run')};
  });
 }

 install(pack:MediaPackage):Promise<void> {
  return this.serial(async()=>{
   const b=await this.bundle();
   if (!b || this.mediaKey?.length!==32) throw new Error('本机组件更新环境不可用。');
   if (!valid(pack) || ![pack.ytDlp,pack.ejs].every(v=>Buffer.isBuffer(v)&&v.length>0&&v.length<=maxBytes)
     || sha256(pack.ytDlp)!==pack.ytDlpSha256 || sha256(pack.ejs)!==pack.ejsSha256) throw new Error('下载组件校验失败，已保留当前版本。');
   const current=await this.select(b);
   if (dateVersion(pack.version)<=dateVersion(current?.active.version??b.version)) throw new Error('仅允许安装更新的正式版组件。');
   let temp:string|undefined;
   try {
    await mkdir(this.root,{recursive:true,mode:0o700});
    await privateDirectory(this.root);
    temp=await mkdtemp(path.join(this.root,'release-'));
    const {version,ejsVersion,ytDlpSha256,ejsSha256}=pack;
    const payload={directory:path.basename(temp),version,ejsVersion,ytDlpSha256,ejsSha256};
    const active={...payload,mac:this.mac(payload)};
    await writeFile(path.join(temp,'yt_dlp.whl'),pack.ytDlp,{mode:0o600,flag:'wx',flush:true});
    await writeFile(path.join(temp,'yt_dlp_ejs.whl'),pack.ejs,{mode:0o600,flag:'wx',flush:true});
    await this.verify(b,active);
    await this.activate({active,previous:current?.active});
    this.recovered=false;
   } catch {
    if (temp) await rm(temp,{recursive:true,force:true}).catch(()=>{});
    throw new Error('组件安装或启动检查失败，已保留当前版本。');
   }
   const old=current?.previous;
   if (this.authentic(old) && old.directory!==current?.active.directory) {
    await rm(path.join(this.root,old.directory),{recursive:true,force:true}).catch(()=>{});
   }
  });
 }
}

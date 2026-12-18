#!/usr/bin/env node
import {lstat,readdir,readFile,realpath,mkdtemp,cp,rm,access,readlink,symlink} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const run=(command,args,options={})=>new Promise((resolve,reject)=>{
 const proc=spawn(command,args,{shell:false,env:options.env||process.env,cwd:options.cwd||root,stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';
 proc.stdout.on('data',chunk=>{stdout=(stdout+chunk.toString()).slice(-100000);});
 proc.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-10000);});
 const timer=setTimeout(()=>{proc.kill('SIGTERM');setTimeout(()=>proc.kill('SIGKILL'),1000).unref();},options.timeout||120000);
 proc.on('error',error=>{clearTimeout(timer);reject(error);});
 proc.on('close',(code,signal)=>{clearTimeout(timer);code===0?resolve(stdout.trim()):reject(new Error(`${path.basename(command)} failed (${signal||code}): ${stderr.slice(-2000)}`));});
});

function within(parent,child){const relative=path.relative(parent,child);return relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));}
export async function copyMediaBundle(source,destination){
 const from=path.resolve(source),to=path.resolve(destination);
 await cp(from,to,{recursive:true,verbatimSymlinks:true,filter:file=>{
  const parts=path.relative(from,file).split(path.sep);
  // Only the relative launcher in media/bin is used. Exclude development
  // interpreter entry points and local wheel paths from the delivered app.
  if(parts[0]==='python'&&parts[2]==='bin'&&parts.length===4&&!/^python[0-9.]*$/.test(parts[3]))return false;
  if(parts.at(-2)?.endsWith('.dist-info')&&['direct_url.json','uv_cache.json'].includes(parts.at(-1)))return false;
  return !parts.some(p=>['cache','venv','__pycache__','.locks','.lock','.temp','.git','.gitignore'].includes(p))&&!/\.(?:pyc|pyo|log|jsonl)$/.test(file);
 }});
 async function rebase(dir){
  for(const entry of await readdir(dir,{withFileTypes:true})){
   const file=path.join(dir,entry.name);
   if(entry.isDirectory()){await rebase(file);continue;}
   if(!entry.isSymbolicLink())continue;
   const target=await readlink(file);
   if(!path.isAbsolute(target))continue;
   if(!within(from,target))throw new Error('Media runtime contains an external absolute symlink');
   const mapped=path.join(to,path.relative(from,target));
   await rm(file);await symlink(path.relative(path.dirname(file),mapped),file);
  }
 }
 await rebase(to);
}
export async function inspectTree(directory,{appCode=false}={}){
 const base=await realpath(directory);let files=0,bytes=0;
 async function visit(dir){
  for(const item of await readdir(dir,{withFileTypes:true})){
   const file=path.join(dir,item.name),relative=path.relative(base,file),info=await lstat(file);
   if(info.isSymbolicLink()){
    let target;try{target=await realpath(file);}catch{throw new Error(`Broken packaged symlink: ${relative}`);}
    if(!within(base,target))throw new Error(`Packaged symlink escapes bundle: ${relative}`);
    continue;
   }
   if(info.isDirectory()){
    if(['.git','.claude','.codex','claude-state','npm-cache','cache','venv','recordings','caption-drafts','caption-history'].includes(item.name))throw new Error(`Private or development directory in package: ${relative}`);
    await visit(file);continue;
   }
   files++;bytes+=info.size;
   if(/^(?:\.env(?:\..*)?|state\.json|claude-frontend\.jsonl|credentials\.json|auth\.json|browser-store-id|browser-sessions\.enc|Cookies\.binarycookies|Cookies(?:-wal|-shm)?|Local State|Login Data(?:-wal|-shm)?|cookies\.(?:txt|json))$/.test(item.name)||/\.(?:log|jsonl)$/.test(item.name))throw new Error(`Private runtime file in package: ${relative}`);
   if(appCode&&info.size<20*1024*1024&&/\.(?:[cm]?js|tsx?|swift|py|json|html|css|map|txt|md|ya?ml)$/.test(item.name)){
    const text=await readFile(file,'utf8');
    if(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text)||/\b(?:sk-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{25,})\b/.test(text)||/["'](?:ANTHROPIC_AUTH_TOKEN|OPENAI_API_KEY)["']\s*:\s*["'][^"']{8,}["']/.test(text))throw new Error(`Potential embedded credential detected in ${relative}; value withheld`);
   }
  }
 }
 await visit(base);return {files,bytes,symlinksContained:true};
}

export async function readMediaManifest(directory){
 const manifest=JSON.parse(await readFile(path.join(directory,'manifest.json'),'utf8'));
 if(manifest.version!==1||manifest.portable!==true)throw new Error('Packaging requires portable media tools; run setup-media.mjs --portable --download-model first.');
 if(manifest.models!==undefined&&(!Array.isArray(manifest.models)||manifest.models.length>12||manifest.models.some(model=>typeof model!=='string'||!/^(tiny|base|small|medium|large(?:-v[123])?|turbo)(?:\.en)?$/.test(model))))throw new Error('Media manifest contains invalid bundled models');
 for(const key of ['python','ytDlp','ffmpeg','worker','modelDir']){
  if(typeof manifest[key]!=='string'||path.isAbsolute(manifest[key])||!within(directory,path.resolve(directory,manifest[key])))throw new Error(`Media manifest contains a nonportable ${key}`);
  await access(path.join(directory,manifest[key]));
 }
 return manifest;
}

export async function verifyMedia(directory,{relocate=true}={}){
 const original=await readMediaManifest(directory);
 const verificationRoot=path.join(root,'work');
 const {mkdir}=await import('node:fs/promises');await mkdir(verificationRoot,{recursive:true});
 const temp=await mkdtemp(path.join(verificationRoot,'media relocation '));
 const media=relocate?path.join(temp,'Application with spaces','media'):directory;
 try{
  if(relocate)await copyMediaBundle(directory,media);
  const manifest=await readMediaManifest(media);
  await inspectTree(media);
  const env={...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HOME:path.join(temp,'hf-cache'),XDG_CACHE_HOME:path.join(temp,'cache'),PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of Object.keys(env))if(key.startsWith('PYTHON')&&key!=='PYTHONDONTWRITEBYTECODE')delete env[key];
  const python=path.join(media,manifest.python);
  const imports=await run(python,['-I','-B','-c','import sys, yt_dlp, faster_whisper, imageio_ffmpeg; print(sys.version.split()[0]); print("media imports ready")'],{env,cwd:temp});
  const decoderScript=`import json, math, struct, wave, sys\nfrom pathlib import Path\nfrom importlib.metadata import version\nfrom faster_whisper.audio import decode_audio\nfile = Path(sys.argv[1])\nwith wave.open(str(file), 'wb') as output:\n    output.setnchannels(1)\n    output.setsampwidth(2)\n    output.setframerate(16000)\n    output.writeframes(b''.join(struct.pack('<h', round(3000 * math.sin(2 * math.pi * 440 * sample / 16000))) for sample in range(16000)))\naudio = decode_audio(str(file), sampling_rate=16000)\nassert len(audio) == 16000, 'Decoded audio has unexpected duration'\nassert float(abs(audio).max()) > 0.01, 'Decoded audio is unexpectedly silent'\nprint(json.dumps({'samples': len(audio), 'pyav': version('av'), 'fasterWhisper': version('faster-whisper')}))`;
  const decoder=JSON.parse(await run(python,['-I','-B','-c',decoderScript,path.join(temp,'decoder-smoke.wav')],{env,cwd:temp}));
  const ytDlp=await run(path.join(media,manifest.ytDlp),['--version'],{env,cwd:temp});
  const runtimeVersion=await run(python,['-I','-B',path.join(media,'media-runtime.py'),'bundled'],{env,cwd:temp});
  const ytDlpEjs=await run(python,['-I','-B','-c','import yt_dlp_ejs.yt.solver as s, yt_dlp_ejs; assert s.core() and s.lib(); print(yt_dlp_ejs.version)'],{env,cwd:temp});
  if(ytDlp!=='2026.12.12'||runtimeVersion!==ytDlp||ytDlpEjs!=='0.9.0')throw new Error('Unexpected bundled downloader or EJS version');
  const ffmpeg=(await run(path.join(media,manifest.ffmpeg),['-version'],{env,cwd:temp})).split('\n')[0];
  const models=[...new Set([manifest.defaultModel||'tiny.en',...(manifest.models||[])])];
  for(const model of models)await run(python,['-I','-B',path.join(media,manifest.worker),'--input','unused','--output','unused','--model',model,'--model-dir',path.join(media,manifest.modelDir),'--model-cache-dir',path.join(temp,'writable models'),'--check'],{env,cwd:temp,timeout:180000});
  return {portable:original.portable,relocated:relocate,python:imports.split('\n')[0],ytDlp,ytDlpEjs,ffmpeg,model:manifest.defaultModel,modelsCheckedOffline:models,modelLoadsOffline:true,audioDecoder:{...decoder,pcmDecodeVerified:true}};
 }finally{await rm(temp,{recursive:true,force:true});}
}

export async function verifyBundle(appPath,{relocate=true,checkSignature=true,mediaOnDemand=false}={}){
 const app=path.resolve(appPath),resources=path.join(app,'Contents','Resources'),frontend=path.join(resources,'frontend');
 await access(path.join(app,'Contents','MacOS','Tingju'));
 await access(path.join(resources,'backend.cjs'));
 await access(path.join(resources,'chrome-login.py'));
 await access(path.join(resources,'node'));
 await access(path.join(frontend,'index.html'));
 const info=JSON.parse(await run('/usr/bin/plutil',['-convert','json','-o','-',path.join(app,'Contents','Info.plist')]));
 if(info.CFBundleIdentifier!=='online.tingju.desktop')throw new Error('Unexpected bundle identifier');
 if(typeof info.NSMicrophoneUsageDescription!=='string'||!info.NSMicrophoneUsageDescription.trim())throw new Error('Microphone usage description missing');
 const topLevel=await readdir(resources);
 await inspectTree(resources);
 if(topLevel.some(name=>/electron/i.test(name))||topLevel.includes('app.asar'))throw new Error('Electron resources found in native application');
 const codeTree=await inspectTree(frontend,{appCode:true});
 const backend=await readFile(path.join(resources,'backend.cjs'),'utf8');
 if(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(backend)||/\b(?:sk-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{25,})\b/.test(backend))throw new Error('Potential credential in backend; value withheld');
 const nodeVersion=await run(path.join(resources,'node'),['--version']);
 const dependencies=await run('/usr/bin/otool',['-L',path.join(resources,'node')]);
 const nonSystem=dependencies.split('\n').slice(1).map(line=>line.trim().split(' (')[0]).filter(line=>line&&!line.startsWith('/usr/lib/')&&!line.startsWith('/System/Library/'));
 if(nonSystem.length)throw new Error('Bundled Node depends on non-system libraries');
 const mediaPath=path.join(resources,'media');
 const mediaTree=mediaOnDemand?null:await inspectTree(mediaPath);
 const media=mediaOnDemand?{onDemand:true}:await verifyMedia(mediaPath,{relocate});
 if(mediaOnDemand){
  if(topLevel.includes('media'))throw new Error('Unexpected embedded media runtime');
  for(const name of ['setup-media.mjs','transcribe-local.py','media-runtime.py','proofread.py']){
   await access(path.join(resources,'media-setup',name));
  }
 }
 if(checkSignature)await run('/usr/bin/codesign',['--verify','--deep','--strict',app],{timeout:180000});
 return {appName:path.basename(app),bundleId:info.CFBundleIdentifier,version:info.CFBundleShortVersionString,minimumOS:info.LSMinimumSystemVersion,host:'Swift and WebKit',nodeVersion,nodeSystemLibrariesOnly:true,microphoneDescription:true,codeTree,mediaTree,media,signatureVerified:checkSignature,verifiedAt:new Date().toISOString(),scope:'Native packaging, credential-pattern scan, and local media portability. This is not end-to-end feature acceptance.'};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const mediaOnly=process.argv[2]==='--media',target=process.argv[mediaOnly?3:2];
  if(!target)throw new Error('Usage: node scripts/verify-package.mjs <appPath> [--no-relocate], or --media <mediaDirectory>');
  const report=mediaOnly?await verifyMedia(path.resolve(target),{relocate:true}):await verifyBundle(target,{relocate:!process.argv.includes('--no-relocate')});
  console.log(JSON.stringify(report,null,2));
 }catch(error){console.error(error.message);process.exitCode=1;}
}

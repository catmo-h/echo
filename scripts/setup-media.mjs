#!/usr/bin/env node
/** Install isolated local media tools. No global packages or shell evaluation. */
import {spawn} from 'node:child_process';
import {mkdir,writeFile,copyFile,access,readdir,chmod} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const scripts=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(scripts,'..');
const args=process.argv.slice(2);
const value=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const media=path.resolve(value('--dir',path.join(root,'.media')));
const python=value('--python',process.env.TINGJU_PYTHON || 'python3.12');
const model=value('--model','tiny.en');
const models=[...new Set([model,...(args.includes('--portable')?['small.en']:[]),...(args.includes('--multilingual')?[model.replace(/\.en$/,'')]:[])])];
// PyAV 19 changed av.open's signature; faster-whisper 1.2.1 requires PyAV 18.
// https://github.com/SYSTRAN/faster-whisper/issues/1589
const mediaPackages=['yt-dlp[default]==2026.12.12','yt-dlp-ejs==0.9.0','faster-whisper==1.2.1','av==18.1.0','imageio-ffmpeg'];
const venv=path.join(media,'venv');
let py=path.join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');
let portableUv;
const env={...process.env,PIP_CACHE_DIR:path.join(media,'cache'),HF_HOME:path.join(media,'models'),HF_HUB_DISABLE_TELEMETRY:'1'};
const run=(command,argv,capture=false)=>new Promise((resolve,reject)=>{
 const proc=spawn(command,argv,{cwd:root,env,shell:false,stdio:capture?['ignore','pipe','inherit']:'inherit'});
 let out='';proc.stdout?.on('data',d=>out+=d.toString());
 proc.on('error',reject);proc.on('close',code=>code===0?resolve(out.trim()):reject(new Error(`${path.basename(command)} exited with ${code}`)));
});

await mkdir(media,{recursive:true});
if(args.includes('--portable')){
 const uv=value('--uv',process.env.TINGJU_UV||'uv');
 portableUv=uv;
 const pythonDir=path.join(media,'python');
 await run(uv,['python','install','3.12','--install-dir',pythonDir,'--no-bin','--cache-dir',path.join(media,'cache/uv')]);
 // Select the real versioned installation, not uv's absolute convenience symlink.
 const installed=(await readdir(pythonDir,{withFileTypes:true})).filter(entry=>entry.isDirectory()&&/^cpython-3\.12\./.test(entry.name)).map(entry=>entry.name).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
 if(!installed)throw new Error('Could not locate bundled Python 3.12');
 py=path.join(pythonDir,installed,'bin/python3.12');
}else{
 try{await access(py);}catch{await run(python,['-m','venv',venv]);}
}
if(portableUv){
 // uv marks its standalone interpreter externally managed. This interpreter belongs
 // exclusively to the project's media bundle; never apply this flag to system Python.
 if(!path.resolve(py).startsWith(path.join(media,'python')+path.sep))throw new Error('Refusing to modify a Python interpreter outside the private media bundle');
 await run(portableUv,['pip','install','--python',py,'--break-system-packages','--cache-dir',path.join(media,'cache/uv'),...mediaPackages]);
}else{
 await run(py,['-m','pip','install','--disable-pip-version-check','--upgrade','pip']);
 await run(py,['-m','pip','install','--disable-pip-version-check',...mediaPackages]);
}
const ffmpeg=await run(py,['-c','import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],true);
const worker=path.join(media,'transcribe-local.py');
await copyFile(path.join(scripts,'transcribe-local.py'),worker);
await copyFile(path.join(scripts,'media-runtime.py'),path.join(media,'media-runtime.py'));
await copyFile(path.join(scripts,'proofread.py'),path.join(media,'proofread.py'));
let ytDlp=path.join(venv,process.platform==='win32'?'Scripts/yt-dlp.exe':'bin/yt-dlp');
if(args.includes('--portable')){
 // Resolve Python relative to this launcher so the .media directory can move with the app.
 await mkdir(path.join(media,'bin'),{recursive:true});
 ytDlp=path.join(media,'bin/yt-dlp');
 const relativePython=path.relative(media,py);
 if(!/^[a-zA-Z0-9_./-]+$/.test(relativePython))throw new Error('Unexpected Python runtime path');
 await writeFile(ytDlp,`#!/bin/sh\nMEDIA_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$MEDIA_DIR/${relativePython}" -I -B -m yt_dlp "$@"\n`);
 await chmod(ytDlp,0o755);
}
const modelDir=path.join(media,'models');
const manifest={version:1,python:path.relative(media,py),ytDlp:path.relative(media,ytDlp),ffmpeg:path.relative(media,ffmpeg),worker:path.relative(media,worker),modelDir:'models',defaultModel:model,models,portable:args.includes('--portable')};
await writeFile(path.join(media,'manifest.json'),JSON.stringify(manifest,null,2));
await run(ytDlp,['--version']);
await run(ffmpeg,['-version']);
await run(py,['-c','import faster_whisper; print("faster-whisper ready")']);
if(args.includes('--download-model')){
 for(const name of models)await run(py,[worker,'--input','unused','--output','unused','--model',name,'--model-dir',modelDir,'--check']);
}
console.log(`Media tools ready: ${path.join(media,'manifest.json')}`);

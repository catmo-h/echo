#!/usr/bin/env node
import {mkdir,mkdtemp,readFile,writeFile,cp,readdir,lstat,rename,access} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {run,inspectTree} from './verify-package.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const pkg=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
const args=process.argv.slice(2),outputFlag=args.indexOf('--output');
const output=path.resolve(outputFlag>=0?args[outputFlag+1]:path.join(root,'../..','outputs',`Echo-source-${pkg.version}.zip`));
const scratch=path.join(root,'work','source-archive');await mkdir(scratch,{recursive:true});
const stage=await mkdtemp(path.join(scratch,'snapshot-')),source=path.join(stage,'tingju');await mkdir(source);
const include=['src','native','public','scripts','tests','package.json','package-lock.json','index.html','tsconfig.json','vite.config.ts','README.md','LICENSE','AGENTS.md','NATIVE_CONTRACT.md','.gitignore'];
const excluded=new Set(['node_modules','dist','work','.media','.git','__pycache__']);
for(const entry of include){
 const from=path.join(root,entry);await access(from);
 await cp(from,path.join(source,entry),{recursive:true,filter:file=>!path.relative(root,file).split(path.sep).some(part=>excluded.has(part))&&!/\.(?:pyc|log|jsonl)$/.test(file)});
}
const inspection=await inspectTree(source,{appCode:true});
const files=[];
async function digest(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function enumerate(directory){for(const name of (await readdir(directory)).sort()){
 const file=path.join(directory,name),stat=await lstat(file);
 if(stat.isDirectory())await enumerate(file);else if(stat.isFile())files.push({path:path.relative(source,file),bytes:stat.size,sha256:await digest(file)});
}}
await enumerate(source);
const manifest={name:'Echo source',version:pkg.version,createdAt:new Date().toISOString(),scope:'Source snapshot; build artifacts, dependencies, model downloads and personal data excluded.',files};
await writeFile(path.join(source,'SOURCE_MANIFEST.json'),JSON.stringify(manifest,null,2)+'\n');
const stagedZip=path.join(stage,'source.zip');await run('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',source,stagedZip]);
await mkdir(path.dirname(output),{recursive:true});
try{await access(output);await rename(output,path.join(stage,'previous-source.zip'));}catch(error){if(error.code!=='ENOENT')throw error;}
await rename(stagedZip,output);
const summary={archive:path.basename(output),sha256:await digest(output),version:pkg.version,files:files.length,sourceBytes:inspection.bytes,createdAt:manifest.createdAt,privateRuntimeDirectoriesIncluded:false};
await writeFile(output.replace(/\.zip$/i,'')+'-校验.json',JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({output,...summary},null,2));

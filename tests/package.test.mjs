import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {inspectTree,readMediaManifest,copyMediaBundle} from '../scripts/verify-package.mjs';

async function fixture(run){const dir=await mkdtemp(path.join(os.tmpdir(),'tingju-package-'));try{await run(dir);}finally{await rm(dir,{recursive:true,force:true});}}
test('release scan rejects persisted user records and never prints secret contents',()=>fixture(async dir=>{
 await writeFile(path.join(dir,'state.json'),'{}');
 await assert.rejects(inspectTree(dir,{appCode:true}),/Private runtime file/);
 await rm(path.join(dir,'state.json'));
 await writeFile(path.join(dir,'backend.cjs'),'const key="sk-'+ 'X'.repeat(32)+'";');
 await assert.rejects(inspectTree(dir,{appCode:true}),error=>/Potential embedded credential/.test(error.message)&&!error.message.includes('X'.repeat(32)));
}));
test('release scan rejects external symlinks and accepts relative bundled assets',()=>fixture(async dir=>{
 await mkdir(path.join(dir,'resources'));await writeFile(path.join(dir,'resources','model.bin'),'model');
 await symlink('resources/model.bin',path.join(dir,'model-link'));assert.equal((await inspectTree(dir)).files,1);
 await symlink('/usr/bin/true',path.join(dir,'external'));
 await assert.rejects(inspectTree(dir),/escapes bundle/);
}));
test('release scan excludes Chrome databases and exported platform sessions',()=>fixture(async dir=>{
 for(const name of ['Cookies','Cookies-wal','Local State','Login Data','cookies.txt','cookies.json']){
  await writeFile(path.join(dir,name),'private fixture');
  await assert.rejects(inspectTree(dir),/Private runtime file/);
  await rm(path.join(dir,name));
 }
}));
test('media manifest requires a portable runtime and relative paths',()=>fixture(async dir=>{
 const manifest={version:1,portable:true,python:'python/bin/python',ytDlp:'bin/yt-dlp',ffmpeg:'ffmpeg',worker:'worker.py',modelDir:'models'};
 for(const key of ['python','ytDlp','ffmpeg','worker']){const f=path.join(dir,manifest[key]);await mkdir(path.dirname(f),{recursive:true});await writeFile(f,'test');}
 await mkdir(path.join(dir,'models'));await writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));
 assert.equal((await readMediaManifest(dir)).portable,true);
 manifest.models=['tiny.en','tiny'];await writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));assert.deepEqual((await readMediaManifest(dir)).models,['tiny.en','tiny']);
 manifest.models=['../outside-model'];await writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));await assert.rejects(readMediaManifest(dir),/invalid bundled models/);delete manifest.models;
 manifest.python='/usr/bin/python3';await writeFile(path.join(dir,'manifest.json'),JSON.stringify(manifest));
 await assert.rejects(readMediaManifest(dir),/nonportable python/);
}));
test('copying media rebases uv absolute aliases and drops install caches',()=>fixture(async dir=>{
 const source=path.join(dir,'source'),destination=path.join(dir,'relocated app','media');
 await mkdir(path.join(source,'python','cpython-3.12.13'),{recursive:true});
 await writeFile(path.join(source,'python','cpython-3.12.13','python'),'runtime');
 await symlink(path.join(source,'python','cpython-3.12.13'),path.join(source,'python','cpython-3.12'));
 await mkdir(path.join(source,'cache'));await writeFile(path.join(source,'cache','installer.log'),'private log');
 await copyMediaBundle(source,destination);await rm(source,{recursive:true});
 assert.equal((await inspectTree(destination)).files,1);
}));

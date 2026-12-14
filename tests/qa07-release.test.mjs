import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {inspectTree,verifyBundle} from '../scripts/verify-package.mjs';

async function fixture(run){const dir=await mkdtemp(path.join(os.tmpdir(),'tingju-qa07-'));try{await run(dir);}finally{await rm(dir,{recursive:true,force:true});}}
for(const name of ['browser-store-id','browser-sessions.enc','Cookies.binarycookies']){
 test(`QA07 release scan refuses ${name} without printing its contents`,()=>fixture(async dir=>{
  await writeFile(path.join(dir,name),'QA07_SYNTHETIC_PRIVATE_CONTENT');
  await assert.rejects(inspectTree(dir,{appCode:true}),error=>/Private runtime file/.test(error.message)&&!error.message.includes('QA07_SYNTHETIC_PRIVATE_CONTENT'));
 }));
}
test('QA07 release scan refuses retained recording directories',()=>fixture(async dir=>{
 await mkdir(path.join(dir,'recordings'));await writeFile(path.join(dir,'recordings','fixture.audio'),'QA07_SYNTHETIC_AUDIO');
 await assert.rejects(inspectTree(dir),/Private/);
}));
test('QA07 release scan refuses unfinished caption checkpoints',()=>fixture(async dir=>{
 await mkdir(path.join(dir,'caption-drafts'));await writeFile(path.join(dir,'caption-drafts','fixture.json'),'QA07_SYNTHETIC_CAPTIONS');
 await assert.rejects(inspectTree(dir),error=>/Private/.test(error.message)&&!error.message.includes('QA07_SYNTHETIC_CAPTIONS'));
}));
test('QA07 native bundle without its Chrome helper is rejected before execution',()=>fixture(async dir=>{
 const contents=path.join(dir,'Synthetic.app','Contents'),resources=path.join(contents,'Resources');
 await mkdir(path.join(contents,'MacOS'),{recursive:true});await mkdir(resources);
 await writeFile(path.join(contents,'MacOS','Tingju'),'synthetic, never executed');await writeFile(path.join(resources,'backend.cjs'),'synthetic, never executed');
 await assert.rejects(verifyBundle(path.dirname(contents),{relocate:false,checkSignature:false}),error=>error.code==='ENOENT'&&error.path.endsWith('/chrome-login.py'));
}));

import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm,symlink,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomBytes} from 'node:crypto';
import {MediaRuntime} from '../src/main/media-runtime';

const digest=(data:Buffer)=>createHash('sha256').update(data).digest('hex');
// A pair of tiny synthetic wheels exercises the production launcher offline.
const buildFixture=String.raw`
from zipfile import ZipFile
import sys
base, version, mode = sys.argv[1:]
for name, v in [('yt_dlp',version),('yt_dlp_ejs','0.9.0')]:
 with ZipFile(base+'/'+name+'.whl','w') as z:
  info=name+'-'+v+'.dist-info/'
  z.writestr(info+'WHEEL','Tag: py3-none-any\n')
  z.writestr(info+'METADATA','Name: '+name.replace('_','-')+'\nVersion: '+v+'\nRequires-Dist: yt-dlp-ejs==0.9.0\n')
  z.writestr(name+'/__init__.py','version='+repr(v))
  if name=='yt_dlp':
   z.writestr(name+'/version.py','__version__='+repr(v))
   z.writestr(name+'/__main__.py','raise RuntimeError()' if mode=='broken' else 'from yt_dlp import version as v; print(v.__version__)')
   if mode=='traversal': z.writestr(name+'/../outside.py','raise RuntimeError()')
  else:
   z.writestr(name+'/yt/__init__.py','')
   z.writestr(name+'/yt/solver.py','def core():return "fixture"\ndef lib():return "fixture"')
`;
async function fixture(t:TestContext){
 const dir=await mkdtemp(join(tmpdir(),'Echo update tests '));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const media=join(dir,'media');
 await mkdir(media);
 const key=randomBytes(32);
 await writeFile(join(media,'manifest.json'),JSON.stringify({version:1,python:'python'}));
 await copyFile('scripts/media-runtime.py',join(media,'media-runtime.py'));
 await writeFile(join(media,'python'),'#!/bin/sh\nif [ "$4" = bundled ]; then echo 2026.9.1; exit 0; fi\nexec python3 "$@"\n',{mode:0o700});
 const pack=async(version:string,mode='ok')=>{
  execFileSync('python3',['-I','-B','-c',buildFixture,dir,version,mode]);
  const ytDlp=await readFile(join(dir,'yt_dlp.whl')),ejs=await readFile(join(dir,'yt_dlp_ejs.whl'));
  return {version,ejsVersion:'0.9.0',ytDlp,ejs,ytDlpSha256:digest(ytDlp),ejsSha256:digest(ejs)};
 };
 const root=join(dir,'media-components'),index=join(root,'active.json');
 const runtime=()=>new MediaRuntime(dir,media,key);
 return {runtime,pack,root,index,media,dir};
}
test('activates only verified pairs, retains the previous pair on invalid ZIP names, import or digest failures',async t=>{
 const {runtime,pack,index}=await fixture(t);
 const manager=runtime();
 await manager.install(await pack('2026.10.26'));
 const initial=await readFile(index);
 for(const mode of ['traversal','broken'])await assert.rejects(manager.install(await pack('2026.12.12',mode)));
 const invalid=await pack('2026.12.12');invalid.ejsSha256='a'.repeat(64);
 await assert.rejects(manager.install(invalid));
 assert.deepEqual(await readFile(index),initial);
 assert.equal((await runtime().inspect()).version,'2026.10.26');
 const c=await runtime().command();assert.ok(c);
 assert.equal(execFileSync(c.command,[...c.prefix,'--version'],{encoding:'utf8'}).trim(),'2026.10.26');
 await assert.rejects(manager.install(await pack('2026.9.1')));
});
test('on corruption automatically restores previous verified release, then built-in if the second pair is unavailable',async t=>{
 const {runtime,pack,index,root}=await fixture(t);
 const manager=runtime();
 await manager.install(await pack('2026.10.26'));
 await manager.install(await pack('2026.12.12'));
 const pointer=JSON.parse(await readFile(index,'utf8'));
 const newest=join(root,pointer.active.directory,'yt_dlp.whl');
 await writeFile(newest,'invalid');
 assert.deepEqual(await manager.inspect(),{version:'2026.10.26',recovered:true});
 assert.equal((await runtime().inspect()).version,'2026.10.26');
 const previous=join(root,pointer.previous.directory,'yt_dlp_ejs.whl');
 await unlink(previous);
 await symlink(newest,previous);
 assert.deepEqual(await runtime().inspect(),{version:'2026.9.1',recovered:true});
 assert.equal(await manager.command(),undefined);
});
test('an altered activation record or a missing local key never authorizes downloaded code',async t=>{
 const {runtime,pack,index,dir,media}=await fixture(t);
 const release=await pack('2026.12.12');
 await runtime().install(release);
 const missing=new MediaRuntime(dir,media);
 await assert.rejects(missing.install(release));
 assert.equal(await missing.command(),undefined);
 const pointer=JSON.parse(await readFile(index,'utf8'));
 pointer.active.version='2027.1.1';
 await writeFile(index,JSON.stringify(pointer));
 assert.equal(await runtime().command(),undefined);
});

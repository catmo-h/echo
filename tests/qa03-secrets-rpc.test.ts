import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {randomBytes,createDecipheriv} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,stat,rm,chmod} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';

// Executes the actual backend and its actual AES-GCM codec, using only newly
// generated synthetic secrets in an isolated data directory. No user data read.
test('QA03 both secrets use authenticated encryption, private files, independent clear and preserved corrupt state',{timeout:20000},async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'tingju-qa03-credential-rpc-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const binary=path.join(root,'service.cjs'),frontend=path.join(root,'frontend'),data=path.join(root,'data');await mkdir(frontend);
 await writeFile(path.join(frontend,'index.html'),'<title>QA03 isolated fixture</title>');
 await build({entryPoints:[path.resolve('src/backend/service.ts')],outfile:binary,bundle:true,platform:'node',format:'cjs',logLevel:'silent',loader:{'.wav':'binary'}});
 const encryptionKey=randomBytes(32),translation='qa03-translation-'+randomBytes(8).toString('hex'),speech='qa03-speech-'+randomBytes(8).toString('hex');
 const children:ReturnType<typeof spawn>[]=[];t.after(()=>{for(const p of children)if(p.exitCode===null)p.kill();});
 function start(){
  const child=spawn(process.execPath,[binary],{env:{...process.env,TINGJU_DATA_DIR:data,TINGJU_FRONTEND_DIR:frontend,TINGJU_MEDIA_DIR:path.join(root,'no-media'),TINGJU_SECRET_KEY:encryptionKey.toString('base64'),TINGJU_PROXY_URL:''},stdio:['pipe','pipe','pipe']});children.push(child);
  let stderr='',count=0;const events:any[]=[],pending=new Map<number,{resolve:(x:any)=>void;reject:(e:Error)=>void}>();
  child.stderr!.on('data',b=>stderr+=b.toString());
  let readyResolve!:(x:any)=>void,readyReject!:(e:Error)=>void;const ready=new Promise<any>((r,j)=>{readyResolve=r;readyReject=j;});
  const exit=new Promise(resolve=>child.once('exit',(code,signal)=>{const e=Error(`fixture backend exit ${code??signal}`);readyReject(e);for(const p of pending.values())p.reject(e);resolve(code);}));
  createInterface({input:child.stdout!}).on('line',line=>{const m=JSON.parse(line);if(m.event){events.push(m);if(m.event==='ready')readyResolve(m);if(m.event==='fatal')readyReject(Error(m.error));}if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.result);}}});
  const call=(method:string,...args:any[])=>new Promise<any>((resolve,reject)=>{const id=++count;pending.set(id,{resolve,reject});child.stdin!.write(JSON.stringify({id,method,args})+'\n');});
  const stop=async()=>{child.stdin!.end();return exit;};
  return {ready,call,stop,exit,events,stderr:()=>stderr};
 }
 function decode(encoded:string){const packed=Buffer.from(encoded,'base64'),decipher=createDecipheriv('aes-256-gcm',encryptionKey,packed.subarray(0,12));decipher.setAuthTag(packed.subarray(12,28));return Buffer.concat([decipher.update(packed.subarray(28)),decipher.final()]).toString();}
 const file=path.join(data,'state.json');let rpc=start();await rpc.ready;
 const settings={...(await rpc.call('snapshot')).settings,apiKey:translation,transcriptionApiKey:speech,transcriptionBaseUrl:'https://asr.example.test/v1',
   speechServices:{gemini:{protocol:'gemini',baseUrl:'https://google.example.test',model:'fixture-model',apiKey:'other-speech-test-only',reuse:false}}};
 await rpc.call('saveSettings',settings);let disk=await readFile(file,'utf8'),stored=JSON.parse(disk).settings;
 assert.ok(!disk.includes(translation)&&!disk.includes(speech)&&!disk.includes(encryptionKey.toString('base64')));
 assert.equal(Object.hasOwn(stored,'apiKey'),false);assert.equal(Object.hasOwn(stored,'transcriptionApiKey'),false);
 assert.equal(Object.hasOwn(stored,'speechServices'),false);
 assert.ok(!disk.includes('other-speech-test-only'));
 assert.deepEqual(JSON.parse(decode(stored.encryptedSpeechServices)),settings.speechServices);
 assert.equal(decode(stored.encryptedApiKey),translation);assert.equal(decode(stored.encryptedTranscriptionApiKey),speech);
 assert.notDeepEqual(Buffer.from(stored.encryptedApiKey,'base64').subarray(0,12),Buffer.from(stored.encryptedTranscriptionApiKey,'base64').subarray(0,12));
 assert.equal((await stat(file)).mode&0o777,0o600);
 await t.test('backend data directory is private even when the backend creates it first',async()=>{assert.equal((await stat(data)).mode&0o077,0);});
 await rpc.stop();await chmod(data,0o755);rpc=start();await rpc.ready;
 assert.equal((await stat(data)).mode&0o777,0o700);assert.deepEqual((await rpc.call('snapshot')).settings,settings);
 await rpc.call('saveSettings',{...settings,transcriptionApiKey:''});const cleared=(await rpc.call('snapshot')).settings;
 assert.equal(cleared.apiKey,translation);assert.equal(cleared.transcriptionApiKey,'');stored=JSON.parse(await readFile(file,'utf8')).settings;
 assert.ok(stored.encryptedApiKey);assert.equal(Object.hasOwn(stored,'encryptedTranscriptionApiKey'),false);
 await rpc.call('saveSettings',settings);await rpc.stop();disk=await readFile(file,'utf8');
 for(const field of ['encryptedApiKey','encryptedTranscriptionApiKey','encryptedSpeechServices']){
  const document=JSON.parse(disk),packed=Buffer.from(document.settings[field],'base64');packed[packed.length-1]^=1;document.settings[field]=packed.toString('base64');
  const corrupted=JSON.stringify(document);await writeFile(file,corrupted);const broken=start();await assert.rejects(broken.ready,/原文件已保留/);await broken.exit;
  assert.equal(await readFile(file,'utf8'),corrupted);const emitted=JSON.stringify(broken.events)+broken.stderr();
  assert.ok(!emitted.includes(translation)&&!emitted.includes(speech)&&!emitted.includes(encryptionKey.toString('base64')));
 }
});

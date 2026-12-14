import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,mkdir,writeFile,rm,realpath,readdir} from 'node:fs/promises';
import path from 'node:path';
import {certificateArguments,archiveArguments,requirement,privateProcess,publicHelperError,status,initialize,signProduct} from '../scripts/local-signing.mjs';
const fixtureRoot=path.resolve(import.meta.dirname,'../..');

function processFixture({exitCode=0,stderr='',stdout='public result',delay=0}={}){
 const calls=[];
 const spawnImpl=(executable,args,options)=>{
  const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdio=[child.stdin,child.stdout,child.stderr,...options.stdio.slice(3).map(()=>new PassThrough())];
  const inputs=child.stdio.map(()=> '');for(let i=0;i<child.stdio.length;i++)if(i===0||i>=3)child.stdio[i].on('data',data=>inputs[i]+=data.toString());
  const timer=setTimeout(()=>{child.stdout.write(stdout);child.stderr.write(stderr);child.emit('close',exitCode);},delay);
  child.kill=()=>{clearTimeout(timer);setTimeout(()=>child.emit('close',null),15);return true;};calls.push({executable,args,options,inputs});return child;
 };
 return {spawnImpl,calls};
}
test('local signing plans require encrypted private output and private fd passwords',()=>{
 const cert=certificateArguments('/private/fixture'),archive=archiveArguments('/private/fixture');
 assert.ok(cert.includes('rsa:3072')&&cert.includes('extendedKeyUsage=critical,codeSigning'));assert.equal(cert.at(-1),'fd:3');assert.ok(!cert.includes('-nodes'));
 assert.equal(archive[archive.indexOf('-passin')+1],'fd:3');assert.equal(archive[archive.indexOf('-passout')+1],'fd:4');assert.equal(archive[archive.indexOf('-keypbe')+1],'PBE-SHA1-3DES');assert.equal(archive[archive.indexOf('-certpbe')+1],'PBE-SHA1-3DES');assert.equal(archive[archive.indexOf('-macalg')+1],'sha1');assert.ok(cert.includes('-sha256'),'PFX compatibility must not change certificate signature digest');
});
test('local signing pins both a public certificate and a restricted product identifier',()=>{
 assert.equal(requirement('A'.repeat(40),'online.tingju.desktop'),`certificate leaf = H"${'A'.repeat(40)}" and identifier "online.tingju.desktop"`);
 for(const id of ['other.app','online.tingju.desktop" or true'])assert.throws(()=>requirement('A'.repeat(40),id));assert.throws(()=>requirement('short','online.tingju.qa'));
});
test('private process sends synthetic passwords only to stdin and separate pipes',async()=>{
 const f=processFixture();const one='synthetic-only-password-one',two='synthetic-only-password-two';
 assert.equal(await privateProcess('/usr/bin/openssl',['fixture','-passin','fd:3','-passout','fd:4'],{input:JSON.stringify({password:one}),passwords:[one,two],spawnImpl:f.spawnImpl}),'public result');
 const c=f.calls[0];assert.ok(!JSON.stringify([c.args,c.options.env]).includes(one));assert.ok(!JSON.stringify([c.args,c.options.env]).includes(two));assert.equal(c.options.shell,false);assert.equal(c.inputs[3],one+'\n');assert.equal(c.inputs[4],two+'\n');assert.match(c.inputs[0],/synthetic-only/);
});
test('tool diagnostics cannot expose synthetic secrets and timeout waits for process close',async()=>{
 const secret='synthetic-sensitive-diagnostic',f=processFixture({exitCode:1,stderr:secret});
 await assert.rejects(privateProcess('/usr/bin/openssl',[],{spawnImpl:f.spawnImpl}),e=>!e.message.includes(secret));
 const slow=processFixture({delay:1000}),start=Date.now();await assert.rejects(privateProcess('/usr/bin/openssl',[],{spawnImpl:slow.spawnImpl,timeout:5}),/timed out/);assert.ok(Date.now()-start>=15,'The operation lock cannot release before the killed process closes');
});
test('only a known security step and bounded integer OSStatus survive error filtering',()=>{
 assert.match(publicHelperError({step:'Importing new signing identity',status:-25293,error:'synthetic-must-not-echo'}).message,/Importing new signing identity.*-25293/);
 for(const response of [{step:'synthetic-must-not-echo',status:-1},{step:'Importing new signing identity',status:'synthetic-must-not-echo'},{error:'synthetic-must-not-echo'},{step:'Importing new signing identity',status:2**40}])assert.ok(!publicHelperError(response).message.includes('synthetic-must-not-echo'));
 assert.match(publicHelperError({toolStatus:1,diagnostic:'errSecInternalComponent',error:'synthetic-must-not-echo'}).message,/errSecInternalComponent/);
 assert.match(publicHelperError({toolStatus:1,diagnostic:'no identity found',error:'synthetic-must-not-echo'}).message,/user-only codesign\/codeSign.*never installs trust automatically/);
 assert.ok(!publicHelperError({toolStatus:1,diagnostic:'synthetic-must-not-echo'}).message.includes('synthetic-must-not-echo'));
});
test('status is read-only and incomplete state never reports initialized',async t=>{
 const base=await realpath(await mkdtemp(path.join(fixtureRoot,'tingju-signing-status-')));t.after(()=>rm(base,{recursive:true,force:true}));
 const missing=path.join(base,'missing');assert.equal((await status(missing)).initialized,false);
 const empty=path.join(base,'empty');await mkdir(empty,{mode:0o700});assert.equal((await status(empty)).initialized,false);assert.deepEqual(await readdir(empty),[]);
 for(const name of ['identity.json','certificate.pem','signing-password','tingju-signing.keychain-db']){
  const partial=path.join(base,name+'-only');await mkdir(partial,{mode:0o700});await writeFile(path.join(partial,name),'{}',{mode:0o600});await assert.rejects(status(partial),/incomplete/);assert.deepEqual(await readdir(partial),[name]);
 }
});
test('initialization refuses nonempty state before generating key material, signing refuses unknown identifiers',async t=>{
 const dir=await realpath(await mkdtemp(path.join(fixtureRoot,'tingju-signing-refusal-')));t.after(()=>rm(dir,{recursive:true,force:true}));await writeFile(path.join(dir,'do-not-replace'),'public fixture');
 await assert.rejects(initialize(dir),/not empty/);await assert.rejects(signProduct('/missing','foreign.app',dir),/Unsupported/);
});

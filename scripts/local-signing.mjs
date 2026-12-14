#!/usr/bin/env node
/** Explicit local-development identity provisioning. Importing this module has
 * no side effects; only `init` may create new signing key material. */
import {spawn} from 'node:child_process';
import {randomBytes,X509Certificate} from 'node:crypto';
import {mkdir,mkdtemp,lstat,readFile,writeFile,chmod,rm,realpath,readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const repository=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const productIdentifiers=Object.freeze(['online.tingju.desktop','online.tingju.qa']);
export const defaultDirectory=path.join(os.homedir(),'Library','Application Support','听句开发签名');
const environment={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8',...(process.env.HOME?{HOME:process.env.HOME}:{})};
function ensure(condition,message){if(!condition)throw Error(message);}
export function requirement(fingerprint,identifier){
 ensure(/^[A-F0-9]{40}$/.test(fingerprint),'Invalid public certificate fingerprint.');
 ensure(productIdentifiers.includes(identifier),'Signing is restricted to Tingju product identifiers.');
 return `certificate leaf = H"${fingerprint}" and identifier "${identifier}"`;
}
export function certificateArguments(directory){return ['req','-new','-x509','-newkey','rsa:3072','-sha256','-days','3650','-batch','-subj','/CN=Tingju Local Development Code Signing','-addext','basicConstraints=critical,CA:FALSE','-addext','keyUsage=critical,digitalSignature','-addext','extendedKeyUsage=critical,codeSigning','-keyout',path.join(directory,'private.pem'),'-out',path.join(directory,'certificate.pem'),'-passout','fd:3'];}
// Apple's legacy file-keychain importer rejects PBES2/AES PFX. This ephemeral
// standard PKCS#12 wrapper is removed after import; it is not the code-signing
// digest or the persistent keychain's encryption. No automatic weak fallback.
export function archiveArguments(directory){return ['pkcs12','-export','-inkey',path.join(directory,'private.pem'),'-in',path.join(directory,'certificate.pem'),'-out',path.join(directory,'identity.p12'),'-name','Tingju Local Development Code Signing','-keypbe','PBE-SHA1-3DES','-certpbe','PBE-SHA1-3DES','-macalg','sha1','-passin','fd:3','-passout','fd:4'];}

// Never interpolate secrets into command strings, argv, environment or errors.
// Separate pipes deliberately avoid OpenSSL's "pass:" and environment sources.
export async function privateProcess(executable,args,{input='',passwords=[],timeout=120000,spawnImpl=spawn,allowFailureJSON=false}={}){
 return new Promise((resolve,reject)=>{
  let output='',settled=false,timer,terminationError;
  const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve(output);};
  let child;
  try{child=spawnImpl(executable,args,{shell:false,env:environment,stdio:['pipe','pipe','pipe',...passwords.map(()=> 'pipe')]});}
  catch{reject(Error('Local signing tool could not start; private input was not logged.'));return;}
  const stop=()=>{try{child.kill('SIGKILL');}catch{}};
  timer=setTimeout(()=>{terminationError=Error('Local signing tool timed out; no permission bypass was applied.');stop();},timeout);
  child.stdout.on('data',chunk=>{output+=chunk.toString();if(output.length>1024*1024){terminationError=Error('Unexpected signing-tool output.');stop();}});
  child.stderr.on('data',()=>{});
  child.once('error',()=>finish(Error('Local signing tool failed to start; private input was not logged.')));
  child.once('close',code=>finish(terminationError||(code===0||allowFailureJSON?undefined:Error('Local signing tool failed; no trust or ACL bypass was applied.'))));
  for(const stream of [child.stdin,...passwords.map((_,i)=>child.stdio[i+3])])stream.on('error',()=>{});
  child.stdin.end(input);
  passwords.forEach((password,i)=>child.stdio[i+3].end(password+'\n'));
 });
}

async function verifyDirectory(directory,{create=false}={}){
 const destination=path.resolve(directory);
 ensure(destination!==repository&&!destination.startsWith(repository+path.sep),'Signing material must be outside the repository.');
 // No symbolic-link component may redirect private signing state unexpectedly.
 let cursor=destination;
 while(cursor!==path.dirname(cursor)){
  try{ensure(!(await lstat(cursor)).isSymbolicLink(),'Signing directory may not traverse symbolic links.');}
  catch(error){if(error.code!=='ENOENT')throw error;}cursor=path.dirname(cursor);
 }
 if(create)await mkdir(destination,{recursive:true,mode:0o700});
 const info=await lstat(destination);
 ensure(info.isDirectory()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&(info.mode&0o777)===0o700,'Signing directory must be owned by this user with permissions 0700.');
 return destination;
}
async function privateMetadata(file){
 const info=await lstat(file);ensure(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&(info.mode&0o777)===0o600&&info.nlink===1,'Signing state must be private, regular, non-linked files.');
 return info;
}
async function privateFile(file){const info=await privateMetadata(file);ensure(info.size<1024*1024,'Signing state file is too large.');return readFile(file);}
async function writePrivate(file,bytes){await writeFile(file,bytes,{mode:0o600,flag:'wx'});await chmod(file,0o600);}
async function locked(directory,work){
 const lock=path.join(directory,'.operation-lock');
 try{await mkdir(lock,{mode:0o700});}catch{throw Error('A signing operation is active or an earlier operation was interrupted; inspect the signing directory before retrying.');}
 try{return await work();}finally{await rm(lock,{recursive:true,force:true});}
}
async function helper(directory){
 const source=path.join(repository,'scripts','LocalSigningKeychain.swift');
 // No executable cache from the writable project is allowed to receive secrets.
 const scratch=await mkdtemp(path.join(directory,'.operation-lock','helper-')),binary=path.join(scratch,'LocalSigningKeychain');
 const cache=path.join(repository,'work','swift-module-cache');await mkdir(cache,{recursive:true});
 await privateProcess('/usr/bin/swiftc',['-parse-as-library','-swift-version','5','-O','-module-cache-path',cache,'-framework','Security',source,'-o',binary]);
 await chmod(binary,0o700);const info=await lstat(binary);ensure(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&(info.mode&0o777)===0o700,'Compiled signing helper is not private.');
 return binary;
}
class LocalSigningError extends Error {}
const securitySteps=new Set(['Reading keychain search list','Reading keychain path','Reading signing certificate','Disabling helper keychain UI','Creating private signing keychain','Opening private signing keychain','Unlocking private signing keychain','Locking private signing keychain','Identifying system codesign','Creating restricted signing-key access','Importing new signing identity','Setting private signing auto-lock','Inspecting new signing-key access','Inspecting new encryption access','Restricting new encryption access']);
const codesignDiagnostics=new Set(['errSecInternalComponent','errSecInteractionNotAllowed','errSecAuthFailed','CSSMERR_TP_NOT_TRUSTED','CSSMERR_TP_INVALID_ANCHOR_CERT','no identity found','The specified item could not be found in the keychain','User interaction is not allowed','unable to build chain to self-signed root','invalid destination for symbolic link in bundle','does not satisfy its designated Requirement','code object is not signed at all','unclassified-codesign-error']);
export function publicHelperError(response){
 if(Number.isInteger(response?.toolStatus)&&response.toolStatus>=0&&response.toolStatus<=255&&codesignDiagnostics.has(response?.diagnostic)){
  const setup=['no identity found','CSSMERR_TP_NOT_TRUSTED','CSSMERR_TP_INVALID_ANCHOR_CERT','unable to build chain to self-signed root'].includes(response.diagnostic)?' An existing self-signed identity may require the reviewed, user-only codesign/codeSign trust setup in scripts/LOCAL_SIGNING.md; initialization never installs trust automatically.':'';
  return new LocalSigningError(`Code signing failed (exit ${response.toolStatus}; ${response.diagnostic}). No trust or ACL bypass was applied.${setup}`);
 }
 return new LocalSigningError(Number.isInteger(response?.status)&&response.status>=-2147483648&&response.status<=2147483647&&securitySteps.has(response?.step)?`Local signing stopped: ${response.step} (OSStatus ${response.status}). Existing data-keychain policies were not changed.`:'Private signing operation failed. No data-keychain policy or system trust was changed.');
}
async function helperRequest(request){
 const binary=await helper(request.directory);let response;
 try{
  // Signing and strict verification each allow 120 s; leave 60 s for cleanup.
  response=JSON.parse(await privateProcess(binary,[],{input:JSON.stringify(request),timeout:300000,allowFailureJSON:true}));
  if(response?.ok!==true)throw publicHelperError(response);return response;
 }catch(error){
  // This lock operation needs no password and touches only our named new chain.
  try{await privateMetadata(path.join(request.directory,'tingju-signing.keychain-db'));const locked=JSON.parse(await privateProcess(binary,[],{input:JSON.stringify({operation:'lock',directory:request.directory}),timeout:15000,allowFailureJSON:true}));ensure(locked.ok===true,'Lock-back failed.');}
  catch(cleanup){if(cleanup.code!=='ENOENT')throw new LocalSigningError((error instanceof LocalSigningError?error.message:'Local signing failed.')+' Lock-back could not be confirmed; inspect the dedicated signing keychain.');}
  throw error instanceof LocalSigningError?error:new LocalSigningError('Private signing operation failed. No data-keychain policy or system trust was changed.');
 }
}
async function loadIdentity(directory){
 const manifest=JSON.parse((await privateFile(path.join(directory,'identity.json'))).toString());
 ensure(manifest.schemaVersion===1&&manifest.purpose==='tingju-local-development'&&/^[A-F0-9]{40}$/.test(manifest.fingerprint),'Signing identity metadata is invalid.');
 const certificate=await privateFile(path.join(directory,'certificate.pem'));
 ensure(new X509Certificate(certificate).fingerprint.replaceAll(':','')===manifest.fingerprint,'Stored certificate does not match the pinned identity.');
 await privateMetadata(path.join(directory,'signing-password'));await privateMetadata(path.join(directory,'tingju-signing.keychain-db'));
 return manifest;
}

export async function initialize(directory=defaultDirectory){
 ensure(process.platform==='darwin','Local signing requires macOS.');directory=await verifyDirectory(directory,{create:true});
 return locked(directory,async()=>{
  ensure((await readdir(directory)).every(name=>name==='.operation-lock'),'Signing directory is not empty; refusing identity rotation or replacement.');
  const password=randomBytes(32).toString('hex'),temporary=path.join(directory,'initializing');
  await mkdir(temporary,{mode:0o700});
  try{
   await writePrivate(path.join(directory,'signing-password'),password+'\n');
   for(const name of ['private.pem','certificate.pem','identity.p12'])await writePrivate(path.join(temporary,name),'');
   await privateProcess('/usr/bin/openssl',certificateArguments(temporary),{passwords:[password]});
   await chmod(path.join(temporary,'private.pem'),0o600);await chmod(path.join(temporary,'certificate.pem'),0o600);
   await privateProcess('/usr/bin/openssl',archiveArguments(temporary),{passwords:[password,password]});
   await chmod(path.join(temporary,'identity.p12'),0o600);
   const certificate=await readFile(path.join(temporary,'certificate.pem')),fingerprint=new X509Certificate(certificate).fingerprint.replaceAll(':','');
   const imported=await helperRequest({operation:'initialize',directory,password});
   ensure(imported.fingerprint===fingerprint,'Imported certificate did not match the generated public identity.');
   await writePrivate(path.join(directory,'certificate.pem'),certificate);
   const manifest={schemaVersion:1,purpose:'tingju-local-development',fingerprint,createdAt:new Date().toISOString(),identifiers:productIdentifiers,trust:'certificate-pinned; no system trust installed'};
   await writePrivate(path.join(directory,'identity.json'),JSON.stringify(manifest,null,2)+'\n');
   return {ok:true,directory,fingerprint,created:true};
  }finally{
   // Temporary PEM is encrypted; P12 is also encrypted. Neither enters a build.
   await rm(temporary,{recursive:true,force:true});
  }
 });
}
export async function signProduct(target,identifier,directory=defaultDirectory){
 ensure(process.platform==='darwin','Local signing requires macOS.');ensure(productIdentifiers.includes(identifier),'Unsupported product identifier.');
 directory=await verifyDirectory(directory);target=await realpath(target);
 ensure(['听句.app','听句测试.app','Tingju'].includes(path.basename(target)),'Only Tingju product artifacts may be signed.');
 return locked(directory,async()=>{
  const identity=await loadIdentity(directory),password=(await privateFile(path.join(directory,'signing-password'))).toString().trim();
  ensure(/^[a-f0-9]{64}$/.test(password),'Signing password file is invalid.');
  await helperRequest({operation:'sign',directory,password,target,identifier,fingerprint:identity.fingerprint});
  return {ok:true,target,identifier,fingerprint:identity.fingerprint,requirement:requirement(identity.fingerprint,identifier)};
 });
}
export async function inspectIdentity(directory=defaultDirectory){
 directory=await verifyDirectory(directory);
 return locked(directory,async()=>{
  const identity=await loadIdentity(directory),password=(await privateFile(path.join(directory,'signing-password'))).toString().trim();
  ensure(/^[a-f0-9]{64}$/.test(password),'Signing password file is invalid.');
  return helperRequest({operation:'inspect',directory,password,fingerprint:identity.fingerprint});
 });
}
export async function status(directory=defaultDirectory){
 directory=path.resolve(directory);
 try{await lstat(directory);}catch(error){if(error.code==='ENOENT')return {initialized:false,directory};throw Error('Signing directory cannot be inspected.');}
 try{
  directory=await verifyDirectory(directory);if((await readdir(directory)).length===0)return {initialized:false,directory};
  const identity=await loadIdentity(directory);return {initialized:true,directory,fingerprint:identity.fingerprint,identifiers:productIdentifiers};
 }catch{throw Error('Signing state is missing, incomplete or not private; it was not changed.');}
}
function parseArguments(args){
 const values=[...args],operation=values.shift()||'status';let directory=defaultDirectory,identifier,target;
 while(values.length){const value=values.shift();if(value==='--directory')directory=values.shift();else if(value==='--identifier')identifier=values.shift();else if(!target)target=value;else throw Error('Unexpected signing arguments.');}
 ensure(directory&&['status','init','sign'].includes(operation),'Usage: local-signing.mjs status|init|sign [target] [--identifier online.tingju.desktop|online.tingju.qa] [--directory private-directory]');
 ensure(operation==='sign'?!!target&&!!identifier:!target&&!identifier,'Invalid signing arguments.');return {operation,directory,identifier,target};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const args=parseArguments(process.argv.slice(2));const result=args.operation==='init'?await initialize(args.directory):args.operation==='sign'?await signProduct(args.target,args.identifier,args.directory):await status(args.directory);process.stdout.write(JSON.stringify(result,null,2)+'\n');}
 catch(error){process.stderr.write((error instanceof LocalSigningError?error.message:'Local signing stopped. Private input was not logged; no data-keychain ACL or system trust was changed. Review private signing state and command arguments.')+'\n');process.exitCode=1;}
}

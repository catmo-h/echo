import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const root=resolve(import.meta.dirname,'..'),work=join(root,'work/native-session-restart');mkdirSync(work,{recursive:true});
const temporary=mkdtempSync(join(work,'case-')),binary=join(temporary,'checks'),fixture=join(temporary,'fixture');
try {
 const compile=spawnSync('/usr/bin/swiftc',['-swift-version','5','-module-cache-path',join(root,'work/swift-module-cache'),'-framework','AppKit','-framework','WebKit','-framework','Security','-framework','CFNetwork',join(root,'native/Security.swift'),join(root,'native/BackendRPC.swift'),join(root,'native/ChromeLogin.swift'),join(root,'tests/NativeSessionRestartChecks.swift'),'-o',binary],{encoding:'utf8',timeout:120000});
 if(compile.status!==0)throw new Error(compile.stderr||'Session restart fixture compilation failed');
 for(const stage of ['save','restore','logout','afterLogout']){
  const run=spawnSync(binary,[stage,fixture],{encoding:'utf8',timeout:20000});
  if(run.status!==0)throw new Error(run.stderr||`Session restart fixture failed at ${stage}`);
  process.stdout.write(run.stdout);
 }
}finally{rmSync(temporary,{recursive:true,force:true});}

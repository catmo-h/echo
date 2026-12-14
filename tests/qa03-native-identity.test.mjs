import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';

// Compiles only the source-string fixture into a disposable test directory. No
// browser, live media, account, network, or native window is accessed.
mkdirSync(path.resolve('work/qa-seven'),{recursive:true});
const directory=mkdtempSync(path.resolve('work/qa-seven/qa03-fixture-'));
after(()=>rmSync(directory,{recursive:true,force:true}));
const fixture=path.join(directory,'scripts');
const compiled=spawnSync('/usr/bin/swiftc',['-swift-version','5','-module-cache-path',path.resolve('work/swift-module-cache'),path.resolve('native/BridgeScripts.swift'),path.resolve('tests/NativeBridgeFixtures.swift'),'-o',fixture],{encoding:'utf8'});
assert.equal(compiled.status,0,compiled.stderr);
const result=spawnSync(fixture,[],{encoding:'utf8'});assert.equal(result.status,0);
const scripts=JSON.parse(result.stdout);
function context(){
 const video={readyState:4,duration:10,currentTime:1,paused:true,seeking:false,playbackRate:1,
  playCalls:0,async play(){this.playCalls++;this.paused=false;},pause(){this.paused=true;},addEventListener(){},removeEventListener(){}};
 const player={querySelector:()=>video,getVideoData:()=>({video_id:'newVideo123'}),classList:{contains:()=>false}};
 const document={title:'Fixture',querySelector:s=>s==='#movie_player'?player:s==='video'?video:null,addEventListener(){},removeEventListener(){}};
 const window={};window.top=window;
 return {video,context:vm.createContext({window,document,URL,location:{href:'https://www.youtube.com/watch?v=newVideo123'},setTimeout,clearTimeout})};
}
for(const command of [{type:'play'},{type:'rate',rate:.5},{type:'seek',time:2,play:false}])test(`native ${command.type} rejects a stale expected video identity`,async()=>{
 const env=context();env.context.command=command;
 await assert.rejects(vm.runInContext(`(async (command,seekToken,expectedVideoID)=>{${scripts.command}\n})(command,'test-token','oldVideo123')`,env.context),/视频.*切换/);
 assert.equal(env.video.playCalls,0);assert.equal(env.video.playbackRate,1);
});

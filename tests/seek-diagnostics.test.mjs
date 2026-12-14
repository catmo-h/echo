import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

const root=path.resolve(import.meta.dirname,'..');
const parent=path.join(root,'work/seek-diagnostics-tests');mkdirSync(parent,{recursive:true});
const directory=mkdtempSync(path.join(parent,'run-'));
after(()=>rmSync(directory,{recursive:true,force:true}));
const token='12345678-1234-4123-8123-123456789ABC';
const otherToken='ABCDEF12-1234-4123-8123-123456789ABC';
function method(source,signature){
 const start=source.indexOf(signature);assert.notEqual(start,-1);
 const opening=source.indexOf('{',start);let level=1,index=opening+1;
 for(;index<source.length&&level;index++){if(source[index]==='{')level++;else if(source[index]==='}')level--;}
 assert.equal(level,0);return source.slice(start,index);
}
const nativeExecute=method(readFileSync(path.join(root,'native/main.swift'),'utf8'),'private func executePlayer(');
const swift=String.raw`
import Foundation
enum ScriptWorld { case page }
final class FakeWebView {
 var url=URL(string:"https://www.youtube.com/watch?v=newVideo123")
 var calls=0
 func callAsyncJavaScript(_ script:String,arguments:[String:Any],in frame:Any?,in world:ScriptWorld,completionHandler:@escaping(Result<Any,Error>)->Void){calls += 1;completionHandler(.success(NSNull()))}
}
final class FakeSpeech { var stops=0;func stop(){stops += 1} }
final class NativeCommandHarness {
 let speech=FakeSpeech()
 let youtube=FakeWebView()
 var current:String?="newVideo123",replies=0
 func currentVideoKey()->String? {current}
 func reply(_ id:String,result:Any=NSNull(),error:String?=nil){replies += 1}
 func captureSeekTimeout(_ token:String){}
 ${nativeExecute}
 func run(_ command:[String:Any],expected:String?) throws {try executePlayer(command,id:"fixture",expectedVideoID:expected)}
}
@main struct Checks {
 static func require(_ condition:Bool,_ message:String) {
  if !condition { print("FAIL: " + message);exit(1) }
 }
 static func main() throws {
  let token="12345678-1234-4123-8123-123456789ABC"
  if CommandLine.arguments[1] == "scripts" {
   print(jsonString(["command":playerCommandScript,"take":takeSeekTimeoutSnapshotScript(token),"takeOther":takeSeekTimeoutSnapshotScript("ABCDEF12-1234-4123-8123-123456789ABC")]));return
  }
  let root=URL(fileURLWithPath:CommandLine.arguments[1]),fm=FileManager.default
  let native=NativeCommandHarness()
  try native.run(["type":"pause","cancelSeek":true],expected:"oldVideo123")
  require(native.youtube.calls == 0 && native.replies == 1,"old frontend identity cannot pause a newer native page")
  try native.run(["type":"pause"],expected:"oldVideo123")
  require(native.youtube.calls == 0 && native.replies == 2,"ordinary pause bound to an old video cannot pause a newer page")
  try native.run(["type":"pause","cancelSeek":true],expected:"newVideo123")
  require(native.youtube.calls == 1,"matching cancellation reaches the page")
  try native.run(["type":"pause","cancelSeek":true],expected:nil)
  require(native.youtube.calls == 1,"cancellation requires an expected video identity")
  let invalidCommands:[[String:Any]]=[["type":"pause","cancelSeek":1],["type":"play","cancelSeek":true]]
  for invalidCommand in invalidCommands {
   var rejected=false;do {try native.run(invalidCommand,expected:"newVideo123")}catch{rejected=true}
   require(rejected && native.youtube.calls == 1,"cancel flag must be a boolean on pause only")
  }
  try native.run(["type":"pause"],expected:"newVideo123")
  require(native.youtube.calls == 2 && native.speech.stops == 0,"pausing video must not cancel the pronunciation that follows its pause receipt")
  try native.run(["type":"play"],expected:"newVideo123")
  require(native.youtube.calls == 3 && native.speech.stops == 1,"starting original audio stops pronunciation")
  try native.run(["type":"seek","time":2.0,"play":true],expected:"newVideo123")
  require(native.youtube.calls == 4 && native.speech.stops == 2,"seeking to another sentence stops pronunciation before dispatch")
  try native.run(["type":"rate","rate":1.0],expected:"newVideo123")
  require(native.youtube.calls == 5 && native.speech.stops == 2,"rate bookkeeping does not stop pronunciation")
  var stalePlayRejected=false;do {try native.run(["type":"play"],expected:"oldVideo123")}catch{stalePlayRejected=true}
  require(stalePlayRejected && native.youtube.calls == 5 && native.speech.stops == 2,"rejected stale playback must not stop current speech")
  let values:[String:Any]=["provider":"youtube","target":10.5,"currentTime":10.5,"duration":120.0,"readyState":1,"networkState":2,"seeking":true,"paused":true,"seekable":[[0.0,120.0]],"buffered":[[0.0,5.0]],"sawSeeking":true,"sawSeeked":false,"elapsedMs":15001.0,"sameVideo":true,"sameIdentity":true]
  func snapshot(_ values:[String:Any]) -> [String:Any] { ["seekToken":token,"diagnostic":values] }
  let valid=snapshot(values)
  require(validatedSeekTimeoutDiagnostic(valid,expectedToken:token) != nil,"valid snapshot")
  require(validatedSeekTimeoutDiagnostic(valid,expectedToken:"invalid token") == nil,"invalid expected UUID")
  require(validatedSeekTimeoutDiagnostic(valid,expectedToken:"ABCDEF12-1234-4123-8123-123456789ABC") == nil,"mismatched token")
  var outer=valid;outer["url"]="https://private.invalid/?credential=synthetic-secret"
  require(validatedSeekTimeoutDiagnostic(outer,expectedToken:token) == nil,"unknown outer key")
  let invalid:[(String,Any)]=[
   ("provider","youtube synthetic-secret"),("target",-1.0),("target",604801.0),("target",true),
   ("currentTime",Double.nan),("duration",Double.infinity),("readyState",1.5),("networkState",4),
   ("elapsedMs",86400001.0),("paused",1),("sameVideo","true"),("buffered",[[0.0,1.0,2.0]]),
   ("buffered",[[2.0,1.0]]),("buffered",[[0.0,3.0],[2.0,4.0]]),
   ("seekable",Array(repeating:[0.0,1.0],count:9)),("seekable",[[0.0,Double.nan]]),
   ("title","synthetic-secret"),("error","https://private.invalid/")
  ]
  for (key,value) in invalid {
   var bad=values;bad[key]=value
   require(validatedSeekTimeoutDiagnostic(snapshot(bad),expectedToken:token) == nil,"reject malformed or unlisted field " + key)
  }
  var missing=values;missing.removeValue(forKey:"target")
  require(validatedSeekTimeoutDiagnostic(snapshot(missing),expectedToken:token) == nil,"missing measurement")
  var unknown=values;unknown["currentTime"]=NSNull();unknown["duration"]=NSNull()
  require(validatedSeekTimeoutDiagnostic(snapshot(unknown),expectedToken:token) != nil,"explicit unknown media values")
  var bili=values;bili["provider"]="bilibili"
  require(validatedSeekTimeoutDiagnostic(snapshot(bili),expectedToken:token) != nil,"second supported provider")
  func folder(_ name:String) throws -> URL {let url=root.appendingPathComponent(name);try fm.createDirectory(at:url,withIntermediateDirectories:true);return url}
  let invalidFolder=try folder("invalid")
  require(!recordSeekTimeoutDiagnostic(outer,expectedToken:token,dataDirectory:invalidFolder),"reject invalid log input")
  require(!fm.fileExists(atPath:invalidFolder.appendingPathComponent("diagnostics").path),"invalid input creates no directory")
  let logs=try folder("valid")
  require(recordSeekTimeoutDiagnostic(valid,expectedToken:token,dataDirectory:logs),"append valid diagnostic")
  let log=logs.appendingPathComponent("diagnostics/seek-timeouts.jsonl")
  let first=try Data(contentsOf:log)
  let parsed=try JSONSerialization.jsonObject(with:first) as! [String:Any]
  require(parsed["seekToken"] as? String == token && parsed["provider"] as? String == "youtube","stored whitelist")
  let text=String(decoding:first,as:UTF8.self)
  require(!text.contains("synthetic-secret") && !text.contains("https") && !text.contains("title"),"no arbitrary remote text")
  let attributes=try fm.attributesOfItem(atPath:log.path)
  require((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600,"new diagnostic file is private")
  let over=Data(repeating:120,count:128*1024-first.count+1);try over.write(to:log)
  require(!recordSeekTimeoutDiagnostic(valid,expectedToken:token,dataDirectory:logs),"append cannot exceed limit")
  require(try Data(contentsOf:log) == over,"full file remains untouched")
  let exact=Data(repeating:120,count:128*1024-first.count);try exact.write(to:log)
  require(recordSeekTimeoutDiagnostic(valid,expectedToken:token,dataDirectory:logs),"exact final line fits")
  let full=try Data(contentsOf:log);require(full.count == 128*1024,"128KiB hard cap")
  require(!recordSeekTimeoutDiagnostic(valid,expectedToken:token,dataDirectory:logs),"full file stops appending")
  require(try Data(contentsOf:log) == full,"no file rotation or deletion")
  let sentinel=root.appendingPathComponent("sentinel");try Data("untouched".utf8).write(to:sentinel)
  let links=try folder("symlink-file"),linkFolder=links.appendingPathComponent("diagnostics")
  try fm.createDirectory(at:linkFolder,withIntermediateDirectories:false)
  try fm.createSymbolicLink(at:linkFolder.appendingPathComponent("seek-timeouts.jsonl"),withDestinationURL:sentinel)
  require(!recordSeekTimeoutDiagnostic(valid,expectedToken:token,dataDirectory:links),"do not follow file symlink")
  require(try String(contentsOf:sentinel,encoding:.utf8) == "untouched","symlink target unchanged")
  let linkedDirectory=try folder("symlink-directory"),outside=try folder("outside")
  try fm.createSymbolicLink(at:linkedDirectory.appendingPathComponent("diagnostics"),withDestinationURL:outside)
  require(!recordSeekTimeoutDiagnostic(valid,expectedToken:token,dataDirectory:linkedDirectory),"do not follow directory symlink")
  require(!fm.fileExists(atPath:outside.appendingPathComponent("seek-timeouts.jsonl").path),"no redirected log created")
  let timeout=NSError(domain:"WKErrorDomain",code:4,userInfo:["WKJavaScriptExceptionMessage":"Error: "+seekTimeoutMessage])
  require(playerScriptErrorMessage(timeout,command:"seek") == seekTimeoutMessage,"fixed timeout is allowed")
  let injected=NSError(domain:"WKErrorDomain",code:4,userInfo:["WKJavaScriptExceptionMessage":seekTimeoutMessage+" https://private.invalid/synthetic-secret"])
  let safe=playerScriptErrorMessage(injected,command:"seek")
  require(safe != seekTimeoutMessage && !safe.contains("synthetic-secret") && !safe.contains("https"),"fixed message cannot smuggle arbitrary text")
  print("Seek diagnostic native validation passed: whitelist/types/ranges/token/privacy, bounded append, exact cap and no symlink redirection.")
 }
}
`;
const source=path.join(directory,'Checks.swift'),binary=path.join(directory,'checks');writeFileSync(source,swift);
const compiled=spawnSync('/usr/bin/swiftc',['-swift-version','5','-module-cache-path',path.join(root,'work/swift-module-cache'),'-framework','Security','-framework','CFNetwork',path.join(root,'native/Security.swift'),path.join(root,'native/BridgeScripts.swift'),source,'-o',binary],{encoding:'utf8'});
assert.equal(compiled.status,0,compiled.stderr);
const emitted=spawnSync(binary,['scripts'],{encoding:'utf8'});assert.equal(emitted.status,0,emitted.stderr);
const scripts=JSON.parse(emitted.stdout);

function harness(){
 let currentTime=0,now=100,timerID=0;
 const listeners=new Map(),timers=new Map();
 const ranges=Array.from({length:10},(_,i)=>[i*10,i*10+5]);
 const timeRanges={length:ranges.length,start:i=>ranges[i][0],end:i=>ranges[i][1]};
 const video={readyState:4,networkState:2,duration:120,seeking:false,paused:true,playbackRate:1,seekable:timeRanges,buffered:timeRanges,
  get currentTime(){return currentTime;},set currentTime(value){currentTime=value;this.seeking=true;},
  pause(){this.paused=true;},async play(){this.paused=false;},
  addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},
  removeEventListener(name,fn){listeners.get(name)?.delete(fn);},emit(name){for(const fn of [...(listeners.get(name)||[])])fn();},
  finish(){this.seeking=false;this.emit('seeked');}
 };
 const player={querySelector:()=>video,getVideoData:()=>({video_id:'newVideo123',title:'Synthetic title must not enter diagnostic'}),classList:{contains:()=>false}};
 const document={querySelector:s=>s==='#movie_player'?player:s==='video'?video:null,title:'Synthetic title',addEventListener(){},removeEventListener(){}};
 const window={};window.top=window;
 const context=vm.createContext({window,document,location:{href:'https://www.youtube.com/watch?v=newVideo123&secret=synthetic-secret'},URL,console,performance:{now:()=>now},
  setTimeout(callback,delay){const id=++timerID;timers.set(id,{callback,delay});return id;},clearTimeout:id=>timers.delete(id)});
 const execute=(command,seekToken=token,expected='newVideo123')=>{context.command=command;context.seekToken=seekToken;context.expected=expected;return vm.runInContext(`(async(command,seekToken,expectedVideoID)=>{${scripts.command}\n})(command,seekToken,expected)`,context);};
 return {window,context,video,listeners,timers,execute,advance:ms=>now+=ms};
}
function clean(h){
 assert.equal(h.timers.size,0);
 for(const name of ['seeked','error'])assert.equal(h.listeners.get(name)?.size||0,0,`${name} operation listener removed`);
 assert.equal(h.listeners.get('emptied')?.size,1,'Only the media readiness lifetime listener remains');
 assert.equal(h.listeners.get('seeking')?.size,1,'Only the existing lifetime playback-control listener remains');
 assert.equal(h.window.__tingjuPlaybackControl.pendingCancel,null);
}

test('seek timeout captures one bounded numeric snapshot and consumes only its matching token',async()=>{
 const h=harness();const pending=h.execute({type:'seek',time:10,play:false});
 const rejected=assert.rejects(pending,/^Error: 视频跳转等待超时，请重试或重新加载视频。$/);
 const timer=[...h.timers.values()][0];assert.equal(timer.delay,15000,'Existing timeout is unchanged');
 h.video.emit('seeking');h.video.emit('seeked'); // A seeked while seeking=true still cannot acknowledge success.
 h.advance(15001);timer.callback();await rejected;clean(h);
 const snapshot=h.window.__tingjuSeekTimeoutSnapshot;
 assert.equal(snapshot.seekToken,token);assert.equal(snapshot.diagnostic.sawSeeking,true);assert.equal(snapshot.diagnostic.sawSeeked,true);
 assert.equal(snapshot.diagnostic.elapsedMs,15001);assert.equal(snapshot.diagnostic.seekable.length,8);assert.equal(snapshot.diagnostic.buffered.length,8);
 assert.equal(snapshot.diagnostic.sameVideo,true);assert.equal(snapshot.diagnostic.sameIdentity,true);
 assert.equal(snapshot.diagnostic.target,10);assert.equal(snapshot.diagnostic.currentTime,10);assert.equal(snapshot.diagnostic.seeking,true);
 assert.doesNotMatch(JSON.stringify(snapshot),/https|secret|title|videoId|currentSrc/i);
 h.advance(100);timer.callback();assert.equal(h.window.__tingjuSeekTimeoutSnapshot,snapshot,'Late timer cannot capture twice');
 assert.equal(vm.runInContext(scripts.takeOther,h.context),null);assert.equal(h.window.__tingjuSeekTimeoutSnapshot,snapshot);
 assert.equal(vm.runInContext(scripts.take,h.context),snapshot);assert.equal(h.window.__tingjuSeekTimeoutSnapshot,undefined);
 assert.equal(vm.runInContext(scripts.take,h.context),null);
});

test('success, cancellation and non-timeout errors leave no timeout snapshot or listeners',async()=>{
 for(const outcome of ['success','cancel','error']){
  const h=harness();const pending=h.execute({type:'seek',time:10,play:false});
  if(outcome==='success'){h.video.finish();const receipt=await pending;assert.equal(receipt.time,10);assert.equal(receipt.paused,true);}
  else {const rejected=assert.rejects(pending,outcome==='cancel'?/已取消/:/未完成/);if(outcome==='cancel')h.window.__tingjuPlaybackControl.pendingCancel();else h.video.emit('error');await rejected;}
  assert.equal(h.window.__tingjuSeekTimeoutSnapshot,undefined);clean(h);
 }
});

test('seek-only cancellation cannot pause a newer page or a previous control when no video exists',async()=>{
 const changed=harness();changed.video.paused=false;
 await changed.execute({type:'pause',cancelSeek:true},token,'oldVideo123');
 assert.equal(changed.video.paused,false,'Page changed before its next renderer tick: cancellation is a no-op');
 assert.equal(changed.window.__tingjuPlaybackControl,undefined,'Cancellation does not create a control on a newer page');
 await changed.execute({type:'pause'},token,'oldVideo123');assert.equal(changed.video.paused,false,'Ordinary pause bound to an old video cannot pause the new page');
 await changed.execute({type:'pause'},token,'newVideo123');assert.equal(changed.video.paused,true,'Matching ordinary pause still pauses the current page');
 const detached=harness();let pauses=0,disposals=0;
 detached.window.__tingjuPlaybackControl={video:{pause(){pauses++;}},dispose(){disposals++;}};
 detached.context.document.querySelector=()=>null;
 await detached.execute({type:'pause',cancelSeek:true});assert.equal(pauses,0);assert.equal(disposals,0);
 await detached.execute({type:'pause'});assert.equal(pauses,1);assert.equal(disposals,1,'Ordinary pause retains detached-control cleanup');
 const replaced=harness();const replacement=harness().video;replacement.paused=false;
 const oldControl={video:replaced.video,videoId:'newVideo123',pendingCancel(){throw Error('Must not cancel a replaced control here');}};
 replaced.window.__tingjuPlaybackControl=oldControl;
 const replacementPlayer={querySelector:()=>replacement,getVideoData:()=>({video_id:'newVideo123'}),classList:{contains:()=>false}};
 replaced.context.document.querySelector=s=>s==='#movie_player'?replacementPlayer:s==='video'?replacement:null;
 await replaced.execute({type:'pause',cancelSeek:true});assert.equal(replacement.paused,false);assert.equal(replaced.window.__tingjuPlaybackControl,oldControl,'Same URL with a replaced media node must not create or pause a new control');
 const matching=harness();const pending=matching.execute({type:'seek',time:10,play:false});
 const cancelled=assert.rejects(pending,/已取消/);
 await matching.execute({type:'pause',cancelSeek:true});await cancelled;clean(matching);
 assert.equal(matching.window.__tingjuSeekTimeoutSnapshot,undefined);
});

test('native diagnostic validation prevents arbitrary data and caps the private log without deleting it',()=>{
 const output=spawnSync(binary,[path.join(directory,'data')],{encoding:'utf8'});
 assert.equal(output.status,0,output.stdout+output.stderr);assert.match(output.stdout,/native validation passed/);
});

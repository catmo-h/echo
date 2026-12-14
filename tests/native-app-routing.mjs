import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {resolve,join} from 'node:path';

// Compile the production app-message guard with in-memory WebKit stand-ins.
// A remote page cannot bypass this gate by constructing its own app message.
const root=resolve(import.meta.dirname,'..'),source=readFileSync(join(root,'native/main.swift'),'utf8');
const beginning=source.indexOf('if message.name == "app" {'),end=source.indexOf('} else if message.name == "player" {',beginning);
assert.ok(beginning>0&&end>beginning);
const guard=source.slice(beginning,end)+'}';
const finishStart=source.indexOf('if webView === appView,isLocal(webView.url)'),finishEnd=source.indexOf('} else if webView === youtube',finishStart);
assert.ok(finishStart>0&&finishEnd>finishStart);
const finishGuard=source.slice(finishStart,finishEnd)+'}';
const provisionalStart=source.indexOf('if webView === appView {',source.indexOf('func webView(_ webView:WKWebView,didStartProvisionalNavigation'));
const provisionalEnd=source.indexOf('\n        else if let navigation',provisionalStart);assert.ok(provisionalStart>0&&provisionalEnd>provisionalStart);
const provisionalGuard=source.slice(provisionalStart,provisionalEnd);
assert.match(source,/appNavigation=appView\.load\(URLRequest/);
assert.match(source,/appNavigation=appView\.reload\(\)/);
const isLocal=source.match(/private func isLocal\(_ url:URL\?\) -> Bool \{[\s\S]*?\n    \}/)?.[0];
const methods=source.match(/private let appMethods:Set<String>=\[[^\n]+\]/)?.[0];
assert.ok(isLocal&&methods);
assert.match(source,/localConfig\.userContentController\.add\(self,name:"app"\)/);
assert.deepEqual([...source.matchAll(/remoteConfig\.userContentController\.add\(self,name:"([^"]+)"\)/g)].map(m=>m[1]),['player']);
const work=join(root,'work/native-app-routing');mkdirSync(work,{recursive:true});
const temporary=mkdtempSync(join(work,'case-')),file=join(temporary,'Checks.swift'),binary=join(temporary,'checks');
try{
 writeFileSync(file,`
import Foundation
final class WKWebView { var url:URL? }
final class WKNavigation {}
struct NavigationProgress { var loading=false;var error:String? }
struct WKFrameInfo { let isMainFrame:Bool; let request:URLRequest }
struct WKScriptMessage { let name:String;let webView:WKWebView;let frameInfo:WKFrameInfo;let body:Any }
final class Harness {
 let appView=WKWebView(),remoteView=WKWebView();var localPort:Int?=12345;var accepted:[String]=[]
 var appNavigation:WKNavigation?,pageLoaded=false,queuedReplies:[[String:Any]]=[],queuedEvents:[[String:Any]]=[]
 var remoteNavigation=NavigationProgress(),smokes=0,replies=0
 func deliverReply(_ value:[String:Any]) { replies+=1 }
 func emit(_ event:String,data:Any) {}
 func emitRemoteNavigation() {}
 func runSmokeIfRequested() { smokes+=1 }
 func finished(_ webView:WKWebView,_ navigation:WKNavigation?) { ${finishGuard} }
 func started(_ webView:WKWebView,_ navigation:WKNavigation?) { ${provisionalGuard} }
 ${methods}
 ${isLocal}
 func handleApp(id:String,method:String,args:[Any]){ accepted.append(method) }
 func receive(_ message:WKScriptMessage){ ${guard} }
 func send(_ method:String,view:WKWebView?=nil,frame:String="http://127.0.0.1:12345",main:Bool=true,name:String="app"){
  receive(WKScriptMessage(name:name,webView:view ?? appView,frameInfo:WKFrameInfo(isMainFrame:main,request:URLRequest(url:URL(string:frame)!)),body:["id":"synthetic","method":method,"args":[]]))
 }
}
@main struct Checks {
 static func main(){
  let h=Harness(),local=URL(string:"http://127.0.0.1:12345")!
  h.appView.url=local;h.remoteView.url=URL(string:"https://www.youtube.com/watch?v=newVideo123")!
  for method in ["resyncCaptions","undoCaptionSync","continueTranslation","rollbackCaptions","openModelSettings"] {
   let before=h.accepted.count;h.send(method);precondition(h.accepted.count==before+1 && h.accepted.last==method)
   h.send(method,view:h.remoteView);h.send(method,main:false);h.send(method,name:"player")
   for frame in ["https://www.youtube.com","https://www.bilibili.com","http://127.0.0.1:12346","https://127.0.0.1:12345","http://localhost:12345","http://user:password@127.0.0.1:12345"] { h.send(method,frame:frame) }
   h.appView.url=h.remoteView.url;h.send(method);h.appView.url=local
   h.localPort=nil;h.send(method);h.localPort=12345
   precondition(h.accepted.count==before+1,"Only the trusted local main frame may reach a subtitle mutation")
  }
  h.send("unexpectedMethod");precondition(h.accepted==["resyncCaptions","undoCaptionSync","continueTranslation","rollbackCaptions","openModelSettings"])
  let placeholder=WKNavigation(),current=WKNavigation();h.appNavigation=current;h.queuedReplies=[["id":"synthetic-pending"]]
  h.started(h.appView,placeholder)
  precondition(h.appNavigation === current && h.queuedReplies.count==1,"A delayed placeholder start cannot replace the navigation returned by the current load")
  h.finished(h.appView,placeholder);h.finished(h.appView,nil);h.finished(h.remoteView,current)
  precondition(!h.pageLoaded && h.smokes==0 && h.queuedReplies.count==1,"An old placeholder finish must not declare the current local document ready or consume its replies")
  h.finished(h.appView,current)
  precondition(h.pageLoaded && h.smokes==1 && h.replies==1 && h.queuedReplies.isEmpty)
  h.pageLoaded=false;h.appView.url=h.remoteView.url;h.finished(h.appView,current)
  precondition(!h.pageLoaded && h.smokes==1,"Only the exact local document may finish application startup")
  print("Native app routing checks passed: resync/undo require the exact local main frame and app WebView; remote views, frames, origins and unknown methods are rejected. In-memory WebKit stand-ins only.")
  print("Native document lifecycle checks passed: stale placeholder, nil and remote navigation callbacks cannot consume readiness, replies or startup smoke; current local navigation can.")
 }
}
`);
 const compile=spawnSync('/usr/bin/swiftc',['-swift-version','5','-parse-as-library','-module-cache-path',join(root,'work/swift-module-cache'),file,'-o',binary],{cwd:root,encoding:'utf8'});
 assert.equal(compile.status,0,compile.stderr||compile.stdout);
 const run=spawnSync(binary,[],{cwd:root,encoding:'utf8'});assert.equal(run.status,0,run.stderr||run.stdout);process.stdout.write(run.stdout);
}finally{rmSync(temporary,{recursive:true,force:true});}

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

// Reuse the actual Swift callback bodies with in-memory WebKit stand-ins. The
// only source substitution shortens the 30-second timer to 30ms in this fixture.
// No WebKit view, browser, cookie store, network request, or GUI is created.
function method(source,signature){
 const start=source.indexOf(signature);assert.notEqual(start,-1,signature);
 const opening=source.indexOf('{',start);let level=1,index=opening+1;
 for(;index<source.length&&level;index++){if(source[index]==='{')level++;else if(source[index]==='}')level--;}
 assert.equal(level,0);return source.slice(start,index);
}

test('native policy callbacks do not restart loads, loop UA changes, or evade cancellation deadlines',()=>{
 const source=readFileSync('native/main.swift','utf8');
 const bodies=[
  'private func applyRemoteUserAgent(',
  'private func beginRemoteNavigation(',
  'private func settleRemoteNavigation(',
  'private func reportRemoteFailure(',
  'func webView(_ webView:WKWebView,decidePolicyFor action:',
  'private func navigationFailed('
 ].map(signature=>method(source,signature)).join('\n').replaceAll('DispatchQueue.main.asyncAfter(deadline:.now()+30,execute:deadline)','DispatchQueue.main.asyncAfter(deadline:.now()+0.03,execute:deadline)');
 const swift=`
import Foundation
final class WKWebView {
 var url:URL?;var writes=0;var stops=0;private var stored:String?
 var customUserAgent:String? {get {stored ?? ""}set {stored=newValue;writes += 1}}
 func stopLoading(){stops += 1}
}
final class WKNavigation:NSObject {}
enum WKNavigationType:Int {case other = -1;case linkActivated=0;case reload=3}
enum WKNavigationActionPolicy {case allow;case cancel}
struct WKFrameInfo {var isMainFrame:Bool}
struct WKNavigationAction {var request:URLRequest;var targetFrame:WKFrameInfo?;var navigationType:WKNavigationType}
final class FakeSpeech { var stops=0;func stop(){stops += 1} }
final class Harness {
 let speech=FakeSpeech()
 let youtube=WKWebView(),appView=WKWebView()
 var appliedRemoteUserAgent:String?,safariVersion:String?="26.1"
 var remoteNavigation=RemoteNavigationProgress()
 var navigationDeadline:DispatchWorkItem?
 var navigationTickets:[WKNavigation:Int]=[:]
 var pendingRemoteURL:URL?,latestVideoURL:URL?
 var requestedVideoID:String?,latestVideoID:String?,latestCID:String?,loadingDocumentToken:String?,remoteDocumentToken:String?
 var subtitleRegistrations:[String:String]=[:]
 var localPort:Int?=12345
 var emitted=0,loads=0,fatal=0
 func isLocal(_ url:URL?)->Bool {url?.host=="127.0.0.1" && url?.port==12345}
 func traceNavigation(_ event:String,url:URL?=nil,type:Int?=nil,ticket:Int?=nil){}
 func emitRemoteNavigation(){emitted += 1}
 func presentFatal(_ text:String){fatal += 1}
 func loadRemote(_ target:URL){loads += 1;_ = beginRemoteNavigation(target)}
 ${bodies}
 func begin(_ url:URL)->Int {beginRemoteNavigation(url)}
 func apply(_ url:URL)->Bool {applyRemoteUserAgent(url)}
 func fail(_ navigation:WKNavigation,code:Int){navigationFailed(youtube,navigation:navigation,error:NSError(domain:NSURLErrorDomain,code:code))}
 func policy(_ url:URL,_ type:WKNavigationType = .other)->WKNavigationActionPolicy {
  var replies=0,answer:WKNavigationActionPolicy = .cancel
  webView(youtube,decidePolicyFor:WKNavigationAction(request:URLRequest(url:url),targetFrame:WKFrameInfo(isMainFrame:true),navigationType:type)){value in replies += 1;answer=value}
  precondition(replies == 1,"Every policy callback must decide exactly once");return answer
 }
}
@main struct Checks {
 static func spin(_ predicate:()->Bool)->Bool {let end=Date().addingTimeInterval(1);while !predicate() && Date()<end {RunLoop.current.run(until:Date().addingTimeInterval(0.005))};return predicate()}
 static func main(){
 let yt=URL(string:"https://www.youtube.com/")!,bili=URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=2")!
 do {
  let h=Harness();let ticket=h.begin(bili)
  precondition(h.speech.stops == 1,"Beginning remote navigation cancels pronunciation")
  for _ in 0..<100 {precondition(h.policy(yt) == .cancel);precondition(h.policy(bili) == .allow)}
  precondition(h.remoteNavigation.token == ticket && h.loads == 0 && h.youtube.writes == 1 && h.speech.stops == 1,"Policy repeats must not repeatedly stop or restart speech")
  precondition(h.pendingRemoteURL == bili)
  precondition(spin{!h.remoteNavigation.loading});precondition(h.remoteNavigation.error != nil && h.youtube.stops == 1 && h.remoteNavigation.token == ticket)
 }
 do {
  let h=Harness();for _ in 0..<100 {precondition(!h.apply(yt))};precondition(h.youtube.writes == 0)
  precondition(h.apply(bili));for _ in 0..<100 {precondition(!h.apply(bili))}
  precondition(h.apply(yt));for _ in 0..<100 {precondition(!h.apply(yt))};precondition(h.youtube.writes == 2 && h.speech.stops == 0,"User-agent bookkeeping alone does not cancel speech")
 }
 do {
  let h=Harness();let ticket=h.begin(bili),navigation=WKNavigation();h.navigationTickets[navigation]=ticket
  h.fail(navigation,code:NSURLErrorCancelled)
  precondition(h.remoteNavigation.loading && h.remoteNavigation.token == ticket && h.navigationDeadline != nil)
  precondition(spin{!h.remoteNavigation.loading});precondition(h.youtube.stops == 1 && h.remoteNavigation.error != nil)
 }
 do {
  let h=Harness();let old=h.begin(yt),navigation=WKNavigation();h.navigationTickets[navigation]=old
  let current=h.begin(bili);h.fail(navigation,code:NSURLErrorNotConnectedToInternet)
  precondition(h.speech.stops == 2,"Each new navigation invalidates its preceding speech")
  precondition(h.remoteNavigation.loading && h.remoteNavigation.token == current && h.remoteNavigation.error == nil)
  precondition(h.policy(yt,.linkActivated) == .allow,"Explicit user navigation stays possible")
  precondition(h.remoteNavigation.token == current && h.loads == 0)
  precondition(spin{!h.remoteNavigation.loading});precondition(h.youtube.stops == 1)
 }
 print("QA03 navigation callbacks passed: 4 scenarios; actual Swift method bodies, synthetic WebKit surfaces, compressed timer only.")
 }
}
`;
 mkdirSync('work/qa-seven',{recursive:true});const dir=mkdtempSync(path.resolve('work/qa-seven/qa03-navigation-'));
 try{
  const file=path.join(dir,'fixture.swift'),binary=path.join(dir,'fixture');writeFileSync(file,swift);
  const compile=spawnSync('/usr/bin/swiftc',['-swift-version','5','-module-cache-path',path.resolve('work/swift-module-cache'),'-framework','Security','-framework','CFNetwork',path.resolve('native/Security.swift'),file,'-o',binary],{encoding:'utf8'});
  assert.equal(compile.status,0,compile.stderr);
  const run=spawnSync(binary,[],{encoding:'utf8',timeout:10000});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/4 scenarios/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

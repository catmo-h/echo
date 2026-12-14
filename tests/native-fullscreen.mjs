import assert from 'node:assert/strict';
import {readFileSync,mkdirSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawnSync} from 'node:child_process';

// Exercise the production full-screen methods against real AppKit/WebKit objects.
// No network navigation, account cookies, or application data is accessed.
const root=resolve(import.meta.dirname,'..'),source=readFileSync(join(root,'native/main.swift'),'utf8');
const start=source.indexOf('    private func setVideoFullscreen('),end=source.indexOf('    private func currentVideoKey()',start);
assert.ok(start>0&&end>start);
const methods=source.slice(start,end).replaceAll('private func','func');
const work=join(root,'work/native-fullscreen');mkdirSync(work,{recursive:true});
const temporary=mkdtempSync(join(work,'case-')),file=join(temporary,'Checks.swift'),binary=join(temporary,'checks');
try {
 writeFileSync(file,`
import AppKit
import WebKit
final class FlippedView:NSView { override var isFlipped:Bool { true } }
final class VideoFullscreenWindow:NSWindow {
 override var canBecomeKey:Bool { true }
 override var canBecomeMain:Bool { true }
 // Keep this harness invisible while testing actual view reparenting and layout.
 override func makeKeyAndOrderFront(_ sender:Any?) { if ProcessInfo.processInfo.environment["ECHO_FULLSCREEN_LIVE"] == "1" { super.makeKeyAndOrderFront(sender) } }
}
final class PlayerSink:NSObject,WKScriptMessageHandler { func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {} }
final class Harness:NSObject {
 let window=NSWindow(contentRect:NSRect(x:0,y:0,width:1200,height:800),styleMask:[.titled,.closable],backing:.buffered,defer:false)
 let container=FlippedView(frame:NSRect(x:0,y:0,width:1200,height:800))
 let youtube:WKWebView={ let config=WKWebViewConfiguration();config.websiteDataStore = .nonPersistent();config.mediaTypesRequiringUserActionForPlayback=[];config.userContentController.add(PlayerSink(),name:"player");config.userContentController.addUserScript(WKUserScript(source:remotePlayerScript,injectionTime:.atDocumentEnd,forMainFrameOnly:true));return WKWebView(frame:NSRect(x:0,y:0,width:640,height:360),configuration:config) }()
 let youtubeClip=FlippedView(frame:NSRect(x:80,y:90,width:640,height:360))
 var fullscreenWindow:VideoFullscreenWindow?
 var fullscreenCaption:[String:Any]?
 let fullscreenOriginal=NSTextField(wrappingLabelWithString:"")
 let fullscreenTranslation=NSTextField(wrappingLabelWithString:"")
 var fullscreenLabels:NSStackView?
 var fullscreenMode="both"
 var fullscreenKeyMonitor:Any?
 var previousPresentation:NSApplication.PresentationOptions=[]
 var browserBounds:[String:Any]?=["x":80.0,"y":90.0,"width":640.0,"height":360.0,"visible":true]
 var emitted:[[String:Any]]=[]
 func emit(_ event:String,data:[String:Any]) { emitted.append(data) }
 var key="tencent:abc123def45"
 func currentVideoKey()->String? { key }
 ${methods}
 var liveAttempts=0
 func runLive() {
  key="tencent:o3013za7cse";browserBounds=["x":0.0,"y":0.0,"width":1000.0,"height":700.0,"visible":true];youtubeClip.frame=NSRect(x:0,y:0,width:1000,height:700);youtube.frame=youtubeClip.bounds;youtubeClip.wantsLayer=true;window.contentView=container;container.addSubview(youtubeClip);youtubeClip.addSubview(youtube)
  window.center();window.makeKeyAndOrderFront(nil);NSApp.activate(ignoringOtherApps:true);youtube.customUserAgent=navigationUserAgent(URL(string:"https://v.qq.com/x/page/o3013za7cse.html"),safariVersion:installedSafariVersion());youtube.load(URLRequest(url:URL(string:"https://v.qq.com/x/page/o3013za7cse.html")!));liveTick()
 }
 func liveTick() {
  liveAttempts+=1
  youtube.evaluateJavaScript("(() => {const c="+platformContextScript+";if(c.video&&c.matches&&!c.advertisement){if(c.video.paused)c.video.play().catch(e=>window.__testPlayError=e.name);}return {ready:c.video?.readyState??0,network:c.video?.networkState,error:c.video?.error?.code??null,playError:window.__testPlayError??null,time:c.video?.currentTime??0,duration:Number.isFinite(c.video?.duration)?c.video.duration:0}})()") { [self] result,error in
   let state=result as? [String:Any] ?? [:]
   if (state["ready"] as? Int ?? 0)>=3 {
    youtube.callAsyncJavaScript(playerCommandScript,arguments:["command":["type":"seek","time":10,"play":false],"seekToken":UUID().uuidString,"expectedVideoID":key],in:nil,in:.page) { [self] result in
     guard case .success=result else { print("Initial real-media seek failed");exit(8) };liveTransitions()
    };return
   }
   if liveAttempts>=20 { print("Live Tencent unavailable: "+jsonString(state));exit(2) }
   DispatchQueue.main.asyncAfter(deadline:.now()+3){self.liveTick()}
  }
 }
 func liveTransitions() {
  let query="(() => {const c="+platformContextScript+";c.video.pause();return {time:c.video.currentTime,paused:c.video.paused,url:location.href}})()"
  youtube.evaluateJavaScript(query) { [self] result,error in
   guard let before=result as? [String:Any],let time=before["time"] as? Double else { exit(3) }
   let view=youtube,frame=youtubeClip.frame
   fullscreenCaption=["videoId":key,"original":"Live player caption overlay test","translation":"真实播放器全屏测试","mode":"both"]
   setVideoFullscreen(true)
   let readQuery=query.replacingOccurrences(of:"c.video.pause();",with:"")
   youtube.evaluateJavaScript(readQuery) { [self] result,error in
    guard let during=result as? [String:Any],let current=during["time"] as? Double,abs(current-time)<0.05,during["paused"] as? Bool == true else { exit(4) }
    precondition(youtube === view && !fullscreenOriginal.isHidden && !fullscreenTranslation.isHidden,"Live overlay is not visible on same media WebView")
    let replay=NSButton();replay.identifier=NSUserInterfaceItemIdentifier("replay");fullscreenAction(replay)
    precondition(emitted.last?["action"] as? String == "replay")
    youtube.callAsyncJavaScript(playerCommandScript,arguments:["command":["type":"seek","time":0.5,"play":true],"seekToken":UUID().uuidString,"expectedVideoID":key],in:nil,in:.page) { [self] result in
     guard case .success(let value)=result,let receipt=value as? [String:Any] else { print("Real replay seek failed");exit(6) }
     youtube.evaluateJavaScript(query) { [self] result,error in
      guard let replayed=result as? [String:Any],let replayTime=replayed["time"] as? Double,abs(replayTime-0.5)<0.15 else { print("Replay time differs from selected sentence start");exit(7) }
      setVideoFullscreen(false)
      youtube.evaluateJavaScript(readQuery) { [self] result,error in
       guard let after=result as? [String:Any],let current=after["time"] as? Double,abs(current-replayTime)<0.05,after["paused"] as? Bool == true else { exit(5) }
       precondition(youtube === view && youtubeClip.frame == frame && after["url"] as? String == before["url"] as? String,"Live exit changed media view, clipping, or URL")
       print(jsonString(["verified":true,"before":before,"during":during,"replayReceipt":receipt,"replayed":replayed,"after":after,"sameWebView":true,"sameClipFrame":true,"overlayOriginal":fullscreenOriginal.stringValue,"overlayTranslation":fullscreenTranslation.stringValue]))
       NSApp.terminate(nil)
      }
     }
    }
   }
  }
 }
 func run() {
  window.contentView=container;container.addSubview(youtubeClip);youtubeClip.addSubview(youtube)
  fullscreenCaption=["videoId":"tencent:abc123def45","original":"こんにちは。","translation":"你好。","mode":"both"]
  let view=youtube,clip=youtubeClip,before=youtubeClip.frame,presentation=NSApp.presentationOptions
  setVideoFullscreen(true)
  precondition(fullscreenWindow != nil && youtube === view && youtubeClip === clip)
  precondition(youtubeClip.superview === fullscreenWindow?.contentView)
  precondition(!fullscreenOriginal.isHidden && !fullscreenTranslation.isHidden)
  precondition(fullscreenOriginal.stringValue == "こんにちは。" && fullscreenTranslation.stringValue == "你好。")
  let button=NSButton();button.identifier=NSUserInterfaceItemIdentifier("chinese");fullscreenAction(button)
  precondition(fullscreenOriginal.isHidden && !fullscreenTranslation.isHidden && emitted.last?["mode"] as? String == "chinese")
  button.identifier=NSUserInterfaceItemIdentifier("hidden");fullscreenAction(button);precondition(fullscreenLabels?.isHidden == true)
  button.identifier=NSUserInterfaceItemIdentifier("replay");fullscreenAction(button);precondition(emitted.last?["action"] as? String == "replay")
  fullscreenCaption?["videoId"]="otherVideo1";fullscreenMode="both";updateFullscreenCaption();precondition(fullscreenLabels?.isHidden == true)
  setVideoFullscreen(false)
  precondition(fullscreenWindow == nil && youtube === view && youtubeClip.superview === container)
  precondition(youtubeClip.frame == before && youtube.frame == youtubeClip.bounds)
  precondition(NSApp.presentationOptions == presentation && emitted.last?["active"] as? Bool == false)
  precondition(youtube.url == nil,"Full-screen transitions must not navigate or replace the media WebView")
  print("Native full-screen checks passed: actual AppKit windows and WKWebView identity, subtitle modes, stale-video suppression, replay event, exact clipping restoration and no navigation. No real media playback was tested.")
 }
}
@main struct Checks {
 static func main(){
  let app=NSApplication.shared;app.setActivationPolicy(.prohibited);let harness=Harness()
  if ProcessInfo.processInfo.environment["ECHO_FULLSCREEN_LIVE"] == "1" { app.setActivationPolicy(.regular);harness.runLive();app.run();withExtendedLifetime(harness){} }
  else { for _ in 0..<5 { autoreleasepool { harness.run() };RunLoop.current.run(until:Date(timeIntervalSinceNow:0.05)) } }
 }
}
 `);
 const compile=spawnSync('/usr/bin/swiftc',['-swift-version','5','-module-cache-path',join(root,'work/swift-module-cache'),'-framework','AppKit','-framework','WebKit','-framework','Security','-framework','CFNetwork',join(root,'native/Security.swift'),join(root,'native/BridgeScripts.swift'),file,'-o',binary],{encoding:'utf8',timeout:120000});
 if(compile.status!==0)throw new Error(compile.stderr||'Fullscreen harness compile failed');
 const run=spawnSync(binary,[],{encoding:'utf8',timeout:75000});
 if(run.status!==0)throw new Error(run.stderr||run.stdout||`Fullscreen harness failed: status=${run.status}, signal=${run.signal}, error=${run.error?.message}`);
 process.stdout.write(run.stdout);
} finally {rmSync(temporary,{recursive:true,force:true});}

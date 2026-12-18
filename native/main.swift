import AppKit
import WebKit
import UniformTypeIdentifiers

final class FlippedView:NSView { override var isFlipped:Bool { true } }

final class VideoFullscreenWindow:NSWindow {
    override var canBecomeKey:Bool { true }
    override var canBecomeMain:Bool { true }
}

final class Application:NSObject,NSApplicationDelegate,WKScriptMessageHandler,WKNavigationDelegate,WKUIDelegate,NSWindowDelegate {
    private var window:NSWindow!
    private var container:FlippedView!
    private var appView:WKWebView!
    private var youtube:WKWebView!
    private var youtubeClip:FlippedView!
    private var fullscreenWindow:VideoFullscreenWindow?
    private var fullscreenCaption:[String:Any]?
    private let fullscreenOriginal=NSTextField(wrappingLabelWithString:"")
    private let fullscreenTranslation=NSTextField(wrappingLabelWithString:"")
    private var fullscreenLabels:NSStackView?
    private var fullscreenMode="both"
    private var fullscreenKeyMonitor:Any?
    private var previousPresentation:NSApplication.PresentationOptions=[]
    private var browserBounds:[String:Any]?
    private var cookieSession:BrowserSessionVault?
    private var terminating=false
    private let backend=BackendRPC()
    private let modelPanel=ModelPanelHost()
    private let speech=NativeSpeech()
    private let startup=StartupTask<(RuntimePaths,String)>()
    private var localPort:Int?
    private var runtimePaths:RuntimePaths?
    private var loginTasks:[String:ChromeLoginTask]=[:]
    private var loginImportBusy=false
    private var latestVideoURL:URL?
    private var latestCID:String?
    private var subtitleRegistrations:[String:(String,String)]=[:]
    private var pageLoaded=false
    private var appNavigation:WKNavigation?
    private var viewMode="browse"
    private var latestVideoTitle=""
    private var latestVideoID:String?
    private var requestedVideoID:String?
    private var remoteNavigation=RemoteNavigationProgress()
    private var navigationTickets:[WKNavigation:Int]=[:]
    private var pendingRemoteURL:URL?
    private var navigationDeadline:DispatchWorkItem?
    private let safariVersion=installedSafariVersion()
    private var appliedRemoteUserAgent:String?
    private var navigationTraceHandle:FileHandle?
    private var navigationTraceCount=0
    private var remoteDocumentToken:String?
    private var loadingDocumentToken:String?
    private var queuedEvents:[[String:Any]]=[]
    private var queuedReplies:[[String:Any]]=[]
    private var fetchers:[String:CaptionFetcher]=[:]
    private let appMethods:Set<String>=["snapshot","navigate","browserBack","setBrowserBounds","setViewMode","setFullscreen","setFullscreenCaption","player","prepareVideo","continueTranslation","cancelJob","saveVideo","saveSentence","removeSentence","saveSettings","importLocalProvider","detectLocalProvider","listModels","testTextModel","testSpeechModel","openModelSettings","exportModelProfiles","importModelProfiles","lookup","dictionaryPronunciations","setDictionaryAccent","explain","translate","saveRecording","readRecording","removeRecording","dependencies","mediaUpdate","importCaptions","listChromeProfiles","importChromeLogin","listSpeechVoices","speak","stopSpeech","organizeCaptions","rollbackCaptions","resyncCaptions","undoCaptionSync"]

    func applicationDidFinishLaunching(_ notification:Notification) {
        NSLog("Echo native host starting")
        NSApp.setActivationPolicy(.regular)
        makeMenu()
        speech.stateChanged={ [weak self] state in self?.emit("speech",data:state) }
        do { try makeWindow() } catch { presentFatal(error.localizedDescription);return }
        backend.receive={ [weak self] value in self?.receiveBackend(value) }
        backend.exited={ [weak self] status in self?.backendExited(status) }
        NSApp.activate(ignoringOtherApps:true)
        startup.start(load:{
            let paths=try RuntimePaths.discover()
            return (paths,try loadSecretKey())
        }) { [weak self] result in
            guard let self else { return }
            do {
                let (paths,secret)=try result.get()
                let session=try BrowserSessionVault(directory:paths.data,secret:secret)
                self.cookieSession=session
                session.start(store:self.youtube.configuration.websiteDataStore.httpCookieStore) { [weak self] in
                    guard let self,!self.terminating else { return }
                    do { try self.backend.start(paths:paths,secret:secret) } catch { self.presentFatal(error.localizedDescription) }
                }
            } catch { self.presentFatal(error.localizedDescription) }
        }
    }

    private func makeMenu() {
        let bar=NSMenu()
        let application=NSMenuItem();bar.addItem(application)
        let menu=NSMenu()
        menu.addItem(withTitle:"关于 Echo",action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)),keyEquivalent:"")
        menu.addItem(.separator())
        menu.addItem(withTitle:"隐藏 Echo",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        menu.addItem(withTitle:"退出 Echo",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        application.submenu=menu
        let edit=NSMenuItem();bar.addItem(edit);let editMenu=NSMenu(title:"编辑");edit.submenu=editMenu
        editMenu.addItem(withTitle:"撤销",action:Selector(("undo:")),keyEquivalent:"z")
        editMenu.addItem(withTitle:"剪切",action:#selector(NSText.cut(_:)),keyEquivalent:"x")
        editMenu.addItem(withTitle:"拷贝",action:#selector(NSText.copy(_:)),keyEquivalent:"c")
        editMenu.addItem(withTitle:"粘贴",action:#selector(NSText.paste(_:)),keyEquivalent:"v")
        editMenu.addItem(withTitle:"全选",action:#selector(NSText.selectAll(_:)),keyEquivalent:"a")
        NSApp.mainMenu=bar
    }

    private func makeWindow() throws {
        window=NSWindow(contentRect:NSRect(x:0,y:0,width:1440,height:920),styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        window.title="Echo"
        window.minSize=NSSize(width:1060,height:720)
        window.center();window.delegate=self
        container=FlippedView(frame:NSRect(x:0,y:0,width:1440,height:920))
        window.contentView=container
        let localConfig=WKWebViewConfiguration()
        localConfig.websiteDataStore = .nonPersistent()
        localConfig.mediaTypesRequiringUserActionForPlayback=[]
        localConfig.userContentController.add(self,name:"app")
        appView=WKWebView(frame:container.bounds,configuration:localConfig)
        appView.autoresizingMask=[.width,.height]
        appView.navigationDelegate=self;appView.uiDelegate=self
        container.addSubview(appView)
        let remoteConfig=WKWebViewConfiguration()
        let paths=try RuntimePaths.discover();runtimePaths=paths
        remoteConfig.websiteDataStore = WKWebsiteDataStore(forIdentifier:try browserStoreIdentifier(dataDirectory:paths.data))
        remoteConfig.mediaTypesRequiringUserActionForPlayback=[]
        remoteConfig.userContentController.add(self,name:"player")
        remoteConfig.userContentController.addUserScript(WKUserScript(source:remoteShortcutScript,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        remoteConfig.userContentController.addUserScript(WKUserScript(source:remotePlayerScript,injectionTime:.atDocumentEnd,forMainFrameOnly:true))
        youtube=WKWebView(frame:.zero,configuration:remoteConfig)
        youtube.navigationDelegate=self;youtube.uiDelegate=self;youtube.isHidden=true
        youtube.allowsBackForwardNavigationGestures=true
        youtubeClip=FlippedView(frame:.zero)
        youtubeClip.wantsLayer=true;youtubeClip.layer?.masksToBounds=true
        youtubeClip.addSubview(youtube)
        container.addSubview(youtubeClip)
        appNavigation=appView.loadHTMLString("<html><meta charset='UTF-8'><body style='background:#f6f5ef;color:#1c3530;font:16px -apple-system;padding:60px;line-height:1.7'><h1>Echo</h1><p>正在读取本机钥匙串并打开学习空间…</p><p>如果 macOS 显示钥匙串访问提示，请在系统提示中自行确认。Echo 不会收集您的系统密码。</p><p>等待期间可以正常移动窗口，或关闭窗口取消启动。</p></body></html>",baseURL:nil)
        window.makeKeyAndOrderFront(nil)
    }

    private func isLocal(_ url:URL?) -> Bool {
        guard let url,let port=localPort else { return false }
        return url.scheme == "http" && url.host == "127.0.0.1" && url.port == port && url.user == nil && url.password == nil
    }

    func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage) {
        if message.name == "app" {
            guard message.webView === appView,message.frameInfo.isMainFrame,isLocal(message.frameInfo.request.url),isLocal(appView.url),
                  let body=message.body as? [String:Any],let id=body["id"] as? String,id.count <= 128,
                  let method=body["method"] as? String,appMethods.contains(method),let args=body["args"] as? [Any],args.count <= 8 else { return }
            handleApp(id:id,method:method,args:args)
        } else if message.name == "player" {
            guard message.webView === youtube,message.frameInfo.isMainFrame,isVideoURL(message.frameInfo.request.url),
                  let state=message.body as? [String:Any],let source=state["url"] as? String,let url=URL(string:source),isVideoURL(url),
                  url.absoluteString == youtube.url?.absoluteString else { return }
            if state["event"] as? String == "shortcut" {
                guard viewMode == "learn",!youtube.isHidden,pageLoaded,isLocal(appView.url),let key=state["key"] as? String,let code=state["code"] as? String else { return }
                guard let normalized=shortcutKey(key,code:code) else { return }
                appView.evaluateJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', {key:\(jsonString([normalized]))[0],code:\(jsonString([code]))[0],bubbles:true,cancelable:true}))")
                return
            }
            var validated=state
            let documentToken=(state["documentToken"] as? String).flatMap { $0.count <= 100 ? $0 : nil }
            if remoteNavigation.loading {
                let expected=videoID(remoteNavigation.target)
                let belongsToTarget=(expected != nil && expected == videoID(url)) || url == remoteNavigation.target
                guard belongsToTarget,let documentToken,documentToken != loadingDocumentToken else { return }
                // The injected emitter runs at document end. Reaching this point
                // proves the requested main document committed, even if media loads later.
                settleRemoteNavigation(remoteNavigation.token)
            }
            if let documentToken,documentToken != remoteDocumentToken {
                remoteDocumentToken=documentToken
                youtube.evaluateJavaScript(modeScript(viewMode))
            }
            validated.removeValue(forKey:"documentToken")
            let key=reportedVideoKey(url,reported:state["videoId"] as? String,aid:state["metadataAid"] as? String)
            validated["videoId"]=key as Any? ?? NSNull()
            validated["provider"]=videoProvider(url)
            let cid=(state["cid"] as? String).flatMap { $0.range(of:"^[1-9][0-9]{0,19}$",options:.regularExpression) != nil ? $0 : nil }
            if videoProvider(url) == "bilibili",let cid { validated["cid"]=cid } else { validated.removeValue(forKey:"cid") }
            if key == nil || (videoProvider(url) == "bilibili" && (cid == nil || state["metadataVideoId"] as? String != key)) { validated["ready"]=false }
            guard ["time","duration","rate"].allSatisfy({(state[$0] as? NSNumber)?.doubleValue.isFinite == true}),
                  state["paused"] is Bool,state["ready"] is Bool else { return }
            validated["title"]=String((state["title"] as? String ?? "YouTube").prefix(500))
            if let token=state["seekToken"] as? String,UUID(uuidString:token) != nil {
                validated["seekToken"]=token
                validated["boundaryReached"]=state["boundaryReached"] as? Bool == true
            } else { validated.removeValue(forKey:"seekToken");validated.removeValue(forKey:"boundaryReached") }
            if let matched=state["metadataVideoId"] as? String,matched == key {
                if latestVideoID != key || latestCID != cid { subtitleRegistrations=[:];speech.stop() }
                latestVideoID=key;latestVideoURL=url;latestCID=cid
                latestVideoTitle=validated["title"] as? String ?? "YouTube"
            }
            validated.removeValue(forKey:"metadataVideoId");validated.removeValue(forKey:"metadataAid");updateFullscreenCaption()
            // A failed navigation leaves the old document alive. Its clock may
            // keep ticking, but cannot erase the failure or claim the new target
            // is ready. Only a later explicit main-navigation begin clears it.
            emit("player",data:remoteNavigation.decoratingPlayerState(validated))
        }
    }

    private func setVideoFullscreen(_ enabled:Bool) {
        if enabled {
            guard fullscreenWindow == nil,let screen=window.screen ?? NSScreen.main else { return }
            let full=VideoFullscreenWindow(contentRect:screen.frame,styleMask:.borderless,backing:.buffered,defer:false)
            full.isReleasedWhenClosed=false
            full.backgroundColor = .black;full.collectionBehavior=[.fullScreenAuxiliary,.canJoinAllSpaces]
            let surface=FlippedView(frame:NSRect(origin:.zero,size:screen.frame.size));full.contentView=surface
            youtubeClip.removeFromSuperview();surface.addSubview(youtubeClip)
            youtubeClip.frame=surface.bounds;youtube.frame=youtubeClip.bounds;youtubeClip.isHidden=false;youtube.isHidden=false
            youtubeClip.autoresizingMask=[.width,.height];youtube.autoresizingMask=[.width,.height]
            let labels=NSStackView(views:[fullscreenOriginal,fullscreenTranslation]);labels.orientation = .vertical;labels.spacing=8;labels.alignment = .centerX
            for (label,size) in [(fullscreenOriginal,26.0),(fullscreenTranslation,22.0)] {
                label.alignment = .center;label.textColor = .white;label.font = .systemFont(ofSize:size,weight:.medium)
                label.maximumNumberOfLines=3;label.setContentCompressionResistancePriority(.defaultLow,for:.horizontal)
                label.shadow=NSShadow();label.shadow?.shadowColor = .black;label.shadow?.shadowBlurRadius=4
            }
            labels.wantsLayer=true;labels.layer?.backgroundColor=NSColor.black.withAlphaComponent(0.6).cgColor;labels.layer?.cornerRadius=10
            labels.edgeInsets=NSEdgeInsets(top:12,left:22,bottom:12,right:22)
            labels.translatesAutoresizingMaskIntoConstraints=false;surface.addSubview(labels);fullscreenLabels=labels
            let titles=[("双语", "both"),("原文", "english"),("中文", "chinese"),("隐藏", "hidden"),("重听当前句", "replay"),("退出全屏 Esc", "exit")]
            let buttons=titles.map { title,mode -> NSButton in
                let button=NSButton(title:title,target:self,action:#selector(fullscreenAction(_:)));button.identifier=NSUserInterfaceItemIdentifier(mode);button.bezelStyle = .rounded;return button
            }
            let controls=NSStackView(views:buttons);controls.spacing=10;controls.translatesAutoresizingMaskIntoConstraints=false;surface.addSubview(controls)
            NSLayoutConstraint.activate([
                labels.centerXAnchor.constraint(equalTo:surface.centerXAnchor),labels.widthAnchor.constraint(lessThanOrEqualTo:surface.widthAnchor,multiplier:0.85),
                labels.bottomAnchor.constraint(equalTo:controls.topAnchor,constant:-18),
                controls.centerXAnchor.constraint(equalTo:surface.centerXAnchor),controls.bottomAnchor.constraint(equalTo:surface.bottomAnchor,constant:-28)
            ])
            fullscreenWindow=full;previousPresentation=NSApp.presentationOptions;NSApp.presentationOptions=[.autoHideDock,.autoHideMenuBar]
            fullscreenKeyMonitor=NSEvent.addLocalMonitorForEvents(matching:.keyDown) { [weak self] event in
                if event.keyCode == 53 { self?.setVideoFullscreen(false);return nil };return event
            }
            full.makeKeyAndOrderFront(nil);updateFullscreenCaption();emit("fullscreen",data:["active":true,"mode":fullscreenMode])
        } else {
            guard let full=fullscreenWindow else { return }
            if let monitor=fullscreenKeyMonitor { NSEvent.removeMonitor(monitor);fullscreenKeyMonitor=nil }
            youtubeClip.removeFromSuperview();container.addSubview(youtubeClip);youtubeClip.autoresizingMask=[];youtube.autoresizingMask=[]
            fullscreenWindow=nil;fullscreenLabels=nil;full.orderOut(nil);full.close();NSApp.presentationOptions=previousPresentation
            if let bounds=browserBounds,let x=bounds["x"] as? Double,let y=bounds["y"] as? Double,let width=bounds["width"] as? Double,let height=bounds["height"] as? Double {
                var clip:NSRect?
                if let c=bounds["clip"] as? [String:Double],let cx=c["x"],let cy=c["y"],let cw=c["width"],let ch=c["height"] { clip=NSRect(x:cx,y:cy,width:cw,height:ch) }
                let placement=browserPlacement(bounds:NSRect(x:x,y:y,width:width,height:height),clip:clip,viewport:container.bounds.size,visible:bounds["visible"] as? Bool == true)
                youtubeClip.frame=placement.clipFrame;youtube.frame=placement.contentFrame;youtubeClip.isHidden = !placement.visible;youtube.isHidden = !placement.visible
            }
            window.makeKeyAndOrderFront(nil);emit("fullscreen",data:["active":false,"mode":fullscreenMode])
        }
    }
    @objc private func fullscreenAction(_ sender:NSButton) {
        guard let action=sender.identifier?.rawValue else { return }
        if action == "exit" { setVideoFullscreen(false);return }
        if action == "replay" { emit("fullscreen",data:["active":true,"action":"replay"]);return }
        fullscreenMode=action;updateFullscreenCaption();emit("fullscreen",data:["active":true,"mode":action])
    }
    private func updateFullscreenCaption() {
        guard fullscreenWindow != nil else { return }
        let valid=fullscreenCaption?["videoId"] as? String == currentVideoKey()
        let original=valid ? fullscreenCaption?["original"] as? String ?? "" : ""
        let translation=valid ? fullscreenCaption?["translation"] as? String ?? "" : ""
        if fullscreenOriginal.stringValue != original { fullscreenOriginal.stringValue=original }
        if fullscreenTranslation.stringValue != translation { fullscreenTranslation.stringValue=translation }
        fullscreenOriginal.isHidden = !valid || !["both","english"].contains(fullscreenMode)
        fullscreenTranslation.isHidden = !valid || !["both","chinese"].contains(fullscreenMode)
        fullscreenLabels?.isHidden = !valid || fullscreenMode == "hidden" || fullscreenOriginal.stringValue.isEmpty && fullscreenTranslation.stringValue.isEmpty
    }

    private func currentVideoKey() -> String? {
        videoID(youtube.url) ?? (youtube.url == latestVideoURL ? latestVideoID : nil)
    }

    private func chromeRequest(id:String,method:String,args:[Any]) throws {
        guard let paths=runtimePaths else { throw TingjuError(message:"应用尚未准备好，请稍后重试。") }
        var request:[String:Any]=["method":method == "listChromeProfiles" ? "list" : "import"]
        var provider="youtube"
        if method == "importChromeLogin" {
            guard !loginImportBusy else { throw TingjuError(message:"正在读取 Chrome 登录，请稍候。") }
            guard let options=args.first as? [String:Any],let supplied=options["provider"] as? String,["youtube","bilibili","tencent"].contains(supplied) else { throw TingjuError(message:"请选择登录平台。") }
            provider=supplied;request["provider"]=provider
            if let profile=options["profileId"] { guard let value=profile as? String,value.range(of:"^(?:Default|Profile [0-9]{1,6})$",options:.regularExpression) != nil else { throw TingjuError(message:"Chrome 用户资料无效。") };request["profileId"]=value }
        }
        if method == "importChromeLogin" { loginImportBusy=true }
        let task=ChromeLoginTask();loginTasks[id]=task
        task.run(paths:paths,request:request) { [weak self] result in
            guard let self else { return };self.loginTasks[id]=nil
            switch result {
            case .failure(let error):if method == "importChromeLogin" { self.loginImportBusy=false };self.reply(id,error:error.localizedDescription)
            case .success(let value):
                if method == "listChromeProfiles" {
                    let rows=(value["profiles"] as? [[String:Any]] ?? []).prefix(100).compactMap { row -> [String:Any]? in
                        guard let key=row["id"] as? String,key.range(of:"^(?:Default|Profile [0-9]{1,6})$",options:.regularExpression) != nil,let name=row["name"] as? String else { return nil }
                        return ["id":key,"name":String(name.prefix(80)),"isDefault":row["isDefault"] as? Bool == true]
                    };self.reply(id,result:rows);return
                }
                let raw=value["cookies"] as? [[String:Any]] ?? []
                let cookies=raw.prefix(2000).compactMap { importedCookie($0,provider:provider) }
                let skipped=max(0,min(100000,value["skipped"] as? Int ?? 0))+raw.count-cookies.count
                let store=self.youtube.configuration.websiteDataStore.httpCookieStore
                let complete={ [weak self] in
                    guard let self else { return }
                    self.loginImportBusy=false
                    let status=cookies.isEmpty ? "没有导入可用登录记录；请确认所选 Chrome 用户资料已登录。" : "已复用 Chrome 登录记录，请在视频页面确认账号状态。"
                    self.reply(id,result:["imported":cookies.count,"skipped":skipped,"status":status])
                    if videoProvider(self.youtube.url) == provider,let url=self.youtube.url,isVideoURL(url) { self.loadRemote(url) }
                }
                guard !cookies.isEmpty else { complete();return }
                // Replacing one selected profile must not combine it with another
                // account's leftover cookies. The other platform is preserved.
                store.getAllCookies { previous in
                    let deletion=DispatchGroup()
                    for cookie in previous where cookieProviderMatches(cookie.domain,provider:provider) { deletion.enter();store.delete(cookie) { deletion.leave() } }
                    deletion.notify(queue:.main) {
                        let insertion=DispatchGroup()
                        for cookie in cookies { insertion.enter();store.setCookie(cookie) { insertion.leave() } }
                        insertion.notify(queue:.main,execute:complete)
                    }
                }
            }
        }
    }

    private func handleApp(id:String,method:String,args:[Any]) {
        do {
            switch method {
            case "setDictionaryAccent":
                guard let accent=args.first as? String,["uk","us"].contains(accent) else { throw TingjuError(message:"无效口音") }
                UserDefaults.standard.set(accent,forKey:"dictionaryAccent")
                reply(id,result:NSNull())
            case "listSpeechVoices":
                reply(id,result:speech.listVoices())
            case "speak":
                try speech.speak(args.first);reply(id,result:NSNull())
            case "stopSpeech":
                speech.stop();reply(id,result:NSNull())
            case "listChromeProfiles","importChromeLogin":
                try chromeRequest(id:id,method:method,args:args)
            case "navigate":
                guard let value=args.first as? String else { throw TingjuError(message:"请输入链接或搜索词。") }
                let provider=args.count > 1 ? args[1] as? String ?? "youtube" : "youtube"
                let target=try navigationURL(value,provider:provider)
                loadRemote(target);reply(id,result:NSNull())
            case "browserBack":
                if youtube.canGoBack,let target=youtube.backForwardList.backItem?.url {
                    applyRemoteUserAgent(target)
                    let ticket=beginRemoteNavigation(target)
                    if let navigation=youtube.goBack() { navigationTickets[navigation]=ticket }
                    else { settleRemoteNavigation(ticket,error:"无法返回上一页，请重新打开视频。") }
                }
                reply(id,result:NSNull())
            case "setBrowserBounds":
                guard let value=args.first as? [String:Any],let x=value["x"] as? Double,let y=value["y"] as? Double,let width=value["width"] as? Double,let height=value["height"] as? Double,
                      [x,y,width,height].allSatisfy(\.isFinite) else { throw TingjuError(message:"视频区域尺寸无效。") }
                var clip:NSRect?
                if let supplied=value["clip"] {
                    guard let data=supplied as? [String:Any],let cx=data["x"] as? Double,let cy=data["y"] as? Double,let cw=data["width"] as? Double,let ch=data["height"] as? Double,
                          [cx,cy,cw,ch].allSatisfy(\.isFinite) else { throw TingjuError(message:"视频裁剪区域无效。") }
                    clip=NSRect(x:cx,y:cy,width:max(0,cw),height:max(0,ch))
                }
                browserBounds=value
                if fullscreenWindow != nil { reply(id,result:NSNull());return }
                let placement=browserPlacement(bounds:NSRect(x:x,y:y,width:max(0,width),height:max(0,height)),clip:clip,viewport:container.bounds.size,visible:value["visible"] as? Bool == true)
                youtubeClip.frame=placement.clipFrame
                youtube.frame=placement.contentFrame
                youtubeClip.isHidden = !placement.visible
                youtube.isHidden = !placement.visible
                reply(id,result:NSNull())
            case "setFullscreen":
                guard let enabled=args.first as? Bool else { throw TingjuError(message:"全屏状态无效。") }
                if enabled && (viewMode != "learn" || currentVideoKey() == nil) { throw TingjuError(message:"请先打开学习视频。") }
                setVideoFullscreen(enabled);reply(id,result:NSNull())
            case "setFullscreenCaption":
                if args.first is NSNull { fullscreenCaption=nil }
                else {
                    guard let data=args.first as? [String:Any],let key=data["videoId"] as? String,validVideoKey(key),
                          let original=data["original"] as? String,original.count <= 10000,let translated=data["translation"] as? String,translated.count <= 10000,
                          let mode=data["mode"] as? String,["both","english","chinese","hidden"].contains(mode) else { throw TingjuError(message:"全屏字幕无效。") }
                    fullscreenCaption=data
                    if fullscreenWindow == nil { fullscreenMode=mode }
                }
                updateFullscreenCaption();reply(id,result:NSNull())
            case "setViewMode":
                guard let mode=args.first as? String,["browse","learn"].contains(mode) else { throw TingjuError(message:"显示模式无效。") }
                if mode != "learn" { speech.stop();setVideoFullscreen(false) }
                viewMode=mode;youtube.evaluateJavaScript(modeScript(mode));reply(id,result:NSNull())
            case "player":
                guard let command=args.first as? [String:Any] else { throw TingjuError(message:"播放指令无效。") }
                let expected=args.count > 1 ? args[1] as? String : nil
                if let expected,!validVideoKey(expected) { throw TingjuError(message:"视频标识无效。") }
                try executePlayer(command,id:id,expectedVideoID:expected)
            case "prepareVideo":
                guard let selected=args.first as? String else { throw TingjuError(message:"请先选择视频。") }
                prepareVideo(id:id,video:selected,force:args.count > 1 ? args[1] as? Bool == true : false,deadline:Date().addingTimeInterval(8))
            case "openModelSettings":
                guard let input=args.first,let paths=runtimePaths else { throw TingjuError(message:"无法打开模型设置。") }
                try modelPanel.present(on:window,input:input,frontend:paths.frontend,send:backend.send) { [weak self] value,error in
                    self?.reply(id,result:value ?? NSNull(),error:error)
                }
            case "exportModelProfiles":
                guard let content=args.first as? String,content.utf8.count <= 1_048_576 else { throw TingjuError(message:"配置文件过大。") }
                let panel=NSSavePanel();panel.title="导出模型配置";panel.nameFieldStringValue="Echo 模型配置.json";panel.allowedContentTypes=[.json]
                panel.beginSheetModal(for:window) { [weak self] response in
                    guard let self else { return }
                    guard response == .OK,let url=panel.url else { self.reply(id,result:false);return }
                    do { try Data(content.utf8).write(to:url,options:.atomic);self.reply(id,result:true) }
                    catch { self.reply(id,error:"无法写入模型配置，请检查保存位置权限。") }
                }
            case "importModelProfiles":
                let panel=NSOpenPanel();panel.title="导入模型配置";panel.allowedContentTypes=[.json]
                panel.canChooseDirectories=false;panel.allowsMultipleSelection=false
                panel.beginSheetModal(for:window) { [weak self] response in
                    guard let self else { return }
                    guard response == .OK,let url=panel.url else { self.reply(id,result:NSNull());return }
                    do {
                        let file=try FileHandle(forReadingFrom:url);defer { try? file.close() }
                        let data=try file.read(upToCount:1_048_577) ?? Data()
                        guard data.count <= 1_048_576,let content=String(data:data,encoding:.utf8) else { throw TingjuError(message:"配置文件格式或大小无效。") }
                        self.reply(id,result:content)
                    } catch { self.reply(id,error:"无法读取模型配置，请选择 Echo 导出的 JSON 文件。") }
                }
            case "importCaptions":
                guard let video=args.first as? String,validVideoKey(video) else { throw TingjuError(message:"请先选择一个视频。") }
                let panel=NSOpenPanel();panel.title="导入字幕";panel.message="选择这个视频对应的 SRT、VTT 或 JSON 字幕文件。"
                panel.allowedContentTypes=[UTType(filenameExtension:"srt"),UTType(filenameExtension:"vtt"),.json].compactMap{$0}
                panel.allowsMultipleSelection=false;panel.canChooseDirectories=false
                panel.beginSheetModal(for:window) { [weak self] result in
                    guard let self else { return }
                    if result == .OK,let url=panel.url { self.backend.send(["id":id,"method":"importCaptionFile","args":[video,url.path]]) }
                    else { self.reply(id,result:NSNull()) }
                }
            default:
                backend.send(["id":id,"method":method,"args":args])
            }
        } catch { reply(id,error:error.localizedDescription) }
    }

    private func executePlayer(_ command:[String:Any],id:String,expectedVideoID:String? = nil) throws {
        guard let type=command["type"] as? String,["play","pause","seek","rate"].contains(type) else { throw TingjuError(message:"播放指令无效。") }
        if let supplied=command["cancelSeek"] {
            guard type == "pause",let flag=supplied as? NSNumber,CFGetTypeID(flag) == CFBooleanGetTypeID() else { throw TingjuError(message:"播放指令无效。") }
        }
        guard isVideoURL(youtube.url) else {
            if type == "pause" { reply(id,result:NSNull());return }
            throw TingjuError(message:"请先打开一个视频。")
        }
        if type == "seek" {
            guard let time=command["time"] as? Double,time.isFinite,time >= 0,time <= 604800 else { throw TingjuError(message:"播放位置无效。") }
            if let supplied=command["stopAt"] { guard let end=supplied as? Double,end.isFinite,end > time,end <= 604800 else { throw TingjuError(message:"句末暂停位置无效。") } }
        }
        if type == "rate" { guard let rate=command["rate"] as? Double,rate.isFinite,rate >= 0.25,rate <= 4 else { throw TingjuError(message:"播放速度无效。") } }
        // Cancellation belongs to the old seek's video. A website may have
        // navigated before its next player tick reaches the local interface.
        if type == "pause",command["cancelSeek"] as? Bool == true,
           expectedVideoID == nil || expectedVideoID != currentVideoKey() { reply(id,result:NSNull());return }
        if let expectedVideoID,expectedVideoID != currentVideoKey() {
            if type == "pause" { reply(id,result:NSNull());return }
            throw TingjuError(message:"视频已经切换，请选择当前视频后重试。")
        }
        if type == "play" || type == "seek" { speech.stop() }
        let token=UUID().uuidString
        youtube.callAsyncJavaScript(playerCommandScript,arguments:["command":command,"seekToken":token,"expectedVideoID":expectedVideoID ?? currentVideoKey() ?? ""],in:nil,in:.page) { [weak self] result in
            switch result {
            case .success(let value):
                if type == "seek" {
                    guard let receipt=value as? [String:Any],receipt["seekToken"] as? String == token,
                          let time=receipt["time"] as? Double,time.isFinite,receipt["paused"] is Bool else {
                        self?.reply(id,error:"未收到视频跳转确认，请重试。");return
                    }
                    self?.reply(id,result:receipt)
                } else { self?.reply(id,result:NSNull()) }
            case .failure(let error):
                let message=playerScriptErrorMessage(error,command:type)
                if type == "seek",message == seekTimeoutMessage { self?.captureSeekTimeout(token) }
                self?.reply(id,error:message)
            }
        }
    }

    private func captureSeekTimeout(_ token:String) {
        guard let paths=runtimePaths else { return }
        youtube.evaluateJavaScript(takeSeekTimeoutSnapshotScript(token)) { value,error in
            guard error == nil else { return }
            recordSeekTimeoutDiagnostic(value,expectedToken:token,dataDirectory:paths.data)
        }
    }

    private func prepareVideo(id:String,video:String,force:Bool,deadline:Date) {
        let current=currentVideoKey()
        guard current == video || requestedVideoID == video else { reply(id,error:"视频已经切换，请选择当前视频后重试。");return }
        if current == video && latestVideoID == video {
            backend.send(["id":id,"method":"prepareVideo","args":[video,force,["title":latestVideoTitle]]])
        } else if Date() < deadline {
            DispatchQueue.main.asyncAfter(deadline:.now()+0.25) { [weak self] in self?.prepareVideo(id:id,video:video,force:force,deadline:deadline) }
        } else {
            backend.send(["id":id,"method":"prepareVideo","args":[video,force,["title":""]]])
        }
    }

    private func receiveBackend(_ value:[String:Any]) {
        if let event=value["event"] as? String {
            switch event {
            case "ready":
                guard localPort == nil,let port=value["port"] as? Int,(1...65535).contains(port) else { return }
                localPort=port
                let origin="http://127.0.0.1:\(port)"
                appView.configuration.userContentController.addUserScript(WKUserScript(source:appBridgeScript(origin:origin),injectionTime:.atDocumentStart,forMainFrameOnly:true))
                appNavigation=appView.load(URLRequest(url:URL(string:origin)!))
                loadRemote(URL(string:"https://www.youtube.com/")!)
            case "hostRequest":hostRequest(value)
            case "player","job","video":emit(event,data:value["data"] ?? NSNull())
            default:break
            }
        } else if value["id"] is String, !modelPanel.receive(value) { deliverReply(value) }
    }

    private func hostRequest(_ value:[String:Any]) {
        guard let id=value["id"] as? String,let method=value["method"] as? String,let args=value["args"] as? [Any] else { return }
        switch method {
        case "captionTracks":
            guard let expected=args.first as? String,validVideoKey(expected) else { hostReply(id,result:[]);return }
            readCaptionTracks(id:id,video:expected,deadline:Date().addingTimeInterval(12))
        case "fetchCaptions":
            guard let raw=args.first as? String,let url=URL(string:raw) else { hostReply(id,error:"字幕地址不在允许范围内。");return }
            let registration=subtitleRegistrations[raw]
            let registered=isBilibiliSubtitleURL(url) && registration?.0 == currentVideoKey() && registration?.1 == latestCID
            guard isCaptionURL(url) || registered else { hostReply(id,error:"字幕地址不在允许范围内，或视频已切换。");return }
            youtube.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
                guard let self else { return }
                let fetcher=CaptionFetcher();self.fetchers[id]=fetcher
                fetcher.fetch(url,cookies:cookies,authorizedBilibiliURL:registered ? url : nil) { [weak self] result in
                    DispatchQueue.main.async { [weak self] in
                        guard let self else { return };self.fetchers[id]=nil
                        switch result { case .success(let text):self.hostReply(id,result:text);case .failure(let error):self.hostReply(id,error:error.localizedDescription) }
                    }
                }
            }
        default:hostReply(id,error:"宿主请求不受支持。")
        }
    }

    private func readCaptionTracks(id:String,video:String,deadline:Date) {
        let current=currentVideoKey()
        // A just-requested navigation may still expose the previous document. A different
        // user-selected navigation, however, must never supply that video's subtitle tracks.
        guard current == video || requestedVideoID == video else { hostReply(id,result:[]);return }
        youtube.evaluateJavaScript(captionTracksScript(video)) { [weak self] value,_ in
            guard let self else { return }
            if video == self.currentVideoKey(),let result=value as? [String:Any],result["videoId"] as? String == video,
               result["ready"] as? Bool == true,let tracks=result["tracks"] as? [[String:Any]] {
                if result["provider"] as? String == "bilibili",let bvid=result["bvid"] as? String,let cid=result["cid"] as? String {
                    self.readBilibiliTracks(id:id,video:video,bvid:bvid,cid:cid);return
                }
                let accepted=tracks.filter { track in guard let url=track["baseUrl"] as? String else { return false };return isCaptionURL(URL(string:url)) }
                self.hostReply(id,result:accepted)
                return
            }
            if Date() < deadline {
                DispatchQueue.main.asyncAfter(deadline:.now()+0.25) { [weak self] in self?.readCaptionTracks(id:id,video:video,deadline:deadline) }
            } else { self.hostReply(id,result:[]) }
        }
    }

    private func readBilibiliTracks(id:String,video:String,bvid:String,cid:String) {
        var components=URLComponents(string:"https://api.bilibili.com/x/player/wbi/v2")!
        components.queryItems=[URLQueryItem(name:"bvid",value:bvid),URLQueryItem(name:"cid",value:cid)]
        guard let url=components.url,isBilibiliPlayerAPI(url),video.hasPrefix("bilibili:"+bvid+":p") else { hostReply(id,result:[]);return }
        youtube.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            guard let self else { return }
            let fetcher=CaptionFetcher();self.fetchers[id]=fetcher
            fetcher.fetch(url,cookies:cookies,authorizedBilibiliURL:url) { [weak self] result in
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return };self.fetchers[id]=nil
                    guard case .success(let text)=result,let bytes=text.data(using:.utf8),
                          let object=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],object["code"] as? Int == 0,
                          let data=object["data"] as? [String:Any],
                          ((data["cid"] as? NSNumber)?.stringValue ?? data["cid"] as? String) == cid else { self.hostReply(id,result:[]);return }
                    let subtitle=data["subtitle"] as? [String:Any]
                    let rows=subtitle?["subtitles"] as? [[String:Any]] ?? []
                    let tracks=rows.prefix(100).compactMap { row -> [String:Any]? in
                        guard let raw=row["subtitle_url"] as? String,let lang=row["lan"] as? String,lang.count <= 40 else { return nil }
                        let source=raw.hasPrefix("//") ? "https:"+raw : raw
                        guard let trackURL=URL(string:source),isBilibiliSubtitleURL(trackURL) else { return nil }
                        return ["baseUrl":trackURL.absoluteString,"languageCode":lang,"name":String((row["lan_doc"] as? String ?? lang).prefix(100)),
                                "provider":"bilibili","videoId":video,"cid":cid,"format":"bilibili-json","kind":(row["ai_type"] as? Int ?? 0) > 0 ? "asr" : ""]
                    }
                    // Network completion may follow a P switch. Re-read the manifest
                    // before registering URLs, never carry them across video identities.
                    self.youtube.evaluateJavaScript(captionTracksScript(video)) { [weak self] state,_ in
                        guard let self else { return }
                        guard self.currentVideoKey() == video,let state=state as? [String:Any],state["ready"] as? Bool == true,state["cid"] as? String == cid else { self.hostReply(id,result:[]);return }
                        self.latestCID=cid
                        for track in tracks { if let source=track["baseUrl"] as? String { self.subtitleRegistrations[source]=(video,cid) } }
                        self.hostReply(id,result:tracks)
                    }
                }
            }
        }
    }

    private func reply(_ id:String,result:Any=NSNull(),error:String?=nil) { deliverReply(error.map{["id":id,"error":$0]} ?? ["id":id,"result":result]) }
    private func hostReply(_ id:String,result:Any=NSNull(),error:String?=nil) { backend.send(error.map{["hostResponse":id,"error":$0]} ?? ["hostResponse":id,"result":result]) }
    private func deliverReply(_ value:[String:Any]) {
        guard pageLoaded else { queuedReplies.append(value);return }
        guard isLocal(appView.url) else { return }
        appView.evaluateJavaScript("window.__tingjuResolve?.(\(jsonString(value)))")
    }
    private func emit(_ event:String,data:Any) {
        guard pageLoaded,isLocal(appView.url) else {
            if event != "player" { queuedEvents.append(["event":event,"data":data]);if queuedEvents.count > 50 { queuedEvents.removeFirst() } }
            return
        }
        appView.evaluateJavaScript("window.__tingjuEvent?.(\(jsonString([event]))[0],\(jsonString([data]))[0])")
    }

    private func emitRemoteNavigation() {
        let target=remoteNavigation.target ?? youtube.url ?? URL(string:"https://www.youtube.com/")!
        var state:[String:Any]=["videoId":videoID(target) as Any? ?? NSNull(),"url":target.absoluteString,
            "provider":videoProvider(target),"title":remoteNavigation.loading ? "正在打开视频页面…" : (videoProvider(target) == "bilibili" ? "Bilibili" : "YouTube"),"time":0,"duration":0,"paused":true,"rate":1,"ready":false,"loading":remoteNavigation.loading]
        if let error=remoteNavigation.error { state["error"]=error }
        emit("player",data:state)
    }

    private func traceNavigation(_ event:String,url:URL?=nil,type:Int?=nil,ticket:Int?=nil) {
        guard ProcessInfo.processInfo.environment["TINGJU_NAV_TRACE"] == "1",navigationTraceCount < 500,let dataDirectory=runtimePaths?.data else { return }
        if navigationTraceHandle == nil {
            let file=dataDirectory.appendingPathComponent("navigation-\(ProcessInfo.processInfo.processIdentifier).jsonl")
            guard FileManager.default.createFile(atPath:file.path,contents:nil,attributes:[.posixPermissions:0o600]) else { return }
            navigationTraceHandle=try? FileHandle(forWritingTo:file)
        }
        var record:[String:Any]=["event":event,"token":remoteNavigation.token,"loading":remoteNavigation.loading,
            "time":Date().timeIntervalSince1970,"page":navigationDiagnosticIdentity(url),"target":navigationDiagnosticIdentity(remoteNavigation.target)]
        if let type { record["type"]=type };if let ticket { record["ticket"]=ticket }
        guard var line=try? JSONSerialization.data(withJSONObject:record,options:.sortedKeys) else { return }
        line.append(10);try? navigationTraceHandle?.write(contentsOf:line);navigationTraceCount += 1
    }

    @discardableResult private func beginRemoteNavigation(_ target:URL) -> Int {
        speech.stop()
        navigationDeadline?.cancel()
        requestedVideoID=videoID(target);pendingRemoteURL=target
        subtitleRegistrations=[:];latestVideoID=nil;latestCID=nil;latestVideoURL=nil
        loadingDocumentToken=remoteDocumentToken
        let ticket=remoteNavigation.begin(target)
        traceNavigation("begin",url:target,ticket:ticket)
        emitRemoteNavigation()
        let deadline=DispatchWorkItem { [weak self] in
            guard let self,self.remoteNavigation.token == ticket,self.remoteNavigation.loading else { return }
            self.traceNavigation("timeout",url:self.remoteNavigation.target,ticket:ticket)
            self.settleRemoteNavigation(ticket,error:"视频页面加载超时，请检查网络后重试。")
            self.youtube.stopLoading()
        }
        navigationDeadline=deadline
        DispatchQueue.main.asyncAfter(deadline:.now()+30,execute:deadline)
        return ticket
    }

    private func loadRemote(_ target:URL) {
        applyRemoteUserAgent(target)
        let ticket=beginRemoteNavigation(target)
        if let navigation=youtube.load(URLRequest(url:target,timeoutInterval:30)) { navigationTickets[navigation]=ticket }
        else { settleRemoteNavigation(ticket,error:"视频页面未能打开，请重试。") }
    }

    @discardableResult private func applyRemoteUserAgent(_ target:URL) -> Bool {
        let desired=navigationUserAgent(target,safariVersion:safariVersion)
        // WebKit may normalize nil to an empty getter string. Track our own
        // assignment instead of treating that representation as a new UA change.
        guard (appliedRemoteUserAgent ?? "") != (desired ?? "") else { return false }
        youtube.customUserAgent=desired
        appliedRemoteUserAgent=desired
        traceNavigation("ua-change",url:target)
        return true
    }

    private func settleRemoteNavigation(_ ticket:Int,error:String?=nil) {
        traceNavigation(error == nil ? "finish" : "failure",url:youtube.url,ticket:ticket)
        guard remoteNavigation.finish(ticket,error:error) else { return }
        navigationDeadline?.cancel();navigationDeadline=nil
        emitRemoteNavigation()
    }

    private func reportRemoteFailure(_ message:String) {
        let ticket=remoteNavigation.loading ? remoteNavigation.token : beginRemoteNavigation(youtube.url.flatMap { isVideoURL($0) ? $0 : nil } ?? remoteNavigation.target ?? URL(string:"https://www.youtube.com/")!)
        settleRemoteNavigation(ticket,error:message)
    }

    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
        guard let url=action.request.url else { decisionHandler(.cancel);return }
        if webView === appView {
            if url.absoluteString == "about:blank" && localPort == nil { decisionHandler(.allow) }
            else { decisionHandler(isLocal(url) ? .allow : .cancel) }
        } else {
            let allowed=isVideoURL(url)
            if action.targetFrame?.isMainFrame == true {
                if allowed {
                    guard remoteNavigation.acceptsPolicy(url,explicitUserAction:action.navigationType != .other) else {
                        traceNavigation("policy-stale",url:url,type:action.navigationType.rawValue)
                        decisionHandler(.cancel);return
                    }
                    // Changing the UA must never generate another navigation from
                    // inside this callback: old/new policy callbacks can otherwise
                    // reissue each other forever and continually reset the timeout.
                    applyRemoteUserAgent(url)
                    traceNavigation("policy-allow",url:url,type:action.navigationType.rawValue)
                    pendingRemoteURL=url
                }
                else { traceNavigation("policy-deny",url:url,type:action.navigationType.rawValue);reportRemoteFailure("此页面不是支持的视频平台 HTTPS 页面，已停止跳转。请重新打开视频。") }
            }
            decisionHandler(allowed ? .allow : .cancel)
        }
    }
    func webView(_ webView:WKWebView,decidePolicyFor response:WKNavigationResponse,decisionHandler:@escaping(WKNavigationResponsePolicy)->Void) {
        if webView === youtube,response.isForMainFrame {
            if !response.canShowMIMEType { reportRemoteFailure("视频平台返回了无法显示的内容，请重试。") }
            else if let http=response.response as? HTTPURLResponse,http.statusCode >= 400 { reportRemoteFailure("视频平台返回错误（HTTP \(http.statusCode)），请稍后重试。") }
        }
        decisionHandler(response.canShowMIMEType ? .allow : .cancel)
    }
    func webView(_ webView:WKWebView,createWebViewWith configuration:WKWebViewConfiguration,for action:WKNavigationAction,windowFeatures:WKWindowFeatures)->WKWebView? {
        if webView === youtube,let url=action.request.url,isVideoURL(url) { loadRemote(url) }
        return nil
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) {
        if webView === appView,isLocal(webView.url),let navigation,navigation === appNavigation {
            pageLoaded=true
            let replies=queuedReplies;queuedReplies=[]
            for reply in replies { deliverReply(reply) }
            let queued=queuedEvents;queuedEvents=[]
            for item in queued { if let event=item["event"] as? String { emit(event,data:item["data"] ?? NSNull()) } }
            if remoteNavigation.loading || remoteNavigation.error != nil { emitRemoteNavigation() }
            runSmokeIfRequested()
        } else if webView === youtube {
            traceNavigation("did-finish",url:webView.url,ticket:navigation.flatMap{navigationTickets[$0]})
            if let navigation,let ticket=navigationTickets.removeValue(forKey:navigation),ticket == remoteNavigation.token {
                settleRemoteNavigation(ticket)
                youtube.evaluateJavaScript(modeScript(viewMode))
            }
        }
    }
    func webView(_ webView:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) {
        if webView === youtube { traceNavigation("did-start",url:webView.url,ticket:navigation.flatMap{navigationTickets[$0]}) }
        if webView === appView { guard let navigation,navigation === appNavigation else { return };pageLoaded=false;queuedReplies=[] }
        else if let navigation,navigationTickets[navigation] == nil,let target=pendingRemoteURL ?? youtube.url,isVideoURL(target) {
            navigationTickets[navigation]=beginRemoteNavigation(target)
        }
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) { navigationFailed(webView,navigation:navigation,error:error) }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) { navigationFailed(webView,navigation:navigation,error:error) }
    private func navigationFailed(_ webView:WKWebView,navigation:WKNavigation?,error:Error) {
        let ticket=navigation.flatMap{navigationTickets.removeValue(forKey:$0)}
        if webView === youtube { traceNavigation("did-fail",url:webView.url,type:(error as NSError).code,ticket:ticket) }
        if (error as NSError).code == NSURLErrorCancelled { return }
        if webView === youtube {
            guard let ticket,ticket == remoteNavigation.token else { return }
            settleRemoteNavigation(ticket,error:"视频页面加载失败（错误 \((error as NSError).code)），请检查网络后重试。")
        }
        else { presentFatal("学习界面加载失败：\(error.localizedDescription)") }
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
        if webView === appView { speech.stop();appNavigation=appView.reload() }
        else { reportRemoteFailure("视频页面停止运行，请重新打开视频。") }
    }
    func webView(_ webView:WKWebView,requestMediaCapturePermissionFor origin:WKSecurityOrigin,initiatedByFrame frame:WKFrameInfo,type:WKMediaCaptureType,decisionHandler:@escaping(WKPermissionDecision)->Void) {
        let allowed=webView === appView && frame.isMainFrame && isLocal(frame.request.url) && origin.protocol == "http" && origin.host == "127.0.0.1" && origin.port == localPort && type == .microphone
        decisionHandler(allowed ? .prompt : .deny)
    }
    private func backendExited(_ status:Int32) { presentFatal("本地后台服务已退出（\(status)）。请重新打开应用。") }
    private func presentFatal(_ message:String) {
        if let output=ProcessInfo.processInfo.environment["TINGJU_SMOKE_OUTPUT"],ProcessInfo.processInfo.environment["TINGJU_SMOKE_QUIT"] == "1" {
            try? jsonString(["success":false,"error":message]).write(toFile:output,atomically:true,encoding:.utf8);NSApp.terminate(nil);return
        }
        let alert=NSAlert();alert.messageText="Echo 暂时无法启动";alert.informativeText=message;alert.addButton(withTitle:"关闭")
        alert.beginSheetModal(for:window)
    }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        terminating=true
        guard let session=cookieSession else { return .terminateNow }
        session.flush { [weak self] result in
            switch result {
            case .success:sender.reply(toApplicationShouldTerminate:true)
            case .failure:
                sender.reply(toApplicationShouldTerminate:false)
                guard let self else { return };self.terminating=false
                self.window.makeKeyAndOrderFront(nil)
                let alert=NSAlert();alert.messageText="最新登录会话未能保存";alert.informativeText="请检查本机可用空间后重试退出，已有会话备份仍保留。";alert.addButton(withTitle:"好")
                alert.beginSheetModal(for:self.window)
            }
        }
        return .terminateLater
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
    func windowWillClose(_ notification:Notification) { terminating=true;speech.stop();startup.cancel();for task in loginTasks.values { task.cancel() };loginTasks=[:] }
    func applicationWillTerminate(_ notification:Notification) { terminating=true;setVideoFullscreen(false);cookieSession?.stop(); speech.stateChanged=nil;speech.stop();startup.cancel();for task in loginTasks.values { task.cancel() };loginTasks=[:];navigationDeadline?.cancel();backend.stop() }

    // Explicit development smoke entrypoint. No diagnostic or testing HTTP endpoint is exposed.
    private func runSmokeIfRequested() {
        guard let output=ProcessInfo.processInfo.environment["TINGJU_SMOKE_OUTPUT"],!output.isEmpty else { return }
        let translationText=ProcessInfo.processInfo.environment["TINGJU_SMOKE_TRANSLATE"] ?? ""
        let settingsSmoke=ProcessInfo.processInfo.environment["TINGJU_SMOKE_MODEL_SETTINGS"] == "1"
        let pronunciationSmoke=ProcessInfo.processInfo.environment["TINGJU_SMOKE_PRONUNCIATION"] == "1"
        let pronunciationScript="""
        const api=window.tingju;
        const start=performance.now();
        const recordings=await api.dictionaryPronunciations('hello');
        const coldMs=performance.now()-start;
        const warm=performance.now();
        const cached=await api.dictionaryPronunciations('hello');
        const warmMs=performance.now()-warm;
        const played=[];
        for(const {accent,url} of cached){
          if(!url.startsWith('data:audio/mpeg;base64,'))throw Error('unexpected source');
          const audio=new Audio(url);
          await new Promise((resolve,reject)=>{
            audio.onended=resolve;audio.onerror=()=>reject(Error('audio decode'));
            audio.play().catch(reject);
            setTimeout(()=>reject(Error('audio deadline')),5000);
          });
          played.push({accent,duration:audio.duration});
        }
        const requestId=crypto.randomUUID(),events=[];
        await new Promise((resolve,reject)=>{
          const off=api.onSpeech(state=>{
            if(state.requestId!==requestId)return;
            events.push(state.status);
            if(state.status==='finished'){off();resolve();}
            else if(state.status==='error'){off();reject(Error(state.error));}
          });
          api.speak({text:'hello world',requestId}).catch(reject);
          setTimeout(()=>reject(Error('speech deadline')),8000);
        });
        return {coldMs,warmMs,played,events,recordings:recordings.length};
        """
        let settingsScript="""
        const waitFor=async(selector,timeoutMs,matches=()=>true)=>{
          const deadline=performance.now()+timeoutMs;
          while(performance.now()<deadline){
            const element=[...document.querySelectorAll(selector)].find(matches);
            if(element)return element;
            await new Promise(resolve=>setTimeout(resolve,50));
          }
          throw new Error(`等待设置页元素超时 ${selector}`);
        };
        // WKWebView can finish navigation before React mounts the sidebar.
        const nav=await waitFor('button.nav-item',10000,element=>element.textContent.trim()==='设置');
        nav.click();
        await waitFor('.settings-card',10000);
        const cards=[...document.querySelectorAll('.settings-card')];
        const open=async index=>{
          cards[index].click();
          return await waitFor('.settings-page [role=dialog]',5000);
        };
        const close=async dialog=>{
          dialog.querySelector('[aria-label="关闭"]').click();
          await new Promise(resolve=>requestAnimationFrame(resolve));
        };
        const speech=await open(1);
        const voice=!!speech.querySelector('[aria-label="识别服务"]');
        await close(speech);
        const platforms=await open(2);
        const imports=platforms.querySelectorAll('.session-platform').length;
        await close(platforms);
        const advanced=document.querySelector('.advanced-settings');
        const overflow=[...document.querySelectorAll('.settings-page,.settings-card')].some(element=>element.scrollWidth>element.clientWidth+1);
        const after=await window.tingju.snapshot();
        return {cards:cards.length,equalHeight:new Set(cards.map(card=>card.offsetHeight)).size===1,
          voice,imports,advancedClosed:!advanced.open,paths:advanced.querySelectorAll('input').length,
          overflow,width:innerWidth,settingsUnchanged:JSON.stringify(snapshot.settings)===JSON.stringify(after.settings)};
        """
        let script="""
        const snapshot=await window.tingju.snapshot();
        if(\(ProcessInfo.processInfo.environment["TINGJU_SMOKE_CONNECT_LOCAL"] == "1" ? "true" : "false"))await window.tingju.importLocalProvider();
        const text=\(jsonString([translationText]))[0];
        const translation=text ? await window.tingju.translate(text) : null;
        \(pronunciationSmoke ? pronunciationScript : "")
        \(settingsSmoke ? settingsScript : "")
        return {bridge:typeof window.tingju.navigate,localOrigin:location.origin,title:document.title,videoCount:snapshot.videos.length,
          mediaRecorder:typeof MediaRecorder,mediaDevices:!!navigator.mediaDevices,hasAppHandler:!!window.webkit.messageHandlers.app,hasRemoteHandler:!!window.webkit.messageHandlers.player,translation};
        """
        appView.callAsyncJavaScript(script,arguments:[:],in:nil,in:.page) { result in
            let record:[String:Any]
            switch result { case .success(let value):record=["success":true,"result":value];case .failure(let error):record=["success":false,"error":error.localizedDescription,"scriptError":(error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? ""] }
            try? jsonString(record).write(toFile:output,atomically:true,encoding:.utf8)
            if ProcessInfo.processInfo.environment["TINGJU_SMOKE_QUIT"] == "1" { NSApp.terminate(nil) }
        }
    }
}

let app=NSApplication.shared
let delegate=Application()
app.delegate=delegate
app.run()

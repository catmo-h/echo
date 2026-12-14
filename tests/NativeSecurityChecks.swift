import Foundation
import CoreGraphics

@main
struct NativeSecurityChecks {
    static func main() throws {
        let allowed=["https://www.youtube.com/watch?v=dQw4w9WgXcQ","https://m.youtube.com/","https://youtu.be/dQw4w9WgXcQ"]
        for url in allowed { precondition(isYouTubeURL(URL(string:url)),"valid YouTube URL rejected") }
        let rejected=["https://youtube.com.attacker.example/","https://notyoutube.com/","https://youtube.com@attacker.example/","https://attacker@youtube.com/","http://youtube.com/","file:///etc/passwd","https://youtube.com:8443/"]
        for url in rejected { precondition(!isYouTubeURL(URL(string:url)),"unsafe navigation accepted: \(url)") }
        precondition(videoID(URL(string:"https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1")) == "dQw4w9WgXcQ")
        precondition(videoID(URL(string:"https://www.youtube.com/results?v=dQw4w9WgXcQ")) == nil)
        precondition(videoID(URL(string:"https://www.youtube.com/watch?v=short")) == nil)
        precondition(isVideoURL(URL(string:"https://search.bilibili.com/all?keyword=english")))
        let safariUA=navigationUserAgent(URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=1"),safariVersion:"26.1")!
        precondition(safariUA.contains("Version/26.1 Safari/605.1.15") && !safariUA.contains("Chrome"))
        precondition(navigationUserAgent(URL(string:"https://www.youtube.com/watch?v=dQw4w9WgXcQ"),safariVersion:"26.1") == nil)
        precondition(navigationUserAgent(URL(string:"https://b23.tv/test"),safariVersion:"26.1") == safariUA)
        precondition(navigationUserAgent(URL(string:"https://bilibili.com.attacker.test/"),safariVersion:"26.1") == nil)
        precondition(navigationUserAgent(URL(string:"https://www.bilibili.com/"),safariVersion:"26.1\r\nBad: header") == nil)
        precondition(navigationUserAgent(URL(string:"https://www.bilibili.com/"),safariVersion:nil) == nil)
        precondition(!isVideoURL(URL(string:"https://bilibili.com.attacker.test/")))
        precondition(!isVideoURL(URL(string:"http://www.bilibili.com/")))
        precondition(videoID(URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=2")) == "bilibili:BV59cc94a53c:p2")
        precondition(videoID(URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=0")) == nil)
        precondition(reportedVideoKey(URL(string:"https://www.bilibili.com/video/av123/?p=2")!,reported:"bilibili:BV59cc94a53c:p2",aid:"123") == "bilibili:BV59cc94a53c:p2")
        precondition(reportedVideoKey(URL(string:"https://www.bilibili.com/video/av123/?p=2")!,reported:"bilibili:BV59cc94a53c:p2",aid:"456") == nil)
        let biliSearch=try navigationURL("English",provider:"bilibili")
        precondition(biliSearch.host == "search.bilibili.com" && URLComponents(url:biliSearch,resolvingAgainstBaseURL:false)?.queryItems?.first?.name == "keyword")
        let biliKeyURL=try navigationURL("bilibili:BV59cc94a53c:p2")
        precondition(videoID(biliKeyURL) == "bilibili:BV59cc94a53c:p2")
        precondition(isBilibiliSubtitleURL(URL(string:"https://i0.hdslb.com/bfs/subtitle/test.json")))
        precondition(!isBilibiliSubtitleURL(URL(string:"https://i0.hdslb.com.attacker.test/bfs/subtitle/test.json")))
        precondition(!isBilibiliSubtitleURL(URL(string:"https://i0.hdslb.com/bfs/archive/test.json")))
        precondition(isBilibiliPlayerAPI(URL(string:"https://api.bilibili.com/x/player/wbi/v2?bvid=BV59cc94a53c&cid=222")))
        precondition(!isBilibiliPlayerAPI(URL(string:"https://api.bilibili.com/x/player/wbi/v2?bvid=BV59cc94a53c&cid=222&redirect=other")))
        let tencentURL="https://v.qq.com/x/cover/abcdefghijklmnop/abc123def45.html"
        precondition(isTencentURL(URL(string:tencentURL)))
        precondition(videoID(URL(string:"https://v.qq.com/x/page/abc123def45.html")) == "tencent:abc123def45")
        precondition(videoID(URL(string:"https://v.qq.com/x/cover/abcdefghijklmno/abc123def45.html")) == "tencent:abc123def45")
        precondition(videoID(URL(string:"https://v.qq.com/x/cover/abcdefghijklmno.html?vid=abc123def45")) == "tencent:abc123def45")
        precondition(videoID(URL(string:"https://m.v.qq.com/x/m/play?vid=abc123def45")) == "tencent:abc123def45")
        precondition(videoID(URL(string:"https://v.qq.com/x/page/abc123def45.html?vid=other123456")) == nil)
        precondition(!isVideoURL(URL(string:"https://v.qq.com.attacker.test/x/page/abc123def45.html")))
        precondition(!isVideoURL(URL(string:"https://mail.qq.com/")))
        precondition(navigationUserAgent(URL(string:tencentURL),safariVersion:"26.1") == safariUA)
        let tencentKeyURL=try navigationURL("tencent:abc123def45")
        precondition(videoID(tencentKeyURL) == "tencent:abc123def45")
        let tencentSearch=try navigationURL("日本語",provider:"tencent")
        precondition(tencentSearch.host == "v.qq.com" && tencentSearch.path == "/x/search")
        let search=try navigationURL("English & 中文")
        precondition(URLComponents(url:search,resolvingAgainstBaseURL:false)?.queryItems?.first?.value == "English & 中文")
        do { _=try navigationURL("javascript:alert(1)");preconditionFailure("unsafe scheme accepted") } catch {}
        precondition(isCaptionURL(URL(string:"https://www.youtube.com/api/timedtext?v=x")))
        precondition(isCaptionURL(URL(string:"https://video.google.com/timedtext?v=x")))
        precondition(!isCaptionURL(URL(string:"https://www.youtube.com/api/other")))
        precondition(!isCaptionURL(URL(string:"https://www.youtube.com.attacker.example/api/timedtext")))
        precondition(!isCaptionURL(URL(string:"https://googlevideo.com/videoplayback")))
        let cookie=HTTPCookie(properties:[.domain:".youtube.com",.path:"/api",.name:"session",.value:"test-only",.secure:"TRUE"])!
        precondition(cookieMatches(cookie,url:URL(string:"https://www.youtube.com/api/timedtext")!))
        precondition(!cookieMatches(cookie,url:URL(string:"https://www.youtube.com/apievil")!))
        precondition(!cookieMatches(cookie,url:URL(string:"https://youtube.com.attacker.example/api/timedtext")!))
        precondition(!cookieMatches(cookie,url:URL(string:"http://www.youtube.com/api/timedtext")!))
        let clipped=browserPlacement(bounds:NSRect(x:200,y:20,width:640,height:360),clip:NSRect(x:176,y:72,width:900,height:700),viewport:NSSize(width:1440,height:900),visible:true)
        precondition(clipped.clipFrame == NSRect(x:200,y:72,width:640,height:308))
        precondition(clipped.contentFrame == NSRect(x:0,y:-52,width:640,height:360))
        precondition(!browserPlacement(bounds:NSRect(x:200,y:-400,width:640,height:360),clip:nil,viewport:NSSize(width:1440,height:900),visible:true).visible)
        precondition(shortcutKey("R",code:"KeyR") == "r")
        precondition(shortcutKey("r",code:"KeyS") == nil)
        precondition(shortcutKey("ArrowLeft",code:"ArrowLeft") == "ArrowLeft")
        let expected="视频尚未准备好，请稍后重试。"
        for message in [expected,"Error: "+expected] {
            let error=NSError(domain:"WKErrorDomain",code:4,userInfo:["WKJavaScriptExceptionMessage":message,NSLocalizedDescriptionKey:"A JavaScript exception occurred"])
            precondition(playerScriptErrorMessage(error,command:"play") == expected)
        }
        let remote=NSError(domain:"WKErrorDomain",code:4,userInfo:["WKJavaScriptExceptionMessage":"TypeError: https://video.example/videoplayback?signature=test-secret", "WKJavaScriptExceptionSourceURL":"https://example.test/private", "WKJavaScriptExceptionLineNumber":17,"WKJavaScriptExceptionColumnNumber":9])
        let safe=playerScriptErrorMessage(remote,command:"seek")
        precondition(safe.contains("TypeError") && safe.contains("行17") && safe.contains("列9") && safe.contains("跳转"))
        precondition(!safe.contains("https") && !safe.contains("test-secret") && !safe.contains("example"))
        let disguised=NSError(domain:"WKErrorDomain",code:4,userInfo:["WKJavaScriptExceptionMessage":expected+" https://example.test/?key=test-secret", "WKJavaScriptExceptionLineNumber":"https://private.test"])
        precondition(!playerScriptErrorMessage(disguised,command:"play").contains("https"))
        var navigation=RemoteNavigationProgress()
        let home=navigation.begin(URL(string:"https://www.youtube.com/")!)
        let biliNavigation=RemoteNavigationProgress()
        var switching=biliNavigation
        _=switching.begin(URL(string:"https://www.youtube.com/")!)
        let selected=switching.begin(URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=2")!)
        for _ in 0..<20 {
            precondition(!switching.acceptsPolicy(URL(string:"https://www.youtube.com/")!,explicitUserAction:false),"A delayed startup page cannot replace the selected platform")
            precondition(switching.acceptsPolicy(URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=2")!,explicitUserAction:false))
        }
        precondition(switching.token == selected && switching.loading,"Policy checks must not restart navigation or extend its deadline")
        precondition(switching.acceptsPolicy(URL(string:"https://www.youtube.com/")!,explicitUserAction:true),"An explicit cross-platform link or history action is allowed")
        precondition(switching.finish(selected))
        precondition(!switching.acceptsPolicy(URL(string:"https://www.youtube.com/")!,explicitUserAction:false),"A delayed startup policy cannot replace a platform that already finished loading")
        precondition(switching.acceptsPolicy(URL(string:"https://www.bilibili.com/")!,explicitUserAction:false),"Same-platform redirects remain available")
        precondition(switching.acceptsPolicy(URL(string:"https://www.youtube.com/")!,explicitUserAction:true),"Explicit links/history remain available after loading")
        let diagnostic=navigationDiagnosticIdentity(URL(string:"https://www.bilibili.com/video/BV59cc94a53c/?p=2&token=private-test-cookie"))
        precondition(diagnostic == ["provider":"bilibili","key":"bilibili:BV59cc94a53c:p2"])
        let diagnosticJSON=String(data:try JSONSerialization.data(withJSONObject:diagnostic),encoding:.utf8)!
        precondition(!diagnosticJSON.contains("private-test-cookie") && !diagnosticJSON.contains("https"))
        let requestedURL=URL(string:"https://www.youtube.com/watch?v=dQw4w9WgXcQ")!
        let watch=navigation.begin(requestedURL)
        precondition(!navigation.finish(home,error:"stale homepage failed"))
        precondition(navigation.loading && navigation.error == nil && videoID(navigation.target) == "dQw4w9WgXcQ")
        precondition(navigation.finish(watch,error:"timed out"))
        precondition(!navigation.finish(watch),"A late success cannot erase a navigation timeout")
        precondition(navigation.error == "timed out" && !navigation.loading)
        let oldPlaying:[String:Any]=["url":"https://www.bilibili.com/video/BV59cc94a53c/?p=2","videoId":"bilibili:BV59cc94a53c:p2","provider":"bilibili","cid":"222","seekToken":"old-seek","boundaryReached":true,"ready":true,"time":19.0,"paused":false]
        for _ in 0..<3 {
            let stale=navigation.decoratingPlayerState(oldPlaying)
            precondition(stale["ready"] as? Bool == false && stale["error"] as? String == "timed out" && stale["loading"] as? Bool == false,"Polling an old playing page must preserve the failed navigation")
            precondition(stale["url"] as? String == requestedURL.absoluteString && stale["videoId"] as? String == "dQw4w9WgXcQ" && stale["provider"] as? String == "youtube","Repeated old-page polls must not redirect the retry action to the previous video or platform")
            precondition(stale["cid"] == nil && stale["seekToken"] == nil && stale["boundaryReached"] == nil,"Old page playback identifiers must not be attached to the failed target")
        }
        let retry=navigation.begin(navigation.target!)
        precondition(navigation.error == nil && navigation.loading)
        let retrying=navigation.decoratingPlayerState(oldPlaying)
        precondition(retrying["ready"] as? Bool == false && retrying["loading"] as? Bool == true && retrying["error"] == nil)
        precondition(retrying["url"] as? String == requestedURL.absoluteString && retrying["videoId"] as? String == "dQw4w9WgXcQ" && retrying["provider"] as? String == "youtube","A retry must keep the requested target until its own navigation completes")
        precondition(retrying["cid"] == nil && retrying["seekToken"] == nil && retrying["boundaryReached"] == nil)
        precondition(!navigation.finish(watch,error:"old failure"))
        precondition(navigation.finish(retry) && !navigation.loading && navigation.error == nil)
        let currentPlaying:[String:Any]=["url":requestedURL.absoluteString,"videoId":"dQw4w9WgXcQ","provider":"youtube","ready":true,"time":9.0,"paused":true,"seekToken":"current-seek","boundaryReached":false]
        let restored=navigation.decoratingPlayerState(currentPlaying)
        precondition(restored["ready"] as? Bool == true && restored["error"] == nil,"Explicit retry can recover after a failure")
        var expectedPlaying=currentPlaying;expectedPlaying["loading"]=false
        precondition(NSDictionary(dictionary:restored).isEqual(to:expectedPlaying),"Successful navigation must pass through the current page's normal clock and seek receipt")
        print("Native security checks passed: navigation origins, caption endpoints, cookie scope, and safe Chinese WebKit error mapping without remote text or URLs.")
    }
}

import Foundation
import Security
import CFNetwork
import CoreGraphics
import Darwin

struct TingjuError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

let seekTimeoutMessage="视频跳转等待超时，请重试或重新加载视频。"

/// Accept only bounded playback measurements associated with our own request.
/// The remote page is untrusted even when a fixed timeout message was returned.
func validatedSeekTimeoutDiagnostic(_ value:Any?,expectedToken:String) -> [String:Any]? {
    guard UUID(uuidString:expectedToken) != nil,
          let snapshot=value as? [String:Any],Set(snapshot.keys) == ["seekToken","diagnostic"],
          snapshot["seekToken"] as? String == expectedToken,
          let source=snapshot["diagnostic"] as? [String:Any] else { return nil }
    let keys:Set<String>=["provider","target","currentTime","duration","readyState","networkState","seeking","paused","seekable","buffered","sawSeeking","sawSeeked","elapsedMs","sameVideo","sameIdentity"]
    guard Set(source.keys) == keys,let provider=source["provider"] as? String,["youtube","bilibili","tencent"].contains(provider) else { return nil }
    func number(_ value:Any?,maximum:Double,integer:Bool=false) -> NSNumber? {
        guard let value=value as? NSNumber,CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.doubleValue.isFinite,value.doubleValue >= 0,value.doubleValue <= maximum,
              !integer || value.doubleValue.rounded() == value.doubleValue else { return nil }
        return value
    }
    var result:[String:Any]=["seekToken":expectedToken,"provider":provider]
    for (key,maximum,integer) in [("target",604800.0,false),("readyState",4.0,true),("networkState",3.0,true),("elapsedMs",86400000.0,false)] {
        guard let value=number(source[key],maximum:maximum,integer:integer) else { return nil };result[key]=value
    }
    for key in ["currentTime","duration"] {
        if source[key] is NSNull { result[key]=NSNull() }
        else { guard let value=number(source[key],maximum:604800) else { return nil };result[key]=value }
    }
    for key in ["seeking","paused","sawSeeking","sawSeeked","sameVideo","sameIdentity"] {
        guard let value=source[key] as? NSNumber,CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
        result[key]=value.boolValue
    }
    for key in ["seekable","buffered"] {
        guard let rows=source[key] as? [Any],rows.count <= 8 else { return nil }
        var ranges:[[Double]]=[],lastEnd=0.0
        for row in rows {
            guard let pair=row as? [Any],pair.count == 2,
                  let start=number(pair[0],maximum:604800)?.doubleValue,
                  let end=number(pair[1],maximum:604800)?.doubleValue,
                  start >= lastEnd,end >= start else { return nil }
            ranges.append([start,end]);lastEnd=end
        }
        result[key]=ranges
    }
    return result
}

/// Append only validated JSON to the fixed private file. A full file is retained
/// untouched; neither a remote filename nor a symlink can redirect this write.
@discardableResult func recordSeekTimeoutDiagnostic(_ value:Any?,expectedToken:String,dataDirectory:URL) -> Bool {
    guard let record=validatedSeekTimeoutDiagnostic(value,expectedToken:expectedToken),
          var line=try? JSONSerialization.data(withJSONObject:record,options:.sortedKeys),line.count < 4096 else { return false }
    line.append(10)
    let directory=dataDirectory.appendingPathComponent("diagnostics",isDirectory:true)
    let manager=FileManager.default
    if !manager.fileExists(atPath:directory.path) {
        do { try manager.createDirectory(at:directory,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700]) }
        catch { return false }
    }
    let folder=directory.withUnsafeFileSystemRepresentation { path in path.map { Darwin.open($0,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC) } ?? -1 }
    guard folder >= 0 else { return false };defer { Darwin.close(folder) }
    let file=Darwin.openat(folder,"seek-timeouts.jsonl",O_WRONLY|O_APPEND|O_CREAT|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC,mode_t(0o600))
    guard file >= 0 else { return false };defer { Darwin.close(file) }
    var lock=flock();lock.l_type=Int16(F_WRLCK);lock.l_whence=Int16(SEEK_SET)
    guard Darwin.fcntl(file,F_SETLK,&lock) == 0 else { return false } // Released by close; never waits on another writer.
    var attributes=stat()
    guard Darwin.fstat(file,&attributes) == 0,(attributes.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG),
          attributes.st_size >= 0,attributes.st_size <= 128*1024-Int64(line.count) else { return false }
    return line.withUnsafeBytes { bytes in Darwin.write(file,bytes.baseAddress,bytes.count) == bytes.count }
}

/// Only the latest top-level navigation can settle the loading/error state.
struct RemoteNavigationProgress {
    private(set) var token=0
    private(set) var target:URL?
    private(set) var loading=false
    private(set) var error:String?
    mutating func begin(_ target:URL) -> Int {
        token += 1;self.target=target;loading=true;error=nil;return token
    }
    @discardableResult mutating func finish(_ ticket:Int,error:String?=nil) -> Bool {
        guard ticket == token,loading else { return false }
        loading=false;self.error=error;return true
    }
    func acceptsPolicy(_ url:URL,explicitUserAction:Bool) -> Bool {
        guard let target,!explicitUserAction else { return true }
        // A delayed policy can arrive after the selected platform finishes.
        // Keep that platform until another app request or explicit link/history.
        return videoProvider(url) == videoProvider(target)
    }
    func decoratingPlayerState(_ state:[String:Any]) -> [String:Any] {
        var result=state
        result["loading"]=loading
        if loading || error != nil {
            result["ready"]=false
            if let target {
                result["url"]=target.absoluteString
                result["videoId"]=videoID(target) as Any? ?? NSNull()
                result["provider"]=videoProvider(target)
                result.removeValue(forKey:"cid")
                result.removeValue(forKey:"seekToken")
                result.removeValue(forKey:"boundaryReached")
            }
        }
        if let error { result["error"]=error }
        return result
    }
}

func navigationDiagnosticIdentity(_ url:URL?) -> [String:String] {
    guard let url else { return ["provider":"none","key":"none"] }
    guard isVideoURL(url) else { return ["provider":"unsupported","key":"none"] }
    return ["provider":videoProvider(url),"key":videoID(url) ?? "browse"]
}

/// Only our own fixed messages may cross from the remote script into the UI.
/// Unknown exceptions expose their category and numeric position, never their
/// arbitrary text, source URL, stack, or the complete WebKit userInfo dictionary.
func playerScriptErrorMessage(_ error:Error,command:String) -> String {
    let native=error as NSError
    guard native.domain == "WKErrorDomain" else { return "播放器操作未完成，请重试。" }
    let raw=native.userInfo["WKJavaScriptExceptionMessage"] as? String ?? ""
    let message=raw.hasPrefix("Error: ") ? String(raw.dropFirst(7)) : raw
    let known:Set<String>=[
        "视频尚未准备好，请稍后重试。","请等待视频广告结束。","视频正在切换，请稍后重试。",
        "句末超出视频时长，请调整字幕时间。","当前 WebKit 不支持句末自动暂停，视频已暂停。",
        "视频跳转未完成，请重试。","视频已经切换，请重试。",seekTimeoutMessage,"视频跳转已取消。"
    ]
    if known.contains(message) { return message }
    let labels=["play":"播放","pause":"暂停","seek":"跳转","rate":"调速"]
    var details=[labels[command] ?? "播放操作","WK\(native.code)"]
    let category=raw.split(separator:":",maxSplits:1).first.map(String.init) ?? ""
    if ["Error","TypeError","ReferenceError","SyntaxError","RangeError","NotAllowedError","AbortError","NotSupportedError","InvalidStateError"].contains(category) { details.append(category) }
    for (key,label) in [("WKJavaScriptExceptionLineNumber","行"),("WKJavaScriptExceptionColumnNumber","列")] {
        if let value=native.userInfo[key] as? NSNumber,value.doubleValue.isFinite,value.doubleValue >= 0,value.doubleValue <= 1000000,value.doubleValue.rounded() == value.doubleValue { details.append("\(label)\(value.intValue)") }
    }
    return "播放器操作未完成，请重试。（\(details.joined(separator:" · "))）"
}

struct BrowserPlacement {
    let clipFrame:NSRect
    let contentFrame:NSRect
    let visible:Bool
}

func browserPlacement(bounds:NSRect,clip:NSRect?,viewport:NSSize,visible:Bool)->BrowserPlacement {
    let window=NSRect(origin:.zero,size:viewport)
    let intersection=bounds.intersection(clip ?? window).intersection(window)
    guard visible,bounds.width > 0,bounds.height > 0,!intersection.isNull,!intersection.isEmpty else {
        return BrowserPlacement(clipFrame:.zero,contentFrame:.zero,visible:false)
    }
    return BrowserPlacement(clipFrame:intersection,contentFrame:NSRect(x:bounds.minX-intersection.minX,y:bounds.minY-intersection.minY,width:bounds.width,height:bounds.height),visible:true)
}

func shortcutKey(_ key:String,code:String)->String? {
    let normalized=key.count == 1 ? key.lowercased() : key
    let permitted:[String:String]=[" ":"Space","ArrowLeft":"ArrowLeft","ArrowRight":"ArrowRight","r":"KeyR","t":"KeyT"]
    return permitted[normalized] == code ? normalized : nil
}

func isYouTubeURL(_ url: URL?) -> Bool {
    guard let url, url.scheme == "https", let host = url.host?.lowercased(),
          url.user == nil, url.password == nil, url.port == nil || url.port == 443 else { return false }
    return host == "youtube.com" || host.hasSuffix(".youtube.com") || host == "youtu.be"
}

func isBilibiliURL(_ url:URL?) -> Bool {
    guard let url,url.scheme == "https",let host=url.host?.lowercased(),url.user == nil,url.password == nil,url.port == nil || url.port == 443 else { return false }
    return host == "bilibili.com" || host.hasSuffix(".bilibili.com") || host == "b23.tv"
}
func isTencentURL(_ url:URL?) -> Bool {
    guard let url,url.scheme == "https",let host=url.host?.lowercased(),url.user == nil,url.password == nil,url.port == nil || url.port == 443 else { return false }
    return ["v.qq.com","m.v.qq.com"].contains(host)
}
func isVideoURL(_ url:URL?) -> Bool { isYouTubeURL(url) || isBilibiliURL(url) || isTencentURL(url) }
func videoProvider(_ url:URL?) -> String { isTencentURL(url) ? "tencent" : isBilibiliURL(url) ? "bilibili" : "youtube" }

/// macOS WKWebView omits Safari's Version/Safari tokens. Bilibili's first-party
/// browser gate consequently classifies it as an unsupported "WebKit" browser.
/// Tencent similarly negotiates playback through its supported-browser gate.
/// Use the installed system Safari version for these platforms, retaining WebKit's
/// standard frozen macOS/engine tokens. Never impersonate Chromium or alter YT UA.
func installedSafariVersion() -> String? {
    for path in ["/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/Info.plist","/Applications/Safari.app/Contents/Info.plist"] {
        guard let bytes=try? Data(contentsOf:URL(fileURLWithPath:path)),
              let info=(try? PropertyListSerialization.propertyList(from:bytes,format:nil)) as? [String:Any],
              info["CFBundleIdentifier"] as? String == "com.apple.Safari",
              let version=info["CFBundleShortVersionString"] as? String,
              version.range(of:"^[0-9]{1,3}(?:\\.[0-9]{1,3}){0,2}$",options:.regularExpression) != nil else { continue }
        return version
    }
    return nil
}
func navigationUserAgent(_ url:URL?,safariVersion:String?) -> String? {
    guard isBilibiliURL(url) || isTencentURL(url),let version=safariVersion,
          version.range(of:"^[0-9]{1,3}(?:\\.[0-9]{1,3}){0,2}$",options:.regularExpression) != nil else { return nil }
    return "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/\(version) Safari/605.1.15"
}
func validVideoKey(_ value:String) -> Bool {
    value.range(of:"^(?:[A-Za-z0-9_-]{11}|bilibili:BV[A-Za-z0-9]{10}:p[1-9][0-9]{0,4}|tencent:[A-Za-z0-9]{11})$",options:.regularExpression) != nil
}
func bilibiliPage(_ url:URL) -> Int? {
    let raw=URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name == "p"})?.value ?? "1"
    guard let page=Int(raw),(1...99999).contains(page),String(page) == raw else { return nil };return page
}
func videoID(_ url:URL?) -> String? {
    guard let url,isVideoURL(url) else { return nil }
    let parts=url.path.split(separator:"/").map(String.init)
    if isTencentURL(url) {
        let queries=URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.filter{$0.name == "vid"} ?? []
        let expression="^/x/(?:page|cover/[A-Za-z0-9]{15})/([A-Za-z0-9]{11})\\.html$"
        let regex=try! NSRegularExpression(pattern:expression)
        let range=NSRange(url.path.startIndex...,in:url.path)
        let pathID=regex.firstMatch(in:url.path,range:range).flatMap{Range($0.range(at:1),in:url.path)}.map{String(url.path[$0])}
        if let id=pathID { return queries.isEmpty || queries.count == 1 && queries[0].value == id ? "tencent:"+id : nil }
        if (["/txp/iframe/player.html","/x/m/play"].contains(url.path) || url.path.range(of:"^/x/cover/[A-Za-z0-9]{15}\\.html$",options:.regularExpression) != nil),queries.count == 1,let id=queries[0].value,id.range(of:"^[A-Za-z0-9]{11}$",options:.regularExpression) != nil { return "tencent:"+id }
        return nil
    }
    if isBilibiliURL(url) {
        guard parts.count == 2,parts[0] == "video",parts[1].range(of:"^BV[A-Za-z0-9]{10}$",options:.regularExpression) != nil,let page=bilibiliPage(url) else { return nil }
        return "bilibili:\(parts[1]):p\(page)"
    }
    let value:String?
    if url.host == "youtu.be" { value=parts.first }
    else if url.path == "/watch" { value=URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name == "v"})?.value }
    else if parts.count >= 2 && ["shorts","live","embed"].contains(parts[0]) { value=parts[1] }
    else { value=nil }
    guard let value,value.range(of:"^[A-Za-z0-9_-]{11}$",options:.regularExpression) != nil else { return nil };return value
}
func reportedVideoKey(_ url:URL,reported:String?,aid:String?) -> String? {
    if let key=videoID(url) { return key }
    guard isBilibiliURL(url),let reported,validVideoKey(reported),reported.hasPrefix("bilibili:"),let page=bilibiliPage(url),reported.hasSuffix(":p\(page)"),let aid,aid.range(of:"^[0-9]+$",options:.regularExpression) != nil else { return nil }
    return Array(url.path.split(separator:"/").map(String.init).prefix(2)) == ["video","av"+aid] ? reported : nil
}
func navigationURL(_ input:String,provider:String="youtube") throws -> URL {
    guard ["youtube","bilibili","tencent"].contains(provider) else { throw TingjuError(message:"视频平台无效。") }
    let value=input.trimmingCharacters(in:.whitespacesAndNewlines)
    guard value.count <= 4096 else { throw TingjuError(message:"链接或搜索词太长。") }
    if value.isEmpty { if provider == "tencent" { return URL(string:"https://v.qq.com/")! };return URL(string:provider == "bilibili" ? "https://www.bilibili.com/" : "https://www.youtube.com/")! }
    if value.hasPrefix("tencent:"),validVideoKey(value) { return URL(string:"https://v.qq.com/x/page/"+String(value.dropFirst(8))+".html")! }
    if value.hasPrefix("bilibili:"),validVideoKey(value) {
        let parts=value.split(separator:":");return URL(string:"https://www.bilibili.com/video/\(parts[1])/?p=\(parts[2].dropFirst())")!
    }
    if value.range(of:"^[a-zA-Z][a-zA-Z0-9+.-]*:",options:.regularExpression) != nil || value.hasPrefix("//") {
        guard let url=URL(string:value),isVideoURL(url) else { throw TingjuError(message:"这里只能打开 HTTPS 的 YouTube、Bilibili 或腾讯视频链接。") };return url
    }
    if value.range(of:#"^(?:(?:www|m|music)\.)?youtube\.com(?:/|$)|^youtu\.be(?:/|$)|^(?:(?:www|m|search|space)\.)?bilibili\.com(?:/|$)|^b23\.tv(?:/|$)|^(?:m\.)?v\.qq\.com(?:/|$)"#,options:[.regularExpression,.caseInsensitive]) != nil {
        guard let url=URL(string:"https://"+value),isVideoURL(url) else { throw TingjuError(message:"视频链接无效。") };return url
    }
    if value.range(of:"^(?:BV[A-Za-z0-9]{10}|av[0-9]+)$",options:.regularExpression) != nil { return URL(string:"https://www.bilibili.com/video/"+value+"/")! }
    if provider == "youtube",value.range(of:"^[A-Za-z0-9_-]{11}$",options:.regularExpression) != nil { return URL(string:"https://www.youtube.com/watch?v="+value)! }
    if provider == "tencent" { var target=URLComponents(string:"https://v.qq.com/x/search/")!;target.queryItems=[URLQueryItem(name:"q",value:value)];return target.url! }
    var components=URLComponents(string:provider == "bilibili" ? "https://search.bilibili.com/all" : "https://www.youtube.com/results")!
    components.queryItems=[URLQueryItem(name:provider == "bilibili" ? "keyword" : "search_query",value:value)]
    return components.url!
}

func isCaptionURL(_ url: URL?) -> Bool {
    guard let url,url.scheme == "https",let host=url.host?.lowercased(),url.user == nil,url.password == nil,
          url.port == nil || url.port == 443 else { return false }
    return ((host == "youtube.com" || host.hasSuffix(".youtube.com")) && url.path == "/api/timedtext") ||
           (host == "video.google.com" && url.path == "/timedtext")
}

func isBilibiliSubtitleURL(_ url:URL?) -> Bool {
    guard let url,url.scheme == "https",url.user == nil,url.password == nil,url.port == nil || url.port == 443,
          ["i0.hdslb.com","i1.hdslb.com","i2.hdslb.com","aisubtitle.hdslb.com"].contains(url.host?.lowercased() ?? "") else { return false }
    return url.path.range(of:"^/bfs/(?:subtitle|ai_subtitle)/[^\\s]+\\.json$",options:.regularExpression) != nil
}
func isBilibiliPlayerAPI(_ url:URL?) -> Bool {
    guard let url,url.scheme == "https",url.host == "api.bilibili.com",url.path == "/x/player/wbi/v2",url.user == nil,url.password == nil,url.port == nil || url.port == 443 else { return false }
    let query=URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems ?? []
    return query.count == 2 && query.first(where:{$0.name == "bvid"})?.value?.range(of:"^BV[A-Za-z0-9]{10}$",options:.regularExpression) != nil && query.first(where:{$0.name == "cid"})?.value?.range(of:"^[1-9][0-9]*$",options:.regularExpression) != nil
}

func cookieMatches(_ cookie: HTTPCookie, url: URL) -> Bool {
    guard let host=url.host?.lowercased() else { return false }
    let domain=cookie.domain.lowercased()
    let hostMatch=domain.hasPrefix(".") ? (host == String(domain.dropFirst()) || host.hasSuffix(domain)) : host == domain
    let pathMatch=url.path == cookie.path || (url.path.hasPrefix(cookie.path) && (cookie.path.hasSuffix("/") || url.path.dropFirst(cookie.path.count).hasPrefix("/")))
    return hostMatch && pathMatch && (!cookie.isSecure || url.scheme == "https") && (cookie.expiresDate == nil || cookie.expiresDate! > Date())
}

func loadSecretKey() throws -> String {
    if let provided=ProcessInfo.processInfo.environment["TINGJU_SECRET_KEY"], let decoded=Data(base64Encoded:provided),decoded.count == 32 { return provided }
    var query:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"app.tingju.local-encryption",kSecAttrAccount as String:"data-key",kSecReturnData as String:true,kSecMatchLimit as String:kSecMatchLimitOne]
    let readOnly=ProcessInfo.processInfo.environment["TINGJU_KEYCHAIN_READ_ONLY"] == "1"
    if readOnly { query[kSecUseAuthenticationUI as String]=kSecUseAuthenticationUIFail }
    var item:CFTypeRef?
    let status=SecItemCopyMatching(query as CFDictionary,&item)
    if status == errSecSuccess,let data=item as? Data,data.count == 32 { return data.base64EncodedString() }
    if readOnly { throw TingjuError(message:"只读校验无法读取应用加密密钥（\(status)），没有修改钥匙串。") }
    guard status == errSecItemNotFound else { throw TingjuError(message:"无法读取本机钥匙串（\(status)）。请确认钥匙串已解锁。") }
    var bytes=[UInt8](repeating:0,count:32)
    guard SecRandomCopyBytes(kSecRandomDefault,bytes.count,&bytes) == errSecSuccess else { throw TingjuError(message:"无法生成本机加密密钥。") }
    let data=Data(bytes)
    let add:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"app.tingju.local-encryption",kSecAttrAccount as String:"data-key",kSecValueData as String:data,kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    let save=SecItemAdd(add as CFDictionary,nil)
    guard save == errSecSuccess else { throw TingjuError(message:"无法保存本机加密密钥（\(save)）。") }
    return data.base64EncodedString()
}

func systemProxyURL() -> String? {
    guard let settings=CFNetworkCopySystemProxySettings()?.takeRetainedValue() as? [String:Any] else { return nil }
    for prefix in ["HTTPS","HTTP"] {
        guard (settings[prefix+"Enable"] as? NSNumber)?.intValue == 1,
              let host=settings[prefix+"Proxy"] as? String,!host.isEmpty,
              host.rangeOfCharacter(from:.whitespacesAndNewlines) == nil,
              let port=settings[prefix+"Port"] as? Int,(1...65535).contains(port) else { continue }
        var components=URLComponents();components.scheme="http";components.host=host;components.port=port
        if let url=components.url { return url.absoluteString }
    }
    return nil
}

final class CaptionFetcher: NSObject, URLSessionTaskDelegate {
    private var current: URLSession?
    private var host: String = ""
    private var exactURL:URL?
    private func allowed(_ url:URL?) -> Bool { isCaptionURL(url) || (url == exactURL && (isBilibiliPlayerAPI(url) || isBilibiliSubtitleURL(url))) }
    func fetch(_ url: URL, cookies:[HTTPCookie], authorizedBilibiliURL:URL?=nil, completion:@escaping(Result<String,Error>)->Void) {
        exactURL=authorizedBilibiliURL
        guard allowed(url) else { completion(.failure(TingjuError(message:"字幕地址不在允许范围内。")));return }
        host=url.host ?? ""
        let configuration=URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest=30
        configuration.timeoutIntervalForResource=30
        configuration.httpShouldSetCookies=false
        configuration.httpCookieStorage=nil
        let session=URLSession(configuration:configuration,delegate:self,delegateQueue:nil)
        current=session
        var request=URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:30)
        // Subtitle CDNs receive no account cookies, including bilibili.com CDN hosts.
        let selected=isBilibiliSubtitleURL(url) ? [] : cookies.filter{cookieMatches($0,url:url)}
        if !selected.isEmpty { request.setValue(selected.map{"\($0.name)=\($0.value)"}.joined(separator:"; "),forHTTPHeaderField:"Cookie") }
        request.setValue(isCaptionURL(url) ? "https://www.youtube.com/" : "https://www.bilibili.com/",forHTTPHeaderField:"Referer")
        request.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",forHTTPHeaderField:"User-Agent")
        session.dataTask(with:request) { data,response,error in
            defer { session.finishTasksAndInvalidate();self.current=nil }
            if let error { completion(.failure(error));return }
            guard let http=response as? HTTPURLResponse,(200...299).contains(http.statusCode),self.allowed(http.url) else {
                completion(.failure(TingjuError(message:"字幕服务器返回错误（\((response as? HTTPURLResponse)?.statusCode ?? 0)）。")));return
            }
            guard let data,data.count <= 20*1024*1024,let text=String(data:data,encoding:.utf8) else { completion(.failure(TingjuError(message:"字幕响应无效或过大。")));return }
            completion(.success(text))
        }.resume()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler:@escaping(URLRequest?)->Void) {
        guard let url=request.url,url.host == host,allowed(url) else { completionHandler(nil);return }
        completionHandler(request)
    }
}

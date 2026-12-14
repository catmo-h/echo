import Foundation
import WebKit
import CryptoKit

func browserStoreIdentifier(dataDirectory:URL) throws -> UUID {
    let fm=FileManager.default
    try fm.createDirectory(at:dataDirectory,withIntermediateDirectories:true)
    let file=dataDirectory.appendingPathComponent("browser-store-id")
    if fm.fileExists(atPath:file.path) {
        guard let data=try? Data(contentsOf:file),data.count <= 100,let text=String(data:data,encoding:.utf8),let id=UUID(uuidString:text.trimmingCharacters(in:.whitespacesAndNewlines)) else { throw TingjuError(message:"本机浏览资料标识无效，请联系支持；已有登录资料没有被删除。") }
        return id
    }
    let id=UUID()
    try Data((id.uuidString+"\n").utf8).write(to:file,options:.atomic)
    try fm.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
    return id
}

func cookieProviderMatches(_ domain:String,provider:String) -> Bool {
    guard let base=["youtube":"youtube.com","bilibili":"bilibili.com","tencent":"qq.com"][provider] else { return false }
    let host=domain.lowercased().hasPrefix(".") ? String(domain.lowercased().dropFirst()) : domain.lowercased()
    return provider == "tencent" ? host == "qq.com" || host == "v.qq.com" || host.hasSuffix(".v.qq.com") : host == base || host.hasSuffix("."+base)
}

/// A second validation boundary before values enter WebKit. This object never
/// crosses the application bridge or the backend RPC.
func importedCookie(_ row:[String:Any],provider:String) -> HTTPCookie? {
    guard let domain=row["domain"] as? String,domain.count <= 254,cookieProviderMatches(domain,provider:provider),domain.range(of:"^\\.?[a-z0-9.-]+$",options:.regularExpression) != nil,
          let name=row["name"] as? String,!name.isEmpty,name.count <= 512,name.range(of:#"^[^\x00-\x20\x7f()<>@,;:\\"/\[\]?={}]+$"#,options:.regularExpression) != nil,
          let value=row["value"] as? String,value.utf8.count <= 16384,value.range(of:"[\u{0000}-\u{001F}\u{007F}]",options:.regularExpression) == nil,
          let path=row["path"] as? String,path.hasPrefix("/"),path.count <= 4096,path.range(of:"[\u{0000}-\u{001F}\u{007F};]",options:.regularExpression) == nil,
          let secure=row["secure"] as? Bool,let httpOnly=row["httpOnly"] as? Bool,let session=row["session"] as? Bool else { return nil }
    if name.hasPrefix("__Secure-") && !secure { return nil }
    if name.hasPrefix("__Host-") && (!secure || domain.hasPrefix(".") || path != "/") { return nil }
    // Foundation treats these flags as present/absent, even the string "FALSE".
    var properties:[HTTPCookiePropertyKey:Any]=[.domain:domain,.path:path,.name:name,.value:value]
    if secure { properties[.secure]="TRUE" }
    if session { properties[.discard]="TRUE" }
    if httpOnly { properties[HTTPCookiePropertyKey("HttpOnly")]="TRUE" }
    if !session {
        guard let expiry=row["expires"] as? Double,expiry.isFinite,expiry > Date().timeIntervalSince1970,expiry < 253402300800 else { return nil }
        properties[.expires]=Date(timeIntervalSince1970:expiry)
    }
    var effectiveSameSite="lax"
    if let sameSite=row["sameSite"] as? String {
        guard ["lax","strict","none"].contains(sameSite),sameSite != "none" || secure else { return nil }
        // HTTPCookie cannot retain None. Import with the stricter Lax policy;
        // unspecified Chrome cookies use Lax as well. Never infer None from nil.
        effectiveSameSite=sameSite == "none" ? "lax" : sameSite
    }
    properties[.sameSitePolicy]=effectiveSameSite
    guard let cookie=HTTPCookie(properties:properties),cookie.isHTTPOnly == httpOnly,cookie.isSecure == secure,cookie.domain == domain,cookie.isSessionOnly == session,cookie.sameSitePolicy?.rawValue.lowercased() == effectiveSameSite else { return nil }
    if !session {
        guard let expiry=cookie.expiresDate,let expected=row["expires"] as? Double,abs(expiry.timeIntervalSince1970-expected)<1 else { return nil }
    }
    return cookie
}

final class ChromeLoginTask {
    private let lock=NSLock()
    private var process:Process?
    private var cancelled=false
    func run(paths:RuntimePaths,request:[String:Any],completion:@escaping(Result<[String:Any],Error>)->Void) {
        DispatchQueue.global(qos:.userInitiated).async { [self] in
            let result:Result<[String:Any],Error>
            do {
                let manifestURL=paths.media.appendingPathComponent("manifest.json")
                guard let raw=try? Data(contentsOf:manifestURL),let manifest=(try? JSONSerialization.jsonObject(with:raw)) as? [String:Any],let relative=manifest["python"] as? String,!relative.hasPrefix("/"),!relative.split(separator:"/").contains("..") else { throw TingjuError(message:"应用登录组件不完整，请重新安装。") }
                let python=paths.media.appendingPathComponent(relative)
                let helper=paths.backend.deletingLastPathComponent().appendingPathComponent("chrome-login.py")
                guard FileManager.default.isExecutableFile(atPath:python.path),FileManager.default.fileExists(atPath:helper.path) else { throw TingjuError(message:"应用登录组件不完整，请重新安装。") }
                let task=Process(),input=Pipe(),output=Pipe(),errors=Pipe()
                task.executableURL=python;task.arguments=["-I","-B",helper.path]
                task.environment=["PATH":"/usr/bin:/bin","HOME":FileManager.default.homeDirectoryForCurrentUser.path,"PYTHONDONTWRITEBYTECODE":"1"]
                task.standardInput=input;task.standardOutput=output;task.standardError=errors
                errors.fileHandleForReading.readabilityHandler={ handle in _=handle.availableData }
                lock.lock();if cancelled { lock.unlock();throw TingjuError(message:"Chrome 登录复用已取消。") };process=task
                do { try task.run();lock.unlock() } catch { lock.unlock();throw TingjuError(message:"无法启动 Chrome 登录组件。") }
                try input.fileHandleForWriting.write(contentsOf:JSONSerialization.data(withJSONObject:request));try input.fileHandleForWriting.close()
                var bytes=Data()
                while true {
                    let chunk=output.fileHandleForReading.availableData
                    if chunk.isEmpty { break };bytes.append(chunk)
                    if bytes.count > 2*1024*1024 { if task.isRunning { task.terminate() };throw TingjuError(message:"Chrome 登录数据超出安全大小限制。") }
                }
                task.waitUntilExit();errors.fileHandleForReading.readabilityHandler=nil
                guard let value=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any] else { throw TingjuError(message:"Chrome 登录组件未完成，请重试。") }
                if let message=value["error"] as? String {
                    // The helper emits fixed errors only; never forward arbitrary process stderr.
                    let safe=message.count < 160 && !message.contains("/") && !message.contains("\\") && !message.contains("\n") ? message : "Chrome 登录复用未完成，请重试。"
                    throw TingjuError(message:safe)
                }
                guard task.terminationStatus == 0 else { throw TingjuError(message:"Chrome 登录复用未完成，请重试。") }
                result = .success(value)
            } catch { result = .failure(error is TingjuError ? error : TingjuError(message:"Chrome 登录复用未完成，请重试。")) }
            lock.lock();process=nil;let shouldDeliver = !cancelled;lock.unlock()
            guard shouldDeliver else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return };self.lock.lock();let active = !self.cancelled;self.lock.unlock()
                if active { completion(result) }
            }
        }
    }
    func cancel() { lock.lock();cancelled=true;let current=process;lock.unlock();if let current,current.isRunning { current.terminate() } }
    deinit { cancel() }
}

/// WebKit persists ordinary cookies in its stable website store. Session-only
/// cookies need an encrypted local checkpoint to survive an application restart.
/// The checkpoint never crosses either JavaScript bridge or backend RPC.
final class BrowserSessionVault:NSObject,WKHTTPCookieStoreObserver {
    private let file:URL
    private let key:SymmetricKey
    private weak var store:WKHTTPCookieStore?
    private var saving=false
    private var pending=false
    private let context=Data("echo-browser-sessions-v1".utf8)
    init(directory:URL,secret:String) throws {
        guard let bytes=Data(base64Encoded:secret),bytes.count == 32 else { throw TingjuError(message:"浏览器会话加密密钥无效。") }
        file=directory.appendingPathComponent("browser-sessions.enc")
        key=HKDF<SHA256>.deriveKey(inputKeyMaterial:SymmetricKey(data:bytes),salt:Data("Echo".utf8),info:Data("browser-session-key-v1".utf8),outputByteCount:32)
        super.init()
    }
    private func provider(_ domain:String)->String? { ["youtube","bilibili","tencent"].first{cookieProviderMatches(domain,provider:$0)} }
    func checkpoint(_ cookies:[HTTPCookie],now:Date=Date()) throws {
        let selected=cookies.filter{$0.isSessionOnly && provider($0.domain) != nil}
        guard selected.count <= 4000 else { throw TingjuError(message:"浏览器会话超出本机保存范围。") }
        let rows=selected.map { cookie -> [String:Any] in
            var row:[String:Any]=["domain":cookie.domain,"name":cookie.name,"value":cookie.value,"path":cookie.path,"secure":cookie.isSecure,"httpOnly":cookie.isHTTPOnly,"session":true]
            if let site=cookie.sameSitePolicy?.rawValue.lowercased(),["lax","strict","none"].contains(site) { row["sameSite"]=site }
            return row
        }
        let plain=try JSONSerialization.data(withJSONObject:["version":1,"savedAt":now.timeIntervalSince1970,"cookies":rows])
        guard plain.count <= 4*1024*1024,let encrypted=try AES.GCM.seal(plain,using:key,authenticating:context).combined else { throw TingjuError(message:"浏览器会话超出本机保存范围。") }
        try encrypted.write(to:file,options:.atomic)
        try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:file.path)
    }
    func restoredCookies(now:Date=Date()) throws -> [HTTPCookie] {
        guard FileManager.default.fileExists(atPath:file.path) else { return [] }
        let data=try Data(contentsOf:file)
        guard data.count <= 5*1024*1024 else { throw TingjuError(message:"浏览器会话存档无效。") }
        let plain=try AES.GCM.open(AES.GCM.SealedBox(combined:data),using:key,authenticating:context)
        guard let payload=try JSONSerialization.jsonObject(with:plain) as? [String:Any],payload["version"] as? Int == 1,
              let saved=payload["savedAt"] as? Double,saved <= now.timeIntervalSince1970+60,now.timeIntervalSince1970-saved < 30*86400,
              let rows=payload["cookies"] as? [[String:Any]],rows.count <= 4000 else { return [] }
        return rows.compactMap { row in guard let domain=row["domain"] as? String,let site=provider(domain) else { return nil };return importedCookie(row,provider:site) }
    }
    func start(store:WKHTTPCookieStore,completion:@escaping()->Void) {
        self.store=store
        // Restored credentials remain subject to the platform's server expiry.
        // Never replace WebKit's persistent cookies with checkpointed copies.
        let cookies=(try? restoredCookies()) ?? []
        store.getAllCookies { [weak self] existing in
            guard let self else { return }
            func identity(_ cookie:HTTPCookie)->String { cookie.domain+"\n"+cookie.path+"\n"+cookie.name }
            let present=Set(existing.map(identity))
            let group=DispatchGroup()
            for cookie in cookies where !present.contains(identity(cookie)) { group.enter();store.setCookie(cookie) { group.leave() } }
            group.notify(queue:.main) { [weak self] in
                guard let self else { return };store.add(self);self.cookiesDidChange(in:store);completion()
            }
        }
    }
    func cookiesDidChange(in cookieStore:WKHTTPCookieStore) {
        if saving { pending=true;return };saving=true
        cookieStore.getAllCookies { [weak self] cookies in
            guard let self else { return }
            // The authenticated archive is replaced atomically; an interrupted
            // write leaves the last successful checkpoint intact.
            try? self.checkpoint(cookies)
            self.saving=false
            if self.pending { self.pending=false;self.cookiesDidChange(in:cookieStore) }
        }
    }
    func flush(completion:@escaping(Result<Void,Error>)->Void) {
        guard let store else { DispatchQueue.main.async{completion(.success(()))};return }
        store.getAllCookies { [weak self] cookies in
            guard let self else { completion(.success(()));return }
            do { try self.checkpoint(cookies);completion(.success(())) } catch { completion(.failure(error)) }
        }
    }
    func stop() { if let store { store.remove(self) };store=nil }
}

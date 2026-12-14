import Foundation

@main
struct NativeChromeChecks {
    static func main() throws {
        let directory=URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("work/chrome-native-fixture-"+UUID().uuidString)
        defer { try? FileManager.default.removeItem(at:directory) }
        let first=try browserStoreIdentifier(dataDirectory:directory)
        let same=try browserStoreIdentifier(dataDirectory:directory);precondition(same == first)
        let other=try browserStoreIdentifier(dataDirectory:directory.appendingPathComponent("other-data"));precondition(other != first)
        let base:[String:Any]=["domain":".youtube.com","name":"test_session","value":"synthetic-only","path":"/","secure":true,"httpOnly":true,"session":false,"expires":Date().addingTimeInterval(3600).timeIntervalSince1970,"sameSite":"lax"]
        let cookie=importedCookie(base,provider:"youtube")
        precondition(cookie != nil && cookie!.isHTTPOnly && cookie!.isSecure && cookie!.sameSitePolicy?.rawValue.lowercased() == "lax","Security flags must survive Foundation conversion")
        precondition(importedCookie(base,provider:"bilibili") == nil)
        for domain in ["youtube.com.attacker.test","notyoutube.com",".youtube.com.attacker.test",".google.com"] {
            var row=base;row["domain"]=domain;precondition(importedCookie(row,provider:"youtube") == nil)
        }
        var hostOnly=base;hostOnly["domain"]="www.youtube.com";hostOnly["name"]="__Host-test"
        precondition(importedCookie(hostOnly,provider:"youtube")?.domain == "www.youtube.com")
        hostOnly["domain"]=".youtube.com";precondition(importedCookie(hostOnly,provider:"youtube") == nil)
        var expired=base;expired["expires"]=0;precondition(importedCookie(expired,provider:"youtube") == nil)
        var injection=base;injection["value"]="bad\r\nCookie: test";precondition(importedCookie(injection,provider:"youtube") == nil)
        var session=base;session["session"]=true;session.removeValue(forKey:"expires")
        precondition(importedCookie(session,provider:"youtube")?.expiresDate == nil)
        var tencent=base;tencent["domain"]=".qq.com"
        precondition(importedCookie(tencent,provider:"tencent") != nil)
        tencent["domain"]=".v.qq.com";precondition(importedCookie(tencent,provider:"tencent") != nil)
        for domain in [".mail.qq.com",".qq.com.attacker.test",".weixin.qq.com"] { tencent["domain"]=domain;precondition(importedCookie(tencent,provider:"tencent") == nil) }
        let secret=Data(repeating:7,count:32).base64EncodedString()
        let vault=try BrowserSessionVault(directory:directory,secret:secret)
        let sessionCookie=importedCookie(session,provider:"youtube")!
        try vault.checkpoint([sessionCookie,cookie!])
        let archive=directory.appendingPathComponent("browser-sessions.enc")
        let encrypted=try Data(contentsOf:archive)
        precondition(!String(decoding:encrypted,as:UTF8.self).contains("synthetic-only"))
        let restarted=try BrowserSessionVault(directory:directory,secret:secret)
        let restored=try restarted.restoredCookies()
        precondition(restored.count == 1 && restored[0].isSessionOnly && restored[0].value == "synthetic-only")
        let expiredSessions=try restarted.restoredCookies(now:Date().addingTimeInterval(31*86400));precondition(expiredSessions.isEmpty)
        var tampered=encrypted;tampered[tampered.count-1] ^= 1;try tampered.write(to:archive)
        do { _=try restarted.restoredCookies();preconditionFailure("Tampered archive was accepted") } catch {}
        let permissions=try FileManager.default.attributesOfItem(atPath:archive.path)[.posixPermissions] as? NSNumber
        precondition(permissions?.intValue == 0o600)
        print("Native Chrome checks passed: persistent per-data-directory identity, domain isolation, secure/HttpOnly/SameSite and host-only preservation, and invalid-cookie rejection. Synthetic data only.")
    }
}

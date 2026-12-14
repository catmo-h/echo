import AppKit
import WebKit

/// Synthetic-only process restart test. No browser profiles, Keychain or network.
@main struct NativeSessionRestartChecks {
    static var vault:BrowserSessionVault?
    static func main() throws {
        let args=CommandLine.arguments
        guard args.count == 3 else { fatalError("Expected stage and fixture directory") }
        let stage=args[1],directory=URL(fileURLWithPath:args[2])
        try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true)
        let app=NSApplication.shared;app.setActivationPolicy(.prohibited)
        let store=WKWebsiteDataStore.nonPersistent().httpCookieStore
        let session=try BrowserSessionVault(directory:directory,secret:Data(repeating:19,count:32).base64EncodedString());vault=session
        DispatchQueue.main.asyncAfter(deadline:.now()+12){fputs("Session restart fixture timed out\n",stderr);exit(2)}
        session.start(store:store) {
            if stage == "save" {
                let cookie=HTTPCookie(properties:[.domain:".bilibili.com",.path:"/",.name:"echo_synthetic_session",.value:"synthetic-fixture-only",.secure:"TRUE",.discard:"TRUE",HTTPCookiePropertyKey("HttpOnly"):"TRUE"])!
                store.setCookie(cookie) { finish(session,stage:stage) }
            } else {
                store.getAllCookies { cookies in
                    let selected=cookies.filter{$0.name == "echo_synthetic_session"}
                    if stage == "restore" || stage == "logout" {
                        precondition(selected.count == 1 && selected[0].value == "synthetic-fixture-only" && selected[0].isSessionOnly && selected[0].isHTTPOnly && selected[0].isSecure)
                    } else { precondition(stage == "afterLogout" && selected.isEmpty,"Logout must not be resurrected from the prior checkpoint") }
                    if stage == "logout" { store.delete(selected[0]) { finish(session,stage:stage) } }
                    else { finish(session,stage:stage) }
                }
            }
        }
        app.run()
    }
    static func finish(_ session:BrowserSessionVault,stage:String) {
        session.flush { result in
            do { try result.get();print("Native session process stage passed: \(stage). Synthetic cookie only.");session.stop();NSApp.terminate(nil) }
            catch { fputs("Synthetic session checkpoint failed\n",stderr);exit(3) }
        }
    }
}

import Foundation

@main
struct QA03CookieAttributes {
    static func main() {
        var accepted=0,rejected=0
        for secure in [false,true] { for httpOnly in [false,true] { for session in [false,true] { for sameSite in ["unspecified","lax","strict","none"] {
            var row:[String:Any]=["domain":".bilibili.com","name":"fixture","value":"synthetic-only","path":"/","secure":secure,"httpOnly":httpOnly,"session":session]
            if !session { row["expires"]=Date().addingTimeInterval(3600).timeIntervalSince1970 }
            if sameSite != "unspecified" { row["sameSite"]=sameSite }
            let cookie=importedCookie(row,provider:"bilibili")
            if sameSite == "none" && !secure { precondition(cookie == nil);rejected += 1;continue }
            guard let cookie else { fatalError("Cookie attribute combination was unexpectedly rejected: secure=\(secure), httpOnly=\(httpOnly), session=\(session), sameSite=\(sameSite)") }
            precondition(cookie.isSecure == secure,"Secure must match, including false")
            precondition(cookie.isHTTPOnly == httpOnly,"HttpOnly must match, including false")
            precondition(cookie.isSessionOnly == session,"Persistent cookies must remain persistent")
            precondition((cookie.expiresDate == nil) == session)
            // Explicit None is deliberately tightened for Foundation compatibility;
            // unspecified Chrome cookies retain current browser's Lax default.
            let expected=(sameSite == "none" || sameSite == "unspecified") ? "lax" : sameSite
            precondition(cookie.sameSitePolicy?.rawValue.lowercased() == expected,"SameSite must match or tighten to Lax")
            accepted += 1
        }}}}
        print("QA03 cookie attribute matrix passed: \(accepted) accepted, \(rejected) deliberately rejected insecure SameSite=None combinations; synthetic only.")
    }
}

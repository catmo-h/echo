// Read-only, single-public-certificate trust inspection. Never opens a keychain.
import Foundation
import Security
import CryptoKit

func applicationData(_ app: SecTrustedApplication) -> Data? {
    var data:CFData?
    guard SecTrustedApplicationCopyData(app,&data)==errSecSuccess else { return nil }
    return data as Data?
}
func systemApplication(_ path:String) -> SecTrustedApplication? {
    var app:SecTrustedApplication?
    return SecTrustedApplicationCreateFromPath(path,&app)==errSecSuccess ? app : nil
}
func exactRule(_ rule:[String:Any],_ expected:Data) -> Bool {
    let allowed:Set<String>=[kSecTrustSettingsPolicy as String,kSecTrustSettingsApplication as String,kSecTrustSettingsResult as String]
    guard Set(rule.keys).isSubset(of:allowed),
          let policyValue=rule[kSecTrustSettingsPolicy as String],CFGetTypeID(policyValue as CFTypeRef)==SecPolicyGetTypeID(),
          let appValue=rule[kSecTrustSettingsApplication as String],CFGetTypeID(appValue as CFTypeRef)==SecTrustedApplicationGetTypeID() else { return false }
    guard let properties=SecPolicyCopyProperties(policyValue as! SecPolicy) as? [String:Any] else { return false }
    let resultKey=kSecTrustSettingsResult as String
    if rule[resultKey] != nil && !(rule[resultKey] is NSNumber) { return false }
    let result=(rule[resultKey] as? NSNumber)?.uint32Value ?? SecTrustSettingsResult.trustRoot.rawValue
    return properties[kSecPolicyOid as String] as? String == kSecPolicyAppleCodeSigning as String &&
        applicationData(appValue as! SecTrustedApplication)==expected && result==SecTrustSettingsResult.trustRoot.rawValue
}
func domainReport(_ certificate:SecCertificate,_ domain:SecTrustSettingsDomain,_ expected:Data)->[String:Any] {
    var settings:CFArray?
    let status=SecTrustSettingsCopyTrustSettings(certificate,domain,&settings)
    let rules=(settings as? [[String:Any]]) ?? []
    return ["status":status,"absent":status==errSecItemNotFound,"ruleCount":rules.count,
            "exactCodesignCodeSignTrustRoot":status==errSecSuccess && rules.count==1 && exactRule(rules[0],expected)]
}
@main struct LocalSigningTrustCheck {
    static func main() {
        do {
            guard let codesign=systemApplication("/usr/bin/codesign"),let expected=applicationData(codesign) else { throw NSError(domain:"fixture",code:1) }
            if CommandLine.arguments==[CommandLine.arguments[0],"--self-test"] {
                guard let policy=SecPolicyCreateWithProperties(kSecPolicyAppleCodeSigning,nil),let other=systemApplication("/usr/bin/security") else { throw NSError(domain:"fixture",code:2) }
                let valid:[String:Any]=[kSecTrustSettingsPolicy as String:policy,kSecTrustSettingsApplication as String:codesign]
                var wrongApp=valid;wrongApp[kSecTrustSettingsApplication as String]=other
                var deny=valid;deny[kSecTrustSettingsResult as String]=SecTrustSettingsResult.deny.rawValue
                var errorAllowance=valid;errorAllowance[kSecTrustSettingsAllowedError as String] = -1
                var tls=valid;tls[kSecTrustSettingsPolicy as String]=SecPolicyCreateSSL(true,nil)
                let checks=[exactRule(valid,expected),!exactRule([:],expected),!exactRule(wrongApp,expected),!exactRule(deny,expected),!exactRule(errorAllowance,expected),!exactRule(tls,expected),!exactRule([kSecTrustSettingsPolicy as String:policy],expected)]
                guard checks.allSatisfy({$0}) else { throw NSError(domain:"fixture",code:3) }
                print("{\"ok\":true,\"syntheticChecks\":7,\"trustWrites\":0}");return
            }
            guard CommandLine.arguments.count==3,CommandLine.arguments[2].range(of:"^[A-F0-9]{40}$",options:.regularExpression) != nil else { throw NSError(domain:"fixture",code:4) }
            let raw=try Data(contentsOf:URL(fileURLWithPath:CommandLine.arguments[1]))
            let pem=String(data:raw,encoding:.utf8) ?? ""
            let body=pem.components(separatedBy:.newlines).filter{!$0.hasPrefix("-----")}.joined()
            guard let der=Data(base64Encoded:body),let certificate=SecCertificateCreateWithData(nil,der as CFData) else { throw NSError(domain:"fixture",code:5) }
            let fingerprint=Insecure.SHA1.hash(data:der).map{String(format:"%02X",$0)}.joined()
            guard fingerprint==CommandLine.arguments[2] else { throw NSError(domain:"fixture",code:6) }
            let user=domainReport(certificate,.user,expected),admin=domainReport(certificate,.admin,expected),system=domainReport(certificate,.system,expected)
            let restricted=(user["exactCodesignCodeSignTrustRoot"] as? Bool)==true && (admin["absent"] as? Bool)==true && (system["absent"] as? Bool)==true
            let report:[String:Any]=["ok":true,"fingerprint":fingerprint,"restrictedUserTrustVerified":restricted,"user":user,"admin":admin,"system":system,"trustWrites":0]
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:report,options:[.sortedKeys]));print("")
        } catch { print("{\"ok\":false,\"error\":\"Public trust inspection failed; no settings were changed.\"}");exit(1) }
    }
}

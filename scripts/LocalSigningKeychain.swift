// Build-time signing helper only. It never opens the app's data keychain item.
// All passwords arrive over stdin, never arguments, environment, or diagnostics.
import Foundation
import Security
import CryptoKit

struct SigningFailure: Error { let message: String; var status:OSStatus? = nil; var step:String? = nil; var toolStatus:Int32? = nil; var diagnostic:String? = nil }
func require(_ condition: Bool, _ message: String) throws { if !condition { throw SigningFailure(message: message) } }
func checked(_ status: OSStatus, _ operation: String) throws {
    if status != errSecSuccess { throw SigningFailure(message: "Security operation failed; existing data-keychain policies were not changed.",status:status,step:operation) }
}
func text(_ request: [String:Any], _ key: String) throws -> String {
    guard let value=request[key] as? String, !value.isEmpty, !value.contains("\0"), value.utf8.count<=16384 else { throw SigningFailure(message:"Invalid signing request.") }
    return value
}
func existingPrivateFile(_ file: String) throws {
    let attributes=try FileManager.default.attributesOfItem(atPath:file)
    try require(attributes[.type] as? FileAttributeType == .typeRegular, "Signing file must be a regular file.")
    try require((attributes[.posixPermissions] as? NSNumber)?.intValue == 0o600, "Signing file must have permissions 0600.")
    try require((attributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(), "Signing file belongs to a different user.")
}
func keychainPaths() throws -> [String] {
    var list:CFArray?;try checked(SecKeychainCopySearchList(&list),"Reading keychain search list")
    var result:[String]=[]
    for keychain in (list as? [SecKeychain]) ?? [] {
        var size:UInt32=4096;var bytes=[CChar](repeating:0,count:Int(size))
        try checked(SecKeychainGetPath(keychain,&size,&bytes),"Reading keychain path")
        result.append(String(cString:bytes))
    }
    return result
}
func certificateHash(_ identity: SecIdentity) throws -> String {
    var certificate:SecCertificate?;try checked(SecIdentityCopyCertificate(identity,&certificate),"Reading signing certificate")
    guard let certificate else { throw SigningFailure(message:"Signing certificate was not imported.") }
    return Insecure.SHA1.hash(data:SecCertificateCopyData(certificate) as Data).map{String(format:"%02X",$0)}.joined()
}
func restrictedAccess(_ application:SecTrustedApplication) throws -> SecAccess {
    var value:SecAccess?;try checked(SecAccessCreate("Tingju local development signing" as CFString,[application] as CFArray,&value),"Creating restricted signing-key access")
    guard let access=value else { throw SigningFailure(message:"Signing-key access could not be created.") }
    // SecAccessCreate's default public-encryption ACL has a nil application list.
    // Tighten ONLY that new in-memory ACL; preserve owner/change-ACL prompts.
    var list:CFArray?;try checked(SecAccessCopyACLList(access,&list),"Inspecting new signing-key access")
    for acl in (list as? [SecACL]) ?? [] {
        let authorizations=SecACLCopyAuthorizations(acl) as? [String] ?? []
        if !authorizations.contains(kSecACLAuthorizationEncrypt as String) || authorizations.contains(kSecACLAuthorizationChangeACL as String) || authorizations.contains(kSecACLAuthorizationChangeOwner as String) { continue }
        var applications:CFArray?,label:CFString?;var prompt=SecKeychainPromptSelector()
        try checked(SecACLCopyContents(acl,&applications,&label,&prompt),"Inspecting new encryption access")
        try checked(SecACLSetContents(acl,[application] as CFArray,label ?? "Tingju local development signing" as CFString,prompt),"Restricting new encryption access")
    }
    return access
}
func inspectSigningIdentity(_ keychain:SecKeychain,_ path:String,_ expected:String) throws -> [String:Any] {
    let query:[String:Any]=[kSecClass as String:kSecClassIdentity,kSecMatchSearchList as String:[keychain],kSecMatchLimit as String:kSecMatchLimitAll,kSecReturnRef as String:true]
    var found:CFTypeRef?;let status=SecItemCopyMatching(query as CFDictionary,&found)
    let identities=(found as? [SecIdentity]) ?? []
    var matches=0,privateReferenceStatus:[Int32]=[]
    for identity in identities where (try? certificateHash(identity))==expected {
        matches+=1;var reference:SecKey?
        privateReferenceStatus.append(SecIdentityCopyPrivateKey(identity,&reference))
    }
    let process=Process(),output=Pipe();process.executableURL=URL(fileURLWithPath:"/usr/bin/security")
    process.arguments=["find-identity","-p","codesigning",path]
    process.environment=["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","HOME":FileManager.default.homeDirectoryForCurrentUser.path]
    process.standardInput=FileHandle.nullDevice;process.standardOutput=output;process.standardError=FileHandle.nullDevice
    try process.run();let publicData=output.fileHandleForReading.readDataToEndOfFile();process.waitUntilExit()
    let text=String(data:publicData,encoding:.utf8) ?? ""
    return ["ok":true,"queryStatus":status,"identityCount":identities.count,"expectedMatches":matches,"privateReferenceStatuses":privateReferenceStatus,"securityExit":process.terminationStatus,"securityMatchesExpectedFingerprint":text.contains(expected),"securityReportsNotTrusted":text.contains("CSSMERR_TP_NOT_TRUSTED"),"securityReportsNoValidIdentities":text.contains("0 valid identities found")]
}
func runCodesign(_ arguments:[String]) throws {
    let process=Process(),output=Pipe()
    process.executableURL=URL(fileURLWithPath:"/usr/bin/codesign");process.arguments=arguments
    process.environment=["PATH":"/usr/bin:/bin:/usr/sbin:/sbin","LANG":"en_US.UTF-8","HOME":FileManager.default.homeDirectoryForCurrentUser.path]
    process.standardInput=FileHandle.nullDevice;process.standardOutput=output;process.standardError=output
    // Inspect in memory for fixed, public error tokens; never echo raw diagnostics.
    let lock=NSLock(),eof=DispatchSemaphore(value:0);var diagnostics=Data()
    output.fileHandleForReading.readabilityHandler={ handle in
        let chunk=handle.availableData
        if chunk.isEmpty { eof.signal();return }
        lock.lock();if diagnostics.count<65536 { diagnostics.append(chunk.prefix(65536-diagnostics.count)) };lock.unlock()
    }
    try process.run()
    let deadline=Date().addingTimeInterval(120)
    while process.isRunning && Date()<deadline { Thread.sleep(forTimeInterval:0.05) }
    if process.isRunning { process.terminate();Thread.sleep(forTimeInterval:0.2);if process.isRunning { kill(process.processIdentifier,SIGKILL) } }
    process.waitUntilExit();_ = eof.wait(timeout:.now()+1);output.fileHandleForReading.readabilityHandler=nil
    if process.terminationStatus != 0 {
        lock.lock();let text=String(data:diagnostics,encoding:.utf8) ?? "";lock.unlock()
        let known=["errSecInternalComponent","errSecInteractionNotAllowed","errSecAuthFailed","CSSMERR_TP_NOT_TRUSTED","CSSMERR_TP_INVALID_ANCHOR_CERT","no identity found","The specified item could not be found in the keychain","User interaction is not allowed","unable to build chain to self-signed root","invalid destination for symbolic link in bundle","does not satisfy its designated Requirement","code object is not signed at all"]
        let token=known.first(where:{text.contains($0)}) ?? "unclassified-codesign-error"
        throw SigningFailure(message:"Code signing failed; no trust or ACL bypass was applied.",toolStatus:process.terminationStatus,diagnostic:token)
    }
}

@main struct LocalSigningKeychain {
    static func main() {
        do {
            // Prevent this helper from silently prompting for unrelated keychains.
            try checked(SecKeychainSetUserInteractionAllowed(false),"Disabling helper keychain UI")
            let input=FileHandle.standardInput.readDataToEndOfFile()
            try require(input.count<=65536,"Signing request is too large.")
            guard let request=try JSONSerialization.jsonObject(with:input) as? [String:Any] else { throw SigningFailure(message:"Invalid signing request.") }
            let operation=try text(request,"operation")
            try require(["initialize","sign","lock","inspect"].contains(operation),"Unsupported signing operation.")
            let directory=URL(fileURLWithPath:try text(request,"directory"),isDirectory:true).standardizedFileURL
            let rootAttributes=try FileManager.default.attributesOfItem(atPath:directory.path)
            try require(rootAttributes[.type] as? FileAttributeType == .typeDirectory && (rootAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o700 && (rootAttributes[.ownerAccountID] as? NSNumber)?.uint32Value == getuid(),"Signing directory must be owned by this user with permissions 0700.")
            let path=directory.appendingPathComponent("tingju-signing.keychain-db").path
            if operation=="lock" {
                try existingPrivateFile(path);var handle:SecKeychain?
                try checked(SecKeychainOpen(path,&handle),"Opening private signing keychain")
                guard let handle else { throw SigningFailure(message:"Signing keychain is unavailable.") }
                try checked(SecKeychainLock(handle),"Locking private signing keychain");print("{\"ok\":true,\"locked\":true}");return
            }
            let password=try text(request,"password")
            try require(password.range(of:"^[a-f0-9]{64}$",options:.regularExpression) != nil,"Invalid signing password format.")
            let secret=Array(password.utf8)
            let before=try keychainPaths();var keychain:SecKeychain?
            if operation=="initialize" {
                try require(!FileManager.default.fileExists(atPath:path),"Signing keychain already exists; refusing replacement.")
                try checked(secret.withUnsafeBytes{SecKeychainCreate(path,UInt32(secret.count),$0.baseAddress,false,nil,&keychain)},"Creating private signing keychain")
            } else {
                try existingPrivateFile(path);try checked(SecKeychainOpen(path,&keychain),"Opening private signing keychain")
            }
            guard let keychain else { throw SigningFailure(message:"Signing keychain is unavailable.") }
            defer { SecKeychainLock(keychain) }
            try checked(secret.withUnsafeBytes{SecKeychainUnlock(keychain,UInt32(secret.count),$0.baseAddress,true)},"Unlocking private signing keychain")
            try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:path)
            if operation=="inspect" {
                let fingerprint=try text(request,"fingerprint")
                try require(fingerprint.range(of:"^[A-F0-9]{40}$",options:.regularExpression) != nil,"Invalid public certificate fingerprint.")
                let report=try inspectSigningIdentity(keychain,path,fingerprint)
                try checked(SecKeychainLock(keychain),"Locking private signing keychain")
                FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:report));return
            }
            if operation=="initialize" {
                // Limits exposure even if a caller forcibly kills this helper.
                // This setting belongs solely to the newly created signing chain.
                var settings=SecKeychainSettings(version:UInt32(SEC_KEYCHAIN_SETTINGS_VERS1),lockOnSleep:true,useLockInterval:true,lockInterval:300)
                try checked(SecKeychainSetSettings(keychain,&settings),"Setting private signing auto-lock")
                let archive=directory.appendingPathComponent("initializing/identity.p12").path
                try existingPrivateFile(archive)
                var application:SecTrustedApplication?;try checked(SecTrustedApplicationCreateFromPath("/usr/bin/codesign",&application),"Identifying system codesign")
                guard let application else { throw SigningFailure(message:"System codesign is unavailable.") }
                let access=try restrictedAccess(application)
                let options:[String:Any]=[kSecImportExportPassphrase as String:password,kSecImportExportKeychain as String:keychain,kSecImportExportAccess as String:access]
                var imported:CFArray?;try checked(SecPKCS12Import(try Data(contentsOf:URL(fileURLWithPath:archive)) as CFData,options as CFDictionary,&imported),"Importing new signing identity")
                guard let entries=imported as? [[String:Any]],entries.count==1,let identity=entries[0][kSecImportItemIdentity as String] else { throw SigningFailure(message:"Expected exactly one signing identity.") }
                let fingerprint=try certificateHash(identity as! SecIdentity)
                try require(try keychainPaths()==before,"Unexpected keychain search-list change; inspect before continuing.")
                try checked(SecKeychainLock(keychain),"Locking private signing keychain")
                print("{\"ok\":true,\"fingerprint\":\"\(fingerprint)\"}")
            } else {
                let fingerprint=try text(request,"fingerprint"),identifier=try text(request,"identifier"),target=try text(request,"target")
                try require(fingerprint.range(of:"^[A-F0-9]{40}$",options:.regularExpression) != nil,"Invalid public certificate fingerprint.")
                try require(["online.tingju.desktop","online.tingju.qa"].contains(identifier),"Signing is restricted to Tingju product identifiers.")
                let name=URL(fileURLWithPath:target).lastPathComponent
                try require(["听句.app","听句测试.app","Tingju"].contains(name),"Signing is restricted to Tingju product artifacts.")
                let requirement="designated => certificate leaf = H\"\(fingerprint)\" and identifier \"\(identifier)\""
                try runCodesign(["--force","--sign",fingerprint,"--keychain",path,"--identifier",identifier,"--requirements",requirement,"--timestamp=none",target])
                try runCodesign(["--verify","--strict","--test-requirement","certificate leaf = H\"\(fingerprint)\" and identifier \"\(identifier)\"",target])
                try require(try keychainPaths()==before,"Unexpected keychain search-list change; inspect before continuing.")
                try checked(SecKeychainLock(keychain),"Locking private signing keychain")
                print("{\"ok\":true,\"signed\":true}")
            }
        } catch {
            // Never forward errors from JSON, Foundation, process arguments or input.
            let failure=error as? SigningFailure
            var response:[String:Any]=["ok":false,"error":failure?.message ?? "Local signing failed; private input was not logged."]
            if let status=failure?.status,let step=failure?.step { response["status"]=status;response["step"]=step }
            if let status=failure?.toolStatus,let diagnostic=failure?.diagnostic { response["toolStatus"]=status;response["diagnostic"]=diagnostic }
            let data=(try? JSONSerialization.data(withJSONObject:response)) ?? Data("{\"ok\":false}".utf8)
            FileHandle.standardOutput.write(data);FileHandle.standardOutput.write(Data([10]));exit(1)
        }
    }
}

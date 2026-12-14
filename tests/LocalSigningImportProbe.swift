// Synthetic import compatibility probe. Never supplies an import keychain.
import Foundation
import Security

@main struct LocalSigningImportProbe {
 static func main() throws {
  guard let input=try JSONSerialization.jsonObject(with:FileHandle.standardInput.readDataToEndOfFile()) as? [String:String],let directory=input["directory"],let password=input["password"] else { exit(2) }
  SecKeychainSetUserInteractionAllowed(false)
  var results:[[String:Any]]=[]
  for name in ["aes-sha256.p12","aes-sha1.p12","3des-sha256.p12","3des-sha1.p12"] {
   let data=try Data(contentsOf:URL(fileURLWithPath:directory).appendingPathComponent(name))
   var items:CFArray?
   let options:[String:Any]=[kSecImportExportPassphrase as String:password,kSecImportToMemoryOnly as String:true]
   let status=SecPKCS12Import(data as CFData,options as CFDictionary,&items)
   var format=SecExternalFormat.formatPKCS12,itemType=SecExternalItemType.itemTypeAggregate,parameters=SecItemImportExportKeyParameters()
   parameters.version=UInt32(SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION);parameters.passphrase=Unmanaged.passUnretained(password as CFString)
   var other:CFArray?
   let itemStatus=SecItemImport(data as CFData,nil,&format,&itemType,[],&parameters,nil,&other)
   results.append(["fixture":name,"SecPKCS12Import":status,"memoryItemCount":items.map{CFArrayGetCount($0)} ?? 0,"SecItemImport":itemStatus,"memoryOtherCount":other.map{CFArrayGetCount($0)} ?? 0])
  }
  let data=try Data(contentsOf:URL(fileURLWithPath:directory).appendingPathComponent("private.pem"))
  var format=SecExternalFormat.formatWrappedOpenSSL,itemType=SecExternalItemType.itemTypePrivateKey,parameters=SecItemImportExportKeyParameters()
  parameters.version=UInt32(SEC_KEY_IMPORT_EXPORT_PARAMS_VERSION);parameters.passphrase=Unmanaged.passUnretained(password as CFString)
  var items:CFArray?
  let status=SecItemImport(data as CFData,nil,&format,&itemType,[],&parameters,nil,&items)
  results.append(["fixture":"AES encrypted private PEM","SecItemImport":status,"memoryItemCount":items.map{CFArrayGetCount($0)} ?? 0])
  FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:["memoryOnly":true,"results":results],options:.sortedKeys))
 }
}

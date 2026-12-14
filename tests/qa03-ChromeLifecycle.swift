import Foundation
import Darwin

@main
struct QA03ChromeLifecycle {
    static func spin(_ timeout:TimeInterval=3,_ predicate:()->Bool)->Bool {
        let end=Date().addingTimeInterval(timeout)
        while !predicate() && Date() < end { RunLoop.current.run(until:Date().addingTimeInterval(0.01)) }
        return predicate()
    }
    static func main() throws {
        let fm=FileManager.default
        let base=URL(fileURLWithPath:fm.currentDirectoryPath).appendingPathComponent("work/qa-seven/qa03-lifecycle-"+UUID().uuidString)
        try fm.createDirectory(at:base,withIntermediateDirectories:true)
        defer { try? fm.removeItem(at:base) }
        var checks=0
        func fixture(_ name:String,_ code:String) throws -> (RuntimePaths,URL) {
            let dir=base.appendingPathComponent(name),media=dir.appendingPathComponent("media")
            try fm.createDirectory(at:media,withIntermediateDirectories:true)
            let bundle=URL(fileURLWithPath:fm.currentDirectoryPath).appendingPathComponent(".media")
            let manifest=try JSONSerialization.jsonObject(with:Data(contentsOf:bundle.appendingPathComponent("manifest.json"))) as! [String:Any]
            let python=bundle.appendingPathComponent(manifest["python"] as! String).resolvingSymlinksInPath()
            try fm.createSymbolicLink(at:media.appendingPathComponent("python"),withDestinationURL:python)
            try Data("{\"python\":\"python\"}".utf8).write(to:media.appendingPathComponent("manifest.json"))
            let helper=dir.appendingPathComponent("chrome-login.py")
            try Data(("import os,sys,time,json\nopen(sys.argv[0]+'.pid','w').write(str(os.getpid()))\n"+code).utf8).write(to:helper)
            return (RuntimePaths(backend:dir.appendingPathComponent("backend.cjs"),frontend:dir,media:media,node:dir,data:dir),helper)
        }
        func helperPID(_ helper:URL)->Int32? { (try? String(contentsOf:helper.appendingPathExtension("pid"),encoding:.utf8)).flatMap{Int32($0)} }
        func live(_ pid:Int32)->Bool { kill(pid,0) == 0 }
        do {
            let (paths,_)=try fixture("success","print(json.dumps({'profiles':[]}))\n")
            let task=ChromeLoginTask();var received:Result<[String:Any],Error>?
            task.run(paths:paths,request:["method":"list"]) { result in precondition(Thread.isMainThread);received=result }
            precondition(spin { received != nil });let value=try received!.get();precondition((value["profiles"] as? [Any])?.isEmpty == true);checks += 1
        }
        do {
            let (paths,_)=try fixture("safe-error","print(json.dumps({'error':'/secret/fixture/token-value'}))\nsys.exit(1)\n")
            let task=ChromeLoginTask();var received:Result<[String:Any],Error>?
            task.run(paths:paths,request:["method":"list"]) { received=$0 }
            precondition(spin { received != nil });guard case .failure(let error)=received! else { fatalError("Unsafe helper result must fail") }
            precondition(!error.localizedDescription.contains("token-value") && !error.localizedDescription.contains("/secret"));checks += 1
        }
        do {
            let (paths,helper)=try fixture("oversize","sys.stdout.write('x' * (2*1024*1024+1000));sys.stdout.flush();time.sleep(10)\n")
            let task=ChromeLoginTask();var received:Result<[String:Any],Error>?
            task.run(paths:paths,request:["method":"list"]) { received=$0 }
            precondition(spin { received != nil });guard case .failure(let error)=received! else { fatalError("Oversize helper must fail") }
            precondition(error.localizedDescription.contains("大小限制"));
            guard let pid=helperPID(helper) else { fatalError("Missing synthetic helper marker") }
            let stopped=spin { !live(pid) };if !stopped { _=kill(pid,SIGKILL) };precondition(stopped,"Oversize helper must be terminated and reaped");checks += 1
        }
        do {
            let (paths,helper)=try fixture("cancel","time.sleep(10)\nprint('{}')\n")
            let task=ChromeLoginTask();var callbacks=0
            task.run(paths:paths,request:["method":"list"]) { _ in callbacks += 1 }
            precondition(spin { helperPID(helper) != nil });let pid=helperPID(helper)!
            task.cancel();let stopped=spin { !live(pid) };if !stopped { _=kill(pid,SIGKILL) };precondition(stopped,"Cancellation must reap synthetic helper")
            _=spin(0.15) { false };precondition(callbacks == 0,"Cancellation must suppress late callback");checks += 1
        }
        do {
            let (paths,helper)=try fixture("pre-cancel","print('{}')\n")
            let task=ChromeLoginTask();var callbacks=0;task.cancel()
            task.run(paths:paths,request:["method":"list"]) { _ in callbacks += 1 }
            _=spin(0.2) { false };precondition(callbacks == 0 && helperPID(helper) == nil);checks += 1
        }
        do {
            let dir=base.appendingPathComponent("corrupt-id");try fm.createDirectory(at:dir,withIntermediateDirectories:true)
            let file=dir.appendingPathComponent("browser-store-id"),before="invalid identity\n";try Data(before.utf8).write(to:file)
            var failed=false;do { _=try browserStoreIdentifier(dataDirectory:dir) } catch { failed=true }
            let after=try String(contentsOf:file,encoding:.utf8);precondition(failed && after == before);checks += 1
        }
        print("QA03 Chrome lifecycle checks passed: \(checks). Synthetic helpers only; no Chrome, Keychain, or GUI access.")
    }
}

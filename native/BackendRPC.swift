import Foundation

struct RuntimePaths {
    let backend: URL
    let frontend: URL
    let media: URL
    let node: URL
    let data: URL

    static func discover() throws -> RuntimePaths {
        let fm=FileManager.default
        let executable=URL(fileURLWithPath:CommandLine.arguments[0]).standardizedFileURL
        let directory=executable.deletingLastPathComponent()
        let packaged=directory.lastPathComponent == "MacOS" && directory.deletingLastPathComponent().lastPathComponent == "Contents"
        let resources=directory.deletingLastPathComponent().appendingPathComponent("Resources")
        let root=directory.deletingLastPathComponent()
        let backend=(packaged ? resources : directory).appendingPathComponent("backend.cjs")
        let frontend=packaged ? resources.appendingPathComponent("frontend") : directory.appendingPathComponent("renderer")
        var candidates:[String]=[]
        if let override=ProcessInfo.processInfo.environment["TINGJU_NODE"] { candidates.append(override) }
        if packaged { candidates.append(resources.appendingPathComponent("node").path) }
        if let bytes=try? Data(contentsOf:directory.appendingPathComponent("native-runtime.json")),let config=(try? JSONSerialization.jsonObject(with:bytes)) as? [String:Any],let path=config["node"] as? String { candidates.append(path) }
        if let path=ProcessInfo.processInfo.environment["NVM_BIN"] { candidates.append(path+"/node") }
        candidates += ["/opt/homebrew/bin/node","/usr/local/bin/node"]
        let nvm=fm.homeDirectoryForCurrentUser.appendingPathComponent(".nvm/versions/node")
        if let versions=try? fm.contentsOfDirectory(at:nvm,includingPropertiesForKeys:nil) {
            candidates += versions.sorted{$0.lastPathComponent.compare($1.lastPathComponent,options:.numeric) == .orderedDescending}.map{$0.appendingPathComponent("bin/node").path}
        }
        guard let node=candidates.first(where:{fm.isExecutableFile(atPath:$0)}) else { throw TingjuError(message:"找不到随应用提供的后台运行程序，请重新安装 Echo。") }
        guard fm.fileExists(atPath:backend.path),fm.fileExists(atPath:frontend.appendingPathComponent("index.html").path) else { throw TingjuError(message:"应用文件不完整，请先完成构建或重新安装。") }
        let data:URL
        if let override=ProcessInfo.processInfo.environment["TINGJU_DATA_DIR"],!override.isEmpty { data=URL(fileURLWithPath:override,isDirectory:true) }
        else { data=try fm.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true).appendingPathComponent("听句",isDirectory:true) }
        try fm.createDirectory(at:data,withIntermediateDirectories:true)
        let bundledMedia=resources.appendingPathComponent("media",isDirectory:true)
        let media=packaged
            ? (fm.fileExists(atPath:bundledMedia.appendingPathComponent("manifest.json").path)
                ? bundledMedia : data.appendingPathComponent("media",isDirectory:true))
            : root.appendingPathComponent(".media",isDirectory:true)
        return RuntimePaths(backend:backend,frontend:frontend,media:media,node:URL(fileURLWithPath:node),data:data)
    }
}

final class BackendRPC {
    private let process=Process()
    private let input=Pipe()
    private let output=Pipe()
    private let errors=Pipe()
    private var buffer=Data()
    private let parser=DispatchQueue(label:"app.tingju.backend-parser")
    private let writer=DispatchQueue(label:"app.tingju.backend-writer")
    private var stopped=false
    var receive:(( [String:Any] )->Void)?
    var exited:((Int32)->Void)?

    func start(paths:RuntimePaths,secret:String) throws {
        process.executableURL=paths.node
        process.arguments=[paths.backend.path]
        process.currentDirectoryURL=paths.data
        var environment=ProcessInfo.processInfo.environment
        environment["TINGJU_DATA_DIR"]=paths.data.path
        environment["TINGJU_FRONTEND_DIR"]=paths.frontend.path
        environment["TINGJU_MEDIA_DIR"]=paths.media.path
        environment["TINGJU_SECRET_KEY"]=secret
        if environment["TINGJU_PROXY_URL"] == nil,let proxy=systemProxyURL() { environment["TINGJU_PROXY_URL"]=proxy }
        environment["NODE_ENV"]="production"
        // Runtime caches remain writable without modifying the signed bundle.
        environment["XDG_CACHE_HOME"]=paths.data.appendingPathComponent("cache").path
        environment["HF_HOME"]=paths.data.appendingPathComponent("cache/huggingface").path
        environment["PYTHONDONTWRITEBYTECODE"]="1"
        process.environment=environment
        process.standardInput=input
        process.standardOutput=output
        process.standardError=errors
        output.fileHandleForReading.readabilityHandler={ [weak self] handle in
            let chunk=handle.availableData
            guard !chunk.isEmpty else { return }
            self?.parser.async { [weak self] in self?.consume(chunk) }
        }
        // Backend diagnostics are deliberately not mirrored: they may include provider details.
        errors.fileHandleForReading.readabilityHandler={ handle in _=handle.availableData }
        process.terminationHandler={ [weak self] process in
            DispatchQueue.main.async { [weak self] in
                guard let self,!self.stopped else { return }
                self.exited?(process.terminationStatus)
            }
        }
        try process.run()
    }

    private func consume(_ chunk:Data) {
        buffer.append(chunk)
        if buffer.count > 128*1024*1024 { stop();return }
        while let newline=buffer.firstIndex(of:10) {
            let line=buffer.prefix(upTo:newline)
            buffer.removeSubrange(...newline)
            guard !line.isEmpty,let value=(try? JSONSerialization.jsonObject(with:line)) as? [String:Any] else { continue }
            DispatchQueue.main.async { [weak self] in self?.receive?(value) }
        }
    }

    func send(_ value:[String:Any]) {
        guard !stopped,let bytes=try? JSONSerialization.data(withJSONObject:value) else { return }
        var line=bytes;line.append(10)
        writer.async { [weak self] in
            guard let self,!self.stopped,self.process.isRunning else { return }
            do { try self.input.fileHandleForWriting.write(contentsOf:line) } catch { /* termination is handled separately */ }
        }
    }

    func stop() {
        guard !stopped else { return };stopped=true
        output.fileHandleForReading.readabilityHandler=nil
        errors.fileHandleForReading.readabilityHandler=nil
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
    }
    deinit { stop() }
}

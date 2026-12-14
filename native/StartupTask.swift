import Foundation

/// The Security framework can wait for system authentication. Keep that work off
/// AppKit's main thread, and discard late results after the window closes.
final class StartupTask<Value> {
    private let worker=DispatchQueue(label:"app.tingju.startup",qos:.userInitiated)
    private var generation=0

    func start(load:@escaping() throws->Value,completion:@escaping(Result<Value,Error>)->Void) {
        precondition(Thread.isMainThread)
        generation += 1
        let request=generation
        worker.async { [weak self] in
            let result=Result(catching:load)
            DispatchQueue.main.async { [weak self] in
                guard let self,self.generation == request else { return }
                completion(result)
            }
        }
    }

    func cancel() {
        precondition(Thread.isMainThread)
        generation += 1
    }
}

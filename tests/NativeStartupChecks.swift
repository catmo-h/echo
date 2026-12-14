import Foundation

@main
struct NativeStartupChecks {
    static func pump(until ready:()->Bool) {
        let limit=Date().addingTimeInterval(3)
        while !ready(),Date() < limit { _=RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.01)) }
        precondition(ready(),"Startup callback did not arrive")
    }

    static func main() {
        let task=StartupTask<Int>()
        let entered=DispatchSemaphore(value:0),release=DispatchSemaphore(value:0)
        var lateCompletion=false,mainResponsive=false,replacement:Int?
        task.start(load:{
            precondition(!Thread.isMainThread,"Credential lookup must run off AppKit's main thread")
            entered.signal();release.wait();return 42
        }) { _ in lateCompletion=true }
        precondition(entered.wait(timeout:.now()+2) == .success)
        DispatchQueue.main.async { mainResponsive=true }
        pump { mainResponsive }
        precondition(!lateCompletion,"Blocked credential work must not complete early")
        task.cancel()
        release.signal()
        // This executes after the blocked work on the same serial queue, so the
        // discarded result and a later successful start are both exercised.
        task.start(load:{ 73 }) { result in
            precondition(Thread.isMainThread,"Backend startup must return to the main thread")
            replacement=try? result.get()
        }
        pump { replacement != nil }
        precondition(replacement == 73 && !lateCompletion,"Closing startup must suppress the late backend launch")
        enum TestFailure:Error { case unavailable }
        var failed=false
        task.start(load:{ throw TestFailure.unavailable }) { result in
            precondition(Thread.isMainThread)
            if case .failure(TestFailure.unavailable)=result { failed=true }
        }
        pump { failed }
        print("Native startup checks passed: blocking credential work leaves the main queue responsive, cancelled starts cannot launch a backend, and errors return to the main thread. No Keychain or GUI access performed.")
    }
}

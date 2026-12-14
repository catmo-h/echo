import Foundation
import AVFoundation

private final class FakeSpeechPlayer:SpeechPlaying {
    var changed:((SpeechPlaybackEvent)->Void)?
    var text=""
    var voice=""
    var stopped=false
    func start(text:String,voice:AVSpeechSynthesisVoice) { self.text=text;self.voice=voice.identifier }
    func stop() { stopped=true }
}

@main
struct NativeSpeechChecks {
    static func pump(timeout:TimeInterval=3,until ready:()->Bool) {
        let limit=Date().addingTimeInterval(timeout)
        while !ready(),Date() < limit { _=RunLoop.current.run(mode:.default,before:Date().addingTimeInterval(0.01)) }
        precondition(ready(),"Speech callback did not arrive")
    }

    static func main() throws {
        var players:[FakeSpeechPlayer]=[],events:[[String:Any]]=[]
        let speech=NativeSpeech(makePlayer:{ let player=FakeSpeechPlayer();players.append(player);return player },startTimeout:0.05)
        speech.stateChanged={ events.append($0) }
        let voices=speech.listVoices()
        precondition(!voices.isEmpty,"This native integration check requires an installed English voice")
        precondition(voices.allSatisfy { $0["language"]!.hasPrefix("en-") && $0["id"]!.hasPrefix("com.apple.voice.") })
        let first=voices[0]["id"]!
        try speech.speak(["requestId":"first","text":" hello ","voiceId":first])
        precondition(players.count == 1 && players[0].text == "hello" && players[0].voice == first)
        let oldCallback=players[0].changed!
        oldCallback(.started)
        precondition(events.last?["status"] as? String == "speaking")
        for request:[String:Any] in [
            ["requestId":"bad","text":" "],
            ["requestId":"bad","text":String(repeating:"a",count:4001)],
            ["requestId":String(repeating:"a",count:129),"text":"hello"],
            ["requestId":"bad","text":"hello","voiceId":"unavailable"],
            ["requestId":"bad","text":"hello","voiceId":42]
        ] {
            do { try speech.speak(request);preconditionFailure("Invalid request was accepted") } catch {}
        }
        precondition(!players[0].stopped,"Invalid requests must not interrupt current speech")
        try speech.speak(["requestId":"second","text":"another sentence"])
        precondition(players[0].stopped && events.last?["requestId"] as? String == "first" && events.last?["status"] as? String == "cancelled")
        let count=events.count;oldCallback(.finished)
        precondition(events.count == count,"Late completion must not finish the replacement")
        players[1].changed?(.started);players[1].changed?(.finished)
        precondition(events.last?["requestId"] as? String == "second" && events.last?["status"] as? String == "finished")
        speech.stop();precondition(events.last?["status"] as? String == "finished","Stopping idle speech must be a no-op")
        try speech.speak(["requestId":"third","text":"stop this"])
        speech.stop();precondition(players[2].stopped && events.last?["status"] as? String == "cancelled")
        try speech.speak(["requestId":"timeout","text":"never starts"])
        pump { events.last?["status"] as? String == "error" }
        precondition(players[3].stopped && events.last?["requestId"] as? String == "timeout")
        let empty=NativeSpeech(voices:{[]})
        do { try empty.speak(["requestId":"empty","text":"hello"]);preconditionFailure("Missing voices were accepted") } catch {}

        // Real OS synthesis, rendered into PCM without playing through speakers.
        // It proves synthesis availability and non-silent data, not human listening quality.
        let selected=([voices.first(where:{$0["language"] == "en-US"}),voices.first(where:{$0["language"] == "en-GB"})].compactMap{$0})
        precondition(selected.count == 2,"US and UK voices are required for this two-voice integration check")
        for voice in selected {
            let synthesizer=AVSpeechSynthesizer()
            let utterance=AVSpeechUtterance(string:"This is an Echo speech test.")
            utterance.voice=AVSpeechSynthesisVoice(identifier:voice["id"]!)
            let lock=NSLock();var finished=false,frames=0;var peak:Float=0
            synthesizer.write(utterance) { buffer in
                guard let pcm=buffer as? AVAudioPCMBuffer else { return }
                lock.lock();defer { lock.unlock() }
                if pcm.frameLength == 0 { finished=true;return }
                frames += Int(pcm.frameLength)
                if let samples=pcm.floatChannelData {
                    for i in 0..<Int(pcm.frameLength) { peak=max(peak,abs(samples[0][i])) }
                } else if let samples=pcm.int16ChannelData {
                    for i in 0..<Int(pcm.frameLength) { peak=max(peak,Float(abs(Int(samples[0][i])))) }
                } else if let samples=pcm.int32ChannelData {
                    for i in 0..<Int(pcm.frameLength) { peak=max(peak,Float(abs(Int64(samples[0][i])))) }
                }
            }
            pump(timeout:30) { lock.lock();defer { lock.unlock() };return finished }
            precondition(frames > 100 && peak > 0,"System speech generated no audible PCM samples")
            print("Native speech PCM verified: \(voice["name"]!) \(voice["language"]!), \(frames) frames, nonzero amplitude.")
        }
        print("Native speech checks passed: validation, replacement, stale callbacks, stop, missing voices, startup timeout, and real US/UK PCM synthesis. No network or speaker playback used.")
    }
}

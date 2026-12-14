import Foundation
import AVFoundation

enum SpeechPlaybackEvent { case started, finished, cancelled }

protocol SpeechPlaying:AnyObject {
    var changed:((SpeechPlaybackEvent)->Void)? { get set }
    func start(text:String,voice:AVSpeechSynthesisVoice)
    func stop()
}

private final class SystemSpeechPlayer:NSObject,SpeechPlaying,AVSpeechSynthesizerDelegate {
    var changed:((SpeechPlaybackEvent)->Void)?
    private let synthesizer=AVSpeechSynthesizer()
    private var utterance:AVSpeechUtterance?
    override init() { super.init();synthesizer.delegate=self }
    func start(text:String,voice:AVSpeechSynthesisVoice) {
        let next=AVSpeechUtterance(string:text);next.voice=voice;utterance=next
        synthesizer.speak(next)
    }
    func stop() { synthesizer.stopSpeaking(at:.immediate) }
    func speechSynthesizer(_ synthesizer:AVSpeechSynthesizer,didStart utterance:AVSpeechUtterance) {
        if utterance === self.utterance { changed?(.started) }
    }
    func speechSynthesizer(_ synthesizer:AVSpeechSynthesizer,didFinish utterance:AVSpeechUtterance) {
        if utterance === self.utterance { changed?(.finished) }
    }
    func speechSynthesizer(_ synthesizer:AVSpeechSynthesizer,didCancel utterance:AVSpeechUtterance) {
        if utterance === self.utterance { changed?(.cancelled) }
    }
}

private struct SpeechFailure:LocalizedError {
    let message:String
    var errorDescription:String? { message }
}

/// Local-only speech. Each request gets a fresh player so a cancelled utterance
/// cannot stay in AVSpeechSynthesizer's queue or finish a replacement request.
final class NativeSpeech {
    var stateChanged:(([String:Any])->Void)?
    private let voiceProvider:()->[AVSpeechSynthesisVoice]
    private let makePlayer:()->SpeechPlaying
    private var current:(id:String,player:SpeechPlaying)?
    private var startDeadline:DispatchWorkItem?
    private let startTimeout:TimeInterval

    init(voices:@escaping()->[AVSpeechSynthesisVoice]={ AVSpeechSynthesisVoice.speechVoices() },
         makePlayer:(()->SpeechPlaying)?=nil,startTimeout:TimeInterval=10) {
        voiceProvider=voices;self.makePlayer=makePlayer ?? { SystemSpeechPlayer() };self.startTimeout=startTimeout
    }

    private func voices()->[AVSpeechSynthesisVoice] {
        voiceProvider().filter { $0.language.hasPrefix("en-") && $0.identifier.hasPrefix("com.apple.voice.") }
            .sorted { lhs,rhs in
                if lhs.quality != rhs.quality { return lhs.quality.rawValue > rhs.quality.rawValue }
                let left=lhs.name == "Samantha" ? 0 : lhs.name == "Daniel" ? 1 : 2
                let right=rhs.name == "Samantha" ? 0 : rhs.name == "Daniel" ? 1 : 2
                if left != right { return left < right }
                return (lhs.language,lhs.name,lhs.identifier) < (rhs.language,rhs.name,rhs.identifier)
            }
    }

    func listVoices()->[[String:String]] {
        voices().map { ["id":$0.identifier,"name":$0.name,"language":$0.language] }
    }

    func speak(_ value:Any?) throws {
        guard let request=value as? [String:Any],let id=request["requestId"] as? String,
              !id.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,id.count <= 128,
              let supplied=request["text"] as? String,supplied.count <= 4000 else {
            throw SpeechFailure(message:"朗读内容无效，请选择一个单词或一句英文（最多 4000 字符）。")
        }
        let text=supplied.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !text.isEmpty else { throw SpeechFailure(message:"没有可以朗读的英文。") }
        let available=voices()
        guard !available.isEmpty else { throw SpeechFailure(message:"没有可用的英文声音，请在 macOS 系统设置的辅助功能中添加英文声音。") }
        let voice:AVSpeechSynthesisVoice
        if let supplied=request["voiceId"],!(supplied is NSNull) {
            guard let id=supplied as? String,let selected=available.first(where:{$0.identifier == id}) else {
                throw SpeechFailure(message:"所选英文声音已不可用，请重新选择声音。")
            }
            voice=selected
        } else { voice=available[0] }
        stop()
        let player=makePlayer();current=(id,player)
        player.changed={ [weak self,weak player] event in
            guard let self,let player,self.current?.player === player else { return }
            self.startDeadline?.cancel();self.startDeadline=nil
            switch event {
            case .started:self.stateChanged?(["requestId":id,"status":"speaking"])
            case .finished:self.current=nil;self.stateChanged?(["requestId":id,"status":"finished"])
            case .cancelled:self.current=nil;self.stateChanged?(["requestId":id,"status":"cancelled"])
            }
        }
        let timeout=DispatchWorkItem { [weak self,weak player] in
            guard let self,let player,self.current?.player === player else { return }
            self.current=nil;self.startDeadline=nil;player.changed=nil;player.stop()
            self.stateChanged?(["requestId":id,"status":"error","error":"系统声音未能开始朗读，请重试或换一个声音。"])
        }
        startDeadline=timeout
        DispatchQueue.main.asyncAfter(deadline:.now()+startTimeout,execute:timeout)
        player.start(text:text,voice:voice)
    }

    func stop() {
        startDeadline?.cancel();startDeadline=nil
        guard let active=current else { return }
        current=nil;active.player.changed=nil;active.player.stop()
        stateChanged?(["requestId":active.id,"status":"cancelled"])
    }

    deinit { startDeadline?.cancel();current?.player.changed=nil;current?.player.stop() }
}

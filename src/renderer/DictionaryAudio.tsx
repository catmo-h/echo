import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, Volume2 } from 'lucide-react';
import { DictionaryAudioSession, type DictionaryAudioView } from './dictionaryPlayback';
import { interruptSpeech, registerSpeechInterruption } from './speechLifecycle';
import { interruptRecordingPlayback } from './recordingPlayback';

let preferred:'us'|'uk'|undefined;
export function DictionaryAudio({term,recording,pauseVideo,voices}:{term:string;voices?:import('../shared/types').SpeechVoice[];recording:boolean;pauseVideo?:()=>Promise<void>}){
  const latest=useRef({recording,pauseVideo,voices});latest.current={recording,pauseVideo,voices};
  const mounted=useRef(true);
  const [view,setView]=useState<DictionaryAudioView>({entries:[],accent:'us',loading:false,playing:false,error:''});
  const session=useRef<DictionaryAudioSession|null>(null);
  const stop=useCallback(()=>session.current!.stop(),[]);
  if(!session.current)session.current=new DictionaryAudioSession({
    preferred:preferred??window.tingju.dictionaryAccent,
    native:{
      stop:()=>window.tingju.stopSpeech(),
      speak:(text,accent,requestId)=>{
        const voice=latest.current.voices?.find(v=>v.language===(accent==='uk'?'en-GB':'en-US'));
        return window.tingju.speak({text,requestId,voiceId:voice?.id});
      }
    },
    lookup:word=>window.tingju.dictionaryPronunciations(word),audio:url=>new Audio(url),
    pause:async()=>{interruptRecordingPlayback();await latest.current.pauseVideo?.();},
    interrupt:()=>interruptSpeech(stop),allowed:()=>mounted.current&&!latest.current.recording,
    changed:next=>{if(mounted.current)setView(next);}
  });
  useEffect(()=>{mounted.current=true;const off=registerSpeechInterruption(stop);const unsubscribe=window.tingju.onSpeech(state=>session.current!.receive(state));return()=>{mounted.current=false;unsubscribe();off();void session.current!.stop();};},[stop]);
  useEffect(()=>{void session.current!.load(term);return()=>{void session.current!.stop();};},[term]);
  useEffect(()=>{if(recording)void session.current!.stop();},[recording]);
  return <div className="dictionary-audio" aria-label="词典发音">
    {view.loading&&<span className="muted tiny"><Loader2 size={13} className="spin"/>正在读取词典发音…</span>}
    {(view.entries.length||view.local)?(['uk','us'] as const).map(accent=><button key={accent} className={view.accent===accent?'text-button active':'text-button'} disabled={recording} aria-label={accent==='uk'?'播放英式发音':'播放美式发音'} onClick={()=>{preferred=accent;void window.tingju.setDictionaryAccent?.(accent).catch(()=>{});void session.current!.play(accent);}}><Volume2 size={14}/>{accent==='uk'?'英音':'美音'}</button>):null}
    {view.error&&<span className="muted tiny" role="status">{view.error}<button className="text-button" disabled={recording} onClick={()=>void session.current!.load(term)}><RotateCcw size={12}/>重试发音</button></span>}
    {view.local?<small className="muted">Mac 朗读</small>:!!view.entries.length&&<small className="muted">{view.entries.find(entry=>entry.accent===view.accent)?.source}</small>}
  </div>;
}

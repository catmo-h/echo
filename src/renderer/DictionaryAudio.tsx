import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, RotateCcw, Volume2 } from 'lucide-react';
import { DictionaryAudioSession, type DictionaryAudioView } from './dictionaryPlayback';
import { interruptSpeech, registerSpeechInterruption } from './speechLifecycle';
import { interruptRecordingPlayback } from './recordingPlayback';

export function DictionaryAudio({term,recording,pauseVideo}:{term:string;recording:boolean;pauseVideo?:()=>Promise<void>}){
  const latest=useRef({recording,pauseVideo});latest.current={recording,pauseVideo};
  const mounted=useRef(true);
  const [view,setView]=useState<DictionaryAudioView>({entries:[],accent:'us',loading:false,playing:false,error:''});
  const session=useRef<DictionaryAudioSession|null>(null);
  const stop=useCallback(()=>session.current!.stop(),[]);
  if(!session.current)session.current=new DictionaryAudioSession({
    lookup:word=>window.tingju.dictionaryPronunciations(word),audio:url=>new Audio(url),
    pause:async()=>{interruptRecordingPlayback();await latest.current.pauseVideo?.();},
    interrupt:()=>interruptSpeech(stop),allowed:()=>mounted.current&&!latest.current.recording,
    changed:next=>{if(mounted.current)setView(next);}
  });
  useEffect(()=>{mounted.current=true;const off=registerSpeechInterruption(stop);return()=>{mounted.current=false;off();void session.current!.stop();};},[stop]);
  useEffect(()=>{void session.current!.load(term);return()=>{void session.current!.stop();};},[term]);
  useEffect(()=>{if(recording)void session.current!.stop();},[recording]);
  return <div className="dictionary-audio" aria-label="词典发音">
    {view.loading&&<span className="muted tiny"><Loader2 size={13} className="spin"/>正在读取词典发音…</span>}
    {view.entries.map(entry=><button key={entry.accent} className={view.accent===entry.accent?'text-button active':'text-button'} disabled={recording} aria-label={entry.accent==='uk'?'播放词典英式发音':'播放词典美式发音'} onClick={()=>void session.current!.play(entry.accent)}><Volume2 size={14}/>{entry.accent==='uk'?'英音':'美音'}</button>)}
    {view.error&&<span className="muted tiny" role="status">{view.error}<button className="text-button" disabled={recording} onClick={()=>void session.current!.load(term)}><RotateCcw size={12}/>重试发音</button></span>}
    {!!view.entries.length&&<small className="muted">{view.entries.find(entry=>entry.accent===view.accent)?.source}</small>}
  </div>;
}

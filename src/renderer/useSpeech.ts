import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpeechVoice } from '../shared/types';
import { interruptSpeech, registerSpeechInterruption, SpeechSession, type SpeechView } from './speechLifecycle';
import type { Studio } from './useStudio';
import { interruptRecordingPlayback } from './recordingPlayback';

export function useSpeech(studio:Studio){
  const latest=useRef(studio);latest.current=studio;
  const [voices,setVoices]=useState<SpeechVoice[]>([]);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [voiceError,setVoiceError]=useState('');
  const [view,setView]=useState<SpeechView>({requestId:null,text:'',phase:'idle',error:''});
  const mounted=useRef(true);
  const session=useRef<SpeechSession|null>(null);
  if(!session.current)session.current=new SpeechSession({
    context:()=>({videoId:latest.current.selectedId,playerVideoId:latest.current.player.videoId,page:latest.current.page,recording:latest.current.recording}),
    bridge:()=>window.tingju,
    pauseVideo:()=>latest.current.pausePlayback(),
    pauseRecordings:()=>{interruptRecordingPlayback();document.querySelectorAll('audio').forEach(audio=>audio.pause());},
    changed:value=>{if(mounted.current)setView(value);},
    id:()=>crypto.randomUUID()
  });
  const stop=useCallback(()=>session.current!.stop(),[]);
  const refreshVoices=useCallback(async()=>{
    setLoading(true);setVoiceError('');
    try{const list=await window.tingju.listSpeechVoices();if(mounted.current){setVoices(list);if(!list.length)setVoiceError('这台 Mac 尚无可用英语声音。请在系统设置的辅助功能中添加英语声音后重试。');}}
    catch(error){if(mounted.current)setVoiceError(error instanceof Error?error.message:'无法读取本机声音。');}
    finally{if(mounted.current)setLoading(false);}
  },[]);
  useEffect(()=>{
    mounted.current=true;
    const off=window.tingju?.onSpeech?.(state=>session.current!.receive(state));
    const unregister=registerSpeechInterruption(stop);
    void refreshVoices();
    return()=>{mounted.current=false;off?.();unregister();void stop().catch(()=>{});};
  },[refreshVoices,stop]);
  useEffect(()=>{void stop().catch(()=>{});},[studio.selectedId,studio.player.videoId,studio.page,studio.recording,stop]);
  useEffect(()=>{if(!studio.player.paused)void stop().catch(()=>{});},[studio.player.paused,stop]);
  const selected=studio.snapshot?.settings.speechVoiceId||'';
  const voiceId=voices.some(voice=>voice.id===selected)?selected:'';
  const chooseVoice=useCallback(async(id:string)=>{
    if(saving||!latest.current.snapshot)return;
    setSaving(true);setVoiceError('');
    try{await stop();await latest.current.saveSettings({...latest.current.snapshot.settings,speechVoiceId:id});}
    catch(error){if(mounted.current)setVoiceError(error instanceof Error?error.message:'声音选择未保存，请重试。');}
    finally{if(mounted.current)setSaving(false);}
  },[saving,stop]);
  const speak=useCallback(async(text:string)=>{await interruptSpeech(stop);await session.current!.speak(text,voiceId||undefined);},[voiceId,stop]);
  return {voices,voiceId,loading,saving,chooseVoice,refreshVoices,speak,stop,view,error:view.error||voiceError};
}
export type SpeechControls=ReturnType<typeof useSpeech>;

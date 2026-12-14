import { useCallback,useEffect,useRef,type SyntheticEvent } from 'react';
import { recordingPlaybackGate } from './recordingPlayback';
import { interruptSpeech } from './speechLifecycle';
import type { Studio } from './useStudio';

export function useRecordingPlayback(studio:Studio){
  const latest=useRef(studio);latest.current=studio;
  const owner=useRef({});
  const mounted=useRef(true);
  useEffect(()=>{
    mounted.current=true;
    return()=>{mounted.current=false;recordingPlaybackGate.interrupt(owner.current);};
  },[]);
  useEffect(()=>{recordingPlaybackGate.interrupt(owner.current);},[studio.selectedId,studio.player.videoId,studio.page,studio.recording]);
  useEffect(()=>{if(!studio.player.paused)recordingPlaybackGate.interrupt(owner.current);},[studio.player.paused]);
  return useCallback((event:SyntheticEvent<HTMLAudioElement>)=>{
    const audio=event.currentTarget,videoId=latest.current.selectedId,source=audio.src;
    if(audio.paused)return;
    const valid=()=>mounted.current&&audio.isConnected&&audio.src===source&&!latest.current.recording&&latest.current.page==='learn'&&!!videoId&&latest.current.selectedId===videoId&&latest.current.player.videoId===videoId;
    void recordingPlaybackGate.play({owner:owner.current,audio,valid,stopSpeech:interruptSpeech,pauseVideo:()=>latest.current.pausePlayback()})
      .catch(error=>{if(mounted.current)latest.current.report(error);});
  },[]);
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SubtitleMode } from '../shared/types';
import type { Studio } from './useStudio';
import { captionDisplayText } from './captionDisplay';

export function useFullscreenCaptions(studio:Studio){
  const latest=useRef(studio);latest.current=studio;
  const [active,setActive]=useState(false);
  const [mode,setMode]=useState<SubtitleMode>(studio.learning.subtitleMode);
  useEffect(()=>window.tingju.onFullscreen?.(state=>{
    setActive(state.active);
    if(state.mode)setMode(state.mode);
    if(state.action==='replay')latest.current.replay();
  }),[]);
  const caption=studio.selectedCaption;
  const videoId=studio.selectedId;
  useEffect(()=>{
    if(!window.tingju.setFullscreenCaption)return;
    const value=videoId&&studio.player.videoId===videoId?{videoId,original:caption?captionDisplayText(caption.text):'',translation:caption?.translation||'',mode}:null;
    void window.tingju.setFullscreenCaption(value).catch(studio.report);
  },[videoId,studio.player.videoId,caption?.id,caption?.text,caption?.translation,mode,studio.report]);
  useEffect(()=>()=>{void window.tingju.setFullscreenCaption?.(null).catch(()=>{});void window.tingju.setFullscreen?.(false).catch(()=>{});},[]);
  const toggle=useCallback(()=>{
    if(latest.current.recording)return;
    void window.tingju.setFullscreen(!active).catch(latest.current.report);
  },[active]);
  return {active,mode,setMode,toggle};
}

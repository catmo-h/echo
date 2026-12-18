import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { ArrowLeft, ArrowRight, Bookmark, Check, ChevronDown, ChevronLeft, ChevronRight, Compass, Ear, Eye, FileText, Headphones, Keyboard, Languages, Loader2, LocateFixed, Mic, MoreHorizontal, Maximize2, Minimize2, Pause, Pencil, Play, RefreshCw, Repeat2, RotateCcw, Search, Settings2, SlidersHorizontal, Sparkles, Upload, Volume2, X } from 'lucide-react';
import { subtitleVisibility } from '../core/learning';
import { effectiveCaptionBounds } from '../core/captionTiming';
import type { Caption, SavedSentence, VideoProvider } from '../shared/types';
import { CaptionSyncDialog, Dialog, EditDialog, LanguageDialog, OffsetDialog, RepairCaptionsDialog } from './Dialogs';
import { PracticePanel } from './Practice';
import { TranscriptRows, WordText } from './TranscriptRows';
import { browserBounds } from './browserBounds';
import { platformFromURL, platformHome, platformLabels, searchDestination } from './navigation';
import Settings from './Settings';
import { timeLabel, useStudio, type Page, type Studio } from './useStudio';
import { consumeLearningShortcut } from './shortcuts';
import { useSpeech, type SpeechControls } from './useSpeech';
import { SpeakButton, VoiceSelect } from './SpeechControls';
import { captionDisplayText, captionLanguage } from './captionDisplay';
import { useFullscreenCaptions } from './useFullscreenCaptions';

type Overlay = {type:'language';mode:'lookup'|'explain';caption:Caption;term:string;videoId:string|null}|{type:'edit';caption:Caption}|{type:'offset'}|{type:'sync';videoId:string;captionId?:string}|{type:'repair';videoId:string}|{type:'shortcuts'}|null;
const pageLabels: Record<Page,string>={browse:'发现视频',learn:'精听工作台',saved:'句子收藏',settings:'设置'};
const navItems=[['browse',Compass,'发现视频'],['learn',Headphones,'精听工作台'],['saved',Bookmark,'句子收藏']] as const;
const appIcon=new URL('../../native/AppIcon.svg',import.meta.url).href;

export default function App() {
  const studio=useStudio();
  const speech=useSpeech(studio);
  const [query,setQuery]=useState('');
  const [platform,setPlatform]=useState<VideoProvider>('youtube');
  const [overlay,setOverlay]=useState<Overlay>(null);
  const [searching,setSearching]=useState(false);
  const [chromeOpen,setChromeOpen]=useState(false);
  const manageChrome=()=>{
    studio.changePage('settings');
    if(!studio.recording)setChromeOpen(true);
  };
  const closeOverlay=useCallback(()=>{setOverlay(null);void speech.stop().catch(studio.report);},[speech.stop,studio.report]);
  const search=async()=>{
    if(!query.trim())return;
    if(studio.recording){studio.setNotice('请先停止录音。');return;}
    setSearching(true);studio.setError('');studio.changePage('browse');
    try{await studio.navigate(searchDestination(query,platform),platform);}finally{setSearching(false);}
  };
  useEffect(()=>{const source=studio.player.provider||platformFromURL(studio.player.url);if(source)setPlatform(source);},[studio.player.url,studio.player.provider]);
  const choosePlatform=async(next:VideoProvider)=>{
    if(studio.recording){studio.setNotice('请先停止录音，再切换视频平台。');return;}
    setPlatform(next);studio.setError('');studio.changePage('browse');
    await studio.navigate(platformHome(next),next);
  };
  const lookup=useCallback((term:string,caption:Caption)=>{if(term.trim())setOverlay({type:'language',mode:'lookup',caption,term:term.trim(),videoId:studio.selectedId});},[studio.selectedId]);
  const explain=useCallback((caption:Caption)=>setOverlay({type:'language',mode:'explain',caption,term:'',videoId:studio.selectedId}),[studio.selectedId]);
  const edit=useCallback((caption:Caption)=>setOverlay({type:'edit',caption}),[]);
  const offset=useCallback(()=>setOverlay({type:'offset'}),[]);
  const sync=useCallback(()=>{if(studio.video)setOverlay({type:'sync',videoId:studio.video.id,captionId:studio.selectedCaption?.id});},[studio.video?.id,studio.selectedCaption?.id]);
  const repair=useCallback(()=>{if(studio.video)setOverlay({type:'repair',videoId:studio.video.id});},[studio.video?.id]);
  useEffect(()=>{if(overlay?.type==='language'&&(overlay.videoId!==studio.selectedId||studio.page!=='learn'))closeOverlay();},[overlay,studio.selectedId,studio.page,closeOverlay]);
  useEffect(()=>{if((overlay?.type==='sync'||overlay?.type==='repair')&&(overlay.videoId!==studio.selectedId||studio.page!=='learn'))closeOverlay();},[overlay,studio.selectedId,studio.page,closeOverlay]);
  useEffect(()=>{
    const key=(event:KeyboardEvent)=>{
      if(overlay||studio.page!=='learn'||studio.recording)return;
      const action=consumeLearningShortcut(event);
      if(action==='toggle')studio.togglePlayback();
      else if(action==='replay')studio.replay();
      else if(action==='previous')studio.nextCaption(-1);
      else if(action==='next')studio.nextCaption(1);
      else if(action==='reveal'&&studio.selectedCaption)studio.reveal(studio.selectedCaption,'translation');
    };
    document.addEventListener('keydown',key,true);
    return()=>document.removeEventListener('keydown',key,true);
  },[overlay,studio]);
  const context=overlay?.type==='language'&&studio.video?studio.video.captions.slice(Math.max(0,studio.video.captions.findIndex(c=>c.id===overlay.caption.id)-2),studio.video.captions.findIndex(c=>c.id===overlay.caption.id)+3).map(c=>c.text).join(' '):'';
  const savedCount=studio.snapshot?.saved.length||0;
  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark"><img src={appIcon} alt=""/></span><span>Echo<small>让每一句，听得更明白</small></span></div>
      <div className="sidebar-label">我的学习空间</div>
      <nav aria-label="主导航">
        {navItems.map(([page,Icon,short])=><button key={page} className={studio.page===page?'nav-item selected':'nav-item'} aria-label={pageLabels[page]} aria-current={studio.page===page?'page':undefined} onClick={()=>studio.changePage(page)}>
          <span className="nav-icon"><Icon size={18} strokeWidth={1.7}/></span>
          <span>{short}</span>
          {page==='saved'&&savedCount>0&&<span className="nav-count">{savedCount}</span>}
        </button>)}
      </nav>
      <div className="sidebar-platforms"><div className="sidebar-label">视频来源</div>{(['youtube','bilibili','tencent'] as const).map(source=><button key={source} className={`source-link ${platform===source?'selected':''}`} aria-label={`浏览 ${platformLabels[source]}`} aria-pressed={platform===source} disabled={studio.recording} onClick={()=>studio.execute(()=>choosePlatform(source))}><span className={`source-dot ${source}`}/><span>{platformLabels[source]}</span><ArrowRight size={13}/></button>)}</div>
      <div className="sidebar-bottom">
        <button className="nav-item" onClick={()=>setOverlay({type:'shortcuts'})}><span className="nav-icon"><Keyboard size={20}/></span><span>快捷键</span></button>
        <button className={studio.page==='settings'?'nav-item selected':'nav-item'} aria-current={studio.page==='settings'?'page':undefined}
          title={studio.media.available?'视频获取组件有更新，前往本机工具状态':undefined}
          onClick={()=>studio.changePage('settings')}>
          <span className="nav-icon"><Settings2 size={20}/></span><span>设置</span>
          {studio.media.available&&<span className="nav-update" aria-hidden="true"/>}
        </button>
        <button className="session-shortcut" onClick={manageChrome}><span className="session-avatar"><LinkIcon/></span><span>连接 Chrome 会话<small>沿用已有的平台登录</small></span></button>
        <p className="sidebar-note">一句一句，慢慢听懂。<br/>学习记录保存在本机</p>
      </div>
    </aside>
    <main className="main-shell">
      <header className="topbar">
        <div className="topbar-title">{pageLabels[studio.page]}</div>
        <form className="global-search" onSubmit={event=>{event.preventDefault();studio.execute(search);}}>
          <Search size={16}/>
          <input aria-label={`搜索 ${platformLabels[platform]} 或粘贴链接`} value={query} onChange={event=>setQuery(event.target.value)} placeholder={`搜索 ${platformLabels[platform]}，或粘贴视频链接`}/>
          <button type="submit" disabled={searching||!query.trim()} aria-label="搜索">{searching?<Loader2 className="spin" size={16}/>:<ArrowRight size={16}/>}</button>
        </form>
      </header>
      {studio.error&&<div className="error-banner" role="alert"><span>{studio.error}</span>{studio.errorRetry&&<button className="text-button" disabled={studio.retrying||studio.recording} onClick={()=>void studio.runRetry(studio.errorRetry!)}><RefreshCw size={14}/>重试</button>}<button className="icon-button" aria-label="关闭错误提示" onClick={()=>studio.setError('')}><X size={15}/></button></div>}
      <div className={`workspace ${studio.page==='learn'?'learning-workspace':''}`}>
        {studio.page==='browse'&&<Browse studio={studio} hidden={!!overlay} platform={platform} choosePlatform={choosePlatform} manageChrome={manageChrome}/>}
        {studio.page==='learn'&&<Learn studio={studio} speech={speech} hidden={!!overlay} lookup={lookup} explain={explain} edit={edit} offset={offset} sync={sync} repair={repair}/>}
        {studio.page==='saved'&&<Saved studio={studio}/>}
        {studio.page==='settings'&&<Settings studio={studio} chromeOpen={chromeOpen} setChromeOpen={setChromeOpen}/>}
      </div>
    </main>
    {studio.notice&&<div className="toast" role="status"><Check size={16}/>{studio.notice}</div>}
    {overlay?.type==='language'&&<LanguageDialog mode={overlay.mode} term={overlay.term} caption={overlay.caption} context={context} speech={speech} recording={studio.recording} pauseVideo={studio.pausePlayback} onClose={closeOverlay}/>}
    {overlay?.type==='edit'&&<EditDialog caption={overlay.caption} studio={studio} onClose={closeOverlay}/>}
    {overlay?.type==='offset'&&<OffsetDialog studio={studio} onClose={closeOverlay}/>}
    {overlay?.type==='sync'&&overlay.videoId===studio.selectedId&&studio.page==='learn'&&<CaptionSyncDialog studio={studio} captionId={overlay.captionId} onClose={closeOverlay}/>}
    {overlay?.type==='repair'&&overlay.videoId===studio.selectedId&&studio.page==='learn'&&<RepairCaptionsDialog studio={studio} onClose={closeOverlay}/>}
    {overlay?.type==='shortcuts'&&<Dialog title="快捷键" onClose={closeOverlay}>
      <div className="shortcut-list">{[['Space','播放 / 暂停'],['R','重听当前句'],['←','上一句'],['→','下一句'],['T','显示当前句中文']].map(([key,label])=><div key={key}><span>{label}</span><kbd>{key}</kbd></div>)}</div>
      <p className="muted tiny">在精听工作台中生效。输入文字、使用输入法或录音时不会触发。</p>
    </Dialog>}
  </div>;
}

function LinkIcon(){return <Compass size={17} strokeWidth={1.5}/>;}

function BrowserSurface({mode,hidden,studio}:{mode:'browse'|'learn';hidden:boolean;studio:Studio}){
  const slot=useRef<HTMLDivElement>(null);
  const scheduleBounds=useRef<()=>void>(()=>{});
  useEffect(()=>{
    if(!window.tingju)return;
    let stopped=false;let frame=0;
    const send=()=>{if(stopped||!slot.current)return;void window.tingju.setBrowserBounds(browserBounds(slot.current,!hidden)).catch(studio.report);};
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(send);};
    scheduleBounds.current=schedule;
    void window.tingju.setViewMode(mode).then(schedule).catch(studio.report);
    const observer=new ResizeObserver(schedule);if(slot.current)observer.observe(slot.current);
    window.addEventListener('resize',schedule);window.addEventListener('scroll',schedule,true);schedule();
    return()=>{stopped=true;scheduleBounds.current=()=>{};cancelAnimationFrame(frame);observer.disconnect();window.removeEventListener('resize',schedule);window.removeEventListener('scroll',schedule,true);void window.tingju.setBrowserBounds({x:0,y:0,width:0,height:0,visible:false}).catch(()=>{});};
  },[mode,hidden,studio.report]);
  // Status and error banners move the slot without resizing it, so its own
  // ResizeObserver cannot notice that the native overlay needs a new origin.
  useEffect(()=>{scheduleBounds.current();},[studio.player.loading,studio.player.ready,studio.player.error,studio.error]);
  return <div ref={slot} className={`browser-surface ${mode==='learn'?'video-surface':''}`} data-testid="video-slot"><div className="surface-placeholder"><span className="surface-icon"><Play size={24}/></span><span>{hidden?'正在查看学习内容':'视频平台画面将在这里显示'}</span></div></div>;
}

function PlayerStatus({studio,learning=false}:{studio:Studio;learning?:boolean}){
  const state=studio.player;
  if(state.ready&&!state.loading&&!state.error)return null;
  if(!learning&&!state.videoId&&!state.loading&&!state.error)return null;
  return <div className="player-load-status" role="status">
    <span>{state.loading?<><Loader2 className="spin" size={14}/>正在加载 {platformLabels[state.provider||platformFromURL(state.url)||'youtube']}…</>:state.error||'视频尚未就绪，可在下方完成页面提示或重试。'}</span>
    <button className="text-button" disabled={studio.retrying||studio.recording} onClick={()=>void studio.runRetry(studio.retryVideo)}><RefreshCw size={14}/>{studio.retrying?'正在重试…':'重新加载视频'}</button>
  </div>;
}

function Browse({studio,hidden,platform,choosePlatform,manageChrome}:{studio:Studio;manageChrome:()=>void;hidden:boolean;platform:VideoProvider;choosePlatform:(platform:VideoProvider)=>Promise<void>}){
  const videoId=studio.player.videoId;
  return <div className="browse-page">
    <div className="browse-heading">
      <button className="icon-button" title="返回上一页" aria-label="返回上一页" onClick={()=>studio.execute(()=>window.tingju.browserBack())}><ArrowLeft size={18}/></button>
      <div className="browse-title">
        <h1>{videoId?(studio.player.title||'已打开一个视频'):'今天，想听懂什么？'}</h1>
        <p>{videoId?'点“开始精听”，逐句听这个视频。':'从感兴趣的内容开始。浏览视频，或粘贴一段想反复听的链接。'}</p>
      </div>
      <button className="primary" disabled={!videoId} onClick={()=>videoId&&studio.execute(()=>studio.begin(videoId))}><Headphones size={16}/>开始精听</button>
    </div>
    <div className="browse-sources"><div className="platform-tabs" aria-label="视频平台">{(['youtube','bilibili','tencent'] as const).map(source=><button key={source} className={source===platform?'selected':''} aria-pressed={source===platform} disabled={studio.recording} onClick={()=>studio.execute(()=>choosePlatform(source))}><span className={`source-dot ${source}`}/>{platformLabels[source]}</button>)}</div><span>在原平台浏览 · 在 Echo 里精听</span><button className="text-button" onClick={manageChrome}>复用 Chrome 登录<ArrowRight size={13}/></button></div>
    {!!studio.snapshot?.videos.length&&<div className="recent-strip"><span>继续上次</span>{[...studio.snapshot.videos].sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,3).map(video=><button key={video.id} onClick={()=>studio.execute(()=>studio.begin(video.id))}><Play size={12}/><span>{video.title||'视频'}</span><small>{timeLabel(video.position)}</small></button>)}</div>}
    <PlayerStatus studio={studio}/>
    <div className="browser-frame"><BrowserSurface mode="browse" hidden={hidden} studio={studio}/></div>
  </div>;
}

function Learn({studio,speech,hidden,lookup,explain,edit,offset,sync,repair}:{studio:Studio;speech:SpeechControls;hidden:boolean;lookup:(term:string,caption:Caption)=>void;explain:(caption:Caption)=>void;edit:(caption:Caption)=>void;offset:()=>void;sync:()=>void;repair:()=>void}){
  const fullscreen=useFullscreenCaptions(studio);
  const [rangeStart,setRangeStart]=useState<string|null>(null);
  const [rangeEnd,setRangeEnd]=useState<string|null>(null);
  const [menu,setMenu]=useState(false);
  const [following,setFollowing]=useState(true);
  const transcript=useRef<HTMLDivElement>(null);
  const activeRow=useRef<HTMLDivElement>(null);
  const autoScroll=useRef(false);
  const [selection,setSelection]=useState<{term:string;caption:Caption}|null>(null);
  const savedIds=useMemo(()=>new Set(studio.snapshot?.saved.filter(item=>item.videoId===studio.video?.id).map(item=>item.caption.id)),[studio.snapshot?.saved,studio.video?.id]);
  const toggleSaved=useCallback((target:Caption)=>studio.execute(()=>studio.toggleSaved(target)),[studio.execute,studio.toggleSaved]);
  const revealEnglish=useCallback((target:Caption)=>studio.reveal(target,'english'),[studio.reveal]);
  const clickedText=useCallback((event:MouseEvent<HTMLDivElement>,target:Caption)=>{
    const text=window.getSelection()?.toString().trim();
    if(text&&/^[a-z]+(?:['’-][a-z]+)*$/i.test(text)&&event.currentTarget.contains(window.getSelection()?.anchorNode??null)){
      event.stopPropagation();setSelection(null);lookup(text,target);return;
    }
    if(text){setSelection({term:text.slice(0,300),caption:target});event.stopPropagation();}
  },[lookup]);
  useEffect(()=>{setRangeStart(null);setRangeEnd(null);setFollowing(true);setSelection(null);},[studio.selectedId]);
  useEffect(()=>{
    if(!following||!activeRow.current||!transcript.current)return;
    const row=activeRow.current,list=transcript.current;
    const top=row.getBoundingClientRect().top-list.getBoundingClientRect().top+list.scrollTop;
    if(top<list.scrollTop+16||top+row.offsetHeight>list.scrollTop+list.clientHeight-16){autoScroll.current=true;list.scrollTo({top:Math.max(0,top-list.clientHeight*0.3),behavior:'smooth'});setTimeout(()=>{autoScroll.current=false;},500);}
  },[studio.currentIndex,studio.learning.activeCaptionId,following]);
  if(!studio.selectedId)return <div className="empty-state full-empty"><Headphones size={40}/><h2>先选一个想听懂的视频</h2><p>选好视频后，原文、中文翻译和全部字幕会一起出现在这里。</p><button className="primary" onClick={()=>studio.changePage('browse')}><Compass size={16}/>去发现视频</button></div>;
  const video=studio.video;
  const caption=studio.selectedCaption;
  const saved=caption&&studio.snapshot?.saved.some(s=>s.videoId===video?.id&&s.caption.id===caption.id);
  const visible=caption?subtitleVisibility(studio.learning.subtitleMode,caption.id,studio.learning.reveal,studio.learning.mode):{english:false,translation:false};
  const captions=studio.transcriptCaptions;
  const duration=studio.player.duration||1;
  const position=Math.min(studio.player.time,duration);
  const looping=!!studio.learning.range&&studio.learning.mode==='watch';
  const chooseRange=()=>{const first=captions.find(c=>c.id===rangeStart),last=captions.find(c=>c.id===rangeEnd);if(first&&last){try{studio.loop(first,last);}catch(error){studio.report(error);}}};
  return <div className="learn-layout">
    <section className="video-column"><div className="video-inner">
      <div className="video-heading">
        <h1>{video?.title||studio.player.title||'正在打开视频'}</h1>
        <button className="icon-button" title="返回视频浏览" aria-label="返回视频浏览" onClick={()=>studio.changePage('browse')}><Compass size={19}/></button>
      </div>
      <PlayerStatus studio={studio} learning/>
      <BrowserSurface mode="learn" hidden={hidden||menu} studio={studio}/>
      <div className="seek-bar"><input aria-label="视频播放进度" type="range" min="0" max={duration} step="0.1" value={position} style={{'--progress':`${position/duration*100}%`} as CSSProperties} disabled={!studio.player.ready||studio.recording} onChange={event=>{if(studio.learning.mode!=='watch')studio.endPractice();else if(studio.learning.range)studio.endLoop();studio.execute(()=>studio.commands([{type:'seek',time:Number(event.target.value),play:!studio.player.paused}]));}}/></div>
      <div className="player-controls">
        <div className="button-row">
          <button className="icon-button" title="上一句 ←" aria-label="上一句" disabled={!captions.length||studio.recording} onClick={()=>studio.nextCaption(-1)}><ChevronLeft size={20}/></button>
          <button className="play-button" aria-label={studio.player.paused?'播放':'暂停'} disabled={!studio.player.ready||studio.recording} onClick={()=>studio.togglePlayback()}>{studio.player.paused?<Play size={18} fill="currentColor"/>:<Pause size={18} fill="currentColor"/>}</button>
          <button className="icon-button" title="下一句 →" aria-label="下一句" disabled={!captions.length||studio.recording} onClick={()=>studio.nextCaption(1)}><ChevronRight size={20}/></button>
          <button className="icon-button" title="重听当前句 R" aria-label="重听当前句" disabled={!caption||studio.recording} onClick={studio.replay}><RotateCcw size={17}/></button>
          <span className="player-time">{timeLabel(studio.player.time)}<small> / {timeLabel(studio.player.duration)}</small></span>
        </div>
        <div className="button-row">
          <button className={rangeStart?'range-button selected':'range-button'} title="将当前句设为片段起点" aria-label="将当前句设为 A 点" disabled={!caption||studio.recording} onClick={()=>caption&&setRangeStart(caption.id)}>A</button>
          <button className={rangeEnd?'range-button selected':'range-button'} title="将当前句设为片段终点" aria-label="将当前句设为 B 点" disabled={!caption||studio.recording} onClick={()=>caption&&setRangeEnd(caption.id)}>B</button>
          <label className="speed-select" title="播放速度"><select aria-label="播放速度" value={studio.learning.speed} onChange={event=>studio.setPrefs({speed:Number(event.target.value)})}>{[0.5,0.75,1,1.25,1.5,2].map(value=><option key={value} value={value}>{value}×</option>)}</select><ChevronDown size={12}/></label>
          <button className={looping?'icon-button active':'icon-button'} title="单句循环" aria-label="单句循环" aria-pressed={looping} disabled={!caption||studio.recording} onClick={()=>looping?studio.endLoop():caption&&studio.loop(caption)}><Repeat2 size={18}/></button>
          <button className="icon-button" title="全屏观看与 Echo 字幕" aria-label={fullscreen.active?'退出全屏':'全屏观看'} disabled={!studio.player.ready||studio.recording} onClick={fullscreen.toggle}>{fullscreen.active?<Minimize2 size={17}/>:<Maximize2 size={17}/>}</button>
        </div>
      </div>
      {(rangeStart||rangeEnd)&&<div className="range-picker"><span><strong>A</strong>{rangeStart?timeLabel(captions.find(c=>c.id===rangeStart)?.start||0):'选开始句'}<ArrowRight size={12}/><strong>B</strong>{rangeEnd?timeLabel((()=>{const endCap=captions.find(c=>c.id===rangeEnd);return endCap?effectiveCaptionBounds(endCap,captions,studio.player.duration>0?studio.player.duration:undefined).end:0;})()):'选结束句'}</span><button className="text-button" disabled={!rangeStart||!rangeEnd} onClick={chooseRange}>循环片段</button><button className="icon-button" aria-label="清除片段选择" onClick={()=>{setRangeStart(null);setRangeEnd(null);}}><X size={13}/></button></div>}
      {looping&&studio.learning.range&&<div className="loop-notice"><Repeat2 size={14}/>{studio.learning.range.kind==='sentence'?'单句循环':'片段循环'}　{timeLabel(studio.learning.range.start)} – {timeLabel(studio.learning.range.end)}<button onClick={studio.endLoop}><X size={13}/>退出循环</button></div>}
      <div className="current-caption">
        <div className="caption-topline">
          <span className="caption-time"><span>当前句</span>{caption?timeLabel(caption.start):''}{caption?.needsReview&&caption.source!=='manual'&&<span className="review-label" title={caption.words?.filter(w=>w.needsReview).map(w=>w.text).join(' ')}>待核对</span>}</span>
          <div className="subtitle-switch" aria-label="字幕显示方式">{([['both','双语'],['english','原文'],['chinese','中文'],['hidden','隐藏']] as const).map(([mode,label])=><button key={mode} className={studio.learning.subtitleMode===mode?'selected':''} onClick={()=>studio.setPrefs({subtitleMode:mode})}>{label}</button>)}</div>
        </div>
        {caption?<>
          <div className="current-english" lang={captionLanguage(caption.text)} onMouseUp={event=>clickedText(event,caption)}>{visible.english?<WordText text={captionDisplayText(caption.text)} caption={caption} lookup={lookup}/>:<button className="reveal-placeholder" lang="zh-CN" onClick={()=>studio.reveal(caption,'english')}><Eye size={16}/>点击显示本句原文</button>}</div>
          <div className="current-translation">{visible.translation?(caption.translation||<span className="muted">中文翻译尚未生成</span>):<button className="text-button muted" onClick={()=>studio.reveal(caption,'translation')}>显示本句中文 <kbd>T</kbd></button>}</div>
          {caption.translationStale&&<span className="hint">原文已修正，中文可能需要更新。</span>}
          <div className="sentence-speech"><SpeakButton speech={speech} text={caption.text} label="朗读整句" disabled={studio.recording}/><VoiceSelect speech={speech} disabled={studio.recording}/></div>
          {speech.error&&<p className="inline-error" role="alert">{speech.error}<button className="text-button" onClick={()=>void speech.refreshVoices()}>重新读取声音</button></p>}
          {caption.words?.some(word=>word.estimated)&&caption.sentenceVersion&&<p className="muted tiny">这句的时间依据原字幕估算，可在“修正字幕”中调整。</p>}
          <div className="caption-actions">
            <button className="text-button" disabled={studio.recording} onClick={studio.replay}><Volume2 size={15}/>重听原声</button>
            <div className="button-row">
              <button className="text-button" disabled={studio.recording} onClick={()=>explain(caption)}><Sparkles size={14}/>解释这句</button>
              <button className={saved?'text-button is-saved':'text-button'} onClick={()=>studio.execute(()=>studio.toggleSaved(caption))}><Bookmark size={14} fill={saved?'currentColor':'none'}/>{saved?'已收藏':'收藏'}</button>
              <button className="icon-button" disabled={studio.recording} title="修正字幕" aria-label="修正当前字幕" onClick={()=>edit(caption)}><Pencil size={14}/></button>
            </div>
          </div>
        </>:<div className="caption-empty">{studio.captionsPendingHere?'当前位置的字幕尚未生成，视频可以继续观看。':studio.loading&&!captions.length?'正在准备字幕，视频可以继续观看。':captions.length?'当前是句子之间的停顿。':'字幕准备好后，就可以逐句重听。'}</div>}
      </div>
      {selection&&<div className="selection-query"><span lang="en">“{selection.term}”</span><button className="text-button" onClick={()=>{lookup(selection.term,selection.caption);setSelection(null);}}><Languages size={14}/>查询短语</button><button className="icon-button" aria-label="取消选词" onClick={()=>setSelection(null)}><X size={13}/></button></div>}
      <div className="practice-tabs">
        <button className={studio.learning.mode==='watch'?'selected':''} disabled={studio.recording} onClick={studio.endPractice}><Headphones size={15}/>自由精听</button>
        <button className={studio.learning.mode==='dictation'?'selected':''} disabled={!caption||studio.recording} onClick={()=>caption&&studio.practice('dictation',caption)}><Pencil size={15}/>逐句听写</button>
        <button className={studio.learning.mode==='shadow'?'selected':''} disabled={!caption||studio.recording} onClick={()=>caption&&studio.practice('shadow',caption)}><Mic size={15}/>原声跟读</button>
      </div>
      <PracticePanel studio={studio}/>
      <div className="keyboard-hint"><span><kbd>Space</kbd>播放 / 暂停</span><span><kbd>R</kbd>重听</span><span><kbd>←</kbd><kbd>→</kbd>切句</span><span><kbd>T</kbd>看中文</span></div>
    </div></section>
    <aside className="transcript-panel">
      <div className="transcript-heading">
        <div><h2>全部字幕</h2><span>{captions.length?`${captions.length} 句`:''}</span></div>
        <div className="menu-anchor">
          <button className="icon-button" aria-label="字幕更多操作" aria-expanded={menu} onClick={()=>setMenu(!menu)}><MoreHorizontal size={18}/></button>
          {menu&&<div className="popover-menu">
            <button disabled={studio.loading||studio.recording} onClick={()=>{setMenu(false);studio.execute(studio.importCaptions);}}><Upload size={14}/>导入字幕</button>
            {captions.some(c=>!c.translation.trim()&&!c.translationStale)&&<button disabled={studio.loading||studio.recording} onClick={()=>{setMenu(false);studio.execute(studio.continueCaptions);}}><Languages size={14}/>继续生成中文</button>}
            <button disabled={!captions.length||studio.loading||studio.recording} onClick={()=>{setMenu(false);if(video?.captionPipelineVersion!==2&&!captions.every(c=>c.imported))repair();else studio.execute(studio.organizeCaptions);}}><Sparkles size={14}/>按完整句整理</button>
            <button disabled={!captions.length||studio.loading||studio.recording||!studio.player.ready} onClick={()=>{setMenu(false);sync();}}><LocateFixed size={14}/>重新同步时间…</button>
            <button disabled={!video?.lastCaptionSync||studio.loading||studio.recording} onClick={()=>{setMenu(false);studio.execute(studio.undoCaptionSync);}}><RotateCcw size={14}/>撤销最近同步</button>
            <button disabled={!captions.length||studio.loading||studio.recording} onClick={()=>{setMenu(false);offset();}}><SlidersHorizontal size={14}/>调整全部字幕时间</button>
            <button disabled={!captions.length||studio.loading||studio.recording} onClick={()=>{setMenu(false);repair();}}><RefreshCw size={14}/>修复字幕来源与重复</button>
            {video?.hasCaptionRollback&&<button disabled={studio.loading||studio.recording} onClick={()=>{setMenu(false);studio.execute(studio.rollbackCaptions);}}><RotateCcw size={14}/>回退上次字幕修复</button>}
            <button onClick={()=>setMenu(false)}><X size={14}/>关闭菜单</button>
          </div>}
        </div>
      </div>
      {!!video?.captionPreparedUntil&&<p className="caption-readiness" role="status">字幕已准备到 {timeLabel(video.captionPreparedUntil).padStart(5,'0')}{video.captionStatus==='ready'?' · 全部完成':studio.job?.status==='running'?' · 后台继续准备':''}</p>}
      <CaptionJobPanel studio={studio} repair={repair}/>
      {!studio.job&&video?.captionStatus==='translating'&&!studio.loading&&<div className="job-panel"><p>已有字幕已保留，可以继续精听。</p><button className="text-button" onClick={()=>studio.execute(studio.continueCaptions)}>继续生成中文</button></div>}
      {!!captions.length&&<div className="transcript-subhead"><span>点句重听 · 点词听音查义</span><button className={following?'text-button following':'text-button'} onClick={()=>{setFollowing(true);activeRow.current?.scrollIntoView({block:'center',behavior:'smooth'});}}><LocateFixed size={13}/>{following?'跟随播放':'回到当前句'}</button></div>}
      <div className="transcript-scroll" ref={transcript} onWheel={()=>setFollowing(false)} onTouchMove={()=>setFollowing(false)} onPointerDown={event=>{if(event.target===event.currentTarget)setFollowing(false);}}>
        {!captions.length?<div className="transcript-empty">{studio.loading?<Loader2 size={26} className="spin"/>:<FileText size={27}/>}<h3>{studio.loading?'正在准备这段视频':'还没有可用字幕'}</h3><p>{studio.loading?'正在读取原文字幕。需要识别声音时，可能要多等一会儿。':'可以重新获取，或导入你已有的 SRT、VTT 字幕。'}</p>{!studio.loading&&<div className="button-column">{studio.job?.status!=='error'&&<button className="secondary small" onClick={()=>studio.execute(studio.regenerate)}><RefreshCw size={14}/>获取或生成字幕</button>}<button className="text-button" onClick={()=>studio.execute(studio.importCaptions)}><Upload size={14}/>导入字幕文件</button></div>}</div>:<TranscriptRows captions={captions} activeId={studio.learning.mode==='watch'?captions[studio.currentIndex]?.id:studio.learning.activeCaptionId} subtitleMode={studio.learning.subtitleMode} practiceMode={studio.learning.mode} reveal={studio.learning.reveal} savedIds={savedIds} rangeStart={rangeStart} rangeEnd={rangeEnd} activeRow={activeRow} jump={studio.jump} lookup={lookup} selectText={clickedText} toggleSaved={toggleSaved} revealEnglish={revealEnglish}/>}
      </div>

    </aside>
  </div>;
}

function CaptionJobPanel({studio,repair}:{studio:Studio;repair:()=>void}){
  const {job,media,video}=studio;
  if (!job) return null;
  const failed = job.status === 'error';
  const running = job.status === 'running';
  const canUpdate = failed && job.failure === 'component' && media.enabled;
  const preserve = !!video?.captions.length && video.captionStatus !== 'translating';
  const disabled = studio.recording || studio.loading || (canUpdate && !!media.pending);
  const retry = () => {
    if (job.failure === 'component' && preserve) repair();
    else studio.execute(studio.retryCaptions);
  };
  return <div className={`job-panel ${job.status}`} role={failed?'alert':'status'}>
    <div>
      <span>{running?<Loader2 className="spin" size={14}/>:job.status==='complete'?<Check size={14}/>:<FileText size={14}/>}</span>
      <strong>{job.stage}</strong>
      {running&&<button className="text-button" onClick={()=>studio.execute(()=>window.tingju.cancelJob())}>取消</button>}
    </div>
    {typeof job.progress==='number'&&running&&<progress max="100" value={job.progress<=1?job.progress*100:job.progress}/>}
    {job.error&&<p>{job.error}</p>}
    {canUpdate&&studio.updateFeedback&&<p className="component-feedback">{studio.updateFeedback}</p>}
    {(failed||job.status==='cancelled')&&<div className="job-retry">
      {canUpdate&&<button className="text-button" disabled={disabled} onClick={()=>studio.execute(studio.updateAndRetry)}>
        {media.pending==='install'?<><Loader2 className="spin" size={14}/>更新中…</>:preserve?'更新组件':'更新并重试'}
      </button>}
      <button className="text-button" disabled={disabled} onClick={retry}>
        {video?.captionStatus==='translating'?'继续生成中文':canUpdate?'仅重试':'重试'}
      </button>
    </div>}
  </div>;
}

function Saved({studio}:{studio:Studio}){
  const [filter,setFilter]=useState<'all'|'learning'|'known'>('all');
  const [query,setQuery]=useState('');
  const all=studio.snapshot?.saved||[];
  const items=all.filter(item=>(filter==='all'||item.familiarity===filter)&&`${item.caption.text} ${item.caption.translation} ${item.videoTitle}`.toLowerCase().includes(query.toLowerCase()));
  const sync=async(item:SavedSentence)=>{const current=studio.snapshot?.videos.find(video=>video.id===item.videoId)?.captions.find(c=>c.id===item.caption.id);if(current){await studio.updateSaved({...item,caption:structuredClone(current)});studio.setNotice('已同步最新字幕修正');}};
  return <div className="saved-page page-scroll">
    <div className="page-title">
      <div><h1>句子收藏{!!all.length&&<span className="title-count">{all.length}</span>}</h1><p>每一句都能回到原视频里重听。</p></div>
      <button className="primary" disabled={!items.length} onClick={()=>items[0]&&studio.execute(()=>studio.begin(items[0].videoId,items[0],true))}><Ear size={17}/>开始复习</button>
    </div>
    {!!all.length&&<div className="saved-toolbar">
      <div className="filter-tabs">{([['all','全部句子'],['learning','还需练习'],['known','已经熟悉']] as const).map(([value,label])=><button key={value} className={filter===value?'selected':''} onClick={()=>setFilter(value)}>{label}</button>)}</div>
      <label className="saved-search"><Search size={15}/><input aria-label="搜索收藏" placeholder="搜索你的句子" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    </div>}
    {!items.length?<div className="empty-state"><Bookmark size={38}/><h2>{all.length?'没有匹配的句子':'还没有收藏句子'}</h2><p>{all.length?'试试换一个关键词或筛选条件。':'看视频时点“收藏”，这句话的原声入口和翻译都会留在这里。'}</p>{!all.length&&<button className="secondary" onClick={()=>studio.changePage('browse')}><Compass size={15}/>去找一个视频</button>}</div>:<div className="saved-list">{items.map(item=>{
      const current=studio.snapshot?.videos.find(v=>v.id===item.videoId)?.captions.find(c=>c.id===item.caption.id);
      const different=current&&(current.text!==item.caption.text||current.translation!==item.caption.translation||current.start!==item.caption.start||current.end!==item.caption.end);
      return <article className="saved-card" key={item.id}><div className="saved-content">
        <div className="saved-source"><span>{item.videoTitle||'视频'}</span><span>{platformLabels[platformFromURL(item.url)||'youtube']}</span><span>{timeLabel(item.caption.start)}</span><span className={`familiarity ${item.familiarity}`}>{item.familiarity==='known'?'已熟悉':item.familiarity==='learning'?'还需练习':'新收藏'}</span></div>
        <h3 lang="en">{captionDisplayText(item.caption.text)}</h3>
        <p>{item.caption.translation||'这句话还没有中文翻译'}</p>
        <div className="saved-actions">
          <button className="text-button" onClick={()=>studio.execute(()=>studio.begin(item.videoId,item))}><Play size={14}/>回到原声</button>
          <button className="text-button" onClick={()=>studio.execute(()=>studio.begin(item.videoId,item,true))}><Ear size={14}/>复习这句</button>
          {different&&<button className="text-button" onClick={()=>studio.execute(()=>sync(item))}><RefreshCw size={13}/>同步字幕修正</button>}
          <button className="text-button subtle push-right" onClick={()=>studio.execute(()=>studio.removeSaved(item.id))}>取消收藏</button>
        </div>
      </div></article>;
    })}</div>}
  </div>;
}

import Foundation

func jsonString(_ value: Any) -> String {
    guard JSONSerialization.isValidJSONObject(value),
          let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
          let result = String(data: data, encoding: .utf8) else { return "null" }
    return result
}

func appBridgeScript(origin: String) -> String {
    let allowedOrigin = jsonString([origin])
    return #"""
    (() => {
      if (window !== window.top || location.origin !== ORIGIN[0]) return;
      const pending = new Map();
      const events = new Map([['player', new Set()], ['job', new Set()], ['video', new Set()], ['speech', new Set()], ['fullscreen', new Set()]]);
      let count = 0;
      const call = (method, ...args) => new Promise((resolve, reject) => {
        const id = `app-${Date.now()}-${++count}`;
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error('处理超时，请重试。')); }, 60 * 60 * 1000);
        pending.set(id, { resolve, reject, timeout });
        window.webkit.messageHandlers.app.postMessage({ id, method, args });
      });
      window.__tingjuResolve = reply => {
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id); clearTimeout(request.timeout);
        if (reply.error) request.reject(new Error(String(reply.error)));
        else request.resolve(reply.result);
      };
      window.__tingjuEvent = (event, data) => {
        for (const callback of events.get(event) || []) { try { callback(data); } catch (error) { console.error(error); } }
      };
      const subscribe = event => callback => {
        if (typeof callback !== 'function') throw new TypeError('事件回调必须是函数。');
        events.get(event).add(callback); return () => events.get(event).delete(callback);
      };
      const bridge = { dictionaryAccent: "INITIAL_ACCENT" };
      for (const method of ['snapshot', 'navigate', 'browserBack', 'setBrowserBounds', 'setViewMode', 'setFullscreen', 'setFullscreenCaption', 'player', 'prepareVideo', 'continueTranslation', 'cancelJob', 'saveVideo', 'saveSentence', 'removeSentence', 'saveSettings', 'importLocalProvider', 'detectLocalProvider', 'listModels', 'testTextModel', 'testSpeechModel', 'openModelSettings', 'exportModelProfiles', 'importModelProfiles', 'lookup', 'dictionaryPronunciations', 'setDictionaryAccent', 'explain', 'translate', 'removeRecording', 'dependencies', 'mediaUpdate', 'importCaptions', 'listChromeProfiles', 'importChromeLogin', 'listSpeechVoices', 'speak', 'stopSpeech', 'organizeCaptions', 'rollbackCaptions', 'resyncCaptions', 'undoCaptionSync']) {
        bridge[method] = (...args) => call(method, ...args);
      }
      bridge.saveRecording = (recording, bytes) => call('saveRecording', recording, Array.from(bytes));
      bridge.readRecording = async id => new Uint8Array(await call('readRecording', id));
      bridge.onPlayer = subscribe('player'); bridge.onJob = subscribe('job'); bridge.onVideo = subscribe('video'); bridge.onSpeech = subscribe('speech'); bridge.onFullscreen = subscribe('fullscreen');
      Object.defineProperty(window, 'tingju', { value: Object.freeze(bridge), writable: false });
    })();
    """#.replacingOccurrences(of: "ORIGIN", with: allowedOrigin).replacingOccurrences(of:"INITIAL_ACCENT",with:UserDefaults.standard.string(forKey:"dictionaryAccent") == "uk" ? "uk" : "us")
}

let learningCSS = #"""
html, body { overflow:hidden!important;background:#121818!important; }
body * { visibility:hidden!important; }
ytd-app,ytd-page-manager,ytd-watch-flexy,#columns,#primary,#primary-inner,#player,#player-container-outer,#player-container-inner,#player-container { transform:none!important;contain:none!important; }
#movie_player,#movie_player * { visibility:visible!important; }
#movie_player { position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;min-width:0!important;max-width:none!important;z-index:2147483640!important; }
#movie_player .html5-video-container { width:100%!important;height:100%!important; }
#movie_player video { position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:contain!important; }
#movie_player .ytp-caption-window-container,#movie_player .ytp-caption-window-container * { visibility:hidden!important; }
"""#

// Bilibili's first-party player core exposes getManifest() with bvid, aid, p and
// cid. Bind the media element to that manifest, not just a possibly advanced URL.
let platformContextScript = #"""
(() => {
  const url = new URL(location.href);
  const bili = url.hostname === 'bilibili.com' || url.hostname.endsWith('.bilibili.com');
  if (['v.qq.com','m.v.qq.com'].includes(url.hostname)) {
    const pathID = /^\/x\/(?:page|cover\/[A-Za-z0-9]{15})\/([A-Za-z0-9]{11})\.html$/.exec(url.pathname)?.[1];
    const candidate = pathID || (['/txp/iframe/player.html','/x/m/play'].includes(url.pathname) || /^\/x\/cover\/[A-Za-z0-9]{15}\.html$/.test(url.pathname)) && url.searchParams.get('vid');
    const id = typeof candidate === 'string' && /^[A-Za-z0-9]{11}$/.test(candidate) ? candidate : null;
    const player = document.querySelector('#main-player') || document.querySelector('#player-container') || document.querySelector('#mod_player') || document.querySelector('.txp_player');
    const candidates = player?.querySelectorAll?.('video');
    const video = candidates ? [...candidates].sort((a,b) => b.readyState-a.readyState || Number(!!b.currentSrc)-Number(!!a.currentSrc))[0] : player?.querySelector('video');
    // Bind to the site's current video identity, including SPA episode changes.
    let info; try { info = window.__PINIA__?.global?.videoInfo || window.VIDEO_INFO || window.__INITIAL_STATE__?.videoInfo || window.__VINFO_DATA__?.playInfo; } catch {}
    const reported = info?.vid || info?.videoId;
    // Player skins may keep the ad layer mounted and hide it through CSS.
    const advertisement = video?.getAttribute('data-ad') === 'true' || [...(player?.querySelectorAll('.txp_ad') ?? [])].some(ad => {
      const {width,height} = ad.getBoundingClientRect();
      return width > 0 && height > 0 && getComputedStyle(ad).visibility === 'visible';
    });
    const source = video?.currentSrc || '';
    let identity = window.__tingjuTencentIdentity;
    if (!identity || identity.id === id || identity.video !== video || identity.source !== source) {
      identity = {id,video,source};window.__tingjuTencentIdentity = identity;
    }
    const matches = !!(id && video && (!reported || reported === id) && identity.id === id);
    return {provider:'tencent',id,key:id ? `tencent:${id}` : null,player,video,matches,advertisement,
      title:String(info?.title || document.title || '腾讯视频').replace(/[_-]腾讯视频.*$/,'').trim(),metadataVideoId:matches ? `tencent:${id}` : null};
  }
  if (bili) {
    const path = /^\/video\/(BV[A-Za-z0-9]{10}|av[0-9]+)\/?$/.exec(url.pathname);
    const rawPage = url.searchParams.get('p') || '1';
    const page = /^[1-9][0-9]{0,4}$/.test(rawPage) ? Number(rawPage) : 0;
    let manifest; try { manifest = window.player?.getManifest?.(); } catch {}
    const info = window.__INITIAL_STATE__?.videoData;
    const id = path?.[1]?.startsWith('BV') ? path[1] : path && String(manifest?.aid) === path[1].slice(2) ? manifest?.bvid : null;
    const valid = typeof id === 'string' && /^BV[A-Za-z0-9]{10}$/.test(id) && page > 0;
    const selected = info?.bvid === id ? info.pages?.find(item => Number(item.page) === page) : null;
    const cid = /^[1-9][0-9]*$/.test(String(manifest?.cid)) ? String(manifest.cid) : null;
    const matches = !!(valid && manifest?.bvid === id && Number(manifest?.p) === page && cid && (!selected || String(selected.cid) === cid));
    const player = document.querySelector('.bpx-player-container') || document.querySelector('#bilibili-player');
    const video = player?.querySelector('video') || player?.querySelector('bwp-video');
    const title = info?.bvid === id ? (page > 1 && selected?.part ? `${info.title} · P${page} ${selected.part}` : info.title) : document.title;
    return {provider:'bilibili',id:valid ? id : null,key:valid ? `bilibili:${id}:p${page}` : null,page,cid,aid:manifest?.aid ? String(manifest.aid) : null,
      player,video,matches,advertisement:false,title:String(title || 'Bilibili').replace(/[_-]哔哩哔哩.*$/,'').trim(),metadataVideoId:matches ? `bilibili:${id}:p${page}` : null};
  }
  const candidate = url.pathname === '/watch' ? url.searchParams.get('v') : /^\/(shorts|live|embed)\//.test(url.pathname) ? url.pathname.split('/')[2] : null;
  const id = candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate) ? candidate : null;
  const player = document.querySelector('#movie_player');
  const video = player?.querySelector('video') || document.querySelector('video');
  let data; try { data = player?.getVideoData?.(); } catch {}
  return {provider:'youtube',id,key:id,player,video,matches:!data?.video_id || data.video_id === id,advertisement:!!player?.classList.contains('ad-showing'),
    title:String(data?.title || document.querySelector('h1.ytd-watch-metadata')?.textContent || document.title).replace(/ - YouTube$/, '').trim(),metadataVideoId:data?.video_id || null};
})()
"""#

let bilibiliLearningCSS = #"""
html,body { overflow:hidden!important;background:#121818!important; }
body * { visibility:hidden!important; }
#app,#bilibili-player,#bilibili-player-wrap,.bpx-player-container,.bpx-player-video-area,.bpx-player-primary-area { transform:none!important;contain:none!important; }
.bpx-player-container,.bpx-player-container * { visibility:visible!important; }
.bpx-player-container { position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;min-width:0!important;max-width:none!important;z-index:2147483640!important; }
.bpx-player-video-area,.bpx-player-primary-area,.bpx-player-video-wrap { width:100%!important;height:100%!important; }
.bpx-player-video-wrap video,.bpx-player-video-wrap bwp-video { width:100%!important;height:100%!important;object-fit:contain!important; }
.bpx-player-subtitle-wrap,.bpx-player-subtitle-wrap *,.bpx-player-dm-wrap,.bpx-player-dm-wrap * { visibility:hidden!important; }
"""#

let tencentLearningCSS = #"""
html,body { overflow:hidden!important;background:#121818!important; }
body * { visibility:hidden!important; }
.page-content__left,.page-content,.container-player,.main-player-wrapper { transform:none!important;contain:none!important; }
#main-player,#player-component,#player-container,#mod_player,.txp_player { transform:none!important;contain:none!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;min-width:0!important;max-width:none!important;z-index:2147483640!important; }
#main-player *,#player-component *,#player-container *,#mod_player *,.txp_player * { visibility:visible!important; }
.txp_videos_container,.txp_video_container,.txp_video { width:100%!important;height:100%!important; }
#main-player video,#player-component video,#player-container video,#mod_player video,.txp_player video { position:absolute!important;inset:0!important;width:100%!important;height:100%!important;object-fit:contain!important; }
.txp_subtitle,.txp_barrage,.txp_watermark { visibility:hidden!important; }
"""#

// Metadata alone can arrive before the site's player is initialized. Pause/seek
// at that point can stall startup. Remember the first playable state for this
// exact media source; later buffering must not disable an initialized player.
let playerReadinessScript = #"""
(context => {
  const {video,key,cid} = context;
  const source = video?.currentSrc || '';
  const matches = !!(key && video && context.matches && !context.advertisement);
  let readiness = window.__tingjuMediaReadiness;
  if (readiness && (!matches || readiness.video !== video || readiness.key !== key || readiness.cid !== cid || readiness.source !== source)) {
    readiness.dispose(); readiness = null;
  }
  if (!matches) return false;
  if (!readiness) {
    readiness = {video,key,cid,source,seenPlayable:false};
    readiness.dispose = () => {
      video.removeEventListener('emptied', readiness.dispose);
      document.removeEventListener('yt-navigate-start', readiness.dispose);
      if (window.__tingjuMediaReadiness === readiness) delete window.__tingjuMediaReadiness;
    };
    video.addEventListener('emptied', readiness.dispose);
    document.addEventListener('yt-navigate-start', readiness.dispose);
    window.__tingjuMediaReadiness = readiness;
  }
  const metadataReady = video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0;
  if (metadataReady && video.readyState >= 3) readiness.seenPlayable = true;
  return metadataReady && readiness.seenPlayable;
})
"""#

let playerReadScript = #"""
(() => {
  const context = PLATFORM_CONTEXT;
  const {video,player,matches,advertisement} = context;
  const error = context.provider === 'youtube' ? document.querySelector('.ytp-error-content-wrap .ytp-error')?.textContent?.trim() : document.querySelector('.bpx-player-error-message')?.textContent?.trim();
  const control = window.__tingjuPlaybackControl;
  if (control && (control.video !== video || control.videoId !== context.key || control.cid !== context.cid || !matches || advertisement)) control.dispose();
  return {videoId:context.key,provider:context.provider,...(context.cid ? {cid:context.cid} : {}),metadataAid:context.aid || null,
    metadataVideoId:context.metadataVideoId,documentToken:window.__tingjuDocumentToken || null,url:location.href,
    title:matches ? context.title.slice(0,500) : '正在加载视频',time:video && Number.isFinite(video.currentTime) ? video.currentTime : 0,
    duration:video && Number.isFinite(video.duration) ? video.duration : 0,paused:video ? video.paused : true,rate:video ? video.playbackRate : 1,
    ready:!!(PLAYER_READINESS(context) && !error),
    ...(window.__tingjuPlaybackControl?.seekToken ? {seekToken:window.__tingjuPlaybackControl.seekToken,boundaryReached:window.__tingjuPlaybackControl.boundaryReached === true} : {}),
    ...(error ? {error:context.provider === 'bilibili' ? 'Bilibili 播放器无法播放此视频，请在浏览页查看原因。' : error.slice(0,500)} : {})};
})()
"""#.replacingOccurrences(of:"PLATFORM_CONTEXT",with:platformContextScript).replacingOccurrences(of:"PLAYER_READINESS",with:playerReadinessScript)

// Installed before website scripts so their keyboard handlers cannot toggle
// playback once before Echo sees the same key. The player emitter stays at end.
let remoteShortcutScript = #"""
(() => {
  if (window !== window.top) return;
  const held = new Set();
  const shortcut = event => event.code === 'Space' || ['arrowleft','arrowright','r','t'].includes(event.key.toLowerCase());
  const editable = event => (typeof event.composedPath === 'function' ? event.composedPath() : [event.target]).some(target =>
    target instanceof Element && ((event.code !== 'Space' && target.matches('input[type="range"]')) || target.isContentEditable || target.closest('textarea, select, [role="textbox"], [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], input:not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"])')));
  window.addEventListener('keydown', event => {
    if (!window.__tingjuLearning || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || editable(event) || !shortcut(event)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat || held.has(event.code || event.key)) return;
    held.add(event.code || event.key);
    // A platform play/pause click can happen before the next 150ms poll. Send
    // its actual state through the same native message channel before the key,
    // so the renderer's synchronous clock ref decides the correct toggle.
    try { window.__tingjuEmitPlayer?.(); } catch {}
    window.webkit.messageHandlers.player.postMessage({event:'shortcut',key:event.key,code:event.code,url:location.href});
  }, true);
  window.addEventListener('keyup', event => {
    if (!held.delete(event.code || event.key)) return;
    event.preventDefault(); event.stopImmediatePropagation();
  }, true);
  window.addEventListener('blur', () => held.clear(), true);
})();
"""#

let remotePlayerScript = """
(() => {
  if (window !== window.top) return;
  window.__tingjuDocumentToken = 'doc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  const emit = () => {
    try { window.__tingjuSyncLearningMode?.(); } catch {}
    try { window.webkit.messageHandlers.player.postMessage(\(playerReadScript)); } catch {}
  };
  window.__tingjuEmitPlayer = emit;
  setInterval(emit, 150);
  document.addEventListener('yt-navigate-finish', emit);
  document.addEventListener('play', emit, true);
  document.addEventListener('pause', emit, true);
  emit();
})();
"""

// callAsyncJavaScript awaits this body's promise. A receipt represents a completed
// media seek, never merely a currentTime assignment or an estimated clock window.
let playerCommandScript = #"""
const context = () => PLATFORM_CONTEXT;
const initial = context();
const {player,video} = initial;
const currentID = () => context().key;
const currentMatches = () => { const now=context();return now.key === expectedVideoID && now.matches && now.video === video && now.cid === initial.cid; };
// A pause bound to an older video must not pause a newly navigated page.
if (command.type === 'pause' && expectedVideoID && initial.key !== expectedVideoID) return null;
// Recheck after the asynchronous native-to-page handoff. Cancelling an old
// seek must never pause a newer page or a detached previous control.
if (command.type === 'pause' && command.cancelSeek === true) {
  const pending = window.__tingjuPlaybackControl;
  if (!video || !currentMatches() || !pending || pending.video !== video || pending.videoId !== expectedVideoID || pending.cid !== initial.cid || typeof pending.pendingCancel !== 'function') return null;
}
if (!video) {
  const previous = window.__tingjuPlaybackControl;
  if (command.type === 'pause' && typeof previous?.video?.pause === 'function') previous.video.pause();
  if (typeof previous?.dispose === 'function') previous.dispose();
  if (command.type === 'pause') { window.__tingjuEmitPlayer?.(); return null; }
  throw new Error('视频尚未准备好，请稍后重试。');
}
let control = window.__tingjuPlaybackControl;
if (control && (control.video !== video || control.videoId !== currentID() || control.cid !== initial.cid)) { control.dispose(); control = null; }
if (!control) {
  control = {video, videoId:currentID(), cid:initial.cid, seekToken:null, pendingCancel:null, track:null, cue:null, boundaryReached:false, boundaryArmed:false};
  control.clearStop = () => {
    control.boundaryReached = false; control.boundaryArmed = false;
    if (control.cue) { control.cue.onexit = null; try { control.track.removeCue(control.cue); } catch {} control.cue = null; }
    if (control.track) control.track.mode = 'disabled';
  };
  const reportPause = () => window.__tingjuEmitPlayer?.();
  const disarmSeek = () => {
    control.boundaryReached = false; control.boundaryArmed = false;
    // An external seek must not turn a cue's queued exit into an automatic replay.
    if (!control.pendingCancel) control.clearStop();
  };
  const cancelNavigation = () => control.dispose();
  control.dispose = () => {
    control.pendingCancel?.(); control.clearStop(); control.seekToken = null;
    video.removeEventListener('pause', reportPause);
    video.removeEventListener('seeking', disarmSeek);
    document.removeEventListener('yt-navigate-start', cancelNavigation);
    if (window.__tingjuPlaybackControl === control) delete window.__tingjuPlaybackControl;
  };
  video.addEventListener('pause', reportPause);
  video.addEventListener('seeking', disarmSeek);
  document.addEventListener('yt-navigate-start', cancelNavigation);
  window.__tingjuPlaybackControl = control;
}
if (command.type === 'pause') {
  control.boundaryReached = false; control.boundaryArmed = false;
  control.pendingCancel?.(); video.pause();
  if (command.clearStop === true) control.clearStop();
  window.__tingjuEmitPlayer?.(); return null;
}
if (initial.advertisement) throw new Error('请等待视频广告结束。');
if (!currentMatches()) throw new Error('视频正在切换，请稍后重试。');
if (command.type === 'rate') { video.playbackRate = command.rate; return null; }
if (command.type === 'play') {
  if (command.clearStop === true) control.clearStop();
  control.boundaryReached = false;
  if (control.cue && control.seekToken && !video.seeking && video.currentTime >= control.cue.endTime) {
    // Resuming at a cue already exited cannot fire exit again. Keep it stopped;
    // the core can begin the next loop only after its manual-pause intent clears.
    control.boundaryArmed = false; control.boundaryReached = true;
    video.pause(); window.__tingjuEmitPlayer?.(); return null;
  }
  control.boundaryArmed = !!control.cue;
  await video.play(); window.__tingjuEmitPlayer?.(); return null;
}
if (!PLAYER_READINESS(initial))
  throw new Error('视频尚未准备好，请稍后重试。');
const target = Number.isFinite(video.duration) ? Math.min(command.time,video.duration) : command.time;
const shouldPlay = command.play === true || (command.play !== false && !video.paused);
control.pendingCancel?.(); control.clearStop(); control.seekToken = null;
control.operation = seekToken;
video.pause();
if (command.stopAt !== undefined) {
  if (Number.isFinite(video.duration) && command.stopAt > video.duration)
    throw new Error('句末超出视频时长，请调整字幕时间。');
  if (typeof VTTCue !== 'function' || typeof video.addTextTrack !== 'function')
    throw new Error('当前 WebKit 不支持句末自动暂停，视频已暂停。');
  const cue = new VTTCue(target, command.stopAt, '');
  if (!('pauseOnExit' in cue)) throw new Error('当前 WebKit 不支持句末自动暂停，视频已暂停。');
  cue.pauseOnExit = true;
  if (cue.pauseOnExit !== true) throw new Error('当前 WebKit 不支持句末自动暂停，视频已暂停。');
  if (!control.track) control.track = video.addTextTrack('metadata', 'Echo 练习', 'en');
  control.track.mode = 'hidden'; control.track.addCue(cue); control.cue = cue;
  cue.onexit = () => {
    if (window.__tingjuPlaybackControl !== control || control.cue !== cue || control.seekToken !== seekToken || control.operation !== seekToken || !currentMatches() || !control.boundaryArmed || video.seeking || video.currentTime < cue.endTime) return;
    control.boundaryArmed = false; control.boundaryReached = true;
    // pauseOnExit pauses in the media engine before the queued exit callback.
    // Repeating pause is harmless and keeps the state safe if an engine differs.
    video.pause(); window.__tingjuEmitPlayer?.();
  };
}
try {
  await new Promise((resolve,reject) => {
    let settled = false;
    let sawSeeking = false, sawSeeked = false, retriedSeek = false;
    const clock = () => globalThis.performance?.now?.() ?? Date.now();
    const startedAt = clock();
    const observedSeeking = () => { sawSeeking = true; };
    const observedSeeked = () => { sawSeeked = true; completed(); };
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener('seeking', observedSeeking);
      video.removeEventListener('seeked', observedSeeked);
      video.removeEventListener('error', failed);
      video.removeEventListener('emptied', failed);
      control.pendingCancel = null;
    };
    const finish = error => {
      if (settled) return; settled = true; cleanup();
      if (error) reject(error); else resolve();
    };
    const failed = () => finish(new Error('视频跳转未完成，请重试。'));
    const completed = () => {
      if (window.__tingjuPlaybackControl !== control || control.operation !== seekToken || !currentMatches())
        return finish(new Error('视频已经切换，请重试。'));
      if (video.seeking) return;
      // Some platforms emit an early seeked (e.g. at 0) while resetting MSE buffers.
      // Re-assign target once before failing; never acknowledge an out-of-tolerance arrival.
      if (!Number.isFinite(video.currentTime) || Math.abs(video.currentTime - target) > 0.25) {
        if (!retriedSeek) {
          retriedSeek = true;
          try { video.currentTime = target; if (video.seeking) return; } catch (error) { return finish(error); }
          if (Number.isFinite(video.currentTime) && Math.abs(video.currentTime - target) <= 0.25) return finish();
        }
        return failed();
      }
      finish();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      // A single bounded, token-bound failure snapshot; never URLs, titles,
      // remote errors or source strings. Native revalidates every field.
      try {
        const now = context();
        const finite = value => Number.isFinite(value) ? value : null;
        const ranges = value => Array.from({length:Math.min(value?.length || 0,8)},(_,index)=>[finite(value.start(index)),finite(value.end(index))]);
        window.__tingjuSeekTimeoutSnapshot = {seekToken,diagnostic:{
          provider:initial.provider,target,currentTime:finite(video.currentTime),duration:finite(video.duration),
          readyState:video.readyState,networkState:video.networkState,seeking:video.seeking,paused:video.paused,
          seekable:ranges(video.seekable),buffered:ranges(video.buffered),sawSeeking,sawSeeked,
          elapsedMs:Math.max(0,clock()-startedAt),sameVideo:now.video === video,
          sameIdentity:now.key === expectedVideoID && now.matches && now.cid === initial.cid
        }};
      } catch {} // Diagnostics must not replace or delay the original failure.
      finish(new Error('视频跳转等待超时，请重试或重新加载视频。'));
    }, 15000);
    control.pendingCancel = () => finish(new Error('视频跳转已取消。'));
    video.addEventListener('seeking', observedSeeking);
    video.addEventListener('seeked', observedSeeked);
    video.addEventListener('error', failed);
    video.addEventListener('emptied', failed);
    // A genuine no-op needs no seek event; all actual changes await seeked.
    if (!video.seeking && video.currentTime === target) completed();
    else { try { video.currentTime = target; } catch (error) { finish(error); } }
  });
  if (window.__tingjuPlaybackControl !== control || control.operation !== seekToken || !currentMatches())
    throw new Error('视频已经切换，请重试。');
  control.seekToken = seekToken;
  control.boundaryArmed = shouldPlay && !!control.cue;
  if (shouldPlay) await video.play();
  else video.pause(); // Platform seeked listeners may have resumed playback.
  if (window.__tingjuPlaybackControl !== control || control.operation !== seekToken || !currentMatches())
    throw new Error('视频已经切换，请重试。');
  window.__tingjuEmitPlayer?.();
  return {seekToken, time:video.currentTime, paused:video.paused,boundaryReached:control.boundaryReached === true};
} catch (error) {
  if (window.__tingjuPlaybackControl === control && control.operation === seekToken) { control.seekToken = null; control.clearStop(); video.pause(); }
  throw error;
}
"""#.replacingOccurrences(of:"PLATFORM_CONTEXT",with:platformContextScript).replacingOccurrences(of:"PLAYER_READINESS",with:playerReadinessScript)

func takeSeekTimeoutSnapshotScript(_ token:String) -> String {
    """
    (() => {
      const snapshot=window.__tingjuSeekTimeoutSnapshot;
      if (!snapshot || snapshot.seekToken !== \(jsonString([token]))[0]) return null;
      delete window.__tingjuSeekTimeoutSnapshot;
      return snapshot;
    })()
    """
}

func modeScript(_ mode:String) -> String {
    let styles=jsonString(["youtube":learningCSS,"bilibili":bilibiliLearningCSS,"tencent":tencentLearningCSS])
    return """
    (() => { window.__tingjuLearning = \(mode == "learn" ? "true" : "false");
      window.__tingjuSyncLearningMode = () => {
        let style = document.getElementById('__tingju_learning_style');
        const context = \(platformContextScript);
        const hasPlayer = !!(context.key && context.player && context.video);
        if (window.__tingjuLearning && hasPlayer && document.documentElement) {
          if (!style) { style = document.createElement('style'); style.id = '__tingju_learning_style'; document.documentElement.appendChild(style); }
          const css=\(styles)[context.provider];
          if (style.textContent !== css) style.textContent=css;
        } else { style?.remove(); }
      };
      window.__tingjuSyncLearningMode();
    })();
    """
}

func captionTracksScript(_ expectedID:String) -> String {
    let id=jsonString([expectedID])
    return """
    (() => {
      const expected=\(id)[0];const context=\(platformContextScript);
      if (context.key !== expected || !context.matches) return {videoId:context.key,ready:false,tracks:[]};
      if (context.provider === 'tencent') return {provider:'tencent',videoId:context.key,ready:true,tracks:[]};
      if (context.provider === 'bilibili') return {provider:'bilibili',videoId:context.key,bvid:context.id,cid:context.cid,ready:true,tracks:[]};
      let response;try { response=context.player?.getPlayerResponse?.(); } catch {}
      const match=[response,window.ytInitialPlayerResponse].find(value=>value?.videoDetails?.videoId === expected);
      return {videoId:context.key,ready:!!match,tracks:(match?.captions?.playerCaptionsTracklistRenderer?.captionTracks || []).slice(0,100).map(track=>({
        baseUrl:track.baseUrl,languageCode:track.languageCode,kind:track.kind || '',provider:'youtube',videoId:expected,format:'json3',
        name:track.name?.simpleText || track.name?.runs?.map(run=>run.text).join('') || track.languageCode
      }))};
    })()
    """
}

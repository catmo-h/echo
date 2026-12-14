import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {isVideoId,videoURL} from '../shared/video';
import type { AppSettings, AppSnapshot, Caption, CaptionJob, CaptionSyncRequest, PlayerCommand, PlayerState, Recording, SavedSentence, SubtitleMode, VideoProvider, VideoRecord } from '../shared/types';
import { platformHome } from './navigation';
import { preparedCaptionList } from './captionDisplay';
import { PlaybackIntent } from './playbackIntent';
import { interruptSpeech } from './speechLifecycle';
import { interruptRecordingPlayback } from './recordingPlayback';
import { updateMessage, useMediaUpdate } from './useMediaUpdate';
import { acknowledgeSeek, createLearningState, currentCaptionIndex, followCaption, jumpToCaption, leavePractice, notePlaybackIntent, onPlaybackTime, replayPractice, revealSubtitle, setLearningPreferences, startLoop, startPractice, stopLoop, type LearningState, type LearningTransition } from '../core/learning';

export type Page = 'browse' | 'learn' | 'saved' | 'settings';
export interface CaptionSyncSession { videoId: string; generation: number; time: number; duration?: number; captions: Caption[]; }
const initialPlayer: PlayerState = { videoId: null, url: '', title: '', time: 0, duration: 0, paused: true, rate: 1, ready: false };
export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error || '操作未完成，请重试。');
export const timeLabel = (seconds: number) => {
  const value = Math.max(0, Math.floor(seconds || 0));
  return value >= 3600 ? `${Math.floor(value / 3600)}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}` : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};
export const makeId = () => crypto.randomUUID();

export function useStudio() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const media = useMediaUpdate(snapshot ? snapshot.settings.ytDlpPath || '' : undefined);
  const data = useRef<AppSnapshot | null>(null);
  const [page, setPageRaw] = useState<Page>('browse');
  const pageRef = useRef<Page>('browse');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = useRef<string | null>(null);
  const [player, setPlayer] = useState(initialPlayer);
  const clock = useRef(initialPlayer);
  const playerError = useRef('');
  const [learning, setLearning] = useState<LearningState>(createLearningState());
  const [reviewTarget, setReviewTarget] = useState<Caption | null>(null);
  const learningRef = useRef(learning);
  const [job, setJobRaw] = useState<CaptionJob | null>(null);
  const currentJob = useRef<CaptionJob | null>(null);
  const [updateFeedback, setUpdateFeedback] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setErrorRaw] = useState('');
  const [errorRetry, setErrorRetry] = useState<(() => Promise<unknown>) | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retryInFlight = useRef(false);
  const opening = useRef<{ id: string; saved?: SavedSentence; review: boolean } | null>(null);
  const [notice, setNotice] = useState('');
  const [recording, setRecording] = useState(false);
  const recordingRef = useRef(false);
  const restoring = useRef<{ id: string; time: number; speed: number; practice?: 'review'; caption?: Caption; applied?: boolean } | null>(null);
  const generation = useRef(0);
  const savedAt = useRef(0);
  const beginRef = useRef<(id: string) => void>(() => {});
  const commandQueue = useRef<Promise<void>>(Promise.resolve());
  const playbackIntent = useRef(new PlaybackIntent());
  const playbackBarrier = useRef(0);
  const seekTicket = useRef(0);
  const pendingSeekIntent = useRef<{ ticket: number; request: number; id: string | null } | null>(null);
  const activeSeek = useRef<{ request: number; id: string | null; cancelRequested: boolean; cancellation?: Promise<void> } | null>(null);
  // Lock target sentence row during jump until its matching SeekReceipt arrives; absorb WebKit sub-frame landing offset.
  const pendingJumpTarget = useRef<{ ticket: number; request: number; id: string | null; captionId: string; targetStart: number } | null>(null);
  const settledJumpFloor = useRef<{ request: number; id: string | null; captionId: string; targetStart: number; floorTime: number; seekToken: string } | null>(null);
  const [lockedJumpCaptionId, setLockedJumpCaptionId] = useState<string | null>(null);
  const editingVideos = useRef(new Set<string>());
  const savingSentences = useRef(new Set<string>());
  const loadingOperation = useRef<{ request: number; id: string } | null>(null);
  const lastCaptionAction = useRef<{id:string;kind:'prepare'|'organize'|'continue';force?:boolean}|null>(null);
  const navigationRequest = useRef(0);
  const failedNavigation = useRef<{ url: string; provider?: VideoProvider } | null>(null);

  const clearJumpLocks = useCallback(() => {
    pendingJumpTarget.current = null;
    settledJumpFloor.current = null;
    setLockedJumpCaptionId(prev => prev === null ? null : null);
  }, []);

  const setError = useCallback((message: string) => { setErrorRaw(message); setErrorRetry(null); }, []);
  const setJob = useCallback((next: CaptionJob | null) => {
    currentJob.current = next;
    setJobRaw(next);
    setUpdateFeedback('');
    if (next?.status === 'error') setErrorRaw(value => value === next.error ? '' : value);
  }, []);
  const report = useCallback((cause: unknown, retry?: () => Promise<unknown>) => {
    // Caption failures are sent through both the job event and the RPC reply.
    if (pageRef.current === 'learn' && currentJob.current?.status === 'error' && currentJob.current.error === messageOf(cause)) return;
    setErrorRaw(messageOf(cause)); setErrorRetry(() => retry ?? null);
  }, []);
  const cancelLessonJob = useCallback(() => {
    if (window.tingju.cancelJob) void window.tingju.cancelJob().catch(report);
  }, [report]);
  const navigate = useCallback(async (url: string, provider?: VideoProvider): Promise<void> => {
    if (recordingRef.current) { setNotice('请先停止录音，再重新加载视频。'); return; }
    interruptRecordingPlayback();void interruptSpeech().catch(report);
    if (pageRef.current === 'learn') cancelLessonJob();
    const request = ++navigationRequest.current;
    ++generation.current; playbackIntent.current.reset(); restoring.current = null; clearJumpLocks(); setLoading(false);
    failedNavigation.current = null;
    setError('');
    try { await window.tingju.navigate(url, provider); }
    catch (cause) { if (request === navigationRequest.current) {
      failedNavigation.current = { url, provider }; report(cause, () => navigate(url, provider));
    } }
  }, [cancelLessonJob, clearJumpLocks, report, setError]);
  const updateData = useCallback((next: AppSnapshot) => { data.current = next; setSnapshot(next); }, []);
  const updateLearning = useCallback((next: LearningState) => { learningRef.current = next; setLearning(next); }, []);
  const mergeVideo = useCallback((next: VideoRecord) => {
    if (!data.current) return;
    updateData({ ...data.current, videos: [next, ...data.current.videos.filter(v => v.id !== next.id)] });
  }, [updateData]);
  const commands = useCallback((items: PlayerCommand[], valid: () => boolean = () => true, jumpTarget?: Caption): Promise<void> => {
    if (items.some(command => command.type === 'play' || command.type === 'seek')) { interruptRecordingPlayback();void interruptSpeech().catch(report); }
    const request = generation.current, id = selected.current;
    const isCurrent = () => request === generation.current && id === selected.current && valid();
    if (!isCurrent()) return Promise.resolve();
    const allowed = (command: PlayerCommand) => !(recordingRef.current && (command.type === 'play' || (command.type === 'seek' && command.play)));
    // A direct pause is an interrupt, not another item behind a potentially
    // fifteen-second seek. Invalidate earlier queued play/seek commands first.
    const immediatePause = items.length === 1 && items[0].type === 'pause' && !items[0].cancelSeek;
    if (immediatePause) {
      ++playbackBarrier.current; ++seekTicket.current;
      pendingSeekIntent.current = null; restoring.current = null;
      if (pendingJumpTarget.current) {
        pendingJumpTarget.current = null;
        setLockedJumpCaptionId(null);
      }
      const state = learningRef.current;
      if (state.phase === 'seeking') updateLearning({ ...state, pendingSeek: undefined, seekToken: undefined,
        phase: state.mode === 'watch' ? 'playing' : 'waiting' });
    }
    const barrier = playbackBarrier.current;
    let intent = learningRef.current;
    const requests = items.map(command => {
      if (!allowed(command)) return null;
      intent = notePlaybackIntent(intent, command);
      if (command.type === 'rate' || (command.type === 'pause' && command.cancelSeek)) return null;
      return playbackIntent.current.request(command.type === 'pause' ? true : command.type === 'play' ? false
        : command.play === undefined ? playbackIntent.current.paused(clock.current.paused) : !command.play);
    });
    if (intent !== learningRef.current) updateLearning(intent);
    const wantsSeek = items.some(command => command.type === 'seek' && allowed(command));
    const ticket = wantsSeek ? ++seekTicket.current : null;
    if (ticket !== null) {
      pendingSeekIntent.current = { ticket, request, id };
      if (jumpTarget) {
        settledJumpFloor.current = null;
        pendingJumpTarget.current = { ticket, request, id, captionId: jumpTarget.id, targetStart: jumpTarget.start };
        setLockedJumpCaptionId(jumpTarget.id);
      } else {
        pendingJumpTarget.current = null;
        settledJumpFloor.current = null;
        setLockedJumpCaptionId(null);
      }
      const active = activeSeek.current;
      if (active && active.request === request && active.id === id && !active.cancelRequested) {
        active.cancelRequested = true;
        active.cancellation = (async () => {
          try { await window.tingju.player({ type: 'pause', cancelSeek: true }, id ?? undefined); }
          catch { /* The original seek must still settle before the queue advances. */ }
        })();
      }
    }
    const clearSeekIntent = () => {
      if (ticket !== null && pendingSeekIntent.current?.ticket === ticket) pendingSeekIntent.current = null;
      if (ticket !== null && pendingJumpTarget.current?.ticket === ticket) {
        pendingJumpTarget.current = null;
        setLockedJumpCaptionId(null);
      }
    };
    let failedSeek = false;
    const sequence = async () => {
      for (let index = 0; index < items.length; index++) {
        const command = items[index], playbackRequest = requests[index];
        if (!isCurrent()) { requests.forEach(item => playbackIntent.current.discard(item)); clearSeekIntent(); return; }
        if (!allowed(command)) { playbackIntent.current.discard(playbackRequest); clearSeekIntent(); continue; }
        if (barrier !== playbackBarrier.current && (command.type === 'play' || command.type === 'seek')) {
          playbackIntent.current.discard(playbackRequest); clearSeekIntent(); continue;
        }
        if (command.type === 'seek' && ticket !== seekTicket.current) { playbackIntent.current.discard(playbackRequest); continue; }
        const active = command.type === 'seek' ? { request, id, cancelRequested: false, cancellation: undefined as Promise<void> | undefined } : null;
        if (active) activeSeek.current = active;
        playbackIntent.current.start(playbackRequest);
        let receipt;
        try { receipt = await window.tingju.player(command, id ?? undefined); }
        catch (cause) {
          playbackIntent.current.discard(playbackRequest);
          if (!isCurrent()) { clearSeekIntent(); return; }
          if ((command.type === 'seek' && ticket !== seekTicket.current) || (command.type === 'play' && barrier !== playbackBarrier.current)) continue;
          requests.forEach(item => playbackIntent.current.discard(item));
          clearSeekIntent();
          failedSeek = command.type === 'seek'; throw cause;
        } finally {
          if (active) {
            if (active.cancellation) await active.cancellation;
            if (activeSeek.current === active) activeSeek.current = null;
          }
        }
        if (!isCurrent()) { clearSeekIntent(); return; }
        if (command.type === 'seek' && ticket !== seekTicket.current) continue;
        playbackIntent.current.complete(playbackRequest, receipt?.paused);
        if (command.type === 'seek' && receipt) {
          if (ticket !== null && pendingJumpTarget.current?.ticket === ticket) {
            const locked = pendingJumpTarget.current;
            settledJumpFloor.current = {
              request,
              id,
              captionId: locked.captionId,
              targetStart: locked.targetStart,
              floorTime: Math.min(locked.targetStart, receipt.time),
              seekToken: receipt.seekToken,
            };
          }
          clearSeekIntent();
          const next = acknowledgeSeek(learningRef.current, command, receipt);
          if (next !== learningRef.current) updateLearning(next);
        }
      }
    };
    const earlier = commandQueue.current;
    const current = (immediatePause ? sequence() : earlier.then(sequence)).catch(cause => {
      if (failedSeek && ticket !== seekTicket.current) return;
      throw cause;
    });
    const handled = current.catch(cause => {
      if (isCurrent() && (!failedSeek || ticket === seekTicket.current)) report(cause, () => commands(items, valid, jumpTarget));
    });
    if (immediatePause) {
      const active = activeSeek.current;
      if (active && active.request === request && active.id === id) {
        active.cancelRequested = true;
        active.cancellation = Promise.all([active.cancellation, handled]).then(() => {});
      }
      commandQueue.current = Promise.all([earlier, handled]).then(() => {});
    } else commandQueue.current = handled;
    return current;
  }, [report, updateLearning]);
  const pausePlayback = useCallback(() => commands([{ type: 'pause' }]), [commands]);
  const transition = useCallback((next: LearningTransition, jumpTarget?: Caption) => {
    updateLearning(next.state);
    void commands(next.commands, () => true, jumpTarget).catch(() => {});
  }, [commands, updateLearning]);
  const persistVideo = useCallback(async (next: VideoRecord) => {
    if (recordingRef.current) throw new Error('请先停止录音，再修正字幕。');
    editingVideos.current.add(next.id);
    try {
      const saved = await window.tingju.saveVideo(next);
      mergeVideo(saved || next);
      if (next.id === selected.current && learningRef.current.range) {
        const state = learningRef.current;
        const cleared = state.mode === 'watch' ? { ...state, range: undefined, pendingSeek: undefined, seekToken: undefined, phase: 'idle' as const } : leavePractice(state).state;
        updateLearning(cleared);
        await commands([{ type: 'pause', clearStop: true }, { type: 'rate', rate: cleared.speed }]);
      }
    } catch (cause) { report(cause); throw cause; }
    finally { editingVideos.current.delete(next.id); }
  }, [commands, mergeVideo, report, updateLearning]);

  const flushProgress = useCallback(() => {
    if (pageRef.current !== 'learn') return;
    const video = data.current?.videos.find(v => v.id === selected.current);
    const state = clock.current;
    const seek = pendingSeekIntent.current;
    if (seek && seek.request === generation.current && seek.id === selected.current) return;
    if (!video || state.videoId !== video.id || !state.ready || restoring.current || learningRef.current.phase === 'seeking' || editingVideos.current.has(video.id)) return;
    const prefs = learningRef.current.restore ?? learningRef.current;
    const progress = { id: video.id, position: state.time, speed: prefs.speed, subtitleMode: prefs.subtitleMode, updatedAt: Date.now() };
    mergeVideo({ ...video, ...progress });
    void window.tingju.saveVideo(progress, 'progress').catch(report);
  }, [mergeVideo, report]);

  const begin = useCallback(async (id: string, saved?: SavedSentence, review = false, forceReload = false): Promise<void> => {
    if (recordingRef.current) { setNotice('请先停止录音，再切换视频。'); return; }
    if (!isVideoId(id)) { setError('请选择一个有效的 YouTube 或 Bilibili 视频。'); return; }
    interruptRecordingPlayback();void interruptSpeech().catch(report);
    flushProgress();
    if (selected.current && selected.current !== id) cancelLessonJob();
    const request = ++generation.current;
    playbackIntent.current.reset();
    clearJumpLocks();
    ++navigationRequest.current; failedNavigation.current = null;
    const operation = { request, id }; loadingOperation.current = operation;
    opening.current = { id, saved, review };
    selected.current = id; setSelectedId(id); pageRef.current = 'learn'; setPageRaw('learn');
    setError(''); setNotice(''); setJob(null); setLoading(true);
    const cached = data.current?.videos.find(v => v.id === id);
    const prefs = { speed: cached?.speed ?? 1, subtitleMode: cached?.subtitleMode ?? 'both' as SubtitleMode };
    const initialLearning = createLearningState(prefs);
    updateLearning(review && saved ? startPractice(initialLearning, 'review', saved.caption).state : initialLearning);
    setReviewTarget(review && saved ? structuredClone(saved.caption) : null);
    restoring.current = { id, time: saved?.caption.start ?? cached?.position ?? 0, speed: prefs.speed, practice: review ? 'review' : undefined, caption: saved?.caption };
    try {
      if (forceReload || clock.current.error || clock.current.videoId !== id || !clock.current.ready) await window.tingju.navigate(saved?.url || videoURL(id));
      if (request !== generation.current) return;
      let video = cached;
      if (review && saved) {
        video ??= { id, url: saved.url, title: saved.videoTitle, captions: [], position: saved.caption.start, ...prefs, updatedAt: Date.now() };
      } else if (!video?.captions.length) {
        // Opening an existing lesson (even half-translated) reads stored content only; explicit continuation fills missing translations.
        video = await window.tingju.prepareVideo(id);
      }
      if (request !== generation.current) return;
      if (video) mergeVideo(video);
    } catch (cause) {
      if (request === generation.current && messageOf(cause) !== '字幕处理已取消') { restoring.current = null; report(cause, () => begin(id, saved, review, true)); }
    }
    finally { if (loadingOperation.current === operation) {
      loadingOperation.current = null; if (request === generation.current) setLoading(false);
    } }
  }, [cancelLessonJob, clearJumpLocks, flushProgress, updateLearning, mergeVideo, report, setError]);
  beginRef.current = id => { void begin(id); };

  const retryVideo = useCallback(async () => {
    const failed = failedNavigation.current;
    if (failed) { await navigate(failed.url, failed.provider); return; }
    const state = clock.current, context = opening.current;
    if (pageRef.current === 'learn' && selected.current) {
      const id = (state.error || state.loading || !state.ready) && state.videoId ? state.videoId : selected.current;
      await begin(id, context?.id === id ? context.saved : undefined, context?.id === id ? context.review : false, true);
    } else await navigate(state.url || platformHome(state.provider || 'youtube'), state.provider);
  }, [begin, navigate]);
  const runRetry = useCallback(async (action: () => Promise<unknown>) => {
    if (retryInFlight.current) return;
    if (recordingRef.current) { setNotice('请先停止录音，再重试。'); return; }
    retryInFlight.current = true; setRetrying(true); setError('');
    try { await action(); } catch (cause) { report(cause, action); }
    finally { retryInFlight.current = false; setRetrying(false); }
  }, [report, setError]);

  useEffect(() => {
    if (!window.tingju) { setError('请从“Echo”桌面应用打开此界面，浏览器预览无法连接本机播放器。'); return; }
    let alive = true;
    void window.tingju.snapshot().then(result => { if (alive) updateData(result); }).catch(report);
    const offVideo = window.tingju.onVideo(result => {
      if (!alive) return;
      const existing = data.current?.videos.find(v => v.id === result.id);
      mergeVideo(existing ? { ...result, position: existing.position, speed: existing.speed, subtitleMode: existing.subtitleMode } : result);
    });
    const offJob = window.tingju.onJob(next => { if (alive && pageRef.current === 'learn' && next.videoId === selected.current) setJob(next); });
    const offPlayer = window.tingju.onPlayer(next => {
      if (!alive) return;
      if ((next.loading || next.ready) && next.url !== clock.current.url) failedNavigation.current = null;
      if (!next.error && (next.loading || next.ready)) {
        const previous = playerError.current;
        if (previous) setErrorRaw(current => current === previous ? '' : current);
        playerError.current = '';
      }
      if (next.error && next.error !== playerError.current) {
        playerError.current = next.error;
        report(next.error, retryVideo);
      }
      const boundary = learningRef.current;
      if (next.ready && next.videoId === selected.current && boundary.range && boundary.phase !== 'seeking' && boundary.seekToken && next.seekToken !== boundary.seekToken) return;
      if (next.videoId === selected.current) playbackIntent.current.observe(next.paused,
        next.paused && (!!next.boundaryReached || !!boundary.range && next.time >= boundary.range.end));
      clock.current = next; setPlayer(next);
      if (recordingRef.current) {
        if (!next.paused) void commands([{ type: 'pause' }]).catch(() => {});
        return;
      }
      const id = selected.current;
      if (pageRef.current === 'learn' && next.videoId && next.videoId !== id && next.ready && !recordingRef.current && (!restoring.current || restoring.current.applied)) {
        beginRef.current(next.videoId); return;
      }
      if (!id || next.videoId !== id || !next.ready) return;
      const pending = restoring.current;
      const video = data.current?.videos.find(v => v.id === id);
      if (pending?.id === id) {
        if (pending.applied) return;
        pending.applied = true;
        const max = next.duration > 0 ? Math.max(0, next.duration - 0.2) : pending.time;
        const target = Math.min(pending.time, max);
        // A fresh MSE player may still be initializing its seek state at zero.
        // Pausing there needs no new seek; a redundant zero seek can stall it.
        const alreadyAtStart = target === 0 && next.time >= 0 && next.time < 0.25;
        const favorite = pending.practice ? undefined : pending.caption;
        let restoreCommands: PlayerCommand[] = favorite
          ? [{ type: 'rate', rate: pending.speed }, alreadyAtStart ? { type: 'play' } : { type: 'seek', time: target, play: true }]
          : [{ type: 'pause' }, { type: 'rate', rate: pending.speed },
            ...(alreadyAtStart ? [] : [{ type: 'seek' as const, time: target, play: false }])];
        if (pending.practice && pending.caption) {
          const prepared = startPractice(learningRef.current, pending.practice, pending.caption);
          updateLearning(prepared.state);
          restoreCommands = [{ type: 'rate', rate: pending.speed }, ...prepared.commands];
        }
        void commands(restoreCommands, () => restoring.current === pending, favorite).then(() => {
          if (restoring.current === pending) restoring.current = null;
        }).catch(cause => {
          if (restoring.current !== pending) return;
          report(cause, async () => {
            await commands(restoreCommands, () => restoring.current === pending, favorite);
            if (restoring.current === pending) restoring.current = null;
          });
        });
        return;
      }
      if (restoring.current || !video) return;
      let state = learningRef.current;
      const nextState = onPlaybackTime(state, next.time, next.paused, next.seekToken, next.boundaryReached);
      state = nextState.state;
      // Hold target row while a sentence jump seek is still awaiting its matching native receipt.
      const jumpPending = pendingJumpTarget.current;
      const lockedToJump = jumpPending && jumpPending.request === generation.current && jumpPending.id === id;
      if (state.mode === 'watch' && !lockedToJump) {
        let effectiveTime = next.time;
        const floor = settledJumpFloor.current;
        if (floor && floor.request === generation.current && floor.id === id) {
          if (next.time >= floor.targetStart || next.time < floor.floorTime - 0.05) {
            settledJumpFloor.current = null;
          } else {
            effectiveTime = Math.max(next.time, floor.targetStart);
          }
        }
        const prepared = preparedCaptionList(video);
        state = followCaption(state, prepared[currentCaptionIndex(prepared, effectiveTime)]?.id);
      }
      if (state !== learningRef.current) updateLearning(state);
      if (nextState.commands.length) void commands(nextState.commands).catch(() => {});
      if (Date.now() - savedAt.current > 4000) { savedAt.current = Date.now(); flushProgress(); }
    });
    const onClose = () => flushProgress();
    window.addEventListener('beforeunload', onClose);
    return () => { alive = false; offPlayer(); offVideo(); offJob(); window.removeEventListener('beforeunload', onClose); };
  }, [commands, flushProgress, mergeVideo, report, retryVideo, setError, transition, updateData, updateLearning]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4500); return () => clearTimeout(timer);
  }, [notice]);

  const video = snapshot?.videos.find(v => v.id === selectedId) ?? null;
  const preparedCaptions = preparedCaptionList(video);
  const transcriptCaptions = useMemo(() => learning.mode === 'review' && reviewTarget
    ? [...preparedCaptions.filter(item => item.id !== reviewTarget.id), reviewTarget].sort((a, b) => a.start - b.start)
    : preparedCaptions, [learning.mode, preparedCaptions, reviewTarget]);

  const effectiveWatchTime = (() => {
    const floor = settledJumpFloor.current;
    if (floor && floor.request === generation.current && floor.id === selectedId) {
      if (player.seekToken !== floor.seekToken || (player.time >= floor.floorTime - 0.05 && player.time < floor.targetStart)) {
        return floor.targetStart;
      }
    }
    return player.time;
  })();

  const lockedIndex = lockedJumpCaptionId && learning.mode === 'watch'
    ? transcriptCaptions.findIndex(item => item.id === lockedJumpCaptionId)
    : -1;
  const captionsPendingHere = learning.mode === 'watch' && lockedIndex < 0 && player.ready && player.videoId === selectedId
    && (video?.captionStatus === 'translating' || !video && job?.status === 'running')
    && player.time > (video?.captionPreparedUntil ?? preparedCaptions.at(-1)?.end ?? 0) + 0.001;
  const currentIndex = captionsPendingHere ? -1 : lockedIndex >= 0 ? lockedIndex : currentCaptionIndex(transcriptCaptions, effectiveWatchTime);
  const caption = learning.mode === 'review' && reviewTarget ? reviewTarget
    : video ? (learning.mode !== 'watch' ? transcriptCaptions.find(c => c.id === learning.activeCaptionId) : transcriptCaptions[currentIndex]) ?? null : null;
  const selectedCaption = captionsPendingHere ? null : caption || transcriptCaptions.find(c => c.id === learning.activeCaptionId) || null;

  const changePage = useCallback((next: Page) => {
    if (recordingRef.current && next !== 'learn') { setNotice('请先停止录音，再离开跟读。'); return; }
    if (pageRef.current !== next) { interruptRecordingPlayback();void interruptSpeech().catch(report); }
    if (pageRef.current === 'learn') {
      flushProgress();
      if (next !== 'learn') {
        cancelLessonJob();
        ++generation.current;
        loadingOperation.current = null;
        setLoading(false);
        setJob(null);
      }
    }
    if (next !== 'learn') { restoring.current = null; clearJumpLocks(); }
    if (next !== 'learn' && learningRef.current.mode !== 'watch') transition(leavePractice(learningRef.current));
    if (next === 'saved' || next === 'settings') void commands([{ type: 'pause' }]).catch(() => {});
    pageRef.current = next; setPageRaw(next);
  }, [cancelLessonJob, clearJumpLocks, commands, flushProgress, transition, report]);
  const jump = useCallback((target: Caption) => {
    if (recordingRef.current) { setNotice('请先停止录音。'); return; }
    restoring.current = null; transition(jumpToCaption(learningRef.current, target), target);
  }, [transition]);
  const setPrefs = useCallback((patch: Partial<{speed:number;subtitleMode:SubtitleMode}>) => {
    const state = learningRef.current;
    transition(setLearningPreferences(state, { speed: patch.speed ?? state.speed, subtitleMode: patch.subtitleMode ?? state.subtitleMode }));
    flushProgress();
  }, [transition, flushProgress]);
  const practice = useCallback((mode: 'dictation'|'shadow'|'review', target: Caption) => {
    if (recordingRef.current) { setNotice('请先停止录音。'); return; }
    restoring.current = null; clearJumpLocks();
    setReviewTarget(mode === 'review' ? structuredClone(target) : null);
    const activeCaptions = data.current?.videos.find(v => v.id === selected.current)?.captions;
    const duration = clock.current.videoId === selected.current && clock.current.duration > 0 ? clock.current.duration : undefined;
    transition(startPractice(learningRef.current, mode, target, activeCaptions, duration));
  }, [clearJumpLocks, transition]);
  const reveal = useCallback((target: Caption, language: 'english'|'translation'|'both') => updateLearning(revealSubtitle(learningRef.current, target.id, language)), [updateLearning]);
  const refresh = useCallback(async () => { const next = await window.tingju.snapshot(); updateData(next); return next; }, [updateData]);
  const toggleSaved = useCallback(async (target: Caption) => {
    const v = data.current?.videos.find(x => x.id === selected.current); if (!v || !data.current) return;
    const key = JSON.stringify([v.id, target.id]);
    if (savingSentences.current.has(key)) return;
    savingSentences.current.add(key);
    try {
    const existing = data.current.saved.find(x => x.videoId === v.id && x.caption.id === target.id);
    if (existing) {
      await window.tingju.removeSentence(existing.id); updateData({ ...data.current, saved: data.current.saved.filter(s => s.id !== existing.id) }); setNotice('已取消收藏');
    } else {
      const item: SavedSentence = { id: makeId(), videoId: v.id, videoTitle: v.title, url: v.url, caption: structuredClone(target), familiarity: 'new', createdAt: Date.now() };
      await window.tingju.saveSentence(item); updateData({ ...data.current, saved: [item, ...data.current.saved] }); setNotice('已收藏这句话');
    }
    } finally { savingSentences.current.delete(key); }
  }, [updateData]);
  const updateSaved = useCallback(async (item: SavedSentence) => {
    await window.tingju.saveSentence(item); if (data.current) updateData({ ...data.current, saved: data.current.saved.map(s => s.id === item.id ? item : s) });
  }, [updateData]);
  const removeSaved = useCallback(async (id: string) => {
    await window.tingju.removeSentence(id); if (data.current) updateData({ ...data.current, saved: data.current.saved.filter(s => s.id !== id) });
  }, [updateData]);
  const setIsRecording = useCallback((active: boolean) => {
    if (active) { interruptRecordingPlayback();void interruptSpeech().catch(report); }
    recordingRef.current = active; setRecording(active);
  }, [report]);
  const saveSettings = useCallback(async (settings: AppSettings) => { await window.tingju.saveSettings(settings); await refresh(); setNotice('设置已保存'); }, [refresh]);
  const addRecording = useCallback(async (item: Recording, bytes: Uint8Array) => { await window.tingju.saveRecording(item, bytes); await refresh(); setNotice('录音已保留在本机'); }, [refresh]);
  const removeRecording = useCallback(async (id: string) => { await window.tingju.removeRecording(id); await refresh(); }, [refresh]);
  const prepareCaptions = useCallback(async (force: boolean) => {
    if (!selected.current) return;
    if (recordingRef.current) throw new Error('请先停止录音，再重新生成字幕。');
    const request = generation.current, id = selected.current;
    lastCaptionAction.current={id,kind:'prepare',force};
    if (loadingOperation.current?.request === request && loadingOperation.current.id === id) return;
    const operation = { request, id }; loadingOperation.current = operation;
    setLoading(true); setError('');
    try { const next = await window.tingju.prepareVideo(id, force); if (request === generation.current) mergeVideo(next); }
    catch (cause) { if (request === generation.current && messageOf(cause) !== '字幕处理已取消') report(cause); } finally {
      if (loadingOperation.current === operation) { loadingOperation.current = null; if (request === generation.current) setLoading(false); }
    }
  }, [mergeVideo, report, setError]);
  const continueCaptions = useCallback(async () => {
    if (!selected.current) return;
    if (recordingRef.current) throw new Error('请先停止录音，再继续生成中文。');
    const request = generation.current, id = selected.current;
    lastCaptionAction.current={id,kind:'continue'};
    if (loadingOperation.current?.request === request && loadingOperation.current.id === id) return;
    const operation = { request, id }; loadingOperation.current = operation;
    setLoading(true); setError('');
    try {
      const next = typeof window.tingju.continueTranslation === 'function'
        ? await window.tingju.continueTranslation(id)
        : await window.tingju.prepareVideo(id, false);
      if (request === generation.current) mergeVideo(next);
    } catch (cause) { if (request === generation.current && messageOf(cause) !== '字幕处理已取消') report(cause); } finally {
      if (loadingOperation.current === operation) { loadingOperation.current = null; if (request === generation.current) setLoading(false); }
    }
  }, [mergeVideo, report, setError]);
  const organizeCaptions = useCallback(async () => {
    const id=selected.current,request=generation.current;
    if(!id||loadingOperation.current)return;
    if(recordingRef.current)throw new Error('请先停止录音，再整理字幕。');
    const operation={id,request};loadingOperation.current=operation;
    lastCaptionAction.current={id,kind:'organize'};setLoading(true);setError('');
    try{
      interruptRecordingPlayback();await interruptSpeech();
      if(request!==generation.current||id!==selected.current)return;
      await pausePlayback();
      if(request!==generation.current)return;
      const state=leavePractice(learningRef.current).state;
      updateLearning({...state,activeCaptionId:undefined,range:undefined,pendingSeek:undefined,seekToken:undefined,phase:'idle'});
      setReviewTarget(null);
      await commands([{type:'pause',clearStop:true},{type:'rate',rate:state.speed}]);
      if(request!==generation.current)return;
      const next=await window.tingju.organizeCaptions(id);
      if(request===generation.current){mergeVideo(next);setNotice('已按完整句子整理，手工修正、收藏和录音已保留');}
    }catch(cause){if(request===generation.current)report(cause);}
    finally{if(loadingOperation.current===operation){loadingOperation.current=null;if(request===generation.current)setLoading(false);}}
  },[commands,mergeVideo,pausePlayback,report,setError,updateLearning]);
  const captionSyncCurrent = useCallback((session: CaptionSyncSession) => session.generation === generation.current && session.videoId === selected.current && pageRef.current === 'learn', []);
  /** Opening sync preview only pauses media/TTS; active loop, practice mode and target sentence survive cancellation. */
  const prepareCaptionSync = useCallback(async (valid: () => boolean = () => true): Promise<CaptionSyncSession | null> => {
    const id = selected.current, request = generation.current;
    const current = () => valid() && request === generation.current && id === selected.current && pageRef.current === 'learn';
    if (!id || !current()) return null;
    if (recordingRef.current) throw new Error('请先停止并保存录音，再重新同步时间。');
    if (loadingOperation.current) throw new Error('请等待字幕任务完成，再重新同步时间。');
    interruptRecordingPlayback();
    await Promise.all([interruptSpeech(), commands([{ type: 'pause' }], current)]);
    if (!current()) return null;
    const paused = clock.current;
    if (paused.videoId !== id || !paused.ready || !paused.paused || !Number.isFinite(paused.time)) throw new Error('尚未确认视频暂停位置，请返回视频暂停后重试。');
    const stored = data.current?.videos.find(item => item.id === id);
    if (!stored?.captions.length) throw new Error('当前视频没有可同步的字幕。');
    return { videoId: id, generation: request, time: paused.time, duration: paused.duration > 0 ? paused.duration : undefined, captions: structuredClone(stored.captions) };
  }, [commands]);
  /** Source repair does not depend on media readiness; pauses best-effort and exits practice before regeneration. */
  const prepareSourceRepair = useCallback(async (valid: () => boolean = () => true): Promise<boolean> => {
    const id = selected.current, request = generation.current;
    const current = () => valid() && request === generation.current && id === selected.current && pageRef.current === 'learn';
    if (!id || !current()) return false;
    if (recordingRef.current) throw new Error('请先停止并保存录音，再修复字幕。');
    if (loadingOperation.current) throw new Error('请等待字幕任务完成，再修复字幕。');
    interruptRecordingPlayback();
    await Promise.all([interruptSpeech(), commands([{ type: 'pause', clearStop: true }], current).catch(() => {})]);
    if (!current()) return false;
    const state = leavePractice(learningRef.current).state;
    updateLearning({ ...state, activeCaptionId: undefined, range: undefined, pendingSeek: undefined, seekToken: undefined, phase: 'idle', manualPaused: true });
    setReviewTarget(null);
    return current();
  }, [commands, updateLearning]);
  const saveCaptionSync = useCallback(async (session: CaptionSyncSession, request: CaptionSyncRequest, valid: () => boolean = () => true): Promise<boolean> => {
    const current = () => valid() && captionSyncCurrent(session);
    if (!current()) return false;
    if (recordingRef.current) throw new Error('请先停止录音。');
    if (loadingOperation.current) throw new Error('字幕任务正在运行，请稍后重试。');
    const operation = { id: session.videoId, request: session.generation }; loadingOperation.current = operation; setLoading(true);
    try {
      const next = await window.tingju.resyncCaptions(session.videoId, request);
      if (!current()) return false;
      clearJumpLocks();
      const state = leavePractice(learningRef.current).state;
      updateLearning({ ...state, activeCaptionId: request.anchorCaptionId, range: undefined, pendingSeek: undefined, seekToken: undefined, phase: 'idle', manualPaused: true });
      setReviewTarget(null);
      await commands([{ type: 'pause', clearStop: true }, { type: 'rate', rate: state.speed }], current).catch(() => {});
      if (!current()) return false;
      mergeVideo(next); setNotice(`已重新同步 ${request.captionIds.length} 句，可从字幕菜单撤销`); return true;
    } finally { if (loadingOperation.current === operation) { loadingOperation.current = null; if (session.generation === generation.current) setLoading(false); } }
  }, [captionSyncCurrent, clearJumpLocks, commands, mergeVideo, updateLearning]);
  const undoCaptionSync = useCallback(async () => {
    const id = selected.current, request = generation.current;
    const current = () => request === generation.current && id === selected.current && pageRef.current === 'learn';
    const revision = data.current?.videos.find(item => item.id === id)?.lastCaptionSync;
    if (!id || !revision) return;
    if (recordingRef.current) throw new Error('请先停止并保存录音，再撤销同步。');
    if (loadingOperation.current) throw new Error('请等待字幕任务完成，再撤销同步。');
    interruptRecordingPlayback();
    await Promise.all([interruptSpeech(), commands([{ type: 'pause' }], current).catch(() => {})]);
    if (!current()) return;
    if (data.current?.videos.find(item => item.id === id)?.lastCaptionSync?.id !== revision.id) throw new Error('最近的同步记录已改变，请重新打开字幕菜单。');
    const operation = { id, request }; loadingOperation.current = operation; setLoading(true);
    try {
      const next = await window.tingju.undoCaptionSync(id, revision.id);
      if (current()) {
        clearJumpLocks();
        const state = leavePractice(learningRef.current).state;
        updateLearning({ ...state, range: undefined, pendingSeek: undefined, seekToken: undefined, phase: 'idle', manualPaused: true });
        setReviewTarget(null);
        await commands([{ type: 'pause', clearStop: true }, { type: 'rate', rate: state.speed }], current).catch(() => {});
        mergeVideo(next); setNotice('最近一次重新同步已撤销');
      }
    } finally { if (loadingOperation.current === operation) { loadingOperation.current = null; if (request === generation.current) setLoading(false); } }
  }, [clearJumpLocks, commands, mergeVideo, updateLearning]);
  const rollbackCaptions = useCallback(async () => {
    const id = selected.current, request = generation.current;
    const current = () => request === generation.current && id === selected.current && pageRef.current === 'learn';
    if (!id || !current()) return;
    if (recordingRef.current) throw new Error('请先停止并保存录音，再回退字幕。');
    if (loadingOperation.current) throw new Error('请等待字幕任务完成，再回退字幕。');
    interruptRecordingPlayback();
    await Promise.all([interruptSpeech(), commands([{ type: 'pause' }], current).catch(() => {})]);
    if (!current() || typeof window.tingju.rollbackCaptions !== 'function') return;
    const operation = { id, request }; loadingOperation.current = operation; setLoading(true);
    try {
      const next = await window.tingju.rollbackCaptions(id);
      if (current()) {
        clearJumpLocks();
        const state = leavePractice(learningRef.current).state;
        updateLearning({ ...state, activeCaptionId: undefined, range: undefined, pendingSeek: undefined, seekToken: undefined, phase: 'idle', manualPaused: true });
        setReviewTarget(null);
        await commands([{ type: 'pause', clearStop: true }, { type: 'rate', rate: state.speed }], current).catch(() => {});
        mergeVideo(next); setNotice('已回退到修复前的字幕版本');
      }
    } finally { if (loadingOperation.current === operation) { loadingOperation.current = null; if (request === generation.current) setLoading(false); } }
  }, [clearJumpLocks, commands, mergeVideo, updateLearning]);
  const regenerate = useCallback(() => prepareCaptions(true), [prepareCaptions]);
  const updateAndRetry = async () => {
    if (!media.enabled || job?.failure !== 'component' || job.status !== 'error') return;
    const request = generation.current, id = job.videoId;
    const current = () => generation.current === request && selected.current === id && currentJob.current === job
      && pageRef.current === 'learn' && !loadingOperation.current && !recordingRef.current
      && (!clock.current.videoId || clock.current.videoId === id);
    if (!current()) return;
    setUpdateFeedback('');
    const result = await media.run('install');
    if (!result || !current()) return;
    if (result.state !== 'current' || result.updated !== true) {
      setUpdateFeedback(updateMessage(result));
      return;
    }
    const lesson = data.current?.videos.find(item => item.id === id);
    setJob(null);
    if (lesson?.captions.length && lesson.captionStatus !== 'translating') {
      // A failed source repair must never turn an update into implicit permission to replace a lesson.
      setNotice('组件已更新，原字幕已保留。如需重新获取，请选择「修复字幕来源与重复」。');
      return;
    }
    if (lesson?.captions.length) await continueCaptions();
    else await prepareCaptions(false);
  };
  const retryCaptions = useCallback(() => {
    const last = lastCaptionAction.current;
    if (last?.id === selected.current && last.kind === 'organize') return organizeCaptions();
    if (last?.id === selected.current && last.kind === 'continue') return continueCaptions();
    if (last?.id === selected.current && last.force) return prepareCaptions(true);
    const currentVideo = data.current?.videos.find(v => v.id === selected.current);
    if (!last && currentVideo?.captions.length && currentVideo.captionStatus === 'translating') return continueCaptions();
    return prepareCaptions(false);
  }, [continueCaptions, organizeCaptions, prepareCaptions]);
  const importCaptions = useCallback(async () => {
    if (!selected.current) return;
    if (recordingRef.current) throw new Error('请先停止录音，再导入字幕。');
    const request = generation.current;
    const next = await window.tingju.importCaptions(selected.current);
    if (next && request === generation.current) { mergeVideo(next); setNotice(next.captionStatus === 'translating' ? '英文字幕已导入，可继续精听或稍后生成中文' : '字幕已导入'); }
  }, [mergeVideo]);
  const execute = useCallback((task: () => Promise<unknown>) => { void task().catch(report); }, [report]);
  const replay = useCallback(() => {
    if (recordingRef.current) { setNotice('请先停止录音。'); return; }
    if (learningRef.current.mode !== 'watch') transition(replayPractice(learningRef.current));
    else if (selectedCaption) jump(selectedCaption);
  }, [jump, selectedCaption, transition]);
  const nextCaption = useCallback((direction: number) => {
    if (!video || recordingRef.current) return;
    const state = learningRef.current;
    const captions = preparedCaptionList(video);
    const time = clock.current.time;
    const activeJumpId = pendingJumpTarget.current?.id === selected.current ? pendingJumpTarget.current.captionId : undefined;
    const index = state.mode === 'watch'
      ? (activeJumpId ? captions.findIndex(c => c.id === activeJumpId) : currentCaptionIndex(captions, time))
      : captions.findIndex(c => c.id === state.activeCaptionId);
    let targetIndex = index + direction;
    if (index < 0) {
      const upcoming = captions.findIndex(c => c.start > time);
      targetIndex = upcoming < 0 ? captions.length - 1 : upcoming - (direction < 0 ? 1 : 0);
    }
    const target = captions[Math.min(captions.length - 1, Math.max(0, targetIndex))];
    if (!target) return;
    if (state.mode === 'watch') jump(target); else practice(state.mode, target);
  }, [video, jump, practice]);
  const loop = useCallback((first: Caption, last?: Caption) => {
    if (!recordingRef.current) {
      restoring.current = null; clearJumpLocks();
      const activeCaptions = data.current?.videos.find(v => v.id === selected.current)?.captions;
      const duration = clock.current.videoId === selected.current && clock.current.duration > 0 ? clock.current.duration : undefined;
      transition(startLoop(learningRef.current, first, last, activeCaptions, duration));
    }
  }, [clearJumpLocks, transition]);
  const endLoop = useCallback(() => { if (!recordingRef.current) transition(stopLoop(learningRef.current)); }, [transition]);
  const endPractice = useCallback(() => { if (!recordingRef.current) transition(leavePractice(learningRef.current)); else setNotice('请先停止录音。'); }, [transition]);
  const togglePlayback = useCallback(() => {
    if (recordingRef.current) return;
    const state = learningRef.current;
    const paused = playbackIntent.current.paused(clock.current.paused);
    if (paused && state.mode !== 'watch' && state.range && (state.phase === 'waiting' || clock.current.time >= state.range.end)) {
      restoring.current = null;
      transition(replayPractice(state));
      return;
    }
    if (paused && state.mode === 'watch' && state.range && !state.seekToken) {
      const command: Extract<PlayerCommand, { type: 'seek' }> = { type: 'seek', time: state.range.start, play: true, stopAt: state.range.end };
      transition({ state: { ...state, phase: 'seeking', pendingSeek: command, manualPaused: false }, commands: [command] });
      return;
    }
    void (paused ? commands([{ type: 'play' }]) : pausePlayback()).catch(() => {});
  }, [commands, pausePlayback, transition]);

  return { snapshot, page, changePage, selectedId, player, learning, video, caption, selectedCaption, transcriptCaptions, currentIndex, captionsPendingHere, job, loading,
    media, updateAndRetry, updateFeedback,
    error, errorRetry, retrying, runRetry, retryVideo, navigate, notice, recording, setIsRecording, report, setError, setNotice, begin, jump, setPrefs, practice, reveal, refresh,
    toggleSaved, updateSaved, removeSaved, saveSettings, addRecording, removeRecording, regenerate, continueCaptions, retryCaptions, organizeCaptions, rollbackCaptions, prepareCaptionSync, prepareSourceRepair, captionSyncCurrent, saveCaptionSync, undoCaptionSync, importCaptions, execute,
    replay, nextCaption, loop, endLoop, endPractice, togglePlayback, pausePlayback, persistVideo, commands, mergeVideo };
}
export type Studio = ReturnType<typeof useStudio>;

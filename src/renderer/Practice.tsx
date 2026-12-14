import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, Ear, Mic, Pause, Play, RotateCcw, Save, Square, Trash2, X } from 'lucide-react';
import { compareDictation, subtitleVisibility } from '../core/learning';
import type { Caption, Recording } from '../shared/types';
import { makeId, messageOf, timeLabel, type Studio } from './useStudio';
import { interruptSpeech } from './speechLifecycle';
import { useRecordingPlayback } from './useRecordingPlayback';
import { interruptRecordingPlayback } from './recordingPlayback';

export function PracticePanel({ studio }: { studio: Studio }) {
  const { learning, selectedCaption: caption, video } = studio;
  const [answer, setAnswer] = useState('');
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => { setAnswer(''); setSubmitted(false); }, [video?.id, caption?.id, learning.mode]);
  const checked = useMemo(() => {
    try { return { result: submitted && caption ? compareDictation(caption.text, answer) : null, error: '' }; }
    catch (cause) { return { result: null, error: messageOf(cause) }; }
  }, [submitted, caption, answer]);
  const result = checked.result;
  if (learning.mode === 'watch' || !caption || !video) return null;
  const title = { dictation: '逐句听写', shadow: '原声跟读', review: '收藏复习' }[learning.mode];
  const saved = studio.snapshot?.saved.find(s => s.videoId === video.id && s.caption.id === caption.id);
  const reveal = subtitleVisibility(learning.subtitleMode, caption.id, learning.reveal, learning.mode);
  const nextReview = () => {
    const entries = studio.snapshot?.saved || [];
    const current = entries.findIndex(s => s.id === saved?.id);
    const next = entries[(current + 1) % entries.length];
    if (next) studio.execute(() => studio.begin(next.videoId, next, true));
  };
  return <section className="practice-panel" aria-label={title}>
    <div className="section-row"><h3><Ear size={16}/>{title}</h3><button className="text-button" disabled={studio.recording} onClick={studio.endPractice}><X size={14}/>退出练习</button></div>
    <div className="practice-meta"><span>{timeLabel(caption.start)} — {timeLabel(caption.end)}</span><span>{learning.phase === 'waiting' ? '这一句已播完，按你的节奏继续' : '听原声，再试一次'}</span></div>
    {learning.mode === 'dictation' && <>
      <textarea className="dictation-input" aria-label="听写答案" placeholder="把你听到的英文写下来…" value={answer} onChange={event => { setAnswer(event.target.value); setSubmitted(false); }} spellCheck={false} maxLength={8000}/>
      <div className="button-row"><button className="primary small" onClick={() => { setSubmitted(true); studio.reveal(caption, 'both'); }} disabled={!answer.trim()}><Check size={15}/>检查听写</button><button className="secondary small" onClick={studio.replay}><RotateCcw size={14}/>再听一遍</button><button className="text-button" onClick={() => studio.reveal(caption, 'both')}>显示答案</button><button className="text-button push-right" onClick={() => studio.nextCaption(1)}>下一句<ChevronRight size={15}/></button></div>
      {checked.error && <p className="inline-error" role="alert">{checked.error}</p>}
      {result && <div className="dictation-result"><div className="result-heading">{result.exact ? '这一句写对了' : `对照一下，有 ${result.errors} 处需要留意`}</div><div className="word-diff">{result.differences.map((part, index) => <span key={index} className={`diff-${part.kind}`}>{part.kind === 'extra' ? <del>{part.actual}</del> : part.kind === 'substitution' ? <><del>{part.actual}</del><strong>{part.expected}</strong></> : part.expected}</span>)}</div>{!result.exact && <p className="muted tiny">红色为多写或拼错，带下划线的是漏词。标点和大小写不影响对照。</p>}</div>}
    </>}
    {learning.mode === 'shadow' && <Recorder key={`${video.id}:${caption.id}`} studio={studio} caption={caption}/>}
    {learning.mode === 'review' && <>
      <p className="review-prompt">先听声音，回想这句话的意思。</p>
      <div className="button-row"><button className="secondary small" onClick={studio.replay}><RotateCcw size={14}/>再听一遍</button><button className="primary small" onClick={() => studio.reveal(caption, 'both')}>展开答案</button></div>
      {(reveal.english || reveal.translation) && <div className="review-answer">{reveal.english && <p lang="en">{caption.text}</p>}{reveal.translation && <p className="muted">{caption.translation || '这句话还没有中文翻译'}</p>}</div>}
      <div className="button-row review-ratings"><span className="muted tiny">这句话</span><button className={saved?.familiarity === 'learning' ? 'secondary small active' : 'secondary small'} disabled={!saved} onClick={() => saved && studio.execute(() => studio.updateSaved({ ...saved, familiarity: 'learning' }))}>还需练习</button><button className={saved?.familiarity === 'known' ? 'secondary small active' : 'secondary small'} disabled={!saved} onClick={() => saved && studio.execute(() => studio.updateSaved({ ...saved, familiarity: 'known' }))}>已经熟悉</button><button className="text-button push-right" onClick={nextReview}>下一条<ChevronRight size={15}/></button></div>
    </>}
  </section>;
}

function Recorder({ studio, caption }: { studio: Studio; caption: Caption }) {
  const playRecording=useRecordingPlayback(studio);
  const [draft, setDraft] = useState<{ blob: Blob; url: string; duration: number; videoId: string; captionId: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [saving, setSaving] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const chunks = useRef<BlobPart[]>([]);
  const startedAt = useRef(0);
  const mounted = useRef(true);
  const draftUrl = useRef('');
  const attempt = useRef(0);
  const active = useRef(false);
  const recordings = studio.snapshot?.recordings.filter(r => r.videoId === studio.video?.id && r.captionId === caption.id) || [];
  const clearDraft = () => { if (draftUrl.current) URL.revokeObjectURL(draftUrl.current); draftUrl.current = ''; setDraft(null); };
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++attempt.current; active.current = false;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      stream.current?.getTracks().forEach(track => track.stop());
      if (draftUrl.current) URL.revokeObjectURL(draftUrl.current);
      studio.setIsRecording(false);
    };
  }, [studio.setIsRecording]);
  useEffect(() => { clearDraft(); setElapsed(0); }, [studio.video?.id, caption.id]);
  useEffect(() => {
    if (!studio.player.paused || studio.recording) document.querySelectorAll('audio').forEach(audio => audio.pause());
  }, [studio.player.paused, studio.recording]);
  useEffect(() => {
    if (!studio.recording) return;
    const interval = setInterval(() => { if (startedAt.current) setElapsed((performance.now() - startedAt.current) / 1000); }, 250);
    return () => clearInterval(interval);
  }, [studio.recording]);
  const start = async () => {
    if (active.current || saving || !studio.video) return;
    active.current = true;
    const request = ++attempt.current;
    const target = { videoId: studio.video.id, captionId: caption.id };
    startedAt.current = 0; setElapsed(0);
    studio.setIsRecording(true);
    try {
      await interruptSpeech();
      await studio.pausePlayback();
      if (!mounted.current || request !== attempt.current) return;
      document.querySelectorAll('audio').forEach(audio => audio.pause());
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('当前系统暂不支持录音，请检查 macOS 麦克风设置。');
      const source = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current || request !== attempt.current) { source.getTracks().forEach(track => track.stop()); return; }
      stream.current = source; chunks.current = [];
      const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(type => MediaRecorder.isTypeSupported(type));
      const media = new MediaRecorder(source, mimeType ? { mimeType } : undefined); recorder.current = media;
      media.ondataavailable = event => { if (event.data.size) chunks.current.push(event.data); };
      media.onstop = () => {
        const duration = (performance.now() - startedAt.current) / 1000;
        source.getTracks().forEach(track => track.stop()); stream.current = null;
        if (!mounted.current || request !== attempt.current) return;
        active.current = false; studio.setIsRecording(false);
        const blob = new Blob(chunks.current, { type: media.mimeType || mimeType || 'audio/mp4' });
        if (!blob.size) { studio.report(new Error('没有录到声音，请确认麦克风权限后重试。')); return; }
        clearDraft(); const url = URL.createObjectURL(blob); draftUrl.current = url; setDraft({ blob, url, duration, ...target });
      };
      media.onerror = () => { source.getTracks().forEach(track => track.stop()); if (request !== attempt.current) return; ++attempt.current; active.current = false; studio.setIsRecording(false); studio.report(new Error('录音中断，请重试。')); };
      startedAt.current = performance.now(); setElapsed(0); media.start(250);
    } catch (cause) {
      if (request !== attempt.current || !mounted.current) return;
      stream.current?.getTracks().forEach(track => track.stop()); active.current = false; studio.setIsRecording(false);
      const denied = cause instanceof DOMException && (cause.name === 'NotAllowedError' || cause.name === 'PermissionDeniedError');
      studio.report(denied ? new Error('麦克风未获允许。可以在系统设置中允许“Echo”使用麦克风，其他学习功能仍可使用。') : cause);
    }
  };
  const save = async () => {
    if (!draft || active.current || saving || draft.videoId !== studio.video?.id || draft.captionId !== caption.id) return;
    setSaving(true);
    try {
      const metadata: Recording = { id: makeId(), videoId: draft.videoId, captionId: draft.captionId, createdAt: Date.now(), mimeType: draft.blob.type, duration: draft.duration };
      await studio.addRecording(metadata, new Uint8Array(await draft.blob.arrayBuffer())); clearDraft();
    } finally { setSaving(false); }
  };
  const stop = () => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
    else { ++attempt.current; active.current = false; studio.setIsRecording(false); }
  };
  const pauseVideo = (event: React.SyntheticEvent<HTMLAudioElement>) => {
    if (active.current || studio.recording) { interruptRecordingPlayback();event.currentTarget.pause();return; }
    playRecording(event);
  };
  return <div className="recorder">
    <div className="button-row"><button className="secondary small" disabled={studio.recording} onClick={() => { document.querySelectorAll('audio').forEach(audio => audio.pause()); studio.replay(); }}><Play size={14}/>听原声</button>{studio.recording ? <button className="danger small recording-button" onClick={stop}><Square size={13} fill="currentColor"/>停止录音 · {timeLabel(elapsed)}</button> : <button className="primary small" disabled={saving} onClick={() => studio.execute(start)}><Mic size={15}/>{draft ? '重新录制' : '开始录音'}</button>}<button className="text-button push-right" disabled={studio.recording} onClick={() => studio.nextCaption(1)}>下一句<ChevronRight size={15}/></button></div>
    <p className="muted tiny">点击开始后才启用麦克风。先听原声，再录下你的跟读。</p>
    {draft && <div className="recording-draft"><div className="section-row"><span>这次的跟读 · 尚未保存 <small>{timeLabel(draft.duration)}</small></span><div className="button-row"><button className="text-button" disabled={saving || studio.recording} onClick={() => studio.execute(save)}><Save size={14}/>{saving ? '保存中…' : '保留录音'}</button><button className="icon-button" title="删除本次录音" aria-label="删除本次录音" disabled={saving || studio.recording} onClick={clearDraft}><Trash2 size={15}/></button></div></div><audio controls={!studio.recording} src={draft.url} onPlay={pauseVideo}/></div>}
    {!!recordings.length && <details className="saved-recordings"><summary>已保留的跟读 <span>{recordings.length}</span></summary>{recordings.map(record => <SavedRecording key={record.id} record={record} studio={studio}/>)}</details>}
  </div>;
}

function SavedRecording({ record, studio }: { record: Recording; studio: Studio }) {
  const playRecording=useRecordingPlayback(studio);
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => { if (!studio.player.paused || studio.recording) audio.current?.pause(); }, [studio.player.paused, studio.recording]);
  const load = async () => {
    setLoading(true);
    try { const bytes = new Uint8Array(await window.tingju.readRecording(record.id)); if (mounted.current) setUrl(URL.createObjectURL(new Blob([bytes], { type: record.mimeType }))); }
    finally { if (mounted.current) setLoading(false); }
  };
  return <div className="saved-recording"><div className="section-row"><span>{new Date(record.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} <small>{timeLabel(record.duration)}</small></span><button className="icon-button" title="删除已保存录音" aria-label="删除已保存录音" onClick={() => studio.execute(() => studio.removeRecording(record.id))}><Trash2 size={14}/></button></div>{url ? <audio ref={audio} src={url} controls={!studio.recording} onPlay={playRecording}/> : <button className="text-button" disabled={loading || studio.recording} onClick={() => studio.execute(load)}><Play size={13}/>{loading ? '加载中…' : '播放这次跟读'}</button>}</div>;
}

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';
import { editCaption, restoreCaption, shiftCaptionTimes } from '../core/learning';
import { captionTimingHint, preciseCaptionTime, previewCaptionSync } from '../core/captionSyncPreview';
import type { Caption } from '../shared/types';
import { messageOf, type CaptionSyncSession, type Studio } from './useStudio';
import type { SpeechControls } from './useSpeech';
import { SpeakButton, VoiceSelect } from './SpeechControls';
import { DictionaryAudio } from './DictionaryAudio';
import { captionDisplayText, captionLanguage } from './captionDisplay';

export function Dialog({ title, children, onClose, wide = false, closeDisabled = false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean; closeDisabled?: boolean }) {
  useEffect(() => {
    const original = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.querySelector<HTMLElement>('[role="dialog"]');
    root?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); if (!closeDisabled) onClose(); }
      if (event.key === 'Tab' && root) {
        const items = [...root.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]')];
        if (!items.length) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === items[0] || document.activeElement === root)) { items.at(-1)?.focus(); event.preventDefault(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { items[0].focus(); event.preventDefault(); }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('keydown', key, true); original?.focus(); };
  }, [onClose, closeDisabled]);
  return <div className="modal-backdrop" onMouseDown={event => { if (!closeDisabled && event.target === event.currentTarget) onClose(); }}><section className={`dialog ${wide ? 'dialog-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}><div className="dialog-heading"><h2>{title}</h2><button className="icon-button" aria-label="关闭" disabled={closeDisabled} onClick={onClose}><X size={19}/></button></div>{children}</section></div>;
}

export function CaptionSyncDialog({ studio, captionId, onClose }: { studio: Studio; captionId?: string; onClose: () => void }) {
  const [session, setSession] = useState<CaptionSyncSession | null>(null);
  const [firstId, setFirstId] = useState('');
  const [lastId, setLastId] = useState('');
  const [anchorId, setAnchorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const saving = useRef(false);
  useEffect(() => {
    let active = true; mounted.current = true;
    void studio.prepareCaptionSync(() => active).then(value => {
      if (!active || !value) return;
      const selected = value.captions.find(item => item.id === captionId) || value.captions.find(item => value.time >= item.start && value.time < item.end) || value.captions.find(item => item.start >= value.time) || value.captions.at(-1)!;
      setSession(value); setFirstId(selected.id); setLastId(selected.id); setAnchorId(selected.id);
    }).catch(cause => { if (active) setError(messageOf(cause)); });
    return () => { active = false; mounted.current = false; };
  }, [studio.prepareCaptionSync, captionId]);
  let preview: ReturnType<typeof previewCaptionSync> | undefined, previewError = '';
  if (session) {
    try { preview = previewCaptionSync(session.captions, firstId, lastId, session.time, session.duration, anchorId || firstId); }
    catch (cause) { previewError = messageOf(cause); }
  }
  const stale = !!session && (!studio.captionSyncCurrent(session) || JSON.stringify(studio.video?.captions) !== JSON.stringify(session.captions));
  const save = async () => {
    if (!session || !preview || stale || saving.current) return;
    saving.current = true; setBusy(true); setError('');
    try { if (await studio.saveCaptionSync(session, preview.request, () => mounted.current) && mounted.current) onClose(); }
    catch (cause) { if (mounted.current) setError(messageOf(cause)); }
    finally { saving.current = false; if (mounted.current) setBusy(false); }
  };
  const optionText = (item: Caption, index: number) => `${index + 1}. ${preciseCaptionTime(item.start)} · ${item.text.length > 64 ? item.text.slice(0, 64) + '…' : item.text}`;
  const firstIdx = session ? session.captions.findIndex(c => c.id === firstId) : -1;
  const lastIdx = session ? session.captions.findIndex(c => c.id === lastId) : -1;
  const anchorCaption = session?.captions.find(item => item.id === (anchorId || firstId));
  return <Dialog title="重新同步字幕时间" onClose={onClose} wide closeDisabled={busy}><div className="dialog-form">
    <p className="muted">把所选对齐句的第一声，对准视频当前暂停的位置。默认只调整一句；多句连续错位时，可向前或向后扩大起止句范围。</p>
    {!session && !error && <div className="dialog-loading"><Loader2 className="spin" size={18}/>正在暂停视频并读取位置…</div>}
    {session && <>
      <div className="sync-anchor"><span>已暂停的位置</span><strong>{preciseCaptionTime(session.time)}</strong><small>若没有停在句首，点“取消”即可返回视频并保留当前练习或循环状态。</small></div>
      <div className="form-grid"><label>开始句（范围起点）<select aria-label="同步开始句" disabled={busy} value={firstId} onChange={event => {
        const id = event.target.value;
        const nextFirst = session.captions.findIndex(c => c.id === id);
        const curLast = session.captions.findIndex(c => c.id === lastId);
        const curAnchor = session.captions.findIndex(c => c.id === anchorId);
        setFirstId(id);
        if (nextFirst > curLast) { setLastId(id); setAnchorId(id); }
        else if (curAnchor < nextFirst) { setAnchorId(id); }
        setError('');
      }}>{session.captions.map((item, index) => <option key={item.id} value={item.id}>{optionText(item, index)}</option>)}</select></label>
      <label>结束句（包含这句）<select aria-label="同步结束句" disabled={busy} value={lastId} onChange={event => {
        const id = event.target.value;
        const nextLast = session.captions.findIndex(c => c.id === id);
        const curAnchor = session.captions.findIndex(c => c.id === anchorId);
        setLastId(id);
        if (curAnchor > nextLast) setAnchorId(id);
        setError('');
      }}>{session.captions.map((item, index) => <option key={item.id} value={item.id} disabled={index < firstIdx}>{optionText(item, index)}</option>)}</select></label></div>
      <label>对齐锚点句（这句句首对准暂停位置）<select aria-label="同步锚点句" disabled={busy} value={anchorId || firstId} onChange={event => {
        const id = event.target.value;
        const idx = session.captions.findIndex(c => c.id === id);
        setAnchorId(id);
        if (idx < firstIdx || idx > lastIdx) { setFirstId(id); setLastId(id); }
        setError('');
      }}>{session.captions.map((item, index) => <option key={item.id} value={item.id}>{optionText(item, index)}</option>)}</select></label>
      <blockquote className="context-quote sync-quote" lang="en">{anchorCaption?.text}</blockquote>
      {preview && <div className="sync-preview" aria-label="同步时间预览"><div className="section-row"><strong>{preview.before.length} 句 · {Math.abs(preview.delta) < 0.000001 ? '时间不变' : `${preview.delta > 0 ? '延后' : '提前'} ${Math.abs(preview.delta).toFixed(3)} 秒`}</strong><span>修改前 → 修改后</span></div>
        {[0, ...(preview.before.length > 1 ? [preview.before.length - 1] : [])].map(index => <div className="sync-preview-row" key={preview!.before[index].id}><span>{index ? '结束句' : '开始句'}</span><span>{preciseCaptionTime(preview!.before[index].start)}–{preciseCaptionTime(preview!.before[index].end)}</span><ArrowRight size={13}/><strong>{preciseCaptionTime(preview!.after[index].start)}–{preciseCaptionTime(preview!.after[index].end)}</strong></div>)}
      </div>}
      {anchorCaption && captionTimingHint(anchorCaption) && <p className="hint">{captionTimingHint(anchorCaption)!.detail}</p>}
      <p className="muted tiny">仅调整所选句子的用户偏移与实际播放边界，来源时间、原文和中文保持不变。保存后可从字幕菜单撤销最近一次同步。</p>
    </>}
    {(error || previewError || stale) && <p className="inline-error" role="alert">{error || (stale ? '字幕已在其他任务中变化，请关闭窗口，重新选择同步范围。' : previewError)}</p>}
    <div className="dialog-actions"><button className="secondary small" disabled={busy} onClick={onClose}>取消</button><button className="primary push-right" disabled={busy || !preview || !!stale || Math.abs(preview.delta) < 0.000001} onClick={() => void save()}>{busy ? <Loader2 className="spin" size={15}/> : <Check size={15}/>}保存所选范围</button></div>
  </div></Dialog>;
}

export function RepairCaptionsDialog({ studio, onClose }: { studio: Studio; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const mounted = useRef(true), starting = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const start = async () => {
    if (starting.current) return;
    starting.current = true; setBusy(true); setError('');
    try {
      if (typeof studio.prepareSourceRepair === 'function') {
        const allowed = await studio.prepareSourceRepair(() => mounted.current);
        if (!allowed || !mounted.current) return;
      } else {
        const session = await studio.prepareCaptionSync(() => mounted.current);
        if (!session || !mounted.current || !studio.captionSyncCurrent(session)) return;
      }
      void studio.regenerate(); onClose();
    } catch (cause) { if (mounted.current) setError(messageOf(cause)); }
    finally { starting.current = false; if (mounted.current) setBusy(false); }
  };
  return <Dialog title="修复字幕来源与重复" onClose={onClose}><div className="dialog-form">
    <p className="muted">将在独立草稿中重新获取视频原始字幕或识别原声，清理来源滚动重复后重新分句和翻译。全部完成前保留当前字幕不变。</p>
    <p className="muted">手工修正、已同步时间以及收藏和录音关联会保留；替换前会保存单课回退快照。</p>
    <p className="hint">“按完整句整理”只处理现有文字，无法修复已经写入的重复来源。此操作需要可用模型服务，中途失败不会覆盖已有双语课。</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button className="secondary small" disabled={busy} onClick={onClose}>取消</button><button className="primary push-right" disabled={busy} onClick={() => void start()}>{busy && <Loader2 className="spin" size={15}/>}开始修复</button></div>
  </div></Dialog>;
}

export function LanguageDialog({ mode, term, caption, context, speech, recording=false, pauseVideo, onClose }: { mode:'lookup'|'explain';term:string;caption:Caption;context:string;speech?:SpeechControls;recording?:boolean;pauseVideo?:()=>Promise<void>;onClose:()=>void }) {
  const [result, setResult] = useState<{ heading: string; translation: string; explanation: string } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true; setError(''); setResult(null);
    const task = mode === 'lookup' ? window.tingju.lookup(term, caption, context).then(value => ({ heading:value.term, translation:value.meaning, explanation:value.explanation || '' })) : window.tingju.explain(caption, context).then(value => ({ heading:'这句话的意思', translation:value.translation, explanation:value.explanation }));
    void task.then(value => { if (active) setResult(value); }).catch(cause => { if (active) setError(messageOf(cause)); });
    return () => { active = false; };
  }, [mode, term, caption, context, attempt]);
  return <Dialog title={mode === 'lookup' ? '在这句话里' : '解释这句话'} onClose={onClose}>
    {mode==='lookup'&&<div className="pronunciation-heading"><h3 lang="en">{term}</h3></div>}
    {mode==='lookup'&&<DictionaryAudio voices={speech?.voices} term={term} recording={recording} pauseVideo={pauseVideo}/>}
    {mode==='explain'&&speech&&<><div className="dialog-speech">{mode==='explain'&&<SpeakButton speech={speech} text={caption.text} label="朗读整句" disabled={recording}/>}<VoiceSelect speech={speech} disabled={recording}/></div>{speech.error&&<p className="inline-error" role="alert">{speech.error}<button className="text-button" onClick={()=>void speech.refreshVoices()}>重新读取声音</button></p>}</>}
    <blockquote className="context-quote" lang={captionLanguage(caption.text)}>{captionDisplayText(caption.text)}</blockquote>
    {!result && !error && <div className="dialog-loading"><Loader2 className="spin" size={20}/>正在结合上下文理解…</div>}
    {error && <div className="dialog-error"><p>{error}</p><button className="secondary small" onClick={() => setAttempt(n => n + 1)}><RotateCcw size={14}/>重试</button><p className="muted tiny">可以在设置中检查翻译服务、模型和密钥。</p></div>}
    {result && <div className="language-result"><span className="eyebrow">{mode === 'lookup' ? '上下文释义' : '中文翻译'}</span>{mode!=='lookup'&&<h3>{result.heading}</h3>}<p className="meaning">{result.translation}</p>{result.explanation && <><div className="explanation-label"><Sparkles size={14}/>补充解释</div><div className="explanation-text">{result.explanation}</div></>}</div>}
    {mode==='explain'&&speech&&<p className="muted tiny">整句朗读使用本机声音。关闭窗口后，可按空格继续视频。</p>}
  </Dialog>;
}

export function EditDialog({ caption, studio, onClose }: { caption: Caption; studio: Studio; onClose: () => void }) {
  const [text, setText] = useState(caption.text);
  const [translation, setTranslation] = useState(caption.translation);
  const [start, setStart] = useState(String(caption.start));
  const [end, setEnd] = useState(String(caption.end));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [translated, setTranslated] = useState(false);
  const translationRequest = useRef(0);
  const editVersion = useRef(0);
  const currentText = useRef(text);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++translationRequest.current; };
  }, []);
  const saveCaption = async (next: Caption) => {
    if (!studio.video) return;
    setBusy(true); setError('');
    try {
      await studio.persistVideo({ ...studio.video, captions: studio.video.captions.map(c => c.id === caption.id ? next : c).sort((a,b) => a.start-b.start), updatedAt:Date.now() });
      if (studio.learning.range) {
        if (studio.learning.mode !== 'watch') studio.endPractice(); else studio.endLoop();
        await studio.commands([{ type:'pause' }]);
      }
      studio.setNotice('字幕修正已保存'); onClose();
    } catch (cause) { setError(messageOf(cause)); } finally { setBusy(false); }
  };
  const save = () => {
    try { void saveCaption(editCaption(caption,{ text,translation,start:Number(start),end:Number(end),translationReviewed:translated },studio.player.duration || undefined)); }
    catch (cause) { setError(messageOf(cause)); }
  };
  const translate = async () => {
    const request = ++translationRequest.current, version = editVersion.current, source = text;
    const isCurrent = () => mounted.current && request === translationRequest.current;
    const changed = () => version !== editVersion.current || source !== currentText.current;
    const outdated = '等待翻译时字幕已修改，已丢弃旧结果并保留当前编辑。请重新翻译或核对中文。';
    setBusy(true); setError('');
    try {
      const result = await window.tingju.translate(source,studio.video?.captions.slice(Math.max(0,studio.video.captions.findIndex(c=>c.id===caption.id)-1),studio.video.captions.findIndex(c=>c.id===caption.id)+2).map(c=>c.text).join(' '));
      if (!isCurrent()) return;
      if (changed()) { setError(outdated); return; }
      if (typeof result !== 'string' || !result.trim()) throw new Error('翻译结果为空，已保留当前中文。请重试。');
      setTranslation(result.trim()); setTranslated(true);
    } catch (cause) { if (isCurrent()) setError(changed() ? outdated : messageOf(cause)); }
    finally { if (isCurrent()) setBusy(false); }
  };
  return <Dialog title="修正这句字幕" onClose={onClose} wide><div className="dialog-form"><label>英文原句<textarea value={text} onChange={e => {++editVersion.current;currentText.current=e.target.value;setText(e.target.value);setTranslated(false);}} rows={3}/></label><div className="section-row"><label htmlFor="translation-editor">中文翻译</label><button className="text-button" disabled={busy || !text.trim()} onClick={() => void translate()}><Sparkles size={14}/>重新翻译</button></div><textarea id="translation-editor" value={translation} onChange={e => {++editVersion.current;setTranslation(e.target.value);setTranslated(true);}} rows={3}/>{text !== caption.text && !translated && <p className="hint">英文已修改，请检查中文是否仍然对应。</p>}<div className="form-grid"><label>开始时间（秒）<input type="number" min="0" step="0.01" value={start} onChange={e=>setStart(e.target.value)}/></label><label>结束时间（秒）<input type="number" min="0" step="0.01" value={end} onChange={e=>setEnd(e.target.value)}/></label></div>{error && <p className="inline-error">{error}</p>}<div className="dialog-actions">{caption.original && <button className="text-button" disabled={busy} title={caption.timingAdjusted ? '恢复原英文和原译文，保留已同步的时间' : undefined} onClick={()=>void saveCaption(restoreCaption(caption))}><RotateCcw size={14}/>恢复原始字幕</button>}<button className="primary push-right" disabled={busy || !text.trim()} onClick={save}>{busy?<Loader2 className="spin" size={15}/>:<Check size={15}/>}保存修正</button></div></div></Dialog>;
}

export function OffsetDialog({ studio, onClose }: {studio:Studio;onClose:()=>void}) {
  const [seconds,setSeconds]=useState('0');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const save=async()=>{if(!studio.video)return;setBusy(true);setError('');try{const captions=shiftCaptionTimes(studio.video.captions,Number(seconds),studio.player.duration||undefined);await studio.persistVideo({...studio.video,captions,updatedAt:Date.now()});if(studio.learning.mode!=='watch')studio.endPractice();else if(studio.learning.range)studio.endLoop();await studio.commands([{type:'pause'}]);studio.setNotice('全部字幕时间已调整');onClose();}catch(cause){setError(messageOf(cause));}finally{setBusy(false);}};
  return <Dialog title="调整全部字幕时间" onClose={onClose}><div className="dialog-form"><p className="muted">声音和字幕错开时，可以统一调整。正数让字幕更晚出现，负数让字幕更早出现。</p><label>偏移量（秒）<input type="number" step="0.1" value={seconds} onChange={e=>setSeconds(e.target.value)}/></label><p className="hint">原始时间会保留，可在每句的编辑窗口恢复。</p>{error&&<p className="inline-error">{error}</p>}<div className="dialog-actions"><button className="primary push-right" disabled={busy||!Number.isFinite(Number(seconds))} onClick={()=>void save()}>应用偏移<ArrowRight size={15}/></button></div></div></Dialog>;
}

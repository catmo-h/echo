import type { Caption, CaptionOriginal, CaptionSource, PlayerCommand, PracticeMode, SeekReceipt, SubtitleMode } from '../shared/types';
import { captionTimingOffset, clampEstimatedWordsToEnd, derivePlaybackBounds, effectiveCaptionBounds, getSourceTiming } from './captionTiming';

/** Captions must be ordered by start. End times use unified playback bounds; gaps have no current caption. */
export {indexedCaptionAt as currentCaptionIndex} from './captionIndex';

export interface SubtitleReveal { captionId: string; english: boolean; translation: boolean; }
export interface SubtitleVisibility { english: boolean; translation: boolean; }

/** Use this same result for the current subtitle and every transcript row. */
export function subtitleVisibility(
  mode: SubtitleMode, captionId: string, reveal?: SubtitleReveal,
  practiceMode: PracticeMode = 'watch',
): SubtitleVisibility {
  const hideForPractice = practiceMode === 'dictation' || practiceMode === 'review';
  const ownReveal = reveal?.captionId === captionId ? reveal : undefined;
  return {
    english: (!hideForPractice && (mode === 'both' || mode === 'english')) || !!ownReveal?.english,
    translation: (!hideForPractice && (mode === 'both' || mode === 'chinese')) || !!ownReveal?.translation,
  };
}

export interface LearningPreferences { speed: number; subtitleMode: SubtitleMode; }
export interface PlaybackRange { start: number; end: number; captionId: string; kind: 'sentence' | 'segment' | 'practice'; }
export interface LearningState extends LearningPreferences {
  mode: PracticeMode;
  range?: PlaybackRange;
  activeCaptionId?: string;
  reveal?: SubtitleReveal;
  /** Seeking ends only after the native seeked receipt for this exact command. */
  phase: 'idle' | 'seeking' | 'playing' | 'waiting';
  pendingSeek?: Extract<PlayerCommand, { type: 'seek' }>;
  /** Ignore clock frames captured before the acknowledged native seek. */
  seekToken?: string;
  /** User pause intent wins over already queued native boundary events. */
  manualPaused?: boolean;
  restore?: LearningPreferences;
}
export interface LearningTransition { state: LearningState; commands: PlayerCommand[]; }

function validatePreferences(preferences: LearningPreferences): void {
  if (!Number.isFinite(preferences.speed) || preferences.speed < 0.1 || preferences.speed > 16)
    throw new Error('播放速度无效。');
  if (!['both', 'english', 'chinese', 'hidden'].includes(preferences.subtitleMode)) throw new Error('字幕显示方式无效。');
}

function validateTiming(start: number, end: number, duration?: number): void {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start)
    throw new Error('字幕时间应为有效的非负数，结束时间必须晚于开始时间。');
  if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0 || end > duration + 0.001))
    throw new Error('字幕时间超出了视频时长。');
}

export function createLearningState(preferences: LearningPreferences = { speed: 1, subtitleMode: 'both' }): LearningState {
  validatePreferences(preferences);
  return { ...preferences, mode: 'watch', phase: 'idle' };
}

function ordinaryPreferences(state: LearningState): LearningPreferences {
  return state.restore ? { ...state.restore } : { speed: state.speed, subtitleMode: state.subtitleMode };
}

function restoreRateCommand(state: LearningState, preferences: LearningPreferences): PlayerCommand[] {
  return state.speed === preferences.speed ? [] : [{ type: 'rate', rate: preferences.speed }];
}

/** A normal sentence click always leaves the old loop/practice and continues the video. */
export function jumpToCaption(state: LearningState, caption: Caption): LearningTransition {
  validateTiming(caption.start, caption.end);
  const preferences = ordinaryPreferences(state);
  return {
    state: { ...preferences, mode: 'watch', phase: 'playing', activeCaptionId: caption.id },
    commands: [...restoreRateCommand(state, preferences), { type: 'seek', time: caption.start, play: true }],
  };
}

export function startLoop(state: LearningState, first: Caption, last: Caption = first, captions?: readonly Caption[], duration?: number): LearningTransition {
  validateTiming(first.start, first.end); validateTiming(last.start, last.end);
  const firstBounds = effectiveCaptionBounds(first, captions, duration);
  const lastBounds = effectiveCaptionBounds(last, captions, duration);
  if (lastBounds.start < firstBounds.start || lastBounds.end < firstBounds.end) throw new Error('请选择按时间先后排列的循环起止句。');
  const preferences = ordinaryPreferences(state);
  const command: Extract<PlayerCommand, { type: 'seek' }> = { type: 'seek', time: firstBounds.start, play: true, stopAt: lastBounds.end };
  return {
    state: { ...preferences, mode: 'watch', phase: 'seeking', pendingSeek: command, activeCaptionId: first.id,
      range: { start: firstBounds.start, end: lastBounds.end, captionId: first.id, kind: first.id === last.id ? 'sentence' : 'segment' } },
    commands: [...restoreRateCommand(state, preferences), command],
  };
}

export function stopLoop(state: LearningState): LearningTransition {
  if (state.mode !== 'watch' || !state.range) return { state, commands: [] };
  return { state: { ...state, range: undefined, pendingSeek: undefined, seekToken: undefined, manualPaused: undefined, phase: 'playing' },
    commands: [{ type: 'play', clearStop: true }] };
}

export function startPractice(state: LearningState, mode: Exclude<PracticeMode, 'watch'>, caption: Caption, captions?: readonly Caption[], duration?: number): LearningTransition {
  validateTiming(caption.start, caption.end);
  if (!['dictation', 'shadow', 'review'].includes(mode)) throw new Error('练习模式无效。');
  const bounds = effectiveCaptionBounds(caption, captions, duration);
  const command: Extract<PlayerCommand, { type: 'seek' }> = { type: 'seek', time: bounds.start, play: true, stopAt: bounds.end };
  return {
    state: { ...state, mode, restore: ordinaryPreferences(state), phase: 'seeking', pendingSeek: command, seekToken: undefined, reveal: undefined,
      activeCaptionId: caption.id, range: { start: bounds.start, end: bounds.end, captionId: caption.id, kind: 'practice' } },
    commands: [command],
  };
}

/** Replays the practice target without changing mode or revealing an answer. */
export function replayPractice(state: LearningState): LearningTransition {
  if (state.mode === 'watch' || !state.range) return { state, commands: [] };
  const command: Extract<PlayerCommand, { type: 'seek' }> = { type: 'seek', time: state.range.start, play: true, stopAt: state.range.end };
  return { state: { ...state, phase: 'seeking', pendingSeek: command, seekToken: undefined }, commands: [command] };
}

/** Exiting practice restores pre-practice settings and remains paused. */
export function leavePractice(state: LearningState): LearningTransition {
  if (state.mode === 'watch') return { state, commands: [] };
  const preferences = ordinaryPreferences(state);
  return {
    state: { ...preferences, mode: 'watch', phase: 'idle', activeCaptionId: state.activeCaptionId },
    commands: [{ type: 'pause', clearStop: true }, ...restoreRateCommand(state, preferences)],
  };
}

export function setLearningPreferences(state: LearningState, preferences: LearningPreferences): LearningTransition {
  validatePreferences(preferences);
  return { state: { ...state, ...preferences }, commands: restoreRateCommand(state, preferences) };
}

/**
 * Call synchronously when a command is requested, before placing it in any async
 * command queue. Native paused frames cannot express the user's newer intent.
 */
export function notePlaybackIntent(state: LearningState, command: PlayerCommand): LearningState {
  if (state.mode !== 'watch' || !state.range) return state;
  if ((command.type === 'pause' || command.type === 'play') && command.clearStop)
    return { ...state, range: undefined, pendingSeek: undefined, seekToken: undefined,
      manualPaused: undefined, phase: command.type === 'play' ? 'playing' : 'idle' };
  if (command.type === 'pause') {
    return state.manualPaused ? state : { ...state, manualPaused: true };
  }
  if (command.type === 'play') return state.manualPaused ? { ...state, manualPaused: false } : state;
  return state;
}

/**
 * Call only with the receipt returned by await bridge.player(command), after the native
 * media element completed seeking. Keep the original command object: equal values from
 * an older replay do not establish which pending operation completed.
 */
export function acknowledgeSeek(state: LearningState, command: PlayerCommand, receipt: SeekReceipt): LearningState {
  if (state.phase !== 'seeking' || !state.range || state.pendingSeek !== command || command.type !== 'seek') return state;
  if (!receipt || typeof receipt.seekToken !== 'string' || !receipt.seekToken || receipt.seekToken.length > 128
    || !Number.isFinite(receipt.time) || receipt.time < 0 || typeof receipt.paused !== 'boolean') return state;
  return { ...state, pendingSeek: undefined, seekToken: receipt.seekToken,
    phase: state.mode !== 'watch' && receipt.paused && receipt.time >= state.range.end ? 'waiting' : 'playing' };
}

/** Call on player events. Applying the returned state before executing commands prevents duplicate seeks. */
export function onPlaybackTime(state: LearningState, time: number, paused: boolean, seekToken?: string, boundaryReached = false): LearningTransition {
  if (!Number.isFinite(time) || time < 0 || !state.range) return { state, commands: [] };
  // Even an in-range timestamp can belong to an older seek. A clock is not a seek ack.
  if (state.phase !== 'playing' || !state.seekToken || seekToken !== state.seekToken) return { state, commands: [] };
  const range = state.range;
  if (state.mode !== 'watch') {
    // The native media clock may already have paused at stopAt between UI frames.
    if (boundaryReached || time >= range.end) return { state: { ...state, phase: 'waiting' }, commands: paused ? [] : [{ type: 'pause' }] };
    return { state, commands: [] };
  }
  if (state.manualPaused) return { state, commands: [] };
  // A late clock alone cannot distinguish a manual pause or scrub from a natural
  // endpoint. The native media cue stops audio and reports this token-bound fact.
  if (boundaryReached) {
    const command: Extract<PlayerCommand, { type: 'seek' }> = { type: 'seek', time: range.start, play: true, stopAt: range.end };
    return { state: { ...state, phase: 'seeking', pendingSeek: command, seekToken: undefined }, commands: [command] };
  }
  return { state, commands: [] };
}

export function revealSubtitle(state: LearningState, captionId: string, language: 'english' | 'translation' | 'both'): LearningState {
  const previous = state.reveal?.captionId === captionId ? state.reveal : undefined;
  return { ...state, reveal: { captionId,
    english: !!previous?.english || language === 'english' || language === 'both',
    translation: !!previous?.translation || language === 'translation' || language === 'both' } };
}

/** Clear the one-sentence reveal when playback moves to another sentence or into a gap. */
export function followCaption(state: LearningState, captionId?: string): LearningState {
  if (captionId === state.activeCaptionId) return state;
  return { ...state, activeCaptionId: captionId, reveal: undefined };
}

export type DictationDifference =
  | { kind: 'correct'; expected: string; actual: string }
  | { kind: 'missing'; expected: string }
  | { kind: 'extra'; actual: string }
  | { kind: 'substitution'; expected: string; actual: string };
export interface DictationResult { exact: boolean; differences: DictationDifference[]; correct: number; errors: number; expectedWords: number; accuracy: number; }

function words(text: string): string[] { return text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu) || []; }
function normalized(word: string): string { return word.normalize('NFKC').toLocaleLowerCase('en').replace(/’/g, "'"); }

/** Word alignment tolerates punctuation/case but reports omissions, additions and substitutions. */
export function compareDictation(expectedText: string, actualText: string): DictationResult {
  const expected = words(expectedText), actual = words(actualText), n = expected.length, m = actual.length;
  if (n > 1000 || m > 1000) throw new Error('单句听写内容过长，请缩短到 1000 个词以内。');
  const width = m + 1, costs = new Uint16Array((n + 1) * width);
  for (let i = 0; i <= n; i++) costs[i * width] = i;
  for (let j = 0; j <= m; j++) costs[j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const same = normalized(expected[i - 1]) === normalized(actual[j - 1]);
    costs[i * width + j] = Math.min(costs[(i - 1) * width + j] + 1, costs[i * width + j - 1] + 1, costs[(i - 1) * width + j - 1] + (same ? 0 : 1));
  }
  const differences: DictationDifference[] = [];
  let i = n, j = m;
  while (i || j) {
    const cost = costs[i * width + j];
    if (i && j && normalized(expected[i - 1]) === normalized(actual[j - 1]) && cost === costs[(i - 1) * width + j - 1]) {
      differences.push({ kind: 'correct', expected: expected[--i], actual: actual[--j] });
    } else if (i && j && cost === costs[(i - 1) * width + j - 1] + 1) {
      differences.push({ kind: 'substitution', expected: expected[--i], actual: actual[--j] });
    } else if (i && cost === costs[(i - 1) * width + j] + 1) {
      differences.push({ kind: 'missing', expected: expected[--i] });
    } else differences.push({ kind: 'extra', actual: actual[--j] });
  }
  differences.reverse();
  const errors = differences.filter(d => d.kind !== 'correct').length;
  return { exact: n > 0 && m > 0 && errors === 0, differences, correct: differences.length - errors,
    errors, expectedWords: n, accuracy: n ? Math.max(0, (n - errors) / n) : 0 };
}

type OriginalCaption = CaptionOriginal & { source?: CaptionSource };
export interface CaptionEdit { text?: string; translation?: string; start?: number; end?: number; translationReviewed?: boolean; }

export function editCaption(caption: Caption, patch: CaptionEdit, duration?: number): Caption {
  const start = patch.start ?? caption.start, end = patch.end ?? caption.end;
  validateTiming(start, end, duration);
  const text = patch.text ?? caption.text, translation = patch.translation ?? caption.translation;
  if (typeof text !== 'string' || !text.trim() || text.length > 20000 || typeof translation !== 'string' || translation.length > 30000)
    throw new Error('字幕文本为空或过长。');
  const original: OriginalCaption = caption.original ? structuredClone(caption.original) : {
    text: caption.text,
    translation: caption.translation,
    start: caption.start,
    end: caption.end,
    source: caption.source,
    ...(caption.words ? { words: structuredClone(caption.words) } : {}),
    ...(caption.sentenceVersion !== undefined ? { sentenceVersion: caption.sentenceVersion } : {}),
    ...(caption.timingAdjusted !== undefined ? { timingAdjusted: caption.timingAdjusted } : {}),
    ...(caption.userOffset !== undefined ? { userOffset: caption.userOffset } : {}),
    ...(caption.sourceTiming !== undefined ? { sourceTiming: structuredClone(caption.sourceTiming) } : {}),
    ...(caption.imported !== undefined ? { imported: caption.imported } : {}),
  };
  const changedEnglish = text !== caption.text;
  const changedTranslation = translation !== caption.translation;
  const changedTiming = start !== caption.start || end !== caption.end;
  const translationStale = patch.translationReviewed || changedTranslation ? false : changedEnglish ? true : !!caption.translationStale;
  const edited: Caption = { ...caption, text, translation, start, end, source: 'manual', original, translationStale };
  if (changedEnglish || changedTiming) {
    delete edited.words;
    delete edited.sentenceVersion;
  }
  if (changedTiming) {
    delete edited.timingAdjusted;
    delete edited.userOffset;
    delete edited.sourceTiming;
  }
  return edited;
}

/**
 * Restores original text/translation without rolling back a later local time synchronization.
 * If timing was only altered via manual edit/offset (not local sync), restores original timing too.
 */
export function restoreCaption(caption: Caption): Caption {
  if (!caption.original) return { ...caption };
  const original = caption.original as OriginalCaption;
  const keepSyncedTiming = Boolean(caption.timingAdjusted && typeof caption.userOffset === 'number' && Number.isFinite(caption.userOffset));
  const start = keepSyncedTiming ? caption.start : original.start;
  const end = keepSyncedTiming ? caption.end : original.end;
  validateTiming(start, end);

  const restored: Caption = {
    ...caption,
    text: original.text,
    translation: original.translation,
    start,
    end,
    source: original.source ?? caption.source,
    translationStale: false,
  };
  delete restored.original;

  if (original.words?.length) {
    // A manual duration edit establishes a new basis. Re-estimate words only in
    // that case; a later display-tail clamp must not compress known word onsets.
    const rawEnd = keepSyncedTiming ? getSourceTiming(caption).end + captionTimingOffset(caption) : end;
    const scale = (rawEnd - start) / (original.end - original.start);
    restored.words = original.words.map(w => {
      const ws = Math.max(0, start + (w.start - original.start) * scale);
      return { ...structuredClone(w), start: ws, end: Math.max(ws + 0.000001, start + (w.end - original.start) * scale),
        ...(Math.abs(scale - 1) > 1e-6 ? { estimated: true, endEstimated: true } : {}) };
    });
    restored.words = clampEstimatedWordsToEnd(restored.words, end);

  } else {
    delete restored.words;
  }
  if (original.sentenceVersion !== undefined) restored.sentenceVersion = original.sentenceVersion;
  else delete restored.sentenceVersion;
  if (original.imported !== undefined) restored.imported = original.imported;
  else delete restored.imported;

  if (keepSyncedTiming) {
    restored.timingAdjusted = true;
    restored.userOffset = captionTimingOffset(caption);
    restored.sourceTiming = getSourceTiming(caption);
    if (restored.words) restored.sourceTiming.words = restored.words.map(word => ({ ...word,
      start: Math.max(0, word.start - restored.userOffset!),
      end: Math.max(0.000001, word.end - restored.userOffset!),
    }));
    else delete restored.sourceTiming.words;
  } else {
    if (original.timingAdjusted !== undefined) restored.timingAdjusted = original.timingAdjusted;
    else delete restored.timingAdjusted;
    if (original.userOffset !== undefined) restored.userOffset = original.userOffset;
    else delete restored.userOffset;
    if (original.sourceTiming !== undefined) restored.sourceTiming = structuredClone(original.sourceTiming);
    else delete restored.sourceTiming;
  }
  return restored;
}

/** Rejects an invalid shift atomically; no sentence is silently clipped or partially updated. */
export function shiftCaptionTimes(captions: readonly Caption[], seconds: number, duration?: number): Caption[] {
  if (!Number.isFinite(seconds)) throw new Error('字幕偏移量无效。');
  if (seconds === 0) return captions.map(c => ({ ...c, original: c.original ? { ...c.original } : undefined }));
  return captions.map(caption => editCaption(caption, { start: caption.start + seconds, end: caption.end + seconds }, duration));
}

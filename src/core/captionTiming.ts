import type { Caption, CaptionSourceTiming, CaptionSyncRequest, CaptionWord } from '../shared/types';

const EPSILON = 1e-6;
const MIN_SPOKEN_SPAN = 0.05;
const MIN_WORD_SPAN = 0.001;
const MAX_DISPLAY_TAIL_AFTER_ONSET = 2.4;

/** A content version, not an authorization token. Includes neighbours and provenance
 * because both can change the exact result of a range preview. */
export function captionSnapshotToken(captions: readonly Caption[]): string {
  // WebKit and the backend may serialize the same object in different key orders.
  const content = JSON.stringify(captions, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < content.length; i++) {
    const value = content.charCodeAt(i);
    a = Math.imul(a ^ value, 0x01000193);
    b = Math.imul(b ^ value, 0x85ebca6b);
  }
  return `c2-${content.length}-${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** sourceTiming is the immutable basis; deriving its offset from the effective
 * onset also repairs inconsistent legacy userOffset values without moving audio. */
export function captionTimingOffset(caption: Caption): number {
  return caption.sourceTiming ? caption.start - caption.sourceTiming.start : caption.userOffset ?? 0;
}

export function getSourceTiming(caption: Caption): CaptionSourceTiming {
  if (caption.sourceTiming) {
    return {
      start: caption.sourceTiming.start,
      end: caption.sourceTiming.end,
      ...(caption.sourceTiming.words ? { words: structuredClone(caption.sourceTiming.words) } : {}),
    };
  }
  const offset = captionTimingOffset(caption);
  return {
    start: Math.max(0, caption.start - offset),
    end: Math.max(Math.max(0, caption.start - offset) + MIN_WORD_SPAN, caption.end - offset),
    ...(caption.words
      ? {
          words: caption.words.map(word => {
            const start = Math.max(0, word.start - offset);
            return { ...structuredClone(word), start, end: Math.max(start + 0.000001, word.end - offset) };
          }),
        }
      : {}),
  };
}

/** True only when the caption's tail comes from an estimated display/interpolation window rather than manual or acoustic word-end bounds. */
export function hasEstimatedDisplayTail(caption: Caption): boolean {
  if (caption.source === 'manual' || !caption.words?.length) return false;
  const last = caption.words[caption.words.length - 1];
  return Boolean(last.endEstimated || last.estimated);
}

/** Latest credible spoken timestamp inside a caption; estimated display tails beyond this bound may contract to avoid neighbour collisions. */
export function credibleSpokenEnd(caption: Caption): number {
  if (!hasEstimatedDisplayTail(caption)) return caption.end;
  const words = caption.words!;
  let latest = caption.start + Math.min(MIN_SPOKEN_SPAN, Math.max(MIN_WORD_SPAN, (caption.end - caption.start) * 0.5));
  for (const word of words) {
    if (!word.estimated && !word.endEstimated) {
      latest = Math.max(latest, word.end);
    } else if (!word.estimated) {
      latest = Math.max(latest, word.start + MIN_SPOKEN_SPAN);
    } else {
      // Whole-cue interpolated words still preserve at least the cue onset plus minimal ordering margin.
      latest = Math.max(latest, Math.min(caption.end, word.start + MIN_WORD_SPAN));
    }
  }
  return Math.min(caption.end, Math.max(caption.start + MIN_WORD_SPAN, latest));
}

/** Raw un-clamped end derived from sourceTiming + userOffset (if available) or current caption.end. */
export function rawShiftedEnd(caption: Caption, capDisplayTail = false): number {
  const offset = captionTimingOffset(caption);
  const baseEnd = caption.sourceTiming ? caption.sourceTiming.end + offset : caption.end;
  if (!capDisplayTail || !hasEstimatedDisplayTail(caption) || !caption.words?.length) {
    return Math.max(caption.start + MIN_WORD_SPAN, baseEnd);
  }
  const lastWord = caption.words[caption.words.length - 1];
  if (lastWord.estimated) return Math.max(caption.start + MIN_WORD_SPAN, baseEnd);
  // Bound multi-second rolling-window display dwell tails while keeping sourceTiming untouched.
  const capped = lastWord.start + MAX_DISPLAY_TAIL_AFTER_ONSET;
  return Math.max(caption.start + MIN_SPOKEN_SPAN, Math.min(baseEnd, Math.max(credibleSpokenEnd(caption), capped)));
}

export function clampEstimatedWordsToEnd(words: CaptionWord[] | undefined, endBound: number): CaptionWord[] | undefined {
  if (!words?.length) return undefined;
  return words.map(word => {
    if (!(word.endEstimated || word.estimated) || word.end <= endBound) return { ...word };
    return { ...word, end: Math.max(word.start + 0.000001, endBound) };
  });
}

/** Compute effective playback intervals so estimated display tails never overshoot a following sentence or video duration. */
export function derivePlaybackBounds(captions: readonly Caption[], duration?: number, options: { capDisplayTail?: boolean } = {}): { start: number; end: number }[] {
  return captions.map((caption, index) => {
    const start = caption.start;
    let end = rawShiftedEnd(caption, options.capDisplayTail === true);
    if (hasEstimatedDisplayTail(caption)) {
      const floor = credibleSpokenEnd(caption);
      const next = captions[index + 1];
      if (next && next.start > start + MIN_WORD_SPAN) {
        end = Math.min(end, Math.max(floor, next.start));
        if (next.start >= floor - EPSILON) end = Math.min(end, next.start);
      }
      if (duration !== undefined && Number.isFinite(duration) && duration > start + MIN_WORD_SPAN) {
        if (duration >= floor - EPSILON) end = Math.min(end, duration);
      }
    } else if (caption.sourceTiming && typeof caption.userOffset === 'number') {
      end = Math.min(end, caption.end);
    } else {
      end = caption.end;
    }
    return { start, end: Math.max(start + 0.000001, end) };
  });
}

/** Resolve effective playback start/end for a single caption within its transcript context. */
export function effectiveCaptionBounds(caption: Caption, captions?: readonly Caption[], duration?: number): { start: number; end: number } {
  if (captions?.length) {
    const index = captions.findIndex(item => item.id === caption.id);
    if (index >= 0) return derivePlaybackBounds(captions, duration, { capDisplayTail: true })[index];
  }
  return derivePlaybackBounds([caption], duration, { capDisplayTail: true })[0];
}

export interface ComputedCaptionSync {
  request: CaptionSyncRequest;
  delta: number;
  anchorId: string;
  before: Caption[];
  after: Caption[];
  clampedNeighbours: { before: Caption; after: Caption }[];
  nextCaptions: Caption[];
}

/**
 * Shared pure range-sync calculator used identically by UI preview and backend persistence.
 * - Supports any anchorCaptionId inside [firstId .. lastId].
 * - Separates sourceTiming, userOffset, and effective playback end.
 * - Contracts estimated display tails on touching boundaries while preserving neighbour sourceTiming;
 *   rejects shifts that collide with credible spoken word times.
 */
export function computeCaptionSync(
  captions: readonly Caption[],
  firstId: string,
  lastId: string,
  targetTime: number,
  duration?: number,
  anchorCaptionId?: string,
  preExistingOutside?: ReadonlyMap<string, { start: number; end: number }>,
): ComputedCaptionSync {
  const firstIndex = captions.findIndex(item => item.id === firstId);
  const lastIndex = captions.findIndex(item => item.id === lastId);
  if (firstIndex < 0 || lastIndex < firstIndex) throw new Error('请选择按顺序排列的开始句和结束句。');
  const resolvedAnchorId = anchorCaptionId ?? firstId;
  const anchorOffset = captions.slice(firstIndex, lastIndex + 1).findIndex(item => item.id === resolvedAnchorId);
  if (anchorOffset < 0) throw new Error('对齐锚点句必须位于所选起止句范围内。');
  if (!Number.isFinite(targetTime) || targetTime < 0) throw new Error('当前播放时间无效，请返回视频重新暂停。');
  if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0 || targetTime >= duration)) {
    throw new Error('调整后有字幕超出视频结尾，请缩小范围或更换暂停位置。');
  }

  const expected = captions.slice(firstIndex, lastIndex + 1);
  const anchor = expected[anchorOffset];
  const delta = targetTime - anchor.start;
  // Anchor-relative arithmetic guarantees exact targetTime placement without float cancellation drift.
  const shiftTime = (time: number) => targetTime + (time - anchor.start);

  const rawAfter: Caption[] = expected.map(original => {
    const source = getSourceTiming(original);
    const nextStart = shiftTime(original.start);
    const baseRawEnd = original.sourceTiming ? shiftTime(original.sourceTiming.end + captionTimingOffset(original)) : shiftTime(original.end);
    const nextEnd = Math.max(nextStart + 0.000001, baseRawEnd);
    const nextOffset = captionTimingOffset(original) + delta;
    const words = original.words?.map((word, wIndex) => {
      const baseWord = source.words?.[wIndex];
      const wStart = shiftTime(word.start);
      const rawWordEnd = baseWord && (word.endEstimated || word.estimated)
        ? shiftTime(baseWord.end + captionTimingOffset(original))
        : shiftTime(word.end);
      return { ...structuredClone(word), start: wStart, end: Math.max(wStart + 0.000001, rawWordEnd) };
    });
    return {
      ...structuredClone(original),
      start: nextStart,
      end: nextEnd,
      timingAdjusted: true,
      userOffset: nextOffset,
      sourceTiming: source,
      ...(words ? { words } : {}),
    };
  });

  for (const item of rawAfter) {
    if (!Number.isFinite(item.start) || !Number.isFinite(item.end) || item.end <= item.start || item.start < -EPSILON || item.words?.some(w => w.start < -EPSILON)) {
      throw new Error('调整后有字幕早于视频开头，或原始时间无效。请更换暂停位置。');
    }
    if (item.start < 0) item.start = 0;
    if (item.words) {
      for (const word of item.words) {
        if (word.start < 0) word.start = 0;
        if (word.end <= word.start) word.end = word.start + 0.000001;
      }
    }
  }

  // Check duration overflow: estimated display tails may contract to duration, credible bounds may not.
  if (duration !== undefined) {
    for (const item of rawAfter) {
      const credible = credibleSpokenEnd(item);
      const nonEstimatedWordOverflow = item.words?.some(w => !(w.endEstimated || w.estimated) && w.end > duration + EPSILON);
      if (credible > duration + EPSILON || nonEstimatedWordOverflow) {
        throw new Error('调整后有字幕超出视频结尾，请缩小范围或更换暂停位置。');
      }
      if (item.end > duration) {
        item.end = Math.max(item.start + 0.000001, duration);
        item.words = clampEstimatedWordsToEnd(item.words, item.end);
      } else if (item.words?.some(w => w.end > duration)) {
        item.words = clampEstimatedWordsToEnd(item.words, duration);
      }
    }
  }

  const sameOriginalOutside = (other: Caption) => {
    const old = preExistingOutside?.get(other.id);
    return !!old && old.start === other.start && old.end === other.end;
  };

  // Ordering checks against unselected captions before and after the selected slice.
  for (let i = 0; i < firstIndex; i++) {
    const earlier = captions[i];
    if (sameOriginalOutside(earlier)) continue;
    if (rawAfter[0].start < earlier.start - EPSILON) {
      throw new Error('调整后会越过未选字幕。请扩大所选范围，或更换暂停位置。');
    }
  }
  for (let i = lastIndex + 1; i < captions.length; i++) {
    const later = captions[i];
    if (sameOriginalOutside(later)) continue;
    if (rawAfter[rawAfter.length - 1].start > later.start + EPSILON) {
      throw new Error('调整后会越过未选字幕。请扩大所选范围，或更换暂停位置。');
    }
  }

  // Boundary display-tail reconciliation:
  // 1) If the last selected caption's estimated display tail extends past the next unselected caption's start,
  //    contract only its playback end (keeping sourceTiming intact) as long as credible spoken words do not collide.
  const nextNeighbour = lastIndex + 1 < captions.length ? captions[lastIndex + 1] : undefined;
  const lastSelected = rawAfter[rawAfter.length - 1];
  if (nextNeighbour && !sameOriginalOutside(nextNeighbour) && lastSelected.end > nextNeighbour.start + EPSILON) {
    const credible = credibleSpokenEnd(lastSelected);
    if (hasEstimatedDisplayTail(lastSelected) && credible <= nextNeighbour.start + EPSILON && nextNeighbour.start > lastSelected.start + MIN_WORD_SPAN) {
      lastSelected.end = nextNeighbour.start;
      lastSelected.words = clampEstimatedWordsToEnd(lastSelected.words, lastSelected.end);
    } else {
      throw new Error('调整后会与未选字幕重叠。请扩大所选范围，或返回视频选择不同的暂停位置。');
    }
  }

  // 2) If moving earlier enters an immediately preceding unselected caption's estimated display tail,
  //    recompute that neighbour's playback end while keeping its sourceTiming untouched.
  const clampedNeighbours: { before: Caption; after: Caption }[] = [];
  const nextCaptions = captions.map(c => structuredClone(c));
  for (let i = 0; i < firstIndex; i++) {
    const prev = nextCaptions[i];
    if (sameOriginalOutside(prev)) continue;
    if (rawAfter[0].start < prev.end - EPSILON) {
      const prevCredible = credibleSpokenEnd(prev);
      if (hasEstimatedDisplayTail(prev) && rawAfter[0].start >= prevCredible - EPSILON && rawAfter[0].start > prev.start + MIN_WORD_SPAN) {
        const beforeSnap = structuredClone(captions[i]);
        const updatedPrev: Caption = {
          ...prev,
          sourceTiming: getSourceTiming(prev),
          end: rawAfter[0].start,
          ...(prev.words ? { words: clampEstimatedWordsToEnd(prev.words, rawAfter[0].start) } : {}),
        };
        nextCaptions[i] = updatedPrev;
        clampedNeighbours.push({ before: beforeSnap, after: structuredClone(updatedPrev) });
      } else {
        throw new Error('调整后会与未选字幕重叠。请扩大所选范围，或返回视频选择不同的暂停位置。');
      }
    }
  }

  // Internal selected captions also bound estimated display tails to the next selected caption's start.
  for (let i = 0; i < rawAfter.length - 1; i++) {
    if (hasEstimatedDisplayTail(rawAfter[i]) && rawAfter[i].end > rawAfter[i + 1].start + EPSILON && rawAfter[i + 1].start >= credibleSpokenEnd(rawAfter[i]) - EPSILON) {
      rawAfter[i].end = rawAfter[i + 1].start;
      rawAfter[i].words = clampEstimatedWordsToEnd(rawAfter[i].words, rawAfter[i].end);
    }
  }

  // Final overlap & crossing verification against all untouched captions.
  const selectedIds = new Set(expected.map(c => c.id));
  const untouchedBefore = nextCaptions.slice(0, firstIndex);
  const untouchedAfter = nextCaptions.slice(lastIndex + 1);
  if (
    untouchedBefore.some(c => !sameOriginalOutside(c) && rawAfter.some(changed => changed.start < c.end - EPSILON)) ||
    untouchedAfter.some(c => !sameOriginalOutside(c) && rawAfter.some(changed => changed.end > c.start + EPSILON))
  ) {
    throw new Error('调整后会越过未选字幕。请扩大所选范围，或更换暂停位置。');
  }
  const untouched = nextCaptions.filter(c => !selectedIds.has(c.id));
  if (rawAfter.some(c => untouched.some(other => !sameOriginalOutside(other) && c.start < other.end - EPSILON && c.end > other.start + EPSILON))) {
    throw new Error('调整后会与未选字幕重叠。请扩大所选范围，或返回视频选择不同的暂停位置。');
  }

  for (let i = 0; i < rawAfter.length; i++) {
    nextCaptions[firstIndex + i] = structuredClone(rawAfter[i]);
  }
  nextCaptions.sort((a, b) => a.start - b.start);

  const request: CaptionSyncRequest = {
    snapshotToken: captionSnapshotToken(captions),
    captionIds: expected.map(item => item.id),
    anchorCaptionId: resolvedAnchorId,
    targetTime,
    expected: structuredClone(expected),
    ...(duration !== undefined ? { duration } : {}),
  };

  return {
    request,
    delta,
    anchorId: resolvedAnchorId,
    before: structuredClone(expected),
    after: rawAfter,
    clampedNeighbours,
    nextCaptions,
  };
}

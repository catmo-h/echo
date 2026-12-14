import type { Caption } from '../shared/types';
import { computeCaptionSync } from './captionTiming';

export const preciseCaptionTime = (seconds: number) => {
  const value = Math.round(Math.max(0, seconds) * 1000);
  const minutes = Math.floor(value / 60000);
  return `${minutes}:${String(Math.floor(value / 1000) % 60).padStart(2, '0')}.${String(value % 1000).padStart(3, '0')}`;
};

/** Preview uses the exact same boundary & credible-word rules as backend persistence. */
export function previewCaptionSync(
  captions: Caption[],
  firstId: string,
  lastId: string,
  targetTime: number,
  duration?: number,
  anchorCaptionId?: string,
) {
  const effectiveDuration = duration !== undefined && duration > 0 ? duration : duration !== undefined && !Number.isFinite(duration) ? duration : undefined;
  const result = computeCaptionSync(captions, firstId, lastId, targetTime, effectiveDuration, anchorCaptionId);
  return {
    request: result.request,
    delta: result.delta,
    anchorId: result.anchorId,
    before: result.before,
    after: result.after,
    clampedNeighbours: result.clampedNeighbours,
  };
}

export function captionTimingHint(
  caption: Caption,
  options: { includeEstimatedEnd?: boolean } = {},
): { label: string; detail: string } | null {
  if (caption.timingAdjusted) {
    return { label: '已同步', detail: '这句时间由你重新同步，后续整理会保留这个时间锚点。' };
  }
  if (caption.words?.some(word => word.estimated)) {
    return { label: '时间估算', detail: '部分词的起止时间由字幕区间估算，点句会跳到保存的句首，可能与实际发声有偏差。' };
  }
  if ((options.includeEstimatedEnd ?? true) && caption.words?.some(word => word.endEstimated)) {
    return { label: '词尾估算', detail: '词首使用来源中的时间，词尾为估算；句首跳转使用已保存的开始时间。' };
  }
  return null;
}

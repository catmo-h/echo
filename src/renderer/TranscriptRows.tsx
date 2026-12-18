import { memo, useMemo, type MouseEvent, type RefObject } from 'react';
import { Bookmark, Eye } from 'lucide-react';
import { subtitleVisibility, type SubtitleReveal } from '../core/learning';
import type { Caption, CaptionOriginal, CaptionSourceTiming, CaptionWord, PracticeMode, SubtitleMode } from '../shared/types';
import { timeLabel } from './useStudio';
import { captionTimingHint } from '../core/captionSyncPreview';

import { captionDisplayText, captionLanguage } from './captionDisplay';

// Partial-caption events cross the native bridge as fresh objects. Compare all
// caption fields, including originals used by edit/restore callbacks, so an
// unchanged row can keep its rendered words without keeping stale edit data.
const wordFields = ['text','start','end','estimated','endEstimated','joinLeft','cueId','needsReview','heardMark'] as const;
const originalFields = ['text','translation','start','end','source','sentenceVersion','timingAdjusted','userOffset','imported'] as const;
const captionFields = ['id',...originalFields,'translationStale','pendingOrganization','needsReview','audioChecked'] as const;
const sameFields = <T,>(a:T,b:T,fields:readonly (keyof T)[]) => fields.every(key=>a[key]===b[key]);
function sameWords(a:CaptionWord[]|undefined,b:CaptionWord[]|undefined):boolean {
  return a===b || !!a&&!!b&&a.length===b.length&&a.every((word,index)=>sameFields(word,b[index],wordFields));
}
function sameTiming(a:CaptionSourceTiming|undefined,b:CaptionSourceTiming|undefined):boolean {
  return a===b || !!a&&!!b&&a.start===b.start&&a.end===b.end&&sameWords(a.words,b.words);
}
function sameOriginal(a:CaptionOriginal|undefined,b:CaptionOriginal|undefined):boolean {
  return a===b || !!a&&!!b&&sameFields(a,b,originalFields)&&sameWords(a.words,b.words)&&sameTiming(a.sourceTiming,b.sourceTiming);
}
function sameCaption(a:Caption,b:Caption):boolean {
  return a===b || sameFields(a,b,captionFields)&&sameWords(a.words,b.words)&&sameTiming(a.sourceTiming,b.sourceTiming)&&sameOriginal(a.original,b.original);
}

type WordProps = { text: string; caption: Caption; lookup: (word: string, caption: Caption) => void };
export const WordText = memo(function WordText({ text, caption, lookup }: WordProps) {
  return <>{text.split(/([\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*)/gu).map((part, index) => /[\p{L}\p{N}]/u.test(part) ? <button key={index} className="word" onClick={event => { event.stopPropagation(); if (!window.getSelection()?.toString().trim()) lookup(part, caption); }}>{part}</button> : <span key={index}>{part}</span>)}</>;
}, (a, b) => a.text === b.text && a.lookup === b.lookup && sameCaption(a.caption, b.caption));

interface RowActions {
  jump: (caption: Caption) => void;
  lookup: WordProps['lookup'];
  selectText: (event: MouseEvent<HTMLDivElement>, caption: Caption) => void;
  toggleSaved: (caption: Caption) => void;
  revealEnglish: (caption: Caption) => void;
}
interface RowProps extends RowActions {
  caption: Caption;
  index: number;
  active: boolean;
  englishVisible: boolean;
  translationVisible: boolean;
  collected: boolean;
  rangeStart: boolean;
  rangeEnd: boolean;
  activeRow: RefObject<HTMLDivElement | null>;
}

const TranscriptRow = memo(function TranscriptRow({ caption: item, index, active, englishVisible, translationVisible, collected, rangeStart, rangeEnd, activeRow, jump, lookup, selectText, toggleSaved, revealEnglish }: RowProps) {
  const timing = captionTimingHint(item, { includeEstimatedEnd: false });
  return <div className={`transcript-row ${active ? 'active' : ''} ${rangeStart || rangeEnd ? 'range-edge' : ''}`} ref={active ? activeRow : undefined} onClick={event => { if (window.getSelection()?.toString().trim()) return; if ((event.target as HTMLElement).closest('button,input,select')) return; jump(item); }} onMouseUp={event => selectText(event, item)} data-caption-id={item.id}>
    <div className="row-meta">
      <button className="timestamp" onClick={() => jump(item)} title="从这句开始播放">{timeLabel(item.start)}</button>
      {item.source === 'manual' && <span className="caption-source">已修正</span>}
      {item.needsReview && item.source!=='manual' && <span className="review-label">待核对</span>}
      {timing && <span className="caption-timing" title={timing.detail}>{timing.label}</span>}
      {active && <div className="row-tools">
        <button className={collected ? 'icon-button is-saved' : 'icon-button'} title={collected ? '取消收藏' : '收藏句子'} aria-label={collected ? '取消收藏句子' : '收藏句子'} onClick={() => toggleSaved(item)}><Bookmark size={14} fill={collected ? 'currentColor' : 'none'}/></button>
      </div>}
    </div>
    <div className="transcript-text">
      {englishVisible ? <p className="english" lang={captionLanguage(item.text)}><span className="marked"><WordText text={captionDisplayText(item.text)} caption={item} lookup={lookup}/></span></p> : <button className="hidden-sentence" aria-label={`显示第${index + 1}句英文`} onClick={() => revealEnglish(item)}><span/><span/><Eye size={12}/></button>}
      {translationVisible && <p className="translation">{item.translation || '中文翻译尚未生成'}</p>}
    </div>
  </div>;
}, (a, b) => sameCaption(a.caption, b.caption) && (Object.keys(b) as (keyof RowProps)[]).every(key => key === 'caption' || Object.is(a[key], b[key])));

interface RowsProps extends RowActions {
  captions: Caption[];
  activeId?: string;
  subtitleMode: SubtitleMode;
  practiceMode: PracticeMode;
  reveal?: SubtitleReveal;
  savedIds: ReadonlySet<string>;
  rangeStart: string | null;
  rangeEnd: string | null;
  activeRow: RefObject<HTMLDivElement | null>;
}

const ROWS_PER_GROUP = 64;
interface GroupProps extends RowsProps { offset: number; }

const TranscriptGroup = memo(function TranscriptGroup({ captions, activeId, subtitleMode, practiceMode, reveal, savedIds, rangeStart, rangeEnd, offset, ...actions }: GroupProps) {
  return <>{captions.map((caption, index) => {
    const visibility = subtitleVisibility(subtitleMode, caption.id, reveal, practiceMode);
    return <TranscriptRow key={caption.id} {...actions} caption={caption} index={offset + index} active={caption.id === activeId} englishVisible={visibility.english} translationVisible={visibility.translation} collected={savedIds.has(caption.id)} rangeStart={caption.id === rangeStart} rangeEnd={caption.id === rangeEnd}/>;
  })}</>;
}, (a, b) => {
  if (!(Object.keys(b) as (keyof GroupProps)[]).every(key => key === 'captions' || Object.is(a[key], b[key]))) return false;
  return a.captions === b.captions || a.captions.length === b.captions.length && a.captions.every((caption, index) => sameCaption(caption, b.captions[index]));
});

// Playback usually changes only the old and new active rows. Bound the React
// work to those groups while keeping all rows mounted for selection and scrolling.
export const TranscriptRows = memo(function TranscriptRows({ captions, activeId, rangeStart, rangeEnd, reveal, ...common }: RowsProps) {
  const { groups, groupOf } = useMemo(() => {
    const groups: Caption[][] = [], groupOf = new Map<string, number>();
    for (let offset = 0; offset < captions.length; offset += ROWS_PER_GROUP) {
      const group = captions.slice(offset, offset + ROWS_PER_GROUP);
      for (const row of group) groupOf.set(row.id, groups.length);
      groups.push(group);
    }
    return { groups, groupOf };
  }, [captions]);
  const activeGroup = activeId && groupOf.get(activeId), startGroup = rangeStart && groupOf.get(rangeStart);
  const endGroup = rangeEnd && groupOf.get(rangeEnd), revealGroup = reveal && groupOf.get(reveal.captionId);
  return <>{groups.map((group, index) => <TranscriptGroup key={index} {...common} captions={group} offset={index * ROWS_PER_GROUP}
    activeId={activeGroup === index ? activeId : undefined} reveal={revealGroup === index ? reveal : undefined}
    rangeStart={startGroup === index ? rangeStart : null} rangeEnd={endGroup === index ? rangeEnd : null}/>)}</>;
});

import type {Caption,VideoRecord} from '../shared/types';

/** Display-only sentence case keeps edited/source data and timing untouched. */
export function captionDisplayText(text: string): string {
  const value = text.replace(/\bi\b/g, 'I');
  // A source may use capitals for every word. Keep familiar initialisms; mixed
  // case (including names) is preserved rather than guessing their spelling.
  const letters = value.replace(/[^A-Za-z]/g, '');
  const sentence = letters.length > 2 && letters === letters.toUpperCase()
    ? value.toLowerCase().replace(/\b(?:i|tv|uk|us|usa|bbc|ai|api|nasa)\b/gi, word => word.toLowerCase() === 'i' ? 'I' : word.toUpperCase())
    : value;
  return sentence.replace(/(^|[.!?]\s+)([^A-Za-z]*)([a-z])/g, (_, prefix, punctuation, letter) => prefix + punctuation + letter.toUpperCase());
}
export const captionLanguage = (text: string) => /[\u3040-\u30ff]/u.test(text) ? 'ja' : 'en';

const emptyCaptions:Caption[]=[];
const preparedLists=new WeakMap<Caption[],{until:number;rows:Caption[]}>();

// Older partial lessons can still be edited. New lessons expose their published prefix.
export function preparedCaptionList(video:VideoRecord|null|undefined):Caption[] {
  if(!video)return emptyCaptions;
  const {captions,captionStatus,captionPreparedUntil:until}=video;
  if(captionStatus!=='translating'||until===undefined)return captions;
  const cached=preparedLists.get(captions);
  if(cached?.until===until)return cached.rows;
  const rows=captions.filter(caption=>{
    if(caption.pendingOrganization)return false;
    const protectedRow=caption.source==='manual'||!!caption.original||caption.timingAdjusted;
    return protectedRow&&(caption.start<until||(caption.original?.start??Infinity)<until)
      ||caption.end<=until+0.001&&!!caption.translation.trim();
  });
  preparedLists.set(captions,{until,rows});
  return rows;
}

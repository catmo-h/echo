import type {DictionaryPronunciation} from '../shared/types';

/** Dictionary recordings, never synthesized or guessed audio URLs. */
export class DictionaryService {
 private cache=new Map<string,Promise<DictionaryPronunciation[]>>();
 constructor(private request:typeof fetch=fetch){}
 pronunciations(value:string):Promise<DictionaryPronunciation[]> {
  const term=value.trim().toLowerCase();
  if(!/^[a-z]+(?:['’-][a-z]+)*$/.test(term)||term.length>80)return Promise.resolve([]);
  const cached=this.cache.get(term);if(cached)return cached;
  const pending=this.load(term).catch(error=>{this.cache.delete(term);throw error;});
  this.cache.set(term,pending);if(this.cache.size>256)this.cache.delete(this.cache.keys().next().value!);
  return pending;
 }
 private async load(term:string):Promise<DictionaryPronunciation[]> {
  const response=await this.request(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`,{signal:AbortSignal.timeout(12000),redirect:'error'});
  if(response.status===404)return [];
  if(!response.ok)throw Error('词典录音暂时无法加载，请稍后重试。');
  const text=await response.text();if(text.length>1_000_000)throw Error('词典响应过大。');
  const entries=JSON.parse(text);if(!Array.isArray(entries))return [];
  const found=new Map<string,DictionaryPronunciation>();
  for(const entry of entries)for(const item of Array.isArray(entry?.phonetics)?entry.phonetics:[]){
   if(typeof item.audio!=='string'||!item.audio)continue;
   let url:URL;try{url=new URL(item.audio,'https://dictionaryapi.dev');}catch{continue;}
   if(url.protocol!=='https:'||url.username||url.password||url.port||!['api.dictionaryapi.dev','ssl.gstatic.com'].includes(url.hostname))continue;
   const accent=/(?:[-_]uk|[-_]gb)(?:[._-]|$)/i.test(url.pathname)?'uk':/(?:[-_]us|_us_)(?:[._-]|$)/i.test(url.pathname)?'us':undefined;
   if(accent&&!found.has(accent))found.set(accent,{accent,url:url.href,source:'Free Dictionary API / Wiktionary'});
  }
  return [...found.values()];
 }
}

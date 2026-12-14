import type {ResolvedVideoMetadata} from '../shared/types';
import {parseVideoKey,videoURL} from '../shared/video';

export interface BilibiliMetadata extends ResolvedVideoMetadata {cid:string;}

function decimalId(value:unknown):string|undefined {
 if(typeof value==='string'&&/^[1-9]\d{0,19}$/.test(value))return value;
 if(typeof value==='number'&&Number.isSafeInteger(value)&&value>0)return String(value);
 return undefined;
}

/** Resolve the selected part before accepting tracks or requesting media. Never
 * use a video's first CID for another part, or fetch an arbitrary supplied URL. */
export async function resolveBilibiliVideo(videoId:string,signal?:AbortSignal,request:typeof fetch=fetch):Promise<BilibiliMetadata>{
 const ref=parseVideoKey(videoId);
 if(!ref||ref.provider!=='bilibili')throw new Error('Bilibili 视频标识无效。');
 signal?.throwIfAborted();
 const url=new URL('https://api.bilibili.com/x/web-interface/view');
 url.searchParams.set('bvid',ref.id);
 const timeout=AbortSignal.timeout(30000),combined=signal?AbortSignal.any([signal,timeout]):timeout;
 let response:Response,text:string;
 try{
  response=await request(url,{headers:{Referer:'https://www.bilibili.com/','User-Agent':'Mozilla/5.0'},signal:combined,redirect:'error'});
  if(!response.ok){await response.body?.cancel();throw new Error(`Bilibili 视频信息请求失败（HTTP ${response.status}）。`);}
  const advertised=Number(response.headers.get('content-length'));
  if(advertised>4_000_000){await response.body?.cancel();throw new Error('Bilibili 视频信息过大。');}
  text=await response.text();
 }catch(error){
  signal?.throwIfAborted();
  if(timeout.aborted)throw new Error('读取 Bilibili 视频信息超时，请重试。');
  if(error instanceof Error&&error.message.startsWith('Bilibili '))throw error;
  throw new Error('无法读取 Bilibili 视频信息，请检查网络或视频是否可访问。');
 }
 signal?.throwIfAborted();
 if(text.length>4_000_000)throw new Error('Bilibili 视频信息过大。');
 let result:any;
 try{result=JSON.parse(text);}catch{throw new Error('Bilibili 视频信息格式不完整，请重试。');}
 if(result?.code!==0){
  if(result?.code===-101||result?.code===-403)throw new Error('此 Bilibili 视频需要登录或当前账号没有访问权限。');
  if(result?.code===-404)throw new Error('此 Bilibili 视频不存在或已不可访问。');
  if(result?.code===-412||result?.code===-352)throw new Error('Bilibili 暂时限制了请求，请稍后重试。');
  throw new Error('Bilibili 未返回可用的视频信息。');
 }
 const data=result.data;
 if(!data||data.bvid!==ref.id)throw new Error('Bilibili 返回的视频与所选视频不一致。');
 const pages=Array.isArray(data.pages)?data.pages:[];
 const selected=pages.filter((p:any)=>p&&p.page===ref.page);
 if(selected.length!==1)throw new Error('Bilibili 所选分 P 不存在或信息不明确，请重新选择视频。');
 const part=selected[0],cid=decimalId(part.cid);
 if(!cid)throw new Error('Bilibili 所选分 P 缺少有效的内容标识。');
 if(typeof data.title!=='string'||!data.title.trim())throw new Error('Bilibili 视频缺少原标题。');
 let title=data.title.trim();
 if(pages.length>1||ref.page>1){
  const partTitle=typeof part.part==='string'?part.part.trim():'';
  title+=` · P${ref.page}${partTitle?' '+partTitle:''}`;
 }
 const duration=typeof part.duration==='number'&&Number.isFinite(part.duration)&&part.duration>0?part.duration:undefined;
 return {videoId:ref.key,url:videoURL(ref.key),title:title.slice(0,4096),...(duration===undefined?{}:{duration}),cid};
}

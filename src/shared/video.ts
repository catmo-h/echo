import type {VideoProvider} from './types';

export interface VideoRef { provider:VideoProvider; id:string; page:number; key:string; }

export const videoProviderLabels:Record<VideoProvider,string>={youtube:'YouTube',bilibili:'Bilibili',tencent:'腾讯视频'};
const tencentID=/^[A-Za-z0-9]{11}$/;
const tencentPage=/^\/x\/(?:page|cover\/[A-Za-z0-9]{15})\/([A-Za-z0-9]{11})\.html$/;

/** YouTube's existing keys remain unchanged; every Bilibili part is independent. */
export function parseVideoKey(value:unknown):VideoRef|null {
 if(typeof value!=='string')return null;
 if(/^[A-Za-z0-9_-]{11}$/.test(value))return {provider:'youtube',id:value,page:1,key:value};
 if(value.startsWith('tencent:')&&tencentID.test(value.slice(8)))return {provider:'tencent',id:value.slice(8),page:1,key:value};
 const match=/^bilibili:(BV[A-Za-z0-9]{10}):p([1-9]\d{0,4})$/.exec(value);
 return match?{provider:'bilibili',id:match[1],page:Number(match[2]),key:value}:null;
}
export function isVideoId(value:unknown):value is string {return parseVideoKey(value)!==null;}
export function videoURL(key:string):string {
 const ref=parseVideoKey(key);
 if(!ref)throw new Error('视频地址无效，请选择 YouTube、Bilibili 或腾讯视频。');
 if(ref.provider==='tencent')return `https://v.qq.com/x/page/${ref.id}.html`;
 return ref.provider==='youtube'?`https://www.youtube.com/watch?v=${ref.id}`:`https://www.bilibili.com/video/${ref.id}/?p=${ref.page}`;
}

/** Accepted persisted sources use HTTPS, explicit video paths, and known domains. */
export function parseVideoURL(value:string):VideoRef|null {
 let url:URL;try{url=new URL(value);}catch{return null;}
 if(url.protocol!=='https:'||url.username||url.password||(url.port&&url.port!=='443'))return null;
 const host=url.hostname.toLowerCase(),parts=url.pathname.split('/').filter(Boolean);
 if(host==='v.qq.com'||host==='m.v.qq.com'){
  const pathID=tencentPage.exec(url.pathname)?.[1];
  const queryIDs=url.searchParams.getAll('vid');
  if(pathID)return !queryIDs.length||queryIDs.length===1&&queryIDs[0]===pathID?parseVideoKey(`tencent:${pathID}`):null;
  if(queryIDs.length===1&&(['/txp/iframe/player.html','/x/m/play'].includes(url.pathname)||/^\/x\/cover\/[A-Za-z0-9]{15}\.html$/.test(url.pathname)))return parseVideoKey(`tencent:${queryIDs[0]}`);
  return null;
 }
 if(['bilibili.com','www.bilibili.com','m.bilibili.com'].includes(host)){
  if(parts.length!==2||parts[0]!=='video'||!/^BV[A-Za-z0-9]{10}$/.test(parts[1])||url.searchParams.getAll('p').length>1)return null;
  return parseVideoKey(`bilibili:${parts[1]}:p${url.searchParams.get('p')??'1'}`);
 }
 if(['youtube.com','www.youtube.com','m.youtube.com','music.youtube.com','youtu.be','www.youtu.be'].includes(host)){
  const id=host.endsWith('youtu.be')?(parts.length===1?parts[0]:null):url.pathname==='/watch'&&url.searchParams.getAll('v').length===1?url.searchParams.get('v'):(parts.length===2&&['shorts','live','embed'].includes(parts[0])?parts[1]:null);
  return id&&/^[A-Za-z0-9_-]{11}$/.test(id)?parseVideoKey(id):null;
 }
 return null;
}
export function videoIdFromURL(value:string):string|null {return parseVideoURL(value)?.key??null;}

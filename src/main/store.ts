import { isSpeechProtocol } from '../shared/types';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppSettings, AppSnapshot, Caption, ModelProfile, ModelSettings, Recording, SavedSentence, VideoProgress, VideoRecord } from '../shared/types';
import {isVideoId,videoIdFromURL} from '../shared/video';
import {maxModelProfiles} from '../shared/model-settings';
import {joinCaptionWords} from './sentences';

export interface SecretCodec { encrypt(value:string):string; decrypt(value:string):string; }
const MAX_RECORDING_BYTES=20*1024*1024;
const MAX_STATE_BYTES=64*1024*1024;
const DEFAULT_SETTINGS:AppSettings={apiBaseUrl:'',apiKey:'',chatModel:'auto/gemini-2.5-flash',transcriptionModel:'whisper-1',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:'',transcriptionBaseUrl:'',transcriptionApiKey:'',transcriptionProtocol:'openai'};
type DiskCredentials={encryptedApiKey?:string;encryptedTranscriptionApiKey?:string;encryptedModelPanel?:string;encryptedSpeechServices?:string};
type PrivateFields='apiKey'|'transcriptionApiKey'|'modelPanel'|'speechServices';
type DiskProfile=Omit<ModelProfile,PrivateFields> & DiskCredentials;
type DiskSettings=Omit<AppSettings,PrivateFields|'modelProfiles'> & DiskCredentials & {modelProfiles?:DiskProfile[]};
interface DiskState {schemaVersion:1; videos:VideoRecord[]; saved:SavedSentence[]; recordings:Recording[]; settings:DiskSettings;}

function invalid(label:string):never {throw new Error(`无法保存学习数据：${label}格式不正确。`);}
function object(value:unknown,label:string):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))invalid(label);return value as Record<string,unknown>;}
function string(value:unknown,label:string,max=20000,empty=true):asserts value is string {if(typeof value!=='string'||value.length>max||(!empty&&!value.trim())||value.includes('\0'))invalid(label);}
function number(value:unknown,label:string,min=0,max=Number.MAX_SAFE_INTEGER):asserts value is number {if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)invalid(label);}
function videoId(value:unknown):asserts value is string {if(!isVideoId(value))invalid('视频标识');}
function recordingId(value:unknown):asserts value is string {if(typeof value!=='string'||! /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value))invalid('录音标识');}
function videoUrl(value:unknown,id:string){
  string(value,'视频地址',4096,false);
  if(videoIdFromURL(value)!==id)invalid('视频地址与标识');
}
function validateWords(words:unknown):void {
  if(!Array.isArray(words)||!words.length||words.length>100000)invalid('逐词时间');
  let previous=-1;
  for(const value of words){const w=object(value,'逐词时间');string(w.text,'逐词文本',20000,false);number(w.start,'逐词起点');number(w.end,'逐词终点');if(w.end<=w.start||w.start<previous)invalid('逐词时间范围');for(const flag of ['estimated','endEstimated','joinLeft','needsReview'])if(w[flag]!==undefined&&typeof w[flag]!=='boolean')invalid('逐词时间精度');if(w.heardMark!==undefined&&(typeof w.heardMark!=='string'||!/[.?!。！？]/u.test(w.heardMark)||w.heardMark.length!==1))invalid('原声标点');if(w.cueId!==undefined)string(w.cueId,'原字幕片段',256,false);previous=w.start;}
}
function validateSourceTiming(value:unknown):void {
  const s=object(value,'来源时间');number(s.start,'来源字幕起点');number(s.end,'来源字幕终点');
  if(s.end<=s.start)invalid('来源字幕时间范围');
  if(s.words!==undefined)validateWords(s.words);
}
const captionSources=new Set(['youtube','bilibili','tencent','automatic','manual']);
function validateCaptionFields(c:Record<string,unknown>,original:boolean):void {
  const prefix=original?'原始':'';
  number(c.start,`${prefix}字幕起点`);number(c.end,`${prefix}字幕终点`);
  if(c.end<=c.start)invalid(`${prefix}字幕时间范围`);
  string(c.text,`${prefix}字幕文本`);string(c.translation,original?'原始译文':'中文翻译',30000);
  if((c.source!==undefined||!original)&&!captionSources.has(c.source as string))invalid(`${prefix}字幕来源`);
  if(c.sentenceVersion!==undefined&&c.sentenceVersion!==1)invalid(`${prefix}断句版本`);
  if(c.timingAdjusted!==undefined&&typeof c.timingAdjusted!=='boolean')invalid(original?'原始同步标记':'手动同步标记');
  if(c.userOffset!==undefined)number(c.userOffset,original?'原始偏移量':'同步偏移量',-864000,864000);
  if(c.imported!==undefined&&typeof c.imported!=='boolean')invalid(original?'原始导入标记':'导入字幕标记');
  if(c.sourceTiming!==undefined)validateSourceTiming(c.sourceTiming);
  if(c.words!==undefined){
    validateWords(c.words);
    if(!original&&joinCaptionWords(c.words as Caption['words'] & {})!==c.text)invalid('逐词文本与字幕对应');
  }
}
function validateCaption(value:unknown):asserts value is Caption {
  const caption=object(value,'字幕');string(caption.id,'字幕标识',256,false);
  validateCaptionFields(caption,false);
  if(caption.original!==undefined)validateCaptionFields(object(caption.original,'原始字幕'),true);
  for(const flag of ['needsReview','audioChecked','pendingOrganization'])if(caption[flag]!==undefined&&typeof caption[flag]!=='boolean')invalid('字幕复核状态');
  if(caption.translationStale!==undefined&&typeof caption.translationStale!=='boolean')invalid('翻译状态');
}
function validateProgress(value:unknown):asserts value is VideoProgress & Record<string,unknown> {
  const v=object(value,'播放进度');videoId(v.id);
  number(v.position,'播放进度');number(v.speed,'播放速度',0.1,16);number(v.updatedAt,'更新时间');
  if(!['both','english','chinese','hidden'].includes(v.subtitleMode as string))invalid('字幕显示方式');
}
export function validateVideo(value:unknown):asserts value is VideoRecord {
  const v=object(value,'视频');videoId(v.id);videoUrl(v.url,v.id);string(v.title,'视频标题',4096);
  if(!Array.isArray(v.captions)||v.captions.length>100000)invalid('字幕列表');
  v.captions.forEach(validateCaption);
  if(new Set(v.captions.map(c=>c.id)).size!==v.captions.length)invalid('重复字幕标识');
  validateProgress(v);
  if(v.captionSourceComplete!==undefined&&typeof v.captionSourceComplete!=='boolean')invalid('字幕来源完整状态');
  if(v.captionPreparedUntil!==undefined)number(v.captionPreparedUntil,'字幕已准备时间');
  if(v.captionLanguage!==undefined&&!['en','ja'].includes(v.captionLanguage as string))invalid('字幕语言');
  if(v.captionStatus!==undefined&&!['translating','ready'].includes(v.captionStatus as string))invalid('字幕生成状态');
  if(v.captionPipelineVersion!==undefined&&v.captionPipelineVersion!==2)invalid('字幕处理版本');
  if(v.captionRevisionId!==undefined)string(v.captionRevisionId,'字幕版本标识',128,false);
  if(v.hasCaptionRollback!==undefined&&typeof v.hasCaptionRollback!=='boolean')invalid('字幕回退标记');
  if(v.lastCaptionSync!==undefined){const sync=object(v.lastCaptionSync,'最近同步');string(sync.id,'同步标识',128,false);number(sync.createdAt,'同步时间');if(!Array.isArray(sync.captionIds)||!sync.captionIds.length||sync.captionIds.length>100000)invalid('同步范围');for(const id of sync.captionIds)string(id,'同步字幕标识',256,false);if(new Set(sync.captionIds).size!==sync.captionIds.length)invalid('重复同步字幕');}
}
function validateSentence(value:unknown):asserts value is SavedSentence {
  const s=object(value,'收藏');string(s.id,'收藏标识',512,false);videoId(s.videoId);videoUrl(s.url,s.videoId);string(s.videoTitle,'收藏标题',4096);validateCaption(s.caption);
  if(!['new','learning','known'].includes(s.familiarity as string))invalid('熟悉程度');number(s.createdAt,'收藏时间');
}
function validateRecording(value:unknown):asserts value is Recording {
  const r=object(value,'录音');recordingId(r.id);videoId(r.videoId);string(r.captionId,'录音对应字幕',256,false);number(r.createdAt,'录音时间');number(r.duration,'录音时长',0,24*3600);
  string(r.mimeType,'录音格式',128,false);
  if(!/^audio\/(?:webm|ogg|wav|wave|x-wav|mp4|mpeg)(?:;\s*codecs=[a-zA-Z0-9.,_" -]+)?$/.test(r.mimeType))invalid('录音格式');
}
const modelSettingFields=['apiBaseUrl','apiKey','chatModel','transcriptionModel','transcriptionProvider','transcriptionBaseUrl','transcriptionApiKey','transcriptionProtocol'];
const optionalModelFields=new Set(['transcriptionBaseUrl','transcriptionApiKey','transcriptionProtocol']);
function validateModelPanel(value:unknown){
  const panel=object(value,'厂商配置'),providers=object(panel.providers,'模型厂商');
  if(typeof panel.thinking!=='boolean'||typeof panel.refinement!=='boolean'||!['fast','polished'].includes(panel.translationMode as string))invalid('模型偏好');
  if(Object.keys(providers).length>50)invalid('模型厂商数量');
  for(const [id,entry] of Object.entries(providers)){
    if(!/^[a-z][a-z0-9-]{0,49}$/.test(id))invalid('模型厂商标识');
    const connection=object(entry,'模型连接');
    string(connection.apiKey,'厂商密钥',16384);
    string(connection.baseUrl,'厂商接口',4096,false);
    string(connection.model,'厂商模型',4096);
    if(!['openai','exact','anthropic'].includes(connection.apiStyle as string))invalid('接口类型');
  }
  const known=(id:unknown)=>typeof id==='string'&&Object.hasOwn(providers,id);
  if(panel.defaultID!==undefined&&!known(panel.defaultID))invalid('默认厂商');
  for(const item of [panel.questions,panel.subtitles]){
    if(item===undefined)continue;
    const selection=object(item,'任务模型');
    if(!known(selection.providerID))invalid('任务厂商');
    string(selection.model,'任务模型名称',4096,false);
  }
}
function validateModelSettings(s:Record<string,unknown>):void {
  if(s.modelPanel!==undefined)validateModelPanel(s.modelPanel);
  if(s.speechServices!==undefined){
    const entries=Object.entries(object(s.speechServices,'语音服务'));
    if(entries.length>20)invalid('语音服务数量');
    for(const [id,entry] of entries){
      const service=object(entry,'语音服务');
      if(!/^[a-z][a-z0-9-]{0,39}$/.test(id)||!isSpeechProtocol(service.protocol)||typeof service.reuse!=='boolean')invalid('语音服务类型');
      string(service.baseUrl,'语音服务地址',4096);
      string(service.apiKey,'语音服务密钥',16384);
      string(service.model,'语音服务模型',4096);
    }
  }
  for(const key of modelSettingFields){
    if(s[key]===undefined&&optionalModelFields.has(key))continue;
    string(s[key],`设置 ${key}`,key==='apiKey'||key==='transcriptionApiKey'?16384:4096);
  }
  if(!['local','api'].includes(s.transcriptionProvider as string))invalid('语音识别服务');
  if(s.transcriptionProtocol!==undefined&&!isSpeechProtocol(s.transcriptionProtocol))invalid('语音识别协议');
  for(const key of ['reuseTextServiceForASR','fallbackToLocalASR'])if(s[key]!==undefined&&typeof s[key]!=='boolean')invalid(`设置 ${key}`);
}
function validateProfileName(value:unknown):void {
  const profile=object(value,'模型配置');
  string(profile.id,'模型配置标识',80,false);string(profile.name,'模型配置名称',80,false);
}
function validateSettings(value:unknown):asserts value is AppSettings {
  const s=object(value,'设置');
  validateModelSettings(s);
  for(const key of ['whisperModel','ytDlpPath','ffmpegPath','whisperPath','proxyUrl'])string(s[key],`设置 ${key}`,4096);
  if(s.speechVoiceId!==undefined)string(s.speechVoiceId,'朗读声音',300);
  if(s.activeModelProfile!==undefined)validateProfileName(s.activeModelProfile);
  if(s.modelProfiles!==undefined){
    if(!Array.isArray(s.modelProfiles)||s.modelProfiles.length>=maxModelProfiles)invalid('模型配置列表');
    for(const profile of s.modelProfiles){validateProfileName(profile);validateModelSettings(object(profile,'模型配置'));}
    const active=(s.activeModelProfile as AppSettings['activeModelProfile'])?.id??'default';
    unique([{id:active},...s.modelProfiles as ModelProfile[]],'重复模型配置标识');
  }
}
function clone<T>(value:T):T {return structuredClone(value);}
function unique<T extends {id:string}>(items:T[],label:string){if(new Set(items.map(x=>x.id)).size!==items.length)invalid(label);}

export function atomicWrite(path:string,contents:string|Uint8Array):void {
  const temporary=`${path}.${randomUUID()}.tmp`;
  let descriptor:number|undefined;
  try{
    descriptor=openSync(temporary,'wx',0o600);writeFileSync(descriptor,contents);fsyncSync(descriptor);closeSync(descriptor);descriptor=undefined;renameSync(temporary,path);
  }catch(error){if(descriptor!==undefined)closeSync(descriptor);try{unlinkSync(temporary);}catch{}throw error;}
}

export class LocalStore {
  private readonly statePath:string;
  private readonly recordingDirectory:string;
  private state:AppSnapshot;
  constructor(directory:string,private readonly secretCodec?:SecretCodec){
    const base=resolve(directory);mkdirSync(base,{recursive:true,mode:0o700});
    this.statePath=join(base,'state.json');this.recordingDirectory=join(base,'recordings');
    mkdirSync(this.recordingDirectory,{recursive:true,mode:0o700});
    this.state={videos:[],saved:[],recordings:[],settings:{...DEFAULT_SETTINGS,reuseTextServiceForASR:false}};
    if(existsSync(this.statePath))this.state=this.readState();
  }
  private readState():AppSnapshot {
    try{
      if(statSync(this.statePath).size>MAX_STATE_BYTES)throw new Error('学习记录文件过大');
      const raw=object(JSON.parse(readFileSync(this.statePath,'utf8')),'学习记录');
      if(raw.schemaVersion!==undefined&&raw.schemaVersion!==1)throw new Error('此版本不支持该学习记录格式');
      const arrays:['videos'|'saved'|'recordings',(value:unknown)=>void][]=[['videos',validateVideo],['saved',validateSentence],['recordings',validateRecording]];
      for(const [name,validate] of arrays){
        if(raw[name]===undefined)raw[name]=[];
        if(!Array.isArray(raw[name]))invalid(name);
        (raw[name] as unknown[]).forEach(validate);unique(raw[name] as {id:string}[],`重复${name}标识`);
      }
      const savedSettings=raw.settings===undefined?{}:object(raw.settings,'设置');
      const {modelProfiles,...storedMain}=savedSettings;
      const decrypted=this.decodeCredentials(storedMain);
      const settings={...DEFAULT_SETTINGS,...decrypted} as AppSettings;
      // Older records inherited the text credentials when the speech URL was blank.
      if(settings.reuseTextServiceForASR===undefined)settings.reuseTextServiceForASR=!settings.transcriptionBaseUrl?.trim();
      if(modelProfiles!==undefined){
        if(!Array.isArray(modelProfiles)||modelProfiles.length>=maxModelProfiles)invalid('模型配置列表');
        settings.modelProfiles=modelProfiles.map(profile=>this.decodeCredentials(object(profile,'模型配置')) as unknown as ModelProfile);
      }
      validateSettings(settings);
      return {videos:raw.videos as VideoRecord[],saved:raw.saved as SavedSentence[],recordings:raw.recordings as Recording[],settings};
    }catch(error){
      const detail=error instanceof SyntaxError?'文件内容不完整':error instanceof Error?error.message:'读取失败';
      throw new Error(`学习记录读取失败，原文件已保留，请勿删除：${detail}`);
    }
  }
  private decodeCredentials(raw:Record<string,unknown>){
    const {apiKey,transcriptionApiKey,modelPanel,encryptedApiKey,encryptedTranscriptionApiKey,encryptedModelPanel,speechServices,encryptedSpeechServices,...rest}=raw;
    // Preserve the original record if it was written with unencrypted credentials.
    if((apiKey!==undefined&&apiKey!=='')||(transcriptionApiKey!==undefined&&transcriptionApiKey!==''))throw new Error('旧学习记录含未加密密钥，请先迁移配置');
    if(modelPanel!==undefined||speechServices!==undefined)throw new Error('模型厂商配置未加密');
    const decrypt=(value:unknown,label:string,limit=65536)=>{
      if(value===undefined)return '';
      string(value,label,limit,false);
      if(!this.secretCodec)throw new Error('无法解锁已保存的模型密钥');
      return this.secretCodec.decrypt(value);
    };
    const panel=encryptedModelPanel===undefined?{}:{modelPanel:JSON.parse(decrypt(encryptedModelPanel,'加密厂商配置',MAX_STATE_BYTES))};
    const speech=encryptedSpeechServices===undefined?{}:{speechServices:JSON.parse(decrypt(encryptedSpeechServices,'加密语音服务配置',MAX_STATE_BYTES))};
    return {...rest,...panel,...speech,apiKey:decrypt(encryptedApiKey,'加密密钥'),transcriptionApiKey:decrypt(encryptedTranscriptionApiKey,'加密语音识别密钥')};
  }
  private encodeCredentials<T extends Pick<ModelSettings,PrivateFields>>(value:T){
    const {apiKey,transcriptionApiKey,modelPanel,speechServices,...rest}=value;
    const encrypt=(secret:string,label:string)=>{
      if(!this.secretCodec)throw new Error(`系统密钥保护暂不可用，无法安全保存${label}。原设置已保留。`);
      const encrypted=this.secretCodec.encrypt(secret);
      if(!encrypted||encrypted===secret)throw new Error('系统密钥保护失败，原设置已保留。');
      return encrypted;
    };
    return {...rest,...(apiKey?{encryptedApiKey:encrypt(apiKey,'模型密钥')}:{}) ,...(transcriptionApiKey?{encryptedTranscriptionApiKey:encrypt(transcriptionApiKey,'语音识别密钥')}:{}),
      ...(speechServices?{encryptedSpeechServices:encrypt(JSON.stringify(speechServices),'语音服务配置')}:{}),
      ...(modelPanel?{encryptedModelPanel:encrypt(JSON.stringify(modelPanel),'厂商配置')}:{})};
  }
  private commit(next:AppSnapshot):void {
    const {modelProfiles,...active}=next.settings;
    const settings:DiskSettings={...this.encodeCredentials(active),...(modelProfiles?{modelProfiles:modelProfiles.map(profile=>this.encodeCredentials(profile))}:{})};
    const disk:DiskState={schemaVersion:1,videos:next.videos,saved:next.saved,recordings:next.recordings,settings};
    const data=JSON.stringify(disk);
    if(Buffer.byteLength(data)>MAX_STATE_BYTES)throw new Error('学习记录已超过本地存储文件上限。');
    atomicWrite(this.statePath,data);this.state=next;
  }
  snapshot():AppSnapshot{return clone(this.state);}
  getSettings():AppSettings{return clone(this.state.settings);}
  getVideo(id:string,includeCaption?:(caption:Readonly<Caption>)=>boolean):VideoRecord|undefined{
    videoId(id);
    const value=this.state.videos.find(v=>v.id===id);
    if(!value)return undefined;
    return clone(includeCaption?{...value,captions:value.captions.filter(includeCaption)}:value);
  }
  recordedCaptionIds(id:string):Set<string>{
    return new Set(this.state.recordings.filter(r=>r.videoId===id).map(r=>r.captionId));
  }
  saveSettings(settings:AppSettings):void {validateSettings(settings);this.commit({...this.state,settings:clone(settings)});}
  saveVideo(video:VideoRecord):void {validateVideo(video);const videos=this.state.videos.filter(v=>v.id!==video.id);videos.push(clone(video));this.commit({...this.state,videos});}
  saveVideoProgress(value:unknown):void {
    validateProgress(value);
    const {id,position,speed,subtitleMode,updatedAt}=value;
    const index=this.state.videos.findIndex(v=>v.id===id);
    if(index<0)throw new Error('找不到要保存进度的课程。');
    const videos=this.state.videos.slice();
    videos[index]={...videos[index],position,speed,subtitleMode,updatedAt};
    this.commit({...this.state,videos});
  }
  saveSentence(sentence:SavedSentence):void {validateSentence(sentence);const saved=this.state.saved.filter(s=>s.id!==sentence.id);saved.push(clone(sentence));this.commit({...this.state,saved});}
  removeSentence(id:string):void {string(id,'收藏标识',512,false);this.commit({...this.state,saved:this.state.saved.filter(s=>s.id!==id)});}
  private audioPath(id:string):string {recordingId(id);return join(this.recordingDirectory,`${id}.audio`);}
  saveRecording(recording:Recording,bytes:Uint8Array):void {
    validateRecording(recording);
    if(!(bytes instanceof Uint8Array)||bytes.byteLength===0||bytes.byteLength>MAX_RECORDING_BYTES)throw new Error('录音内容为空或超过 20 MB，请缩短录音后重试。');
    if(this.state.recordings.some(r=>r.id===recording.id))throw new Error('此录音标识已存在，请为新录音使用新的标识。');
    const path=this.audioPath(recording.id);
    if(existsSync(path))throw new Error('此录音文件已存在，请为新录音使用新的标识。');
    atomicWrite(path,bytes);
    try{this.commit({...this.state,recordings:[...this.state.recordings,clone(recording)]});}catch(error){try{unlinkSync(path);}catch{}throw error;}
  }
  readRecording(id:string):Uint8Array {
    const path=this.audioPath(id);
    if(!this.state.recordings.some(r=>r.id===id))throw new Error('找不到这段录音。');
    if(!existsSync(path))throw new Error('录音文件已不存在，其他学习记录仍然保留。');
    if(statSync(path).size>MAX_RECORDING_BYTES)throw new Error('录音文件超过允许的大小。');
    return new Uint8Array(readFileSync(path));
  }
  removeRecording(id:string):void {
    const path=this.audioPath(id);this.commit({...this.state,recordings:this.state.recordings.filter(r=>r.id!==id)});
    if(existsSync(path))unlinkSync(path);
  }
}

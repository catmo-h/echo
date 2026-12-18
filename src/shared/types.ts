export type SubtitleMode = 'both' | 'english' | 'chinese' | 'hidden';
export type PracticeMode = 'watch' | 'dictation' | 'shadow' | 'review';
export type VideoProvider = 'youtube' | 'bilibili' | 'tencent';
export type CaptionSource = 'youtube' | 'bilibili' | 'tencent' | 'automatic' | 'manual';
export interface ChromeProfile { id:string; name:string; isDefault:boolean; }
export interface ChromeLoginResult { imported:number; skipped:number; status:string; }
export interface ResolvedVideoMetadata { videoId:string; url:string; title:string; duration?:number; cid?:string; }
export interface CaptionWord { heardMark?:string; needsReview?:boolean; text:string; start:number; end:number; estimated?:boolean; endEstimated?:boolean; joinLeft?:boolean; cueId?:string; }
export interface CaptionSourceTiming { start:number; end:number; words?:CaptionWord[]; }
export interface CaptionOriginal { text:string; translation:string; start:number; end:number; source?:CaptionSource; words?:CaptionWord[]; sentenceVersion?:1; timingAdjusted?:boolean; userOffset?:number; sourceTiming?:CaptionSourceTiming; imported?:boolean; }
export interface Caption { needsReview?:boolean; audioChecked?:boolean; pendingOrganization?:boolean; words?:CaptionWord[]; sentenceVersion?:1; timingAdjusted?:boolean; userOffset?:number; sourceTiming?:CaptionSourceTiming; imported?:boolean; id:string; start:number; end:number; text:string; translation:string; source:CaptionSource; original?:CaptionOriginal; translationStale?:boolean; }
export interface CaptionSyncRequest { snapshotToken:string; captionIds:string[]; anchorCaptionId:string; targetTime:number; expected:Caption[]; duration?:number; }
export interface VideoRecord { captionSourceComplete?:boolean; captionPreparedUntil?:number; captionLanguage?:'en'|'ja'; captionPipelineVersion?:2; captionRevisionId?:string; hasCaptionRollback?:boolean; lastCaptionSync?:{id:string;captionIds:string[];createdAt:number}; captionStatus?:'translating'|'ready'; id:string; url:string; title:string; captions:Caption[]; position:number; speed:number; subtitleMode:SubtitleMode; updatedAt:number; }
export type VideoProgress = Pick<VideoRecord,'id'|'position'|'speed'|'subtitleMode'|'updatedAt'>;
export interface SavedSentence { id:string; videoId:string; videoTitle:string; url:string; caption:Caption; familiarity:'new'|'learning'|'known'; createdAt:number; }
export interface Recording { id:string; videoId:string; captionId:string; createdAt:number; mimeType:string; duration:number; }
export type TextAPI = 'openai' | 'exact' | 'anthropic';
export interface ModelConnection { baseUrl:string; apiKey:string; model:string; apiStyle?:TextAPI; }
export interface ModelChoice { providerID:string; model:string; }
export interface ModelPanelData {
 providers:Record<string,Required<ModelConnection>>;
 defaultID?:string; questions?:ModelChoice; subtitles?:ModelChoice;
 thinking:boolean; translationMode:'fast'|'polished'; refinement:boolean;
}
export interface TextModelSettings {
 apiBaseUrl:string; apiKey:string; chatModel:string;
 modelPanel?:ModelPanelData;
}
export const speechProtocols = ['openai', 'gemini', 'dashscope', 'volcengine', 'deepgram'] as const;
export type SpeechProtocol = typeof speechProtocols[number];
export function isSpeechProtocol(value: unknown): value is SpeechProtocol {
 return speechProtocols.some(protocol => protocol === value);
}
export interface SpeechService {
 protocol: SpeechProtocol; baseUrl: string; apiKey: string; model: string; reuse: boolean;
}
export interface ModelSettings extends TextModelSettings {
 speechServices?: Record<string, SpeechService>;
 transcriptionProvider:'local'|'api'; transcriptionModel:string;
 transcriptionProtocol?:SpeechProtocol; transcriptionBaseUrl?:string; transcriptionApiKey?:string;
 reuseTextServiceForASR?:boolean; fallbackToLocalASR?:boolean;
}
export interface ModelProfileName { id:string; name:string; }
export interface ModelProfile extends ModelProfileName, ModelSettings {}
export interface AppSettings extends ModelSettings {
 modelProfiles?:ModelProfile[]; activeModelProfile?:ModelProfileName;
 speechVoiceId?:string; whisperModel:string; ytDlpPath:string; ffmpegPath:string; whisperPath:string; proxyUrl:string;
}
export type LocalModelDetection = { provider:'Magpie'|'Claude 代理'; port:number; baseUrl:string; apiKey:string };
export type ModelProbeResult = { latencyMs:number };
export interface AppSnapshot { videos:VideoRecord[]; saved:SavedSentence[]; recordings:Recording[]; settings:AppSettings; }
export interface PlayerState { videoId:string|null; url:string; title:string; time:number; duration:number; paused:boolean; rate:number; ready:boolean; provider?:VideoProvider; cid?:string; loading?:boolean; seekToken?:string; boundaryReached?:boolean; error?:string; }
export interface FullscreenCaption { videoId:string; original:string; translation:string; mode:SubtitleMode; }
export interface FullscreenState { active:boolean; mode?:SubtitleMode; action?:'replay'; }
export interface BrowserBounds { x:number;y:number;width:number;height:number;visible:boolean;clip?:{x:number;y:number;width:number;height:number}; }
export interface SeekReceipt { seekToken:string; time:number; paused:boolean; boundaryReached?:boolean; }
export type PlayerCommand = {type:'play';clearStop?:boolean}|{type:'pause';clearStop?:boolean;cancelSeek?:boolean}|{type:'seek';time:number;play?:boolean;stopAt?:number}|{type:'rate';rate:number};
export interface CaptionTrack { baseUrl:string; languageCode:string; name?:string; kind?:string; provider?:VideoProvider; videoId?:string; cid?:string; format?:'json3'|'bilibili-json'|'vtt'|'srt'; }
export type MediaFailure = 'component'|'network'|'login'|'restricted'|'rateLimit'|'unavailable'|'other';
export interface CaptionJob { id:string; videoId:string; status:'running'|'complete'|'error'|'cancelled'; stage:string; progress?:number; error?:string; failure?:MediaFailure; }
export interface DictionaryPronunciation { accent:'uk'|'us'; url:string; source:string; }
export interface LookupResult { term:string; meaning:string; explanation?:string; }
export interface Explanation { translation:string; explanation:string; }
export interface Dependencies { ytDlp:boolean;ffmpeg:boolean;whisper:boolean;details:string[]; }
export type MediaUpdateAction = 'auto'|'check'|'status'|'install';
export interface MediaUpdateStatus {
 state:'idle'|'checking'|'available'|'current'|'installing'|'failed'|'recovered'|'custom';
 currentVersion:string;
 latestVersion?:string;
 message?:string;
 updated?:boolean;
}
export interface SpeechVoice { id:string; name:string; language:string; }
export interface SpeechRequest { requestId:string; text:string; voiceId?:string; }
export interface SpeechState { requestId:string; status:'speaking'|'finished'|'cancelled'|'error'; error?:string; }
export interface TingjuBridge {
 listSpeechVoices():Promise<SpeechVoice[]>;
 speak(request:SpeechRequest):Promise<void>;
 stopSpeech():Promise<void>;
 onSpeech(callback:(state:SpeechState)=>void):()=>void;
 snapshot():Promise<AppSnapshot>;
 navigate(urlOrQuery:string,provider?:VideoProvider):Promise<void>;
 listChromeProfiles():Promise<ChromeProfile[]>;
 importChromeLogin(options:{provider:VideoProvider;profileId?:string}):Promise<ChromeLoginResult>;
 browserBack():Promise<void>;
 setBrowserBounds(bounds:BrowserBounds):Promise<void>;
 setViewMode(mode:'browse'|'learn'):Promise<void>;
 setFullscreen(enabled:boolean):Promise<void>;
 setFullscreenCaption(caption:FullscreenCaption|null):Promise<void>;
 onFullscreen(callback:(state:FullscreenState)=>void):()=>void;
 player(command:PlayerCommand,videoId?:string):Promise<SeekReceipt|void>;
 onPlayer(callback:(state:PlayerState)=>void):()=>void;
 onJob(callback:(job:CaptionJob)=>void):()=>void;
 onVideo(callback:(video:VideoRecord)=>void):()=>void;
 prepareVideo(videoId:string,force?:boolean):Promise<VideoRecord>;
 continueTranslation(videoId:string):Promise<VideoRecord>;
 organizeCaptions(videoId:string):Promise<VideoRecord>;
 rollbackCaptions(videoId:string):Promise<VideoRecord>;
 resyncCaptions(videoId:string,request:CaptionSyncRequest):Promise<VideoRecord>;
 undoCaptionSync(videoId:string,revisionId:string):Promise<VideoRecord>;
 cancelJob():Promise<void>;
 saveVideo(video:VideoRecord):Promise<VideoRecord|void>;
 saveVideo(progress:VideoProgress,mode:'progress'):Promise<VideoRecord|void>;
 saveSentence(sentence:SavedSentence):Promise<void>;
 removeSentence(id:string):Promise<void>;
 saveSettings(settings:AppSettings):Promise<void>;
 openModelSettings?(input:TextModelSettings):Promise<TextModelSettings|null>;
 importLocalProvider():Promise<AppSettings>;
 detectLocalProvider():Promise<LocalModelDetection>;
 listModels(connection:Omit<ModelConnection,'model'>):Promise<string[]>;
 testTextModel(connection:ModelConnection):Promise<ModelProbeResult>;
 testSpeechModel(connection:ModelConnection,protocol:SpeechProtocol):Promise<ModelProbeResult>;
 exportModelProfiles(content:string):Promise<boolean>;
 importModelProfiles():Promise<string|null>;
 dictionaryAccent?:'us'|'uk';
 setDictionaryAccent?(accent:'us'|'uk'):Promise<void>;
 dictionaryPronunciations(term:string):Promise<DictionaryPronunciation[]>;
 lookup(term:string,caption:Caption,context:string):Promise<LookupResult>;
 explain(caption:Caption,context:string):Promise<Explanation>;
 translate(text:string,context?:string):Promise<string>;
 saveRecording(recording:Recording,bytes:Uint8Array):Promise<void>;
 readRecording(id:string):Promise<Uint8Array>;
 removeRecording(id:string):Promise<void>;
 dependencies():Promise<Dependencies>;
 mediaUpdate(action:MediaUpdateAction):Promise<MediaUpdateStatus>;
 importCaptions(videoId:string):Promise<VideoRecord|null>;
}
declare global {interface Window {tingju:TingjuBridge;}}

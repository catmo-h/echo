import type { SpeechRequest, SpeechState } from '../shared/types';

export interface SpeechContext { videoId:string|null; playerVideoId:string|null; page:string; recording:boolean; }
export interface SpeechView { requestId:string|null; text:string; phase:'idle'|'preparing'|'speaking'; error:string; }
interface SpeechOptions {
  context:()=>SpeechContext;
  bridge:()=>{speak:(request:SpeechRequest)=>Promise<void>;stopSpeech:()=>Promise<void>};
  pauseVideo:()=>Promise<void>;
  pauseRecordings:()=>void;
  changed:(view:SpeechView)=>void;
  id:()=>string;
}

/** One pronunciation at a time. Cancellation also invalidates a pending pause,
 * so a late playback reply cannot pronounce a word from an abandoned lesson. */
export class SpeechSession {
  private current:{id:string;videoId:string;text:string}|null=null;
  private queue:Promise<void>=Promise.resolve();
  private view:SpeechView={requestId:null,text:'',phase:'idle',error:''};
  constructor(private options:SpeechOptions){}
  private publish(patch:Partial<SpeechView>){this.view={...this.view,...patch};this.options.changed(this.view);}
  private enqueue(action:()=>Promise<void>){const task=this.queue.then(action);this.queue=task.catch(()=>{});return task;}
  private valid(request:NonNullable<SpeechSession['current']>){
    const c=this.options.context();
    return this.current===request&&!c.recording&&c.page==='learn'&&c.videoId===request.videoId&&c.playerVideoId===request.videoId;
  }
  async speak(text:string,voiceId?:string):Promise<void>{
    const c=this.options.context(),value=text.trim();
    if(c.recording){this.publish({error:'请先停止录音，再听发音。'});return;}
    if(!value||value.length>4000){this.publish({error:'请选择 4,000 字符以内的单词或句子。'});return;}
    if(c.page!=='learn'||!c.videoId||c.playerVideoId!==c.videoId){this.publish({error:'请等待当前视频就绪后再听发音。'});return;}
    const request={id:this.options.id(),videoId:c.videoId,text:value};this.current=request;
    this.publish({requestId:request.id,text:value,phase:'preparing',error:''});
    this.options.pauseRecordings();
    try{
      await Promise.all([this.enqueue(()=>this.options.bridge().stopSpeech()),this.options.pauseVideo()]);
      if(!this.valid(request))return;
      await this.enqueue(async()=>{if(this.valid(request))await this.options.bridge().speak({requestId:request.id,text:value,...(voiceId?{voiceId}:{})});});
    }catch(error){
      if(this.current!==request)return;
      this.current=null;this.publish({requestId:null,phase:'idle',error:error instanceof Error?error.message:'发音未能开始，请重试。'});
    }
  }
  stop():Promise<void>{
    this.current=null;this.publish({requestId:null,phase:'idle'});
    return this.enqueue(()=>this.options.bridge().stopSpeech());
  }
  receive(state:SpeechState){
    if(!this.current||state.requestId!==this.current.id)return;
    if(state.status==='speaking')this.publish({phase:'speaking'});
    else {this.current=null;this.publish({requestId:null,phase:'idle',error:state.status==='error'?(state.error||'朗读失败，请重试。'):''});}
  }
}

const interruptions=new Set<()=>Promise<void>>();
export function registerSpeechInterruption(stop:()=>Promise<void>){interruptions.add(stop);return ()=>{interruptions.delete(stop);};}
export async function interruptSpeech(except?:()=>Promise<void>):Promise<void>{await Promise.all([...interruptions].filter(stop=>stop!==except).map(stop=>stop()));}

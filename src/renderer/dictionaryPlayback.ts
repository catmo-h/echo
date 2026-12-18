import type { DictionaryPronunciation, SpeechState } from '../shared/types';
export interface DictionaryAudioView { entries:DictionaryPronunciation[]; accent:'uk'|'us'; loading:boolean; playing:boolean; error:string; local?:boolean; }
type AudioHandle = Pick<HTMLAudioElement,'play'|'pause'|'onended'|'onerror'>;
interface Options {
  native?:{
    speak:(text:string,accent:'uk'|'us',requestId:string)=>Promise<void>;
    stop:()=>Promise<void>;
  };
  preferred?:'uk'|'us';
  lookup:(term:string)=>Promise<DictionaryPronunciation[]>;
  audio:(url:string)=>AudioHandle;
  pause:()=>Promise<void>;
  interrupt:()=>Promise<void>;
  allowed:()=>boolean;
  changed:(view:DictionaryAudioView)=>void;
}
/** Cancelling invalidates both an in-flight dictionary fetch and a late pause. */
export class DictionaryAudioSession {
  private revision=0;
  private audio:AudioHandle|null=null;
  private view:DictionaryAudioView={entries:[],accent:'us',loading:false,playing:false,error:''};
  private term='';
  private nativeId='';
  private preferred:'uk'|'us';
  constructor(private options:Options){this.preferred=options.preferred||'us';}
  private publish(next:Partial<DictionaryAudioView>){this.view={...this.view,...next};this.options.changed(this.view);}
  private valid(id:number){return id===this.revision&&this.options.allowed();}
  stop(){
    this.revision++;
    const audio=this.audio;this.audio=null;
    if(audio){audio.onerror=audio.onended=null;audio.pause();}
    const speaking=this.nativeId;this.nativeId='';
    this.publish({loading:false,playing:false});
    return speaking?this.options.native!.stop().catch(()=>{}):Promise.resolve();
  }
  receive(state:SpeechState){
    if(state.requestId!==this.nativeId||state.status==='speaking')return;
    this.nativeId='';
    this.publish({playing:false,error:state.status==='error'?state.error||'本机朗读失败。':''});
  }
  private async local(id:number,accent:'uk'|'us',message:string){
    if(!this.valid(id))return;
    const audio=this.audio;this.audio=null;
    if(audio){audio.onerror=audio.onended=null;audio.pause();}
    if(!this.options.native||!/[a-z]/i.test(this.term)){
      this.publish({loading:false,playing:false,error:message});return;
    }
    this.nativeId=crypto.randomUUID();
    this.publish({local:true,accent,playing:true,loading:false,error:''});
    try{await this.options.native.speak(this.term,accent,this.nativeId);}
    catch(e){if(this.valid(id)){this.nativeId='';this.publish({playing:false,error:e instanceof Error?e.message:'本机朗读失败。'});}}
  }
  async load(term:string){
    this.term=term.trim();
    const stopped=this.stop(),id=this.revision;
    if(!this.valid(id))return;
    this.publish({entries:[],loading:true,error:'',local:false});
    const ready=Promise.all([stopped,this.options.interrupt(),this.options.pause()]);
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const query=/^[a-z]+(?:['’-][a-z]+)*$/i.test(this.term)?this.options.lookup(this.term):Promise.resolve([]);
      const timeout=new Promise<DictionaryPronunciation[]>(resolve=>{timer=setTimeout(()=>resolve([]),800);});
      const [entries]=await Promise.all([Promise.race([query,timeout]),ready]);
      if(!this.valid(id))return;
      this.publish({entries,loading:false});
      if(!entries.length)return this.local(id,this.preferred,'词典暂无这个词的发音。');
      await this.start(id,entries.find(e=>e.accent===this.preferred)||entries[0]);
    }catch(e){
      try{await ready;}catch{if(this.valid(id))this.publish({loading:false,error:'视频暂停失败，请重试。'});return;}
      await this.local(id,this.preferred,e instanceof Error?e.message:'词典发音读取失败。');
    }finally{clearTimeout(timer);}
  }
  async play(accent:'uk'|'us'){
    if(!this.options.allowed())return;
    const entry=this.view.entries.find(e=>e.accent===accent);
    if(!entry&&!this.options.native)return;
    this.preferred=accent;
    const stopped=this.stop(),id=this.revision;
    try{await Promise.all([stopped,this.options.interrupt(),this.options.pause()]);}
    catch{if(this.valid(id))this.publish({error:'视频暂停失败，请重试。'});return;}
    if(!this.valid(id))return;
    if(entry)await this.start(id,entry);
    else await this.local(id,accent,'词典暂无这个口音。');
  }
  private async start(id:number,entry:DictionaryPronunciation){
    this.publish({accent:entry.accent,playing:true,error:'',local:false});
    try{
      const audio=this.options.audio(entry.url);this.audio=audio;
      audio.onended=()=>{if(this.audio===audio){this.audio=null;this.publish({playing:false});}};
      audio.onerror=()=>{if(this.audio===audio)void this.local(id,entry.accent,'词典音频未能播放，请重试。');};
      try{await audio.play();}catch{if(this.audio===audio)await this.local(id,entry.accent,'词典音频未能播放，请重试。');}
    }catch{await this.local(id,entry.accent,'词典音频未能播放，请重试。');}
  }
}

import type { DictionaryPronunciation } from '../shared/types';
export interface DictionaryAudioView { entries:DictionaryPronunciation[]; accent:'uk'|'us'; loading:boolean; playing:boolean; error:string; }
type AudioHandle = Pick<HTMLAudioElement,'play'|'pause'|'onended'|'onerror'>;
interface Options {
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
  constructor(private options:Options){}
  private publish(next:Partial<DictionaryAudioView>){this.view={...this.view,...next};this.options.changed(this.view);}
  stop(){this.revision++;this.audio?.pause();this.audio=null;this.publish({loading:false,playing:false});return Promise.resolve();}
  async load(term:string){
    void this.stop();const revision=this.revision;
    this.publish({entries:[],loading:true,error:''});
    try{
      const entries=await this.options.lookup(term);
      if(revision!==this.revision)return;
      this.publish({entries,loading:false,accent:entries.some(e=>e.accent===this.view.accent)?this.view.accent:entries[0]?.accent||'us',error:entries.length?'':'词典暂无这个词的发音。'});
      if(entries.length&&this.options.allowed())await this.play(this.view.accent);
    }catch(error){if(revision===this.revision)this.publish({loading:false,error:error instanceof Error?error.message:'词典发音读取失败，请重试。'});}
  }
  async play(accent:'uk'|'us'){
    if(!this.options.allowed())return;
    const entry=this.view.entries.find(e=>e.accent===accent);if(!entry)return;
    // Invalidate any pronunciation and native voice before assigning this one.
    void this.stop();const revision=this.revision;
    this.publish({accent,playing:true,error:''});
    try{
      await Promise.all([this.options.interrupt(),this.options.pause()]);
      if(revision!==this.revision||!this.options.allowed())return;
      const audio=this.options.audio(entry.url);this.audio=audio;
      audio.onended=()=>{if(revision===this.revision){this.audio=null;this.publish({playing:false});}};
      audio.onerror=()=>{if(revision===this.revision){this.audio=null;this.publish({playing:false,error:'词典音频未能播放，请重试。'});}};
      await audio.play();
    }catch(error){if(revision===this.revision)this.publish({playing:false,error:error instanceof Error?error.message:'词典音频未能播放，请重试。'});}
  }
}

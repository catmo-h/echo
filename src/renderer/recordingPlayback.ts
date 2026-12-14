interface RecordingAudio { pause():void; play():Promise<void>; }
interface RecordingRequest {
  owner:object;
  audio:RecordingAudio;
  valid:()=>boolean;
  stopSpeech:()=>Promise<void>;
  pauseVideo:()=>Promise<void>;
}

/** An audio element's native play event fires before our async bridge replies.
 * Hold it paused until the competing sources have actually stopped. */
export class RecordingPlaybackGate {
  private current:RecordingRequest|null=null;
  private resuming=new Map<RecordingAudio,RecordingRequest>();

  interrupt(owner?:object):void {
    if(owner&&this.current?.owner!==owner)return;
    const previous=this.current;this.current=null;
    previous?.audio.pause();
  }

  async play(request:RecordingRequest):Promise<void> {
    // The resumed element emits play again. Only this exact request may bypass
    // the gate, and its context must still be current when that event arrives.
    const resuming=this.resuming.get(request.audio);
    if(resuming){
      this.resuming.delete(request.audio);
      if(this.current!==resuming||!resuming.valid()){
        request.audio.pause();
        if(this.current===resuming)this.interrupt();
      }
      return;
    }
    request.audio.pause();
    this.interrupt();
    if(!request.valid())return;
    this.current=request;
    try{
      await Promise.all([request.stopSpeech(),request.pauseVideo()]);
      if(this.current!==request)return;
      if(!request.valid()){this.interrupt();return;}
      this.resuming.set(request.audio,request);
      await request.audio.play();
    }catch(error){
      if(this.current!==request)return;
      this.interrupt();throw error;
    }finally{
      if(this.resuming.get(request.audio)===request)this.resuming.delete(request.audio);
    }
  }
}

export const recordingPlaybackGate=new RecordingPlaybackGate();
export function interruptRecordingPlayback():void { recordingPlaybackGate.interrupt(); }

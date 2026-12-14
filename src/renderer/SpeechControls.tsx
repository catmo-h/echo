import { Loader2, Square, Volume2 } from 'lucide-react';
import type { SpeechControls } from './useSpeech';

const accents:Record<string,string>={'en-US':'美式','en-GB':'英式','en-AU':'澳式','en-IE':'爱尔兰','en-IN':'印度','en-ZA':'南非'};
export function VoiceSelect({speech,disabled=false}:{speech:SpeechControls;disabled?:boolean}){
  return <label className="voice-select"><span>朗读声音</span><select aria-label="朗读声音" value={speech.voiceId} disabled={disabled||speech.loading||speech.saving||!speech.voices.length} onChange={event=>void speech.chooseVoice(event.target.value)}>
    <option value="">{speech.loading?'正在读取声音…':'默认英语声音'}</option>
    {speech.voices.map(voice=><option key={voice.id} value={voice.id}>{voice.name} · {accents[voice.language]||voice.language}</option>)}
  </select></label>;
}
export function SpeakButton({speech,text,label,disabled=false}:{speech:SpeechControls;text:string;label:string;disabled?:boolean}){
  const active=speech.view.phase!=='idle'&&speech.view.text===text.trim();
  return <button className="text-button" disabled={disabled||speech.saving||(!active&&(speech.loading||!speech.voices.length))} onClick={()=>void (active?speech.stop():speech.speak(text)).catch(()=>{})}>
    {active?(speech.view.phase==='preparing'?<Loader2 className="spin" size={15}/>:<Square size={14}/>):<Volume2 size={15}/>}{active?'停止朗读':label}
  </button>;
}

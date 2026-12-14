import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,mkdirSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';

// Real codec/sample continuity checks on generated test waveforms. No speech,
// model accuracy or platform playback claim; needs the prepared media runtime.
test('bounded audio windows preserve every decoded sample and timestamp across quiet cuts and resampler flush',()=>{
 const manifest=JSON.parse(readFileSync('.media/manifest.json','utf8'));const python=path.resolve('.media',manifest.python);
 mkdirSync('work',{recursive:true});const directory=mkdtempSync(path.resolve('work/audio-window-codec-'));
 try{
  const script=`import sys,runpy,wave,json
from pathlib import Path
import numpy as np
from faster_whisper.audio import decode_audio
windows=runpy.run_path(sys.argv[1])['audio_windows']
results=[]
for rate,channels in [(16000,1),(48000,2)]:
 t=np.arange(rate*11)/rate
 samples=(np.sin(t*2*np.pi*271)*12000).astype('<i2')
 samples[(t%2>1.45)&(t%2<1.8)]=0
 if channels==2:samples=np.stack([samples,-samples//2],axis=1).reshape(-1)
 file=Path(sys.argv[2])/('fixture-'+str(rate)+'.wav')
 with wave.open(str(file),'wb') as f:f.setnchannels(channels);f.setsampwidth(2);f.setframerate(rate);f.writeframes(samples.tobytes())
 expected=decode_audio(str(file));decoded=list(windows(str(file),seconds=2));actual=np.concatenate([a for _,a,_ in decoded])
 assert len(actual)==len(expected),(len(actual),len(expected))
 assert np.max(np.abs(actual-expected))<=1/32768+1e-7
 cursor=0
 for offset,a,duration in decoded:
  assert abs(offset-cursor/16000)<1e-9
  assert 0<len(a)<=32000 and abs(duration-11)<.001
  cursor+=len(a)
 assert any(len(a)<32000 for _,a,_ in decoded[:-1]),'quiet boundaries were not used'
 results.append(dict(rate=rate,channels=channels,samples=cursor,windows=len(decoded),maxWindowSamples=max(len(a) for _,a,_ in decoded)))
try:list(windows(str(file),seconds=0));raise AssertionError('Invalid window accepted')
except ValueError:pass
print(json.dumps(results))`;
  const run=spawnSync(python,['-I','-B','-c',script,path.resolve('scripts/transcribe-local.py'),directory],{encoding:'utf8',timeout:30000});assert.equal(run.status,0,run.stderr);assert.equal(JSON.parse(run.stdout).length,2);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('nonseekable 16 kHz PCM input is decoded incrementally without missing samples',()=>{
 const manifest=JSON.parse(readFileSync('.media/manifest.json','utf8'));const python=path.resolve('.media',manifest.python);
 const count=7*16000,pcm=Buffer.alloc(count*2);for(let i=0;i<count;i++)pcm.writeInt16LE((i%2000)-1000,i*2);
 const script=`import sys,runpy,json,numpy as np
windows=runpy.run_path(sys.argv[1])['audio_windows'];parts=list(windows('-',seconds=2));actual=np.concatenate([a for _,a,_ in parts]);expected=((np.arange(112000)%2000)-1000).astype(np.float32)/32768
assert np.array_equal(actual,expected)
assert max(len(a) for _,a,_ in parts)<=32000
print(json.dumps({'samples':len(actual),'windows':len(parts)}))`;
 const run=spawnSync(python,['-I','-B','-c',script,path.resolve('scripts/transcribe-local.py')],{input:pcm,encoding:'utf8',timeout:30000});assert.equal(run.status,0,run.stderr);assert.equal(JSON.parse(run.stdout).samples,count);
});

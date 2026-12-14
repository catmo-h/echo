import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import path from 'node:path';
import {once} from 'node:events';
import {createInterface} from 'node:readline';

test('local worker flags low-confidence Japanese characters and retains detected language metadata',()=>{
 mkdirSync(path.resolve('work'),{recursive:true});const directory=mkdtempSync(path.resolve('work/worker-protocol-fixture-')),output=path.join(directory,'transcript.json');
 try{
  // Synthetic model responses exercise the actual worker protocol; no recognition accuracy claim.
  const script=`import sys,runpy,types
from types import SimpleNamespace as N
class Model:
 def __init__(self,*args,**kwargs):pass
 def transcribe(self,audio,**kwargs):
  assert not isinstance(audio,str) and len(audio) in (64000,28000)
  assert kwargs['language'] is None
  rows=[N(start=i,end=i+1,text=text,no_speech_prob=0,avg_logprob=-.2,words=[N(start=i,end=i+1,word=text,probability=prob)]) for i,(text,prob) in enumerate([('I',.1),('hello',.1),('音',.1),('こんにちは',.9)])]
  return iter(rows[:len(audio)//16000]),N(duration=len(audio)/16000,language='ja',language_probability=.97)
sys.modules['faster_whisper']=N(WhisperModel=Model)
worker=sys.argv[1];sys.argv=[worker,'--input','synthetic.wav','--output',sys.argv[2],'--model','tiny','--language','auto','--model-dir',sys.argv[3],'--start-at',sys.argv[4]]
module=runpy.run_path(worker)
def synthetic_windows(filename):
 for offset in [0,4]:yield offset,[0]*64000,8
module['main'].__globals__['audio_windows']=synthetic_windows
module['main']()`;
  function transcribe(startAt){
   const run=spawnSync('/usr/bin/python3',['-I','-B','-c',script,path.resolve('scripts/transcribe-local.py'),output,directory,String(startAt)],{encoding:'utf8',timeout:10000});
   assert.equal(run.status,0,run.stderr);
   return JSON.parse(readFileSync(output,'utf8'));
  }
  const result=transcribe(0);
  assert.deepEqual(result.segments.map(row=>row.uncertain),[false,true,true,false,false,true,true,false]);assert.equal(result.language,'ja');assert.equal(result.languageProbability,.97);
  assert.deepEqual(result.segments.map(row=>row.start),[0,1,2,3,4,5,6,7]);assert.equal(result.segments.at(-1).words[0].end,8);assert.equal(result.duration,8);assert.deepEqual(result.languages,{ja:2});
  const resumed=transcribe(6.25);
  assert.deepEqual(resumed.segments.map(row=>row.start),[6.25]);assert.equal(resumed.segments[0].words[0].end,7.25);
  assert.equal(resumed.decodedDuration,8);assert.deepEqual(resumed.languages,{ja:1},'only the remaining samples go through the model');
 }finally{rmSync(directory,{recursive:true,force:true});}
});


test('streaming audio provides recognition windows before EOF across the first subtitle boundary',{timeout:15000},async t=>{
 const manifestPath=path.resolve('.media/manifest.json');
 if(!existsSync(manifestPath)){t.skip('Bundled audio decoder is unavailable');return;}
 const python=path.resolve('.media',JSON.parse(readFileSync(manifestPath,'utf8')).python);
 if(!existsSync(python)){t.skip('Bundled audio decoder is unavailable');return;}
 const inspect=`import json,runpy,sys
worker=runpy.run_path(sys.argv[1])
for offset,audio,_ in worker['audio_windows']('-'):
 print(json.dumps([offset,len(audio)]),flush=True)`;
 const process=spawn(python,['-I','-B','-c',inspect,path.resolve('scripts/transcribe-local.py')],{stdio:['pipe','pipe','ignore']});
 t.after(()=>{process.kill();});
 const closed=once(process,'close');
 const lines=createInterface({input:process.stdout});
 const iterator=lines[Symbol.asyncIterator]();
 // Synthetic PCM keeps the quiet-boundary detector from moving the cut.
 const seconds=190,bytesPerSecond=32000,initial=60;
 process.stdin.write(Buffer.alloc(initial*bytesPerSecond,16));
 const first=await iterator.next();
 assert.deepEqual(JSON.parse(first.value),[0,45*16000]);
 process.stdin.end(Buffer.alloc((seconds-initial)*bytesPerSecond,16));
 const rest=[];for(let row=await iterator.next();!row.done;row=await iterator.next())rest.push(JSON.parse(row.value));
 assert.deepEqual(rest,[[45,720000],[90,720000],[135,720000],[180,160000]]);
 assert.deepEqual(await closed,[0,null]);
});

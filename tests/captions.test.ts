import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,writeFile,readFile,chmod} from 'node:fs/promises';
import {watchFile,unwatchFile} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {CaptionService,isCaptionURL,isBilibiliCaptionURL,normalizeCaptionCues,parseCaptionText,transcriptionEndpoint} from '../src/main/captions';
import type {AppSettings,Caption,CaptionJob,CaptionTrack,ResolvedVideoMetadata} from '../src/shared/types';

const settings:AppSettings={apiBaseUrl:'',apiKey:'',chatModel:'',transcriptionModel:'whisper-1',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const vtt='WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nHello, world.\n\n00:00:03.000 --> 00:00:04.500\nHow are you?';
const track={baseUrl:'https://www.youtube.com/api/timedtext?v=BaW_jenozKc&lang=en',languageCode:'en'};

test('speech API resolves root and v1 bases consistently with translation settings',()=>{
 assert.equal(transcriptionEndpoint('http://127.0.0.1:3425').href,'http://127.0.0.1:3425/v1/audio/transcriptions');
 assert.equal(transcriptionEndpoint('https://api.example.test/v1/').href,'https://api.example.test/v1/audio/transcriptions');
 for(const url of ['http://api.example.test','https://api.example.test/?key=secret','https://user:password@api.example.test'])assert.throws(()=>transcriptionEndpoint(url));
});

test('VTT produces independent seekable sentences with decoded text and deterministic IDs',()=>{
 const caps=parseCaptionText(vtt);
 assert.deepEqual(caps.map(c=>[c.start,c.end,c.text]),[[1,2.5,'Hello, world.'],[3,4.5,'How are you?']]);
 assert.deepEqual(caps,parseCaptionText(vtt));
 assert.ok(caps.every(c=>c.source==='youtube'&&c.translation===''));
});

test('generic overlapping cues retain repeated words without source display evidence',()=>{
 const caps=normalizeCaptionCues([
  {start:0,end:2,text:'Today we learn'},
  {start:1,end:3,text:'we learn English.'},
  {start:4,end:6,text:'Today we learn English.'}
 ]);
 assert.deepEqual(caps.map(c=>c.text),['Today we learn','we learn English.','Today we learn English.']);
 assert.ok(caps[2].start>=4);
});

test('YouTube json3 word timestamps keep exact sentence starts',()=>{
 const json=JSON.stringify({events:[{tStartMs:1000,dDurationMs:4000,segs:[
  {utf8:'Hello ',tOffsetMs:0},{utf8:'there. ',tOffsetMs:450},{utf8:'Welcome ',tOffsetMs:1500},{utf8:'back.',tOffsetMs:2300}
 ]}]});
 const caps=parseCaptionText(json,'automatic');
 assert.equal(caps.length,2);assert.equal(caps[0].start,1);assert.equal(caps[1].start,2.5);
 assert.equal(caps[0].end,2.5);assert.equal(caps[1].text,'Welcome back.');
});

test('captions handle SRT commas, markup, entities and common abbreviations',()=>{
 const content='1\n00:00:01,250 --> 00:00:03,750\n<c>Dr. Smith</c> said &quot;hello.&quot;\n\n2\n00:00:04,000 --> 00:00:05,000\nTea &amp; coffee?';
 const caps=parseCaptionText(content);
 assert.equal(caps[0].text,'Dr. Smith said "hello."');assert.equal(caps[0].start,1.25);
 assert.equal(caps[1].text,'Tea & coffee?');
});

test('speech recognition requires time data and never treats plain output as timed subtitles',()=>{
 assert.throws(()=>parseCaptionText('{"text":"This is untimed speech."}','automatic'),/时间/);
 assert.throws(()=>parseCaptionText('null','automatic','json3'),/时间/);
 assert.throws(()=>parseCaptionText('{broken'),'JSON');
 const caps=parseCaptionText(JSON.stringify({segments:[{start:0,end:2,text:'Real speech.',words:[{start:.2,end:.6,word:'Real'},{start:.7,end:1.8,word:'speech.'}]}]}),'automatic');
 assert.equal(caps[0].start,.2);assert.equal(caps[0].end,1.8);
});

test('real Whisper zero-duration word boundaries never remove spoken words',()=>{
 const caps=parseCaptionText(JSON.stringify({segments:[{start:5.26,end:6,text:'The cool thing.',words:[
  {start:5.26,end:5.46,word:' The'},
  {start:5.46,end:5.46,word:' cool'},
  {start:5.46,end:6,word:' thing.'}
 ]}]}),'automatic');
 assert.equal(caps[0].text,'The cool thing.');
 assert.equal(caps[0].start,5.26);assert.equal(caps[0].end,6);
});

test('caption URLs reject lookalike domains, insecure schemes and non-caption endpoints',()=>{
 assert.equal(isCaptionURL(track.baseUrl),true);
 for(const url of ['http://www.youtube.com/api/timedtext','https://youtube.com.evil.test/api/timedtext','file:///tmp/subtitle.vtt','https://127.0.0.1/api/timedtext','https://www.youtube.com/watch?v=BaW_jenozKc','https://a:b@www.youtube.com/api/timedtext'])assert.equal(isCaptionURL(url),false,url);
});

test('caption job emits completion only after every sentence has a translation and removes temporary audio files',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-captions-test-'));const jobs:CaptionJob[]=[];
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=>vtt,onJob:j=>jobs.push(j),translate:async text=>text==='Hello, world.'?'你好，世界。':'你好吗？'});
  const caps=await service.prepare('BaW_jenozKc');
  assert.deepEqual(caps.map(c=>c.translation),['你好，世界。','你好吗？']);assert.equal(jobs.at(-1)?.status,'complete');assert.equal(jobs.at(-1)?.progress,1);
  assert.deepEqual(await readdir(workDir),[]);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('caption preparation passes the requested video identity to the browser adapter',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-identity-test-'));let requested='';
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async id=>{requested=id;return [track];},fetchText:async()=>vtt,onJob:()=>{},translate:async()=> '测试翻译'});
  await service.prepare('BaW_jenozKc');assert.equal(requested,'BaW_jenozKc');
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('a stale track for a different video is never fetched or translated',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-stale-track-'));let fetched=false,translated=false;
 try{
  const service=new CaptionService({workDir,mediaDir:path.join(workDir,'absent'),getSettings:()=>({...settings,ytDlpPath:path.join(workDir,'missing-yt-dlp')}),getTracks:async()=>[track],fetchText:async()=>{fetched=true;return vtt;},onJob:()=>{},translate:async()=>{translated=true;return '错误视频译文';}});
  await assert.rejects(service.prepare('fixture6745'));
  assert.equal(fetched,false);assert.equal(translated,false);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('cancel aborts an in-flight subtitle fetch and prevents translation or a false completion',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-cancel-test-'));const jobs:CaptionJob[]=[];let started!:()=>void;let translated=false;
 const ready=new Promise<void>(r=>started=r);
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:(_url,signal)=>new Promise((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(new DOMException('cancel','AbortError')),{once:true});started();}),onJob:j=>jobs.push(j),translate:async()=>{translated=true;return '不应调用';}});
  const result=service.prepare('BaW_jenozKc');await ready;service.cancel();
  await assert.rejects(result,(error:any)=>error.name==='AbortError');
  assert.equal(translated,false);assert.equal(jobs.at(-1)?.status,'cancelled');assert.equal(jobs.some(j=>j.status==='complete'),false);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('translation failure is a terminal error and never claims ready bilingual subtitles',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-failure-test-'));const jobs:CaptionJob[]=[];
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=>vtt,onJob:j=>jobs.push(j),translate:async()=>{throw new Error('翻译服务不可用');}});
  await assert.rejects(service.prepare('BaW_jenozKc'),/翻译服务不可用/);
  assert.equal(jobs.at(-1)?.status,'error');assert.equal(jobs.some(j=>j.status==='complete'),false);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('incomplete batch translation is rejected, rather than associating missing lines with the wrong sentence',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-batch-test-'));const jobs:CaptionJob[]=[];
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=>vtt,onJob:j=>jobs.push(j),translate:async()=>'',translateBatch:async()=>['只有一句']});
  await assert.rejects(service.prepare('BaW_jenozKc'),/不完整/);assert.equal(jobs.at(-1)?.status,'error');
 }finally{await rm(workDir,{recursive:true,force:true});}
});

// Sixty generated test cues ("Line 0" ... "Line 59"), three seconds apart. Test material only.
const stamp=(seconds:number)=>new Date(seconds*1000).toISOString().slice(11,23);
const longVtt='WEBVTT\n\n'+Array.from({length:60},(_,i)=>`${stamp(i*3)} --> ${stamp(i*3+2)}\nLine ${i}`).join('\n\n');
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

test('translation runs up to three batches at once and keeps every translation on its own sentence',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-concurrent-test-'));let running=0,peak=0,calls=0;
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=>longVtt,onJob:()=>{},translate:async()=>'',
   translateBatch:async texts=>{calls++;running++;peak=Math.max(peak,running);await wait(20);running--;return texts.map(text=>`译:${text}`);}});
  const caps=await service.prepare('BaW_jenozKc');
  assert.equal(caps.length,60);assert.equal(calls,5);assert.equal(peak,3);
  assert.ok(caps.every(c=>c.translation===`译:${c.text}`));
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('translation prepares the opening before later sentences even when playback was saved later',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-nearest-test-'));const firstLines:string[]=[];
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=>longVtt,onJob:()=>{},translate:async()=>'',
   translateBatch:async texts=>{firstLines.push(texts[0]);await wait(5);return texts.map(text=>`译:${text}`);}});
  const caps=await service.prepare('BaW_jenozKc');
  // A saved position never moves later translation ahead of the opening window.
  assert.deepEqual(firstLines.slice(0,3),['Line 0','Line 12','Line 24']);
  assert.ok(caps.every(c=>c.translation===`译:${c.text}`));
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('one failed translation batch ends the job and starts no further batches',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-batch-failure-test-'));const jobs:CaptionJob[]=[];let calls=0;
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[track],fetchText:async()=>longVtt,onJob:j=>jobs.push(j),translate:async()=>'',
   translateBatch:async texts=>{const call=++calls;await wait(10);if(call===2)throw new Error('翻译服务不可用');return texts.map(text=>`译:${text}`);}});
  await assert.rejects(service.prepare('BaW_jenozKc'),/翻译服务不可用/);
  // Batches that were already in flight may finish; none may start after the failure.
  const atFailure=calls;await wait(60);
  assert.equal(calls,atFailure);assert.ok(calls<5);assert.equal(jobs.at(-1)?.status,'error');assert.equal(jobs.some(j=>j.status==='complete'),false);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('cancel stops the actual spawned media process, not just the progress display',{timeout:10_000},async(t)=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'tingju-process-test-'));
 const workDir=path.join(root,'jobs'),tool=path.join(root,'media-tool'),marker=path.join(root,'started.json'),stopped=path.join(root,'stopped');
 const jobs:CaptionJob[]=[];
 // This explicit test fixture models a long audio download; it is not an ASR acceptance test.
 const script=`#!${process.execPath}\nconst fs=require('node:fs');if(process.argv.includes('--skip-download'))process.exit(0);process.on('SIGTERM',()=>{fs.writeFileSync(${JSON.stringify(stopped)},'stopped');process.exit(0)});fs.writeFileSync(${JSON.stringify(marker+'.tmp')},JSON.stringify({pid:process.pid}));fs.renameSync(${JSON.stringify(marker+'.tmp')},${JSON.stringify(marker)});setInterval(()=>{},1000);\n`;
 await writeFile(tool,script);await chmod(tool,0o755);
 const service=new CaptionService({workDir,mediaDir:path.join(root,'absent'),getSettings:()=>({...settings,ytDlpPath:tool,ffmpegPath:'/usr/bin/true',whisperPath:tool,whisperModel:path.join(root,'fixture-model')}),getTracks:async()=>[],onJob:j=>jobs.push(j),translate:async()=>''});
 // Listen before spawning, and publish readiness only after SIGTERM is handled.
 // A busy test suite may take more than two seconds to start both child processes.
 // Stat polling avoids platform filesystem-event descriptor limits on fresh CI hosts.
 const ready=new Promise<number>((resolve,reject)=>{
  watchFile(marker,{interval:20},current=>{
   if(current.size>0)readFile(marker,'utf8').then(text=>resolve(JSON.parse(text).pid)).catch(reject);
  });
 });
 const cancel=()=>service.cancel();t.signal.addEventListener('abort',cancel,{once:true});
 // Handle rejection immediately, including failures before the ready event.
 const result=service.prepare('BaW_jenozKc').then(value=>({status:'fulfilled' as const,value}),error=>({status:'rejected' as const,error}));
 try{
  const pid=await Promise.race([ready,result.then(outcome=>{throw outcome.status==='rejected'?outcome.error:new Error('media process completed before readiness');})]);
  assert.ok(pid>0,'media process starts');service.cancel();
  const outcome=await result;assert.equal(outcome.status,'rejected');
  if(outcome.status==='rejected')assert.equal(outcome.error.name,'AbortError');
  for(let i=0;i<100;i++){
   try{process.kill(pid,0);}catch{break;}
   await new Promise(r=>setTimeout(r,20));
  }
  assert.throws(()=>process.kill(pid,0));
  assert.equal(await readFile(stopped,'utf8'),'stopped');assert.equal(jobs.at(-1)?.status,'cancelled');
 }finally{service.cancel();await result;unwatchFile(marker);t.signal.removeEventListener('abort',cancel);await rm(root,{recursive:true,force:true});}
});

test('downloader prefers original VTT captions, ignores external config and preserves source',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'tingju-download-format-'));
 const tool=path.join(root,'downloader'),argsFile=path.join(root,'args.json');
 const script=`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);console.log('TJ_MANUAL:en');console.log('TJ_AUTO:NA');console.log('TJ_ID:fixture6745');console.log('TJ_REQUESTED:'+JSON.stringify({en:{url:'https://www.youtube.com/api/timedtext?v=fixture6745&lang=en',ext:'vtt'}}));fs.writeFileSync(${JSON.stringify(argsFile)},JSON.stringify(args));if(args.includes('--write-subs'))fs.writeFileSync(args[args.indexOf('-o')+1]+'.en.vtt',${JSON.stringify(vtt)});else process.exit(9);\n`;
 await writeFile(tool,script);await chmod(tool,0o755);
 try{
  const service=new CaptionService({workDir:path.join(root,'jobs'),mediaDir:path.join(root,'absent'),getSettings:()=>({...settings,ytDlpPath:tool}),getTracks:async()=>[],onJob:()=>{},translate:async()=> '真实调用的测试替身'});
  const result=await service.prepare('fixture6745');
  const args=JSON.parse(await readFile(argsFile,'utf8'));
  assert.equal(result.length,2);assert.ok(result.every(c=>c.source==='youtube'));
  assert.ok(args.includes('--ignore-config'));assert.ok(args.includes('--write-auto-subs'));assert.ok(args.includes('--no-simulate'));
  assert.equal(args[args.indexOf('--sub-format')+1],'json3/vtt/srt');
 }finally{await rm(root,{recursive:true,force:true});}
});

const biliKey='bilibili:BV59cc94a53c:p2';
const biliURL='https://www.bilibili.com/video/BV59cc94a53c/?p=2';
const biliBody=JSON.stringify({body:[{from:1,to:2.5,content:'Hello, world.'},{from:3,to:4.5,content:'How are you?'}]});
const biliMetadata=()=>new Response(JSON.stringify({code:0,data:{bvid:'BV59cc94a53c',title:'English lessons',cid:111,pages:[{page:1,cid:111,part:'First lesson',duration:57},{page:2,cid:'55293386',part:'Dislikes',duration:70}]}}));
const biliTrack:CaptionTrack={baseUrl:'https://i0.hdslb.com/bfs/subtitle/test.json?auth_key=public-track-fixture',languageCode:'en-US',provider:'bilibili',videoId:biliKey,cid:'55293386',format:'bilibili-json'};

test('Bilibili body JSON preserves timed English sentences and rejects unrelated formats',()=>{
 const result=parseCaptionText(biliBody,'bilibili','bilibili-json');
 assert.deepEqual(result.map(c=>[c.start,c.end,c.text,c.source]),[[1,2.5,'Hello, world.','bilibili'],[3,4.5,'How are you?','bilibili']]);
 assert.deepEqual(result,parseCaptionText(biliBody,'bilibili'));
 assert.throws(()=>parseCaptionText('{"events":[]}','bilibili','bilibili-json'),/时间/);
 assert.throws(()=>parseCaptionText('<i><d p="1">danmaku</d></i>','bilibili','bilibili-json'),/格式/);
 assert.deepEqual(parseCaptionText(JSON.stringify({body:[{from:'1',to:2,content:'Bad timing.'},{from:3,to:2,content:'Reversed.'}]}),'bilibili'),[]);
});

test('Bilibili caption URLs allow only HTTPS subtitle JSON paths on known CDN hosts',()=>{
 for(const url of [biliTrack.baseUrl,'https://aisubtitle.hdslb.com/bfs/ai_subtitle/prod/test.json'])assert.equal(isBilibiliCaptionURL(url),true);
 for(const url of ['http://i0.hdslb.com/bfs/subtitle/a.json','https://i0.hdslb.com.evil.test/bfs/subtitle/a.json','https://evil.hdslb.com/bfs/subtitle/a.json','https://i0.hdslb.com:8443/bfs/subtitle/a.json','https://u:p@i0.hdslb.com/bfs/subtitle/a.json','https://i0.hdslb.com/bfs/face/a.json','https://comment.bilibili.com/55293386.xml','https://i0.hdslb.com/bfs/subtitle/a.json#fragment'])assert.equal(isBilibiliCaptionURL(url),false,url);
});

test('Bilibili jobs require the selected part CID and prefer its original English track',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-bili-track-'));const metadata:ResolvedVideoMetadata[]=[],requested:string[]=[];
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,fetchImpl:async()=>biliMetadata(),getTracks:async id=>{
   assert.equal(id,biliKey);return [
    {...biliTrack,cid:'111',baseUrl:'https://i0.hdslb.com/bfs/subtitle/wrong-part.json'},
    {...biliTrack,kind:'asr',languageCode:'ai-en',baseUrl:'https://aisubtitle.hdslb.com/bfs/subtitle/auto.json'},
    {...biliTrack,languageCode:'zh-Hans',baseUrl:'https://i0.hdslb.com/bfs/subtitle/chinese.json'},
    biliTrack
   ];
  },fetchText:async url=>{requested.push(url);return biliBody;},onJob:()=>{},onMetadata:value=>metadata.push(value),translate:async()=> '测试译文'});
  const result=await service.prepare(biliKey);
  assert.deepEqual(requested,[biliTrack.baseUrl]);assert.ok(result.every(c=>c.source==='bilibili'&&c.translation==='测试译文'));
  assert.equal(metadata.length,1);assert.equal(metadata[0].videoId,biliKey);assert.equal(metadata[0].cid,'55293386');
  assert.equal(metadata[0].title,'English lessons · P2 Dislikes');assert.equal(metadata[0].url,biliURL);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('Bilibili tracks without the exact provider, video key, CID and format are never fetched',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-bili-stale-'));let fetched=false,translated=false;
 try{
  const service=new CaptionService({workDir,getSettings:()=>({...settings,ytDlpPath:path.join(workDir,'missing-tool')}),fetchImpl:async()=>biliMetadata(),getTracks:async()=>[
   {...biliTrack,provider:undefined},
   {...biliTrack,videoId:'bilibili:BV59cc94a53c:p1'},
   {...biliTrack,cid:undefined},
   {...biliTrack,cid:'111'},
   {...biliTrack,format:'json3'},
   {...biliTrack,baseUrl:'https://evil.test/bfs/subtitle/a.json'}
  ],fetchText:async()=>{fetched=true;return biliBody;},onJob:()=>{},translate:async()=>{translated=true;return '错配译文';}});
  await assert.rejects(service.prepare(biliKey));assert.equal(fetched,false);assert.equal(translated,false);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('direct public Bilibili subtitle fetch never requests or sends account cookies',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-bili-public-'));let cookieCalls=0,cdnCalls=0;
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>[biliTrack],getCookies:async()=>{cookieCalls++;return 'private-cookie';},fetchImpl:async(input,init)=>{
   const url=new URL(String(input));
   assert.equal(new Headers(init?.headers).has('Cookie'),false);
   if(url.hostname==='api.bilibili.com')return biliMetadata();
   cdnCalls++;assert.equal(url.href,biliTrack.baseUrl);assert.equal(init?.redirect,'error');return new Response(biliBody);
  },onJob:()=>{},translate:async()=> '测试译文'});
  await service.prepare(biliKey);assert.equal(cookieCalls,0);assert.equal(cdnCalls,1);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('cancelling Bilibili metadata stops before browser tracks, translation or metadata publication',async()=>{
 const workDir=await mkdtemp(path.join(os.tmpdir(),'tingju-bili-cancel-'));const jobs:CaptionJob[]=[];let started!:()=>void,tracks=0,published=0;
 const ready=new Promise<void>(resolve=>started=resolve);
 try{
  const service=new CaptionService({workDir,getSettings:()=>settings,getTracks:async()=>{tracks++;return [biliTrack];},fetchImpl:async(_input,init)=>new Promise<Response>((_resolve,reject)=>{init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});started();}),onJob:j=>jobs.push(j),onMetadata:()=>published++,translate:async()=> '不应调用'});
  const pending=service.prepare(biliKey);await ready;service.cancel();await assert.rejects(pending,(error:any)=>error.name==='AbortError');
  assert.equal(tracks,0);assert.equal(published,0);assert.equal(jobs.at(-1)?.status,'cancelled');assert.equal(jobs.some(j=>j.status==='complete'),false);
 }finally{await rm(workDir,{recursive:true,force:true});}
});

test('Bilibili SRT fallback selects only the requested part and classifies AI English correctly',async()=>{
 for(const automatic of [false,true]){
  const root=await mkdtemp(path.join(os.tmpdir(),'tingju-bili-srt-'));const tool=path.join(root,'downloader'),argsFile=path.join(root,'args.jsonl');
  const srt='1\n00:00:01,000 --> 00:00:02,500\nHello, world.\n';
  const script=`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);console.log('TJ_MANUAL:en-US, ai-en');console.log('TJ_AUTO:NA');console.log('TJ_ID:BV59cc94a53c_p2');fs.appendFileSync(${JSON.stringify(argsFile)},JSON.stringify(args)+'\\n');fs.writeFileSync(args[args.indexOf('-o')+1]+'.'+(${JSON.stringify(automatic)}?'ai-en':'en-US')+'.srt',${JSON.stringify(srt)});\n`;
  await writeFile(tool,script);await chmod(tool,0o755);
  try{
   const service=new CaptionService({workDir:path.join(root,'jobs'),getSettings:()=>({...settings,ytDlpPath:tool}),getTracks:async()=>[],fetchImpl:async()=>biliMetadata(),onJob:()=>{},translate:async()=> '测试译文'});
   const result=await service.prepare(biliKey);
   const calls=(await readFile(argsFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
   assert.equal(calls.length,1);assert.equal(result[0].source,automatic?'automatic':'bilibili');
   for(const args of calls){assert.equal(args.at(-1),biliURL);assert.ok(args.includes('--no-playlist'));assert.ok(args.includes('--ignore-config'));assert.ok(args.includes('--write-subs'));assert.ok(args.includes('--write-auto-subs'));assert.equal(args[args.indexOf('--sub-format')+1],'srt/vtt');assert.ok(!args.includes('--cookies'));}
  }finally{await rm(root,{recursive:true,force:true});}
 }
});

test('Bilibili missing-track fallback requests audio for the selected part and never claims success after download failure',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'tingju-bili-audio-')),tool=path.join(root,'downloader'),argsFile=path.join(root,'audio.json');const jobs:CaptionJob[]=[];
 const script=`#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);if(args.includes('--skip-download'))process.exit(0);fs.writeFileSync(${JSON.stringify(argsFile)},JSON.stringify(args));process.exit(17);\n`;
 await writeFile(tool,script);await chmod(tool,0o755);
 try{
  const service=new CaptionService({workDir:path.join(root,'jobs'),getSettings:()=>({...settings,ytDlpPath:tool,ffmpegPath:'/usr/bin/true',whisperPath:'/usr/bin/true',whisperModel:path.join(root,'fixture-model')}),getTracks:async()=>[],fetchImpl:async()=>biliMetadata(),onJob:j=>jobs.push(j),translate:async()=> '不应调用'});
  await assert.rejects(service.prepare(biliKey),/音频处理流程中断.*下载音频/);
  const args=JSON.parse(await readFile(argsFile,'utf8'));assert.equal(args.at(-1),biliURL);assert.equal(args[args.indexOf('-f')+1],'bestaudio/best');
  assert.ok(jobs.some(j=>j.stage==='未取得可用原文字幕，正在准备语音识别'));assert.equal(jobs.at(-1)?.status,'error');assert.equal(jobs.some(j=>j.status==='complete'),false);
 }finally{await rm(root,{recursive:true,force:true});}
});

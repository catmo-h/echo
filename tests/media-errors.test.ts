import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {DownloadDiagnostics,DownloadError} from '../src/main/media-errors';
import {CaptionService} from '../src/main/captions';
import type {AppSettings,CaptionJob,MediaFailure} from '../src/shared/types';

const videoId='BaW_jenozKc';
const settings:AppSettings={apiBaseUrl:'',apiKey:'',chatModel:'',transcriptionModel:'whisper-1',transcriptionProvider:'local',whisperModel:'tiny.en',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''};
const secret='https://media.invalid/path?signature=PRIVATE_FIXTURE';
const challenge='WARNING: [youtube] n challenge solving failed: Some formats may be missing';
const unavailable='ERROR: [youtube] This video is not available';

test('downloader diagnoses split stderr, including a final line without newline, without forwarding remote strings',()=>{
 const samples:[string,MediaFailure][]=[
  [challenge+'\n'+unavailable,'component'],
  ['TypeError: a.addOnDisposeCallback is not a function\n'+unavailable,'component'],
  ['[youtube] nsig extraction failed','component'],
  ['Sign in to confirm you’re not a bot','login'],
  ['ERROR: HTTP Error 401: Unauthorized','login'],
  ['[BiliBili] 请先登录','login'],
  ['This content is not available in your country','restricted'],
  ['Join this channel to get access to members-only content','restricted'],
  ['This video contains content blocked on copyright grounds','restricted'],
  ['[Tencent] 需要VIP会员','restricted'],
  ['HTTP Error 403: Forbidden','restricted'],
  ['<urlopen error [Errno 8] nodename nor servname provided, or not known>','network'],
  ['ProxyError: connection refused','network'],
  ['The read operation timed out','network'],
  ['[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed','network'],
  ['HTTP Error 503: Service unavailable','network'],
  ['HTTP Error 429: Too Many Requests','rateLimit'],
  [unavailable,'unavailable'],['Video unavailable','unavailable'],
  ['Exit status: 1','other'],['Requested format is not available','other'],['Video is available','other'],
 ];
 for(const [line,category] of samples){
  const diag=new DownloadDiagnostics('managed');
  for(const char of 'signed '+secret+'\r\n'+line)diag.push(char);
  const result=diag.failure('下载音频失败');
  assert.equal(result.failure,category,line);
  assert.doesNotMatch(result.message+JSON.stringify(result)+JSON.stringify(diag),/PRIVATE_FIXTURE|media\.invalid/);
 }
});

test('specific access or network errors override nonfatal compatibility warnings',()=>{
 for(const [line,expected] of [
  ['ERROR: HTTP Error 429','rateLimit'],['ERROR: Connection reset by peer','network'],
  ['ERROR: Please log in','login'],['ERROR: members-only content','restricted']
 ]){
  const diag=new DownloadDiagnostics('managed');
  diag.push(challenge+'\n'+'x'.repeat(200000)+'\r'+line+'\n'+unavailable);
  assert.equal(diag.failure('失败').failure,expected);
 }
});

// Local tool doubles only. No platform, credentials, system ffmpeg or user profile.
async function fixture(t:test.TestContext,script:string){
 const base=path.resolve('work');await mkdir(base,{recursive:true});
 const dir=await mkdtemp(path.join(base,'download fixture '));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const tool=path.join(dir,'download.cjs'),calls=path.join(dir,'calls.jsonl');
 const decoder=path.join(dir,'decoder');
 const source=`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
const subtitles=args.includes('--skip-download');
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');
${script}
`;
 await writeFile(tool,source,{mode:0o700});
 await writeFile(decoder,`#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>process.exit(2));\n`,{mode:0o700});
 await writeFile(path.join(dir,'manifest.json'),JSON.stringify({
  version:1,python:'/usr/bin/true',ffmpeg:'absent',ytDlp:tool,worker:'unused',modelDir:'models'
 }));
 const jobs:CaptionJob[]=[];
 const getDownloader=async()=>({command:process.execPath,prefix:[tool,'fixture with spaces']});
 const options={
  workDir:dir,mediaDir:dir,getTracks:async()=>[],getDownloader,
  getSettings:():AppSettings=>({...settings,ffmpegPath:decoder,whisperPath:'/usr/bin/true'}),
  onJob:(job:CaptionJob)=>jobs.push(job),translate:async()=> '受控译文'
 };
 return {options,tool,jobs,calls:async()=> (await readFile(calls,'utf8')).trim().split('\n').map(line=>JSON.parse(line) as string[])};
}

test('late player error after stdout ends beats decoder EOF and updates both the RPC error and the caption job',async t=>{
 const f=await fixture(t,`
if(subtitles)process.exit(0);
fs.closeSync(1);
setTimeout(()=>{
 if(!args.includes('--no-warnings'))console.error(${JSON.stringify(challenge)});
 console.error(${JSON.stringify(unavailable+' '+secret)});
 process.exitCode=1;
},150);
`);
 const service=new CaptionService(f.options);
 await assert.rejects(service.prepare(videoId),(e:unknown)=>{
  assert.ok(e instanceof DownloadError);
  assert.equal(e.failure,'component');
  assert.match(e.message,/组件.*更新/);
  assert.doesNotMatch(e.message,/PRIVATE_FIXTURE|https:|youtube/i);
  return true;
 });
 assert.equal(f.jobs.at(-1)?.failure,'component');
 assert.equal(f.jobs.at(-1)?.status,'error');
 assert.doesNotMatch(JSON.stringify(f.jobs),/PRIVATE_FIXTURE|https:|youtube/i);
 const [sub,audio]=await f.calls();
 for(const args of [sub,audio]){
  assert.equal(args[0],'fixture with spaces');
  assert.ok(args.includes('--ignore-config')&&!args.includes('--no-warnings'));
 }
 assert.ok(sub.includes('--write-subs')&&audio.includes('bestaudio/best'));
});

test('a specific subtitle extractor failure survives a generic second failure in the bundled streaming path',async t=>{
 const f=await fixture(t,`
console.error(subtitles?${JSON.stringify(challenge)}:${JSON.stringify(unavailable)});
process.exitCode=1;
`);
 const service=new CaptionService({...f.options,getSettings:()=>({...settings,ffmpegPath:f.options.getSettings().ffmpegPath})});
 await assert.rejects(service.prepare(videoId),/组件.*更新/);
 assert.equal(f.jobs.at(-1)?.failure,'component');
 const args=(await f.calls())[1];
 assert.equal(args[0],'fixture with spaces');
 assert.ok(args.includes('--print-to-file'));
});

test('a custom executable takes precedence and does not trigger a managed component update',async t=>{
 const f=await fixture(t,`console.error(${JSON.stringify(challenge)});process.exitCode=1;`);
 let consulted=0;
 const service=new CaptionService({...f.options,getSettings:()=>({...f.options.getSettings(),ytDlpPath:f.tool}),
  getDownloader:async()=>{consulted++;return undefined;}});
 await assert.rejects(service.prepare(videoId),/自定义.*手动更新/);
 assert.equal(consulted,0);
 assert.equal(f.jobs.at(-1)?.failure,'other');
 for(const args of await f.calls())assert.equal(args[0],'--ignore-config');
});

test('without a managed override a valid subtitle file still wins over a warning and unsuccessful subprocess exit',async t=>{
 const f=await fixture(t,`
console.log('TJ_ID:${videoId}');console.log('TJ_MANUAL:en');
console.log('TJ_REQUESTED:'+JSON.stringify({en:{url:'https://www.youtube.com/api/timedtext?v=${videoId}&lang=en',ext:'vtt'}}));
fs.writeFileSync(args[args.indexOf('-o')+1]+'.en.vtt','WEBVTT\\n\\n00:00:01.000 --> 00:00:02.000\\nTest fixture.');
console.error(${JSON.stringify(challenge)});process.exitCode=1;
`);
 const service=new CaptionService({...f.options,getDownloader:async()=>undefined});
 const rows=await service.prepare(videoId);
 assert.equal(rows[0].text,'Test fixture.');
 assert.equal(f.jobs.at(-1)?.status,'complete');
 assert.equal(f.jobs.at(-1)?.failure,undefined);
 assert.equal((await f.calls()).length,1);
});

test('nonstreaming audio receives the updated prefix and only returns the sanitized download diagnosis',async t=>{
 const f=await fixture(t,`
if(subtitles)process.exit(0);
console.error('ERROR: HTTP Error 429: Too many requests. ${secret}');
process.exitCode=1;
`);
 const service=new CaptionService({...f.options,getSettings:()=>settings});
 const oldPath=process.env.PATH;
 try{
  process.env.PATH=f.options.workDir;
  await assert.rejects(service.prepare(videoId),/频率/);
 }finally{if(oldPath==null)delete process.env.PATH;else process.env.PATH=oldPath;}
 assert.equal(f.jobs.at(-1)?.failure,'rateLimit');
 assert.doesNotMatch(JSON.stringify(f.jobs),/PRIVATE_FIXTURE|https:/);
 const args=(await f.calls())[1];
 assert.equal(args[0],'fixture with spaces');
 assert.match(args[args.indexOf('-o')+1],/audio\.%\(ext\)s/);
});

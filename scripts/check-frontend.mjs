// Deterministic UI fixture: does not establish real YouTube/Bilibili, Chrome login, AI, or microphone success.
import { chromium } from 'playwright';
import {checkSettings} from './check-settings.mjs';
import {checkMediaUpdates} from './check-media-updates.mjs';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
const qa=path.join(root,'work',process.argv.includes('--ui-build')?'ui-checks':'qa');
const build=process.argv.includes('--ui-build')?'work/ui-build':'dist/renderer';
const browser=await chromium.launch({executablePath:process.env.TINGJU_CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true,chromiumSandbox:true});
try {
const page=await browser.newPage({viewport:{width:1360,height:900},colorScheme:'light'});
const errors=[];page.on('pageerror',e=>errors.push(String(e)));
await page.route('http://127.0.0.1:51799/**',async route=>{
 const pathname=new URL(route.request().url()).pathname;
 const file=path.join(root,build,pathname==='/'?'index.html':pathname);
 try{const body=await readFile(file);await route.fulfill({status:200,body,contentType:pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html'});}catch{await route.fulfill({status:404,body:'missing'})}
});
await page.addInitScript(()=>{
 const listeners={player:[],video:[],job:[],speech:[],fullscreen:[]};window.__calls=[];
 window.Audio=class {constructor(url){this.url=url}async play(){window.__calls.push(['dictionary-play',this.url])}pause(){window.__calls.push(['dictionary-stop',this.url])}};
 window.__fullscreen=value=>listeners.fullscreen.forEach(fn=>fn(value));
 window.__micStops=0;window.__holdMic=false;
 const source=()=>({getTracks:()=>[{stop:()=>window.__micStops++}]});
 Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>window.__holdMic?new Promise(resolve=>{window.__releaseMic=()=>resolve(source())}):source()}});
 window.MediaRecorder=class {
  static isTypeSupported(){return true}
  constructor(_source,options){this.state='inactive';this.mimeType=options?.mimeType||'audio/mp4'}
  start(){this.state='recording'}
  stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['explicit microphone test fixture'],{type:this.mimeType})});this.onstop?.()}
 };

 const captions=[{id:'c1',start:0,end:6,text:'Small steps make a big difference.',translation:'小小的进步，也能带来很大的改变。',source:'youtube'},{id:'c2',start:8,end:13,text:'You can learn something new every day.',translation:'你每天都可以学到新的东西。',source:'youtube'},{id:'c3',start:15,end:20,text:'Take your time and listen carefully.',translation:'慢慢来，仔细听。',source:'youtube'}];
 const video={captionPipelineVersion:2,id:'abcdefghijk',url:'https://www.youtube.com/watch?v=abcdefghijk',title:'UI 测试素材 · Learn at your own pace',captions,position:0,speed:1,subtitleMode:'both',updatedAt:0};
 const data={videos:[video],saved:[],recordings:[],settings:{apiBaseUrl:'',apiKey:'',chatModel:'',transcriptionModel:'',transcriptionProvider:'local',reuseTextServiceForASR:false,whisperModel:'',ytDlpPath:'',ffmpegPath:'',whisperPath:'',proxyUrl:''}};
 window.__fixtureData=data;
 window.__publishVideo=value=>listeners.video.forEach(fn=>fn(structuredClone(value)));
 window.__publishJob=value=>listeners.job.forEach(fn=>fn(structuredClone(value)));
 let beforeSync=null;
 const publishSync=value=>{data.videos=[value];window.__publishVideo(value);return structuredClone(value);};
 let seekCount=0;
 let player={seekToken:'fixture-initial',videoId:'abcdefghijk',url:video.url,title:video.title,time:0,duration:120,paused:true,rate:1,ready:true};
 window.__emit=(patch)=>{player={...player,...patch};listeners.player.forEach(fn=>fn(player));};
 const listen=type=>fn=>{listeners[type].push(fn);return()=>{listeners[type]=listeners[type].filter(x=>x!==fn)}};
 window.__finishSpeech=()=>{if(window.__speechRequest){listeners.speech.forEach(fn=>fn({requestId:window.__speechRequest.requestId,status:'finished'}));window.__speechRequest=null;}};
 window.tingju={dictionaryPronunciations:async term=>{window.__calls.push(['dictionary',term]);return [{accent:'uk',url:'https://dictionary.example.test/uk.mp3',source:'Explicit dictionary test fixture'},{accent:'us',url:'https://dictionary.example.test/us.mp3',source:'Explicit dictionary test fixture'}]},setFullscreen:async active=>{window.__calls.push(['fullscreen',active]);window.__fullscreen({active});},setFullscreenCaption:async caption=>window.__calls.push(['fullscreen-caption',caption]),onFullscreen:listen('fullscreen'),listSpeechVoices:async()=>[{id:'fixture-us',name:'Samantha',language:'en-US'},{id:'fixture-gb',name:'Daniel',language:'en-GB'}],speak:async request=>{window.__calls.push(['speak',request]);window.__speechRequest=request;listeners.speech.forEach(fn=>fn({requestId:request.requestId,status:'speaking'}));},stopSpeech:async()=>{window.__calls.push(['speech-stop']);if(window.__speechRequest)listeners.speech.forEach(fn=>fn({requestId:window.__speechRequest.requestId,status:'cancelled'}));window.__speechRequest=null;},onSpeech:listen('speech'),organizeCaptions:async id=>{window.__calls.push(['organize',id]);return structuredClone(data.videos.find(item=>item.id===id)||video);},snapshot:async()=>structuredClone(data),navigate:async(value,provider)=>window.__calls.push(['navigate',value,provider]),browserBack:async()=>{},setBrowserBounds:async value=>window.__calls.push(['bounds',value]),setViewMode:async value=>window.__calls.push(['mode',value]),player:async command=>{window.__calls.push(['player',command]);if(command.type==='seek'){const seekToken='fixture-seek-'+(++seekCount);window.__emit({time:command.time,paused:command.play===false,seekToken});return {seekToken,time:command.time,paused:command.play===false};}if(command.type==='pause')window.__emit({paused:true});if(command.type==='play')window.__emit({paused:false});if(command.type==='rate')window.__emit({rate:command.rate});},onPlayer:listen('player'),onVideo:listen('video'),onJob:listen('job'),resyncCaptions:async(id,request)=>{window.__calls.push(['resync',id,request]);beforeSync=structuredClone(data.videos.find(item=>item.id===id));const delta=request.targetTime-beforeSync.captions.find(item=>item.id===request.anchorCaptionId).start;return publishSync({...beforeSync,captions:beforeSync.captions.map(item=>request.captionIds.includes(item.id)?{...item,start:item.start+delta,end:item.end+delta,timingAdjusted:true}:item),lastCaptionSync:{id:'fixture-sync-revision',captionIds:request.captionIds,createdAt:1}});},undoCaptionSync:async(id,revision)=>{window.__calls.push(['undo-sync',id,revision]);return publishSync(beforeSync);},prepareVideo:async(id,force)=>{window.__calls.push(['prepare',id,force]);return structuredClone(data.videos.find(item=>item.id===id)||video);},cancelJob:async()=>{},saveVideo:async(v,mode)=>{if(mode==='progress')data.videos=data.videos.map(record=>record.id===v.id?{...record,...v}:record);else data.videos=[v]},saveSentence:async s=>{data.saved=[s,...data.saved.filter(x=>x.id!==s.id)]},removeSentence:async id=>{data.saved=data.saved.filter(x=>x.id!==id)},saveSettings:async s=>{data.settings=s},importLocalProvider:async()=>data.settings,lookup:async term=>{if(window.__lookupFail)throw Error('测试：词义服务不可用');return {term,meaning:'测试释义',explanation:'这是前端验证数据。'};},explain:async()=>({translation:'测试翻译',explanation:'测试解释'}),translate:async()=> '测试翻译',saveRecording:async(record,bytes)=>{window.__calls.push(['recording',record,Array.from(bytes)]);data.recordings.push(record)},readRecording:async()=>new Uint8Array([1,2,3]),removeRecording:async id=>{data.recordings=data.recordings.filter(record=>record.id!==id)},importCaptions:async()=>null,listChromeProfiles:async()=>{if(window.__chromeProfilesFail)throw Error('测试：Chrome 配置无法读取。');return window.__chromeProfilesEmpty?[]:[{id:'Profile 1',name:'学习配置',isDefault:false},{id:'Default',name:'个人配置',isDefault:true}];},importChromeLogin:async options=>{window.__calls.push(['chrome-import',options]);if(window.__chromeFail)throw Error('测试：钥匙串授权未完成。');if(window.__holdChromeImport)await new Promise(resolve=>{window.__releaseChromeImport=resolve;});return {imported:2,skipped:1,status:'测试会话已导入；请在平台页面核验登录状态。'};}};
 Object.assign(window.tingju, {
  openModelSettings: async input => {
   window.__calls.push(['open-model-settings', Object.keys(input).sort()]);
   return window.__panelPatch || null;
  },
  dependencies:async()=>{window.__calls.push(['dependencies']);return {ytDlp:true,ffmpeg:true,whisper:true,details:[]};},
  testSpeechModel:async(config,protocol)=>{
    window.__calls.push(['test-speech-model',config.baseUrl,config.model,protocol]);
    if(window.__holdProbe)await new Promise(resolve=>{window.__releaseProbe=resolve;});
    return {latencyMs:524};
  },
 });
 if(location.search==='?updates'){
   window.__mediaResult={state:'available',currentVersion:'2026.10.26',latestVersion:'2026.12.12'};
   window.tingju.mediaUpdate=async action=>{
    window.__calls.push(['mediaUpdate',action]);
    if(window.__holdMedia)await new Promise(resolve=>{window.__releaseMedia=resolve;});
    return structuredClone(window.__mediaResult);
   };
 }
});
await page.goto('http://127.0.0.1:51799/');
await page.waitForTimeout(100);
await page.getByRole('button',{name:'Bilibili',exact:true}).click();
await page.getByRole('textbox',{name:'搜索 Bilibili 或粘贴链接'}).fill('English & 中文');
await page.getByRole('button',{name:'搜索',exact:true}).click();
const biliSearch=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='navigate').at(-1));
if(biliSearch[1]!=='https://search.bilibili.com/all?keyword=English+%26+%E4%B8%AD%E6%96%87'||biliSearch[2]!=='bilibili')throw Error('Bilibili search used wrong platform or unescaped query');
await page.getByRole('button',{name:'腾讯视频',exact:true}).click();
await page.getByRole('textbox',{name:'搜索 腾讯视频 或粘贴链接'}).fill('v.qq.com/x/page/x1234567890.html');
await page.getByRole('button',{name:'搜索',exact:true}).click();
const tencentNavigation=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='navigate').at(-1));
if(tencentNavigation[1]!=='https://v.qq.com/x/page/x1234567890.html')throw Error('Tencent link treated as search text');
await page.getByRole('button',{name:'YouTube',exact:true}).click();
await page.getByRole('textbox',{name:'搜索 YouTube 或粘贴链接'}).fill('');
await page.evaluate(()=>window.__emit({time:0,loading:true,ready:false}));
await page.getByRole('button',{name:'开始精听',exact:true}).click();
await page.locator('.player-load-status').waitFor();
await page.waitForFunction(()=>{
 const slot=document.querySelector('.video-surface')?.getBoundingClientRect();
 const bounds=window.__calls.filter(call=>call[0]==='bounds').at(-1)?.[1];
 return slot&&bounds?.visible&&Math.abs(bounds.y-slot.y)<0.5;
});
const loadingBounds=await page.locator('.video-surface').boundingBox();
const modeCalls=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='mode').length);
await page.evaluate(()=>window.__emit({time:0,loading:false,ready:true}));
await page.locator('.player-load-status').waitFor({state:'detached'});
await page.waitForFunction(()=>{
 const slot=document.querySelector('.video-surface')?.getBoundingClientRect();
 const bounds=window.__calls.filter(call=>call[0]==='bounds').at(-1)?.[1];
 return slot&&bounds?.visible&&Math.abs(bounds.y-slot.y)<0.5;
},undefined,{timeout:2500});
const readyBounds=await page.locator('.video-surface').boundingBox();
if(!loadingBounds||!readyBounds||Math.abs(loadingBounds.y-readyBounds.y)<10)throw Error('Loading fixture did not move the native slot');
if(Math.abs(loadingBounds.width-readyBounds.width)>0.5||Math.abs(loadingBounds.height-readyBounds.height)>0.5)throw Error('Loading fixture unexpectedly resized the native slot');
if(await page.evaluate(()=>window.__calls.filter(call=>call[0]==='mode').length)!==modeCalls)throw Error('Player readiness unnecessarily rebuilt native view mode');
await page.getByTitle('从这句开始播放').nth(1).click();
await page.waitForTimeout(100);
let calls=await page.evaluate(()=>window.__calls);
if(!calls.some(c=>c[0]==='player'&&c[1].type==='seek'&&c[1].time===8&&c[1].play===true))throw Error('Sentence replay not continuous');
// Echo fullscreen sends the same sentence, forwards native modes/replay, and never seeks on exit.
if(await page.locator('.transcript-row:not(.active) .row-tools').count())throw Error('Inactive rows expose persistent tools');
if(await page.locator('.transcript-row.active .row-tools button').count()!==1)throw Error('Active row must expose one bookmark');
if(await page.locator('.transcript-row .range-button').count())throw Error('A/B buttons still live in transcript rows');
await page.getByRole('button',{name:'将当前句设为 A 点',exact:true}).click();
await page.getByRole('button',{name:'将当前句设为 B 点',exact:true}).click();
if(!await page.locator('.video-column .range-picker').count())throw Error('Range picker not in playback area');
await page.getByRole('button',{name:'清除片段选择',exact:true}).click();
await page.getByRole('button',{name:'全屏观看',exact:true}).click();
await page.waitForFunction(()=>window.__calls.some(call=>call[0]==='fullscreen'&&call[1]===true));
for(const mode of ['both','english','chinese','hidden']){
 await page.evaluate(mode=>window.__fullscreen({active:true,mode}),mode);
 await page.waitForFunction(mode=>window.__calls.filter(call=>call[0]==='fullscreen-caption').at(-1)?.[1]?.mode===mode,mode);
}
await page.evaluate(()=>window.__fullscreen({active:true,action:'replay'}));
await page.waitForFunction(()=>window.__calls.filter(call=>call[0]==='player').at(-1)?.[1]?.type==='seek');
const seeksBeforeExit=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='player'&&call[1].type==='seek').length);
await page.getByRole('button',{name:'退出全屏',exact:true}).click();
if(await page.evaluate(()=>window.__calls.filter(call=>call[0]==='player'&&call[1].type==='seek').length)!==seeksBeforeExit)throw Error('Exiting fullscreen sought to another position');
await page.locator('.current-english .word').first().click();
await page.getByRole('dialog').waitFor();
await page.getByText('测试释义',{exact:true}).waitFor();
await page.waitForTimeout(100);
calls=await page.evaluate(()=>window.__calls);
if(calls.filter(c=>c[0]==='bounds').at(-1)?.[1].visible!==false)throw Error('Native view not hidden behind modal');
await page.waitForFunction(()=>window.__calls.some(call=>call[0]==='dictionary-play'&&call[1].endsWith('/us.mp3')));
if(calls.filter(c=>c[0]==='player').at(-1)?.[1].type!=='pause')throw Error('Word pronunciation did not pause video');
await page.getByRole('dialog').getByRole('button',{name:'播放词典英式发音',exact:true}).click();
await page.waitForFunction(()=>window.__calls.some(call=>call[0]==='dictionary-play'&&call[1].endsWith('/uk.mp3')));
await page.getByRole('button',{name:'关闭',exact:true}).click();
// Native voice selection persists and sentence TTS is separate from video replay.
await page.locator('.sentence-speech').getByRole('combobox',{name:'朗读声音'}).selectOption('fixture-gb');
await page.waitForFunction(()=>window.__fixtureData.settings.speechVoiceId==='fixture-gb');
await page.getByRole('button',{name:'朗读整句',exact:true}).click();
await page.waitForFunction(()=>window.__calls.some(call=>call[0]==='speak'&&call[1].text==='You can learn something new every day.'&&call[1].voiceId==='fixture-gb'));
await page.evaluate(()=>window.__finishSpeech());
// Focused controls must not fire their native button action as well as Space.
const spaceBefore=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='player'&&['play','pause'].includes(call[1].type)).length);
await page.getByRole('button',{name:'朗读整句',exact:true}).focus();
await page.keyboard.down('Space');await page.keyboard.down('Space');await page.keyboard.up('Space');
await page.waitForFunction(n=>window.__calls.filter(call=>call[0]==='player'&&['play','pause'].includes(call[1].type)).length===n+1,spaceBefore);
await page.keyboard.press('Space');
await page.waitForFunction(n=>window.__calls.filter(call=>call[0]==='player'&&['play','pause'].includes(call[1].type)).length===n+2,spaceBefore);
// Failed contextual definitions must not prevent dictionary pronunciation.
await page.evaluate(()=>{window.__lookupFail=true});
await page.locator('.current-english .word').first().click();
await page.getByText('测试：词义服务不可用',{exact:true}).waitFor();
await page.getByRole('dialog').getByRole('button',{name:'播放词典美式发音',exact:true}).click();
await page.waitForFunction(()=>window.__calls.filter(call=>call[0]==='dictionary-play'&&call[1].endsWith('/us.mp3')).length>=2);
await page.getByRole('button',{name:'关闭',exact:true}).click();
await page.evaluate(()=>{window.__lookupFail=false});
await page.getByRole('button',{name:'字幕更多操作',exact:true}).click();
await page.getByRole('button',{name:'按完整句整理',exact:true}).click();
await page.waitForFunction(()=>window.__calls.some(call=>call[0]==='organize'&&call[1]==='abcdefghijk'));
// Range synchronization uses a controlled paused clock and mocked atomic RPCs.
await page.evaluate(()=>window.__emit({time:9,paused:false}));
await page.getByRole('button',{name:'字幕更多操作',exact:true}).click();
await page.getByRole('button',{name:'重新同步时间…',exact:true}).click();
await page.getByRole('dialog',{name:'重新同步字幕时间'}).waitFor();
await page.getByText('0:09.000',{exact:true}).waitFor();
if(await page.getByRole('combobox',{name:'同步开始句'}).inputValue()!=='c2'||await page.getByRole('combobox',{name:'同步结束句'}).inputValue()!=='c2')throw Error('Sync range did not default to one selected sentence');
if(!await page.getByRole('button',{name:'保存所选范围',exact:true}).isEnabled())throw Error('Valid single sentence preview disabled save');
await mkdir(qa,{recursive:true});
await page.screenshot({path:path.join(qa,'caption-sync-preview.png')});
await page.getByRole('button',{name:'保存所选范围',exact:true}).click();
await page.getByRole('dialog').waitFor({state:'detached'});
const syncCall=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='resync').at(-1));
if(syncCall?.[2].captionIds.join(',')!=='c2'||syncCall[2].targetTime!==9||syncCall[2].expected[0].start!==8)throw Error('Sync submitted an incorrect range or CAS snapshot');
const afterSync=await page.evaluate(()=>window.__fixtureData.videos[0]);
if(afterSync.captions[0].start!==0||afterSync.captions[1].start!==9||afterSync.captions[2].start!==15)throw Error('Mocked sync changed an unselected row');
await page.getByRole('button',{name:'字幕更多操作',exact:true}).click();
await page.getByRole('button',{name:'撤销最近同步',exact:true}).click();
await page.waitForFunction(()=>window.__fixtureData.videos[0].captions[1].start===8);
// Old pipeline captions lead to the repair explanation, never straight to organize.
const organizesBeforeRepair=await page.evaluate(()=>{const fixture=window.__fixtureData.videos[0];delete fixture.captionPipelineVersion;window.__publishVideo(fixture);return window.__calls.filter(call=>call[0]==='organize').length;});
await page.getByRole('button',{name:'字幕更多操作',exact:true}).click();
await page.getByRole('button',{name:'按完整句整理',exact:true}).click();
await page.getByRole('dialog',{name:'修复字幕来源与重复'}).waitFor();
if(await page.evaluate(()=>window.__calls.filter(call=>call[0]==='organize').length)!==organizesBeforeRepair)throw Error('Old pipeline captions bypassed source repair explanation');
await page.getByRole('button',{name:'开始修复',exact:true}).click();
await page.getByRole('dialog').waitFor({state:'detached'});
await page.waitForFunction(()=>window.__calls.some(call=>call[0]==='prepare'&&call[1]==='abcdefghijk'&&call[2]===true));
await page.evaluate(()=>{window.__fixtureData.videos[0].captionPipelineVersion=2;window.__publishVideo(window.__fixtureData.videos[0]);});
await page.locator('.subtitle-switch').getByRole('button',{name:'隐藏',exact:true}).click();
if(await page.locator('.transcript-text .english').count())throw Error('Transcript leaked hidden English');
await page.getByRole('button',{name:'逐句听写',exact:true}).click();
await page.getByRole('textbox',{name:'听写答案'}).fill('You can learn new every day');
await page.keyboard.press('Space');
await page.getByRole('button',{name:'检查听写',exact:true}).click();
await page.locator('.dictation-result').waitFor();
await page.getByRole('textbox',{name:'听写答案'}).fill('word '.repeat(1001));
await page.getByRole('button',{name:'检查听写',exact:true}).click();
await page.getByText('单句听写内容过长，请缩短到 1000 个词以内。',{exact:true}).waitFor();
await page.getByRole('button',{name:'退出练习',exact:true}).click();
await page.locator('.subtitle-switch').getByRole('button',{name:'双语',exact:true}).click();
await page.getByRole('button',{name:'收藏',exact:true}).click();
await page.getByRole('button',{name:/句子收藏/}).click();
await page.locator('.saved-card').waitFor();
await page.getByRole('button',{name:'复习这句',exact:true}).click();
await page.evaluate(()=>window.__emit({time:8,paused:true}));
await page.getByRole('region',{name:'收藏复习'}).waitFor();
await page.getByRole('button',{name:'点击显示本句原文',exact:true}).click();
await page.locator('.review-answer [lang=en]').waitFor();
if(await page.locator('.review-answer .muted').count())throw Error('Review revealed Chinese with English only');
await page.keyboard.press('t');
await page.locator('.review-answer .muted').waitFor();
await page.getByRole('button',{name:'退出练习',exact:true}).click();
await page.getByRole('button',{name:'原声跟读',exact:true}).click();
// Pending permission can be cancelled without leaving the study workspace locked.
await page.evaluate(()=>{window.__holdMic=true});
await page.getByRole('button',{name:'开始录音',exact:true}).click();
await page.waitForFunction(()=>typeof window.__releaseMic==='function');
await page.getByRole('button',{name:/停止录音/}).click();
await page.evaluate(()=>{window.__releaseMic();window.__holdMic=false});
await page.getByRole('button',{name:'开始录音',exact:true}).waitFor();
await page.waitForFunction(()=>window.__micStops>0);
// This recorder is explicitly mocked: these assertions prove UI state only.
await page.getByRole('button',{name:'开始录音',exact:true}).click();
await page.getByRole('button',{name:/停止录音/}).waitFor();
await page.waitForTimeout(50);
await page.evaluate(()=>window.__emit({paused:false}));
await page.waitForFunction(()=>window.__calls.filter(call=>call[0]==='player').at(-1)[1].type==='pause');
await page.getByRole('button',{name:/停止录音/}).click();
await page.locator('.recording-draft audio').waitFor();
await page.getByRole('button',{name:'重新录制',exact:true}).click();
await page.getByRole('button',{name:/停止录音/}).waitFor();
if(await page.locator('.recording-draft audio').getAttribute('controls')!==null)throw Error('Draft playback available while recording');
if(!(await page.getByRole('button',{name:'保留录音',exact:true}).isDisabled()))throw Error('Draft save available while recording');
await page.waitForTimeout(50);
await page.getByRole('button',{name:/停止录音/}).click();
await page.getByRole('button',{name:'保留录音',exact:true}).click();
await page.locator('.saved-recordings').waitFor();
const savedRecording=await page.evaluate(()=>window.__calls.find(call=>call[0]==='recording'));
if(savedRecording?.[1].videoId!=='abcdefghijk'||savedRecording?.[1].captionId!=='c2'||!savedRecording?.[2].length)throw Error('Recording metadata or bytes mismatched');
await page.getByRole('button',{name:'退出练习',exact:true}).click();
await page.getByRole('button',{name:'设置',exact:true}).click();
await checkSettings(page);
if(await page.getByLabel('Chrome 配置',{exact:true}).inputValue()!=='Default')throw Error('Default Chrome profile was not selected by isDefault');
await page.getByLabel('Chrome 配置',{exact:true}).selectOption('Profile 1');
await page.evaluate(()=>{window.__holdChromeImport=true});
await page.getByRole('button',{name:'导入 Bilibili 会话',exact:true}).click();
await page.waitForFunction(()=>typeof window.__releaseChromeImport==='function');
for(const name of ['导入 Bilibili 会话','导入 YouTube 会话','刷新配置'])if(!(await page.getByRole('button',{name,exact:true}).isDisabled()))throw Error('Chrome import permits reentry via '+name);
if(!(await page.getByLabel('Chrome 配置',{exact:true}).isDisabled()))throw Error('Chrome profile can change during import');
const importCount=await page.evaluate(()=>window.__calls.filter(call=>call[0]==='chrome-import').length);
await page.getByRole('button',{name:'导入 Bilibili 会话',exact:true}).evaluate(button=>{button.click();button.click();});
if(await page.evaluate(()=>window.__calls.filter(call=>call[0]==='chrome-import').length)!==importCount)throw Error('Repeated import created another request');
await page.evaluate(()=>{window.__holdChromeImport=false;window.__releaseChromeImport()});
await page.getByText('测试会话已导入；请在平台页面核验登录状态。',{exact:true}).waitFor();
await page.getByText('导入 2 条会话记录，跳过 1 条。请打开平台确认登录是否生效。',{exact:true}).waitFor();
const imported=await page.evaluate(()=>window.__calls.find(call=>call[0]==='chrome-import'));
if(imported?.[1]?.profileId!=='Profile 1'||imported?.[1]?.provider!=='bilibili')throw Error('Chrome selection or provider was lost');
await page.getByLabel('Chrome 配置',{exact:true}).selectOption('Default');
if(await page.locator('.session-result').count())throw Error('Previous profile result survived a profile change');
await page.evaluate(()=>{window.__chromeFail=true});
await page.getByRole('button',{name:'导入 YouTube 会话',exact:true}).click();
await page.getByText('测试：钥匙串授权未完成。',{exact:true}).waitFor();
if(await page.locator('.session-result').count())throw Error('Failed import displayed a success result');
await page.evaluate(()=>{window.__chromeFail=false;window.__chromeProfilesFail=true});
await page.getByRole('button',{name:'刷新配置',exact:true}).click();
await page.getByText('测试：Chrome 配置无法读取。',{exact:true}).waitFor();
if(!(await page.getByRole('button',{name:'导入 YouTube 会话',exact:true}).isDisabled()))throw Error('Failed profile refresh left a stale import selection active');
await page.evaluate(()=>{window.__chromeProfilesFail=false;window.__chromeProfilesEmpty=true});
await page.getByRole('button',{name:'刷新配置',exact:true}).click();
await page.getByText('请先在 Chrome 中登录相应平台，再刷新配置。',{exact:true}).waitFor();
if(!(await page.getByRole('button',{name:'导入 YouTube 会话',exact:true}).isDisabled()))throw Error('Import was enabled without an available profile');
await page.evaluate(()=>{window.__chromeProfilesEmpty=false});
await page.getByRole('button',{name:'刷新配置',exact:true}).click();
await page.getByRole('button',{name:'导入 YouTube 会话',exact:true}).waitFor();
await page.waitForFunction(()=>document.querySelector('.session-profile select')?.value==='Default');
await page.getByRole('dialog',{name:'管理平台登录'}).getByRole('button',{name:'完成'}).click();
await page.locator('.session-shortcut').click();
await page.getByRole('dialog',{name:'管理平台登录'}).waitFor();
await page.keyboard.press('Escape');
await page.getByRole('dialog').waitFor({state:'detached'});
await mkdir(qa,{recursive:true});
await page.locator('.toast').waitFor({state:'detached',timeout:6000});
for(const [width,height] of [[1440,920],[1060,720]]){
 await page.setViewportSize({width,height});
 await page.locator('.settings-page').evaluate(element=>element.scrollTo({top:0}));
 await page.mouse.move(0,0);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const shape=await page.locator('.settings-card').evaluateAll(cards=>cards.map(card=>[card.offsetHeight,card.offsetWidth,card.querySelector('.settings-summary').clientWidth>=card.querySelector('.settings-summary').scrollWidth]));
 if(shape.length!==4||new Set(shape.map(c=>c[0])).size!==1||new Set(shape.map(c=>c[1])).size!==1||shape.some(c=>!c[2]))throw Error('Unbalanced settings: '+JSON.stringify(shape));
 await page.screenshot({path:path.join(qa,`frontend-settings-${width}x${height}-fixture.png`)});
 if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth||[...document.querySelectorAll('.settings-page,.settings-card')].some(e=>e.scrollWidth>e.clientWidth+1)))throw Error('Settings overflow at '+width);
}
await page.setViewportSize({width:1360,height:900});
await page.screenshot({path:path.join(qa,'frontend-settings-fixture.png')});
await page.getByRole('button',{name:'精听工作台',exact:true}).click();
await page.evaluate(()=>window.__emit({time:8,paused:true}));
await mkdir(qa,{recursive:true});
await page.screenshot({path:path.join(qa,'frontend-learning-fixture.png')});
// A second real renderer pass exercises Bilibili identifiers with explicit fixtures.
await page.getByRole('button',{name:'发现视频',exact:true}).click();
await page.evaluate(()=>{
 const video=structuredClone(window.__fixtureData.videos[0]);
 video.id='bilibili:BV1xx411c7mD:p2';video.url='https://www.bilibili.com/video/BV1xx411c7mD/?p=2';video.title='Bilibili UI 测试素材 · Part two';
 video.captions.forEach(caption=>caption.source='bilibili');window.__fixtureData.videos.push(video);
 window.__emit({videoId:video.id,url:video.url,title:video.title,provider:'bilibili',time:0,ready:true,paused:true});
});
await page.getByRole('textbox',{name:'搜索 Bilibili 或粘贴链接'}).waitFor();
await page.getByRole('button',{name:'开始精听',exact:true}).click();
await page.getByRole('heading',{name:'Bilibili UI 测试素材 · Part two'}).waitFor();
await page.getByTitle('从这句开始播放').nth(1).click();
await page.getByRole('button',{name:'单句循环',exact:true}).click();
await page.getByRole('button',{name:'退出循环',exact:true}).waitFor();
await page.getByRole('button',{name:'退出循环',exact:true}).click();
for(const [width,height] of [[1440,920],[1060,720]]){
 await page.setViewportSize({width,height});
 await page.mouse.move(0,0);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await page.screenshot({path:path.join(qa,`frontend-bilibili-${width}x${height}-fixture.png`)});
 if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('Window has horizontal overflow at '+width);
}
await page.setViewportSize({width:1000,height:740});
await page.waitForTimeout(100);
const geometry=await page.evaluate(()=>{
 const slot=document.querySelector('.video-surface').getBoundingClientRect();
 const seek=document.querySelector('.seek-bar').getBoundingClientRect();
 const transcript=document.querySelector('.transcript-panel').getBoundingClientRect();
 const bottom=document.querySelector('.sidebar-bottom').getBoundingClientRect();
 const sources=document.querySelector('.sidebar-platforms').getBoundingClientRect();
 return {width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,seekBelow:seek.top>=slot.bottom,transcriptSeparate:transcript.left>=slot.right,sidebarSeparate:bottom.top>=sources.bottom};
});
if(geometry.overflow||!geometry.seekBelow||!geometry.transcriptSeparate||!geometry.sidebarSeparate)throw Error('Narrow window layout collision: '+JSON.stringify(geometry));
await page.screenshot({path:path.join(qa,'frontend-bilibili-narrow-fixture.png')});
await page.evaluate(()=>{const base=window.__fixtureData.videos.at(-1);const first={...base.captions[0],id:'progress-ready',start:0,end:181,translation:'已准备的中文',source:'automatic'};const later={...first,id:'progress-pending',start:181,end:362,translation:''};const video={...base,captions:[first,later],captionStatus:'translating',captionPreparedUntil:181};window.__publishVideo(video);window.__publishJob({id:'fixture-progress',videoId:video.id,status:'running',stage:'正在翻译'});window.__emit({time:0});});
await page.getByText('字幕已准备到 03:01 · 后台继续准备',{exact:true}).waitFor();
if(await page.locator('.transcript-row').count()!==1)throw Error('Untranslated progressive rows exposed before publication');
if(await page.locator('.caption-source').filter({hasText:'自动识别'}).count())throw Error('Automatic recognition timestamp badge remains');
await checkMediaUpdates(page,qa);
await writeFile(path.join(qa,'frontend-extension-fixture.json'),JSON.stringify({scope:'Controlled Chromium renderer, platform/player/provider/microphone/Chrome-session fixtures only. Not live platform or login evidence.',passed:true,viewport:geometry,checks:['Component check and update, recovery, custom path exclusion, stale job guard, confirmed retry and preservation of complete lessons','Four summary rows / two dialogs / paths / six speech services / stale results / isolated saves','Tencent bare video link navigation','active row bookmark only and playback A/B controls','fullscreen four modes, current sentence replay, no seek on exit','published bilingual prefix readiness with no pending rows','real-url dictionary audio UI with UK/US switching independent of definition failure','selectable sentence voice persists','held Space triggers once and button activation is suppressed','explicit sentence organization UI','platform-aware search and player URL synchronization','Bilibili part-two identifier with sentence replay and loop controls','Chrome default/profile/provider selection, pending import lock, denied authorization, empty profile/retry','1000px window and native-slot geometry','original renderer learning and recorder regressions']},null,2)+'\n');
if(errors.length)throw Error(errors.join('\n'));
console.log('PASS: controlled UI Tencent navigation, bookmark-only rows/playback A-B, fullscreen four modes/replay/exit position, progressive bilingual readiness, dictionary URL pronunciation, dictionary-failure replay, persisted sentence voice, held/repeated Space, explicit sentence organization, one-sentence sync preview/CAS save/undo, legacy-source repair confirmation, platform search, Chrome import/pending/failure/profile retry, Bilibili part-two learning, 1000px layout, loading-status native bounds, sentence replay, modal bounds, hidden transcript, dictation, favorites, review, mocked recorder, settings, component updates; no page errors. No live platform/login/microphone claim.');
}finally{await browser.close();}

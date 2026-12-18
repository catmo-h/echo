#!/usr/bin/env node
/** Assemble a native Swift/WebKit application; never includes Electron. */
import {readFile,writeFile,cp,mkdir,mkdtemp,readdir,access,rename,chmod,lstat,open,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {run,verifyBundle,readMediaManifest,inspectTree,copyMediaBundle} from './verify-package.mjs';
import {adHocSigning,signProduct} from './signing-identity.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const workspace=path.resolve(root,'../..'),work=path.join(root,'work','packaging');
const args=process.argv.slice(2),value=(name,fallback)=>{
 const index=args.indexOf(name);if(index===-1)return fallback;
 if(!args[index+1]||args[index+1].startsWith('--'))throw new Error(`${name} requires a value.`);
 return args[index+1];
};
const zipOnly=args.includes('--zip-only');
const mediaOnDemand=args.includes('--media-on-demand');
if(mediaOnDemand&&!zipOnly)throw new Error('--media-on-demand requires --zip-only');
const outputs=path.resolve(value('--output-dir',path.join(workspace,'outputs')));
const pkg=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
if(process.platform!=='darwin'||process.arch!=='arm64')throw new Error('This package target requires Apple silicon macOS.');
const nativeBinary=path.resolve(value('--native',path.join(root,'dist','Tingju')));
const backendFile=path.resolve(value('--backend',path.join(root,'dist','backend.cjs')));
const frontendDir=path.resolve(value('--frontend',path.join(root,'dist','renderer')));
const signingMode=adHocSigning?'ad-hoc':'configured-identity';
const signingDescription=adHocSigning?'Ad hoc for local use':'Configured local identity';

async function independentNode(candidate){
 try{
  const links=(await run('/usr/bin/otool',['-L',candidate])).split('\n').slice(1).map(line=>line.trim().split(' (')[0]).filter(Boolean);
  if(links.some(link=>!link.startsWith('/usr/lib/')&&!link.startsWith('/System/Library/')))return false;
  const architecture=await run('/usr/bin/file',['-b',candidate]),version=await run(candidate,['--version']);
  const [major,minor]=version.replace(/^v/,'').split('.').map(Number);
  return architecture.includes('arm64')&&(major>22||(major===22&&minor>=19));
 }catch{return false;}
}
async function selectNode(){
 const explicit=value('--node',process.env.TINGJU_NODE);
 if(explicit){if(await independentNode(explicit))return path.resolve(explicit);throw new Error('Specified Node is not a standalone arm64 runtime.');}
 const candidates=[process.execPath],nvm=path.join(os.homedir(),'.nvm','versions','node');
 try{for(const version of (await readdir(nvm)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})))candidates.push(path.join(nvm,version,'bin','node'));}catch{}
 for(const candidate of candidates)if(await independentNode(candidate))return candidate;
 throw new Error('A standalone arm64 Node 22.19+ runtime is required. Pass --node <path>; Homebrew-linked Node cannot be copied by itself.');
}
async function sha256(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function signNative(app,entitlements){
 const targets=[];
 async function visit(dir){
  for(const name of await readdir(dir)){
   const file=path.join(dir,name),info=await lstat(file);
   if(info.isSymbolicLink())continue;
   if(info.isDirectory()){await visit(file);continue;}
   if(info.size<4)continue;
   const handle=await open(file,'r'),bytes=Buffer.alloc(4);
   try{await handle.read(bytes,0,4,0);}finally{await handle.close();}
   if([0xfeedface,0xcefaedfe,0xfeedfacf,0xcffaedfe,0xcafebabe,0xbebafeca,0xcafebabf,0xbfbafeca].includes(bytes.readUInt32BE()))targets.push(file);
  }
 }
 await visit(app);
 for(const binary of targets){
  const signArgs=['--force','--sign','-','--timestamp=none'];
  if(path.basename(binary)==='node')signArgs.push('--entitlements',entitlements);
  await run('/usr/bin/codesign',[...signArgs,binary]);
 }
 // Prepare all Mach-O resources first, including Node's JIT entitlement.
 // Sign the assembled app last.
 signProduct(app);
 return targets.length;
}

await mkdir(work,{recursive:true});await mkdir(outputs,{recursive:true});
// FileProvider-managed Documents can automatically attach FinderInfo to .app
// directories. Sign in a local temporary directory without changing those flags.
const stage=await mkdtemp('/private/tmp/tingju-package-');
try{
 for(const file of [nativeBinary,backendFile,path.join(frontendDir,'index.html')])await access(file);
 const standaloneNode=await selectNode();
 const app=path.join(stage,'Echo.app'),contents=path.join(app,'Contents'),resources=path.join(contents,'Resources'),media=path.join(resources,'media');
 await mkdir(path.join(contents,'MacOS'),{recursive:true});await mkdir(resources,{recursive:true});
 await cp(nativeBinary,path.join(contents,'MacOS','Tingju'));await chmod(path.join(contents,'MacOS','Tingju'),0o755);
 await cp(backendFile,path.join(resources,'backend.cjs'));
 await cp(path.join(root,'dist','chrome-login.py'),path.join(resources,'chrome-login.py'));
 await cp(frontendDir,path.join(resources,'frontend'),{recursive:true,filter:file=>!file.endsWith('.map')});
 await cp(standaloneNode,path.join(resources,'node'));await chmod(path.join(resources,'node'),0o755);
 let hasIcon=true;
 try{await cp(path.join(root,'native','AppIcon.icns'),path.join(resources,'AppIcon.icns'));}
 catch(error){if(error.code!=='ENOENT')throw error;hasIcon=false;console.warn('native/AppIcon.icns is missing; the app will use the default system icon. Run node scripts/build-icon.mjs first.');}
 if(mediaOnDemand){
  const setup=path.join(resources,'media-setup');
  await mkdir(setup);
  for(const file of ['setup-media.mjs','transcribe-local.py','media-runtime.py','proofread.py']){
   await cp(path.join(root,'scripts',file),path.join(setup,file));
  }
  const notices=path.join(resources,'licenses');
  await mkdir(notices);
  await cp(path.join(root,'LICENSE'),path.join(notices,'Echo.txt'));
  await cp(path.resolve(standaloneNode,'../..','LICENSE'),path.join(notices,'Node.js.txt'));
  for(const name of ['react','react-dom','scheduler','lucide-react','undici']){
   await cp(path.join(root,'node_modules',name,'LICENSE'),path.join(notices,name+'.txt'));
  }
 }else{
  const sourceManifest=await readMediaManifest(path.join(root,'.media'));
  await copyMediaBundle(path.join(root,'.media'),media);
  await cp(path.join(root,'scripts','transcribe-local.py'),path.join(media,sourceManifest.worker));
  await cp(path.join(root,'scripts','media-runtime.py'),path.join(media,'media-runtime.py'));
  await cp(path.join(root,'scripts','proofread.py'),path.join(media,'proofread.py'));
  if(!/^[A-Za-z0-9_./-]+$/.test(sourceManifest.python))throw new Error('Unexpected Python path in media manifest');
  await writeFile(path.join(media,sourceManifest.ytDlp),`#!/bin/sh\nMEDIA_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$MEDIA_DIR/${sourceManifest.python}" -I -B -m yt_dlp "$@"\n`);
  await chmod(path.join(media,sourceManifest.ytDlp),0o755);
 }
 const nativeHeaders=await run('/usr/bin/otool',['-l',nativeBinary]);
 const minimumOS=value('--minimum-os',nativeHeaders.match(/cmd LC_BUILD_VERSION[\s\S]*?minos (\S+)/)?.[1]||'13.0');
 const plist={CFBundleDevelopmentRegion:'zh_CN',CFBundleLocalizations:['zh_CN','en'],CFBundleExecutable:'Tingju',CFBundleIdentifier:'online.tingju.desktop',CFBundleInfoDictionaryVersion:'6.0',CFBundleName:'Echo',CFBundleDisplayName:'Echo',CFBundlePackageType:'APPL',CFBundleShortVersionString:pkg.version,CFBundleVersion:pkg.version,LSMinimumSystemVersion:minimumOS,NSHighResolutionCapable:true,NSMicrophoneUsageDescription:'用于录制你的英语跟读，并与视频原声对比。仅在点击开始录音后启用麦克风。',NSAppTransportSecurity:{NSAllowsLocalNetworking:true},...(hasIcon?{CFBundleIconFile:'AppIcon'}:{})};
 const plistFile=path.join(contents,'Info.plist');await writeFile(plistFile,JSON.stringify(plist));await run('/usr/bin/plutil',['-convert','xml1',plistFile]);
 const entitlements=path.join(stage,'node-entitlements.plist');
 await writeFile(entitlements,'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>');
 await inspectTree(path.join(resources,'frontend'),{appCode:true});
 if(!mediaOnDemand)await inspectTree(media);
 const signedBinaries=await signNative(app,entitlements),verification=await verifyBundle(app,{mediaOnDemand,relocate:!args.includes('--no-relocate')});
 // Archive the clean, signed staging app before it ever enters a FileProvider
 // location. A failed extraction/strict verification must leave outputs intact.
 const zipName=`Echo-macOS-arm64-${pkg.version}.zip`,stagedZip=path.join(stage,zipName);
 if(mediaOnDemand){
  const delivery=path.join(stage,'download');
  await mkdir(delivery);
  await rename(app,path.join(delivery,'Echo.app'));
  const setupCommand=path.join(delivery,'安装媒体工具.command');
  await cp(path.join(root,'scripts','install-media.command'),setupCommand);
  await chmod(setupCommand,0o755);
  await cp(path.join(root,'scripts','MACOS_DOWNLOAD.txt'),path.join(delivery,'请先阅读.txt'));
  await run('/usr/bin/ditto',['-c','-k','--norsrc',delivery,stagedZip],{timeout:300000});
 }else await run('/usr/bin/ditto',['-c','-k','--norsrc','--keepParent',app,stagedZip],{timeout:300000});
 const extracted=path.join(stage,'archive-check');await mkdir(extracted);
 await run('/usr/bin/ditto',['-x','-k',stagedZip,extracted],{timeout:300000});
 await run('/usr/bin/codesign',['--verify','--deep','--strict',path.join(extracted,'Echo.app')],{timeout:180000});
 await inspectTree(path.join(extracted,'Echo.app','Contents','Resources'));
 const archiveSha256=await sha256(stagedZip);
 const target=zipOnly?null:path.join(outputs,'Echo.app');
 let finalLocationSignatureVerified=null,finalLocationSignatureError;
 if(target){
  try{await access(target);const backup=await mkdtemp(path.join(work,'previous-'));await rename(target,path.join(backup,'Echo.app'));}catch(error){if(error.code!=='ENOENT')throw error;}
  try{await rename(app,target);}catch(error){if(error.code!=='EXDEV')throw error;await cp(app,target,{recursive:true,verbatimSymlinks:true});await rm(app,{recursive:true});}
  try{await run('/usr/bin/codesign',['--verify','--deep','--strict',target],{timeout:180000});finalLocationSignatureVerified=true;}
  catch(error){
   finalLocationSignatureVerified=false;finalLocationSignatureError=error.message.slice(0,4096);
   console.warn('The loose app failed strict signature verification at the delivery location. The ZIP was verified independently before delivery and is not rebuilt from that app.');
  }
 }
 const zip=path.join(outputs,zipName),archiveDelivery=await mkdtemp(path.join(outputs,'.tingju-archive-'));
 try{
  const copiedZip=path.join(archiveDelivery,zipName);await cp(stagedZip,copiedZip);
  if(await sha256(copiedZip)!==archiveSha256)throw new Error('The delivered archive differs from the verified staging archive.');
  await rename(copiedZip,zip);
 }finally{await rm(archiveDelivery,{recursive:true,force:true});}
 const verified=verification.signatureVerified&&(zipOnly||finalLocationSignatureVerified===true);
 const report={...verification,app:target,deliveryMode:zipOnly?'zip-only':'app-and-zip',signedBinaries,stagingSignatureVerified:verification.signatureVerified,signatureVerified:verified,verified,finalLocationSignatureApplicable:!zipOnly,finalLocationSignatureVerified,...(finalLocationSignatureError?{finalLocationSignatureError}:{}),archiveSignatureVerified:true,archiveCreatedFrom:'clean temporary staging app',zip:path.basename(zip),sha256:archiveSha256,signing:signingDescription,signingMode,appleNotarized:false};
 await writeFile(path.join(outputs,'打包验证.json'),JSON.stringify(report,null,2)+'\n');
 if(!mediaOnDemand){
 const sourceManifest=await readMediaManifest(path.join(root,'.media'));
 let acceptance='尚未附上完整功能验收记录；打包检查不能证明 17 项功能已经逐项完成。',evidence;
 try{evidence=JSON.parse(await readFile(path.resolve(value('--acceptance-report',path.join(root,'work','acceptance-evidence.json'))),'utf8'));await writeFile(path.join(outputs,'功能验收记录.json'),JSON.stringify(evidence,null,2)+'\n');acceptance='请查看同目录「功能验收记录.json」。其中未验证或失败的项目仍需完成。';}catch{}
 const latestSuite=[...(evidence?.testRuns||[])].reverse().find(item=>/\bnpm test\b/.test(item.command||'')&&Number.isInteger(item.passed));
 const completedChecks=[];
 if(latestSuite?.failed===0)completedChecks.push(`${latestSuite.passed} 项自动测试`);
 if(evidence?.frontendUI?.status==='fixture_passed')completedChecks.push('受控浏览器界面检查');
 if(evidence?.liveCaptions?.passed)completedChecks.push('真实 YouTube 原字幕下载与翻译');
 if(evidence?.liveASR?.passed)completedChecks.push('真实音频转写与翻译');
 const checkSummary=completedChecks.length?`${completedChecks.join('、')}已通过。`:'功能测试结果请查看验收记录。';
 const captionlessNative=evidence?.naturalCaptionless?.nativeUI;
 const captionlessChecks=[captionlessNative?.cancelVerified?'取消处理':'',captionlessNative?.failureAndRetryVerified?'失败提示及重试':'',captionlessNative?.pointToPlayVerified?'点击生成字幕定位原声':''].filter(Boolean);
 const captionlessSummary=typeof evidence?.naturalCaptionless?.summaryZh==='string'&&evidence.naturalCaptionless.summaryZh.trim()?evidence.naturalCaptionless.summaryZh.trim()+'\n':captionlessNative?.passed?`约 2 秒、原本没有人工或自动字幕的短语音样本，已在真实原生界面中完成本地识别与中文翻译${captionlessChecks.length?`，并验证${captionlessChecks.join('、')}`:''}。识别结果保留不确定标记；单个短样本不能证明普遍识别准确率或长视频处理性能。\n`:evidence?.naturalCaptionless?.passed?'约 2 秒、原本没有人工或自动字幕的短语音样本，已通过命令行验证自动获取音频、本地识别和中文翻译；识别结果带有不确定标记。单个短样本不能证明普遍识别准确率，也不能代替原生界面流程验收。\n':'未附自然无字幕视频的完整流程证据。\n';
 const nativeStatus=evidence?.nativeUI?.status;
 const nativeSummary=typeof evidence?.nativeUI?.summaryZh==='string'&&evidence.nativeUI.summaryZh.trim()?evidence.nativeUI.summaryZh.trim():['passed','verified'].includes(nativeStatus)?'原生界面检查已通过；实际视频播放同步、真实麦克风的具体通过范围仍以逐项验收记录为准。':['partial','partially_verified','in_progress'].includes(nativeStatus)?'原生界面验收已有部分进展；尚未逐项完成的实际播放同步和真实麦克风检查，仍需以验收记录为准。':'原生界面、实际视频播放同步与真实麦克风尚无完整验收记录，不能宣称已经全部验证。';
 const signingSummary=adHocSigning?'此构建使用本机 ad hoc 签名。':'此构建使用指定的本机证书签名。';
 const locationSummary=zipOnly?'本次仅交付已验证的 ZIP，未创建或验证交付目录中的独立应用；安装后的应用需另行验签。':finalLocationSignatureVerified?'交付目录中的应用也已通过严格签名检查。':'交付目录中的独立应用未通过严格签名检查；文件同步服务附加的元数据可能造成这种情况。请使用已经独立解压并通过严格签名检查的 ZIP，具体结果见「打包验证.json」。';
 const mediaSummary=verification.media.relocated?'本地工具在移动目录后的运行':'本地工具运行（本次未另行复制媒体目录做搬移测试）';
 await writeFile(path.join(outputs,'使用说明.txt'),`Echo ${pkg.version} 测试版

当前验证范围
${checkSummary}
${captionlessSummary}${nativeSummary}本包为测试版，自动检查不能代替真实使用验收。

安装与启动
解压「${path.basename(zip)}」，双击「Echo.app」。也可将应用拖到「应用程序」目录。适用于 Apple 芯片、macOS ${minimumOS} 或更新系统。窗口和网页由原生 Swift/WebKit 承载，包内不含 Electron。${signingSummary}若系统首次拦截，可在确认来源后通过右键“打开”或系统设置“隐私与安全性”中的“仍要打开”启动。不要关闭系统整体安全检查。

开始学习
在软件内选择 YouTube、Bilibili 或腾讯视频，浏览、搜索或粘贴视频链接后进入学习界面。Bilibili 分 P 分别保存学习记录。普通观看时点击句子会从句首播放原声，并继续后面的内容。循环、听写、跟读和收藏复习通过各自入口开启。在「设置 → 管理平台登录」中选择 Chrome 配置，为需要的平台导入会话。导入后可打开对应平台确认是否已登录。

视频获取组件
本版内置 yt-dlp 2026.12.12 与 yt-dlp-ejs 0.9.0。启动时向 PyPI 检查正式版，成功结果缓存 24 小时。「设置 → 本机工具状态 → 重新检测」可立即查询。有更新时点「立即更新」下载并验证。更新失败时保留可用版本，组件损坏时自动回退。自定义视频获取程序由你自行维护。
出现播放器兼容性错误时，可在字幕栏点「更新并重试」。已有完整字幕时只更新组件，如需替换请另外确认「修复字幕来源与重复」。

字幕与模型
优先使用平台的可用原文字幕；Bilibili 和腾讯视频支持日语或英语原文转中文，无可用原文字幕时使用本地多语种 Whisper 或在线自动语言识别。YouTube 使用英语字幕或英语识别。本包包含 ${(sourceManifest.models||[sourceManifest.defaultModel]).join("、")}；选择未随包提供的本地模型时，首次使用需要下载。在「设置 → 设置语音识别」中可选择本地 Whisper、阿里云百炼、火山引擎豆包、Groq、Deepgram、OpenAI、Google Gemini 或自定义接口。选好模型后点「完成」，再点「保存设置」。网络代理和本地程序路径在「高级设置」中。
在线识别按约 45 秒分片发送音频到所选服务。点「测试连接」只发送内置的约 2.5 秒测试音频，可能产生费用。密钥按厂商在本机加密保存。勾选自动回退后，服务失败会从当前片段切换到本机识别。Gemini 时间戳为模型估算。OpenAI 的两个预设计划于 2027 年 2 月 26 日停用，详见 https://developers.openai.com/api/docs/guides/speech-to-text 。
原文和中文按约三分钟窗口从开头依次准备，完整句尽量保留在同一窗口，界面显示已准备到的时间。首段双语发布后即可精听，后台继续后段；窗口内中文最多三批并发补齐。取消或翻译失败会保留原文和已完成的中文；点击“继续生成中文”或“重试”即可续译，菜单中的“重新生成字幕”才会重新识别。手动修正不会被随后返回的翻译覆盖。
在「设置 → 管理模型」中选择厂商，填写 API Key，按需展开高级设置调整接口和模型。点「保存」或「设为默认模型」后，再点「保存并完成」。问答和导读、字幕翻译可以分别指定模型。深度思考开关适用于 DeepSeek 官方对话接口。开启后台情景精修会增加模型用量。文字模型和语音识别分别设置。应用包不含个人密钥。

录音与保存
点击开始录音时系统会请求麦克风权限。录音草稿可回放、重录、保留或删除。进度、收藏、修正、未完成字幕和保留的录音存储在本机用户数据目录；它们不保存在应用包内。

验证状态
本次打包检查覆盖包内文件、密钥模式扫描、暂存应用与 ZIP 解压后的严格代码签名检查、${mediaSummary}，以及已下载语音模型离线加载。${locationSummary}${acceptance}
真实 YouTube、Bilibili 与腾讯视频播放仍需网络连接及可访问的视频来源。原视频片段未下载到收藏；来源无法访问时，文字收藏仍保留。
`);
 }
 console.log(JSON.stringify({app:target,zip,report:path.join(outputs,'打包验证.json'),verified,archiveVerified:true,signingMode},null,2));
 if(!verified)process.exitCode=1;
}catch(error){console.error(`Packaging stopped: ${error.message}`);process.exitCode=1;}
finally{await rm(stage,{recursive:true,force:true});}

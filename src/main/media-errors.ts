import type {MediaFailure as Failure} from '../shared/types';
export type DownloaderKind='managed'|'custom';

const guidance:Record<Exclude<Failure,'other'>,string>={
 component:'视频获取组件可能与新版播放器不兼容，请检查组件更新后重试。',
 network:'连接视频平台失败，请检查网络和代理设置后重试。',
 login:'平台要求登录或验证身份，下载程序未取得访问权限。请在平台确认能否播放，或导入字幕。',
 restricted:'平台限制了该视频的访问，请检查地区、会员或版权限制，也可以导入字幕。',
 rateLimit:'平台暂时限制了请求频率，请稍后重试。',
 unavailable:'平台未提供可用的视频，请检查视频是否仍可播放，或导入字幕。'
};

export class DownloadError extends Error {
 constructor(readonly failure:Failure,message:string){super(message);}
}

// Retain only a short unfinished line and the most useful classification. Do not
// attach process output (signed URLs, cookies, etc.) to errors, logs or events.
export class DownloadDiagnostics {
 #tail='';
 #category:Failure='other';
 #priority=0;
 constructor(private readonly kind:DownloaderKind){}

 push(text:string){
  const lines=(this.#tail+text).split(/[\r\n]/);
  const tail=lines.pop()!;
  for(const line of lines)this.#scan(line);
  if(tail.length>4096)this.#scan(tail);
  this.#tail=tail.slice(-4096);
 }

 #scan(line:string){
  const kind=classify(line);
  if(kind==='other')return;
  // The last "This video is not available" can be a consequence of a script
  // failure. A concrete refusal, rate limit or connection error takes precedence.
  const priority=kind==='unavailable'?1:kind==='component'?2:/^ERROR:/i.test(line)?4:3;
  if(priority>=this.#priority){this.#category=kind;this.#priority=priority;}
 }

 failure(fallback:string,subtitleFailure?:DownloadError){
  this.#scan(this.#tail);
  this.#tail='';
  const kind=this.#category;
  if((kind==='other'||kind==='unavailable')&&subtitleFailure?.failure==='component'&&this.kind==='managed')return subtitleFailure;
  if(kind==='component'&&this.kind==='custom')
   return new DownloadError('other','自定义视频获取程序可能与播放器不兼容，请手动更新或在「高级设置」中清空视频获取程序路径。');
  return new DownloadError(kind,kind==='other'?fallback:guidance[kind]);
 }
}

function classify(line:string):Failure {
 // Match fixed, bounded patterns only. A generic exit code or missing track is
 // never enough evidence that an update will help.
 if(/HTTP (?:Error )?429\b|too many requests|rate.limit(?:ed|ing| exceeded)|请求过于频繁/i.test(line))return 'rateLimit';
 if(/not (?:available|made .{0,40}available) in your (?:country|region)|geo.restrict|copyright|DRM.protected|members.only|join this channel|premium.only|subscription required|VIP会员|大会员|付费观看|版权限制|地区限制/i.test(line))return 'restricted';
 if(/sign in|log[ -]?in (?:is )?required|(?:must|need to|please) log in|authentication required|not logged in|confirm your age|HTTP (?:Error )?401\b|请先登录|需要登录|登录失效/i.test(line))return 'login';
 if(/timed? ?out|ENOTFOUND|connection (?:reset|refused|aborted)|network is unreachable|failed to (?:resolve|establish a new connection)|name (?:or service not known|resolution)|nodename nor servname|proxyerror|unable to connect to proxy|certificate.verify.failed|HTTP (?:Error )?(?:5\d\d|408)\b|网络连接失败/i.test(line))return 'network';
 if(/HTTP (?:Error )?(?:403|451)\b|forbidden|access denied|private video|video is private/i.test(line))return 'restricted';
 if(/addOnDisposeCallback is not a function|(?:challenge solving|signature extraction|nsig extraction) failed|error solving .{0,24}challenge|unable to extract (?:player|signature|initial player response)|no supported javascript runtime|unsupported url|无法解析播放器/i.test(line))return 'component';
 if(/video (?:is (?:no longer |not )available|unavailable|has been removed)|this content isn.t available|HTTP (?:Error )?(?:404|410)\b|视频不存在|视频已下架/i.test(line))return 'unavailable';
 return 'other';
}

# 原生 macOS 契约

0.3.12 在本机主页面的桥上加入 `mediaUpdate(action)`，仅允许 `auto`、`status`、`check`、`install`。渲染器不能传入下载地址、安装目录、版本或脚本。只有显式的 install 会下载组件。Python 使用隔离模式，运行前验证固定来源的成对 wheel，并通过本地派生密钥校验激活记录。组件位于数据目录的 media-components 中，旧版本作为回退项保留。已签名应用目录只读。

字幕任务的可选字段 `failure` 为 component、network、login、restricted、rateLimit、unavailable 或 other。只有 component 可触发组件更新入口。下载器诊断只保留分类结果，原始错误输出不传给渲染器、不写入历史记录。

用户2026年11月13日最新确定：不用Electron，允许当前内置模型开发前端，7个agent分工保留。

构建产物：dist/Tingju(Swift AppKit可执行文件)、dist/renderer(React静态前端)、dist/backend.cjs(Node后端)。包中对应Contents/MacOS/Tingju、Resources/frontend、Resources/backend.cjs、Resources/node、Resources/media。

Swift启动Node子进程，传参backend.cjs，环境TINGJU_DATA_DIR、TINGJU_FRONTEND_DIR、TINGJU_MEDIA_DIR；TINGJU_SECRET_KEY为32字节base64密钥，由macOS钥匙串安全取得，仅进程环境传递，不进源码或日志。服务stdout只输出逐行JSON；stderr诊断不得有密钥。

钥匙串读取可能等待macOS授权，必须在独立后台队列执行；主窗口先显示等待说明，保持可交互。读取成功后回主线程启动Node，失败也回主线程显示错误。关闭窗口或退出时使启动回调失效，防止迟到的读取结果再次启动后台；不修改已有Keychain条目的服务名、ACL或数据。

后端启动本机只读静态服务127.0.0.1随机端口，stdout发送 {event:'ready',port}。Swift在应用WKWebView加载该地址。仅该本机端口的主frame可调用app消息处理器。所有API通过WKScriptMessage→Swift→stdin/stdout，不开放HTTP API。

Swift给前端注入window.tingju（方法定义见src/shared/types.ts）。每个调用发送{id,method,args}；回复{id,result}或{id,error}。前端处理window.__tingjuResolve(reply)。事件 {event:'player'|'job'|'video',data} 调用window.__tingjuEvent(event,data)。录音Uint8Array跨JSON时编码为数字数组，由后端还原，返回录音同理。

0.3.11 的 `testSpeechModel(connection, protocol)` 与视频转写共用音频传输和时间戳解析。识别协议包括 openai、gemini、dashscope、volcengine 和 deepgram。当前在线连接继续使用原来的语音字段。其余服务通过 `encryptedSpeechServices` 单独加密，不能进入文字模型面板、配置导出或历史记录。选择服务和打开弹窗不发送音频。测试只使用应用内置样本。

0.3.10 的 `openModelSettings(TextModelSettings)` 只接受本机主 frame，通过 AppKit 的 NSPanel 承载 SwiftUI。取消或没有改动时返回 null，确认时返回当前配置组的文本连接与厂商设置。厂商草稿测试复用 Node 的 `listModels` 和 `testTextModel`，请求 ID 使用 `model-panel-` 前缀，迟到的回复不能转发给 WebView。配置组内的 `modelPanel` 通过既有加密器整体保存为 `encryptedModelPanel`，导出时排除。旧数据没有这个字段时仍按原配置连接。

Swift本地处理navigate、browserBack、setBrowserBounds、setViewMode、player，剩余方法转发后端。importCaptions需要Swift打开文件选择器，并以内部method importCaptionFile调用后端(args:[videoId,path])；后端不允许前端直接调用该内部方法。普通前端允许的方法白名单与types对应。

后端可能反向请求Swift：{event:'hostRequest',id,method:'captionTracks',args:[videoId]}或method:'fetchCaptions',args:[httpsUrl]。Swift完成后通过stdin写{hostResponse:id,result}或{hostResponse:id,error}。captionTracks必须核对YouTube当前视频ID；fetchCaptions仅允许https的youtube.com/api/timedtext或video.google.com/timedtext，附带仅匹配该URL的WK cookies、禁止跳转其他主机，30秒超时。Node不得对未知URL请求宿主。

YouTube使用独立WKWebView，只有player消息处理器，无app桥。浏览/搜索历史保留，学习模式将原生视图限制到前端上报的video slot bounds，应用侧切换到弹窗或收藏/设置时隐藏YouTube视图。状态轮询150ms（或页面内定时postMessage），字段见PlayerState。离开watch/SPA切换时及时更新视频ID，不把旧字幕配给新视频。

PlayerState.loading表示主文档导航；开始时清除上次失败，主文档30秒未完成会停止加载并发出可手动重试的中文错误。WKNavigation票据及私有documentToken用于拒绝过期完成/失败/旧文档帧。导航错误在后续poll帧中持续保留并ready=false，只能由新的主导航begin清除，避免旧页面继续播放误报成功。学习CSS仅在合法视频路径且存在movie_player内video时生效；无播放器的加载、consent及错误页保留可见内容。

player seek命令必须等待HTMLMediaElement真实seeked后才返回SeekReceipt{seekToken,time,paused}；恰好位于目标且没有正在seek时可直接确认。seek期间帧不携带seekToken，完成后每帧携带此次原生UUID，前端只消费已确认的同token帧。seek超时15秒或视频切换时reject并清理。seek.stopAt可为练习建立隐藏metadata TextTrack的VTTCue.pauseOnExit，保持原始句末时间；不支持该API时明确报错、保持暂停，不用150ms轮询猜测替代。普通seek清除句末边界，pause默认保留以支持中途继续；退出练习使用pause.clearStop=true。CLI测试覆盖事件/边界接线，真实WebKit媒体时钟精度另需原生播放验收。

指定范围循环同样使用stopAt。PlayerState及SeekReceipt的boundaryReached标记只由同token/current cue的正常exit置位（显式在已过cue末端处play会保持暂停并重发该标记以恢复下一圈）。普通paused帧或越界时间不能证明自然到达边界；seek触发的exit不标记。新seek、显式pause、clearStop清除标记；UI收到用户pause意图时须先本地记录manualPaused，拒绝已在途的旧boundaryReached帧。中途恢复保留位置，只有到达句末才由核心重新seek开始下一圈。
退出循环使用play.clearStop=true原子清除cue并续播；退出练习使用pause.clearStop=true清除cue并暂停。

运行时缓存、模型缓存、录音和学习数据只写Application Support听句。开发/验收用任务目录覆盖，不能修改签名后的app包。Python运行使用-I -B，模型优先捆绑路径。前端MediaRecorder须由用户开始按钮触发，Swift UIDelegate仅允许本机origin的麦克风，NSMicrophoneUsageDescription中文。

0.3.0 的 `importLocalProvider()` 只由本机受信页面显式调用：只读查找 Magpie 本机端口，验证回环地址 `/api/hello` 的服务身份，按官方接口使用应用标识 `magpie-echo`，保留已选模型与独立识别配置；未发现服务时兼容已有 Claude 本机代理配置，不导入 Codex 登录令牌、不修改 Magpie 配置。连接成功不等于所选模型账号授权有效。

本机学习文档的 WKNavigation 在 load/reload 返回时立即登记。迟到的占位页 start/finish 回调不得覆盖新导航或消费其就绪、回复队列。

桌面壳源代码放native/，可使用swiftc直接构建，构建缓存放work/。所有Electron源码在迁移验证后移除，最终package无Electron。


## 0.2 平台与 Chrome 登录扩展

平台为 `youtube | bilibili`。既有 YouTube 11 字符 ID 保持不变；Bilibili 学习记录键为 `bilibili:BVxxxxxxxxxx:pN`，P 从 1 开始。`navigate(input, provider?)` 对完整链接自动识别平台，对搜索词使用选定平台。远端仍为一个隔离 WKWebView，HTTPS 白名单仅 YouTube/youtu.be 与 bilibili.com 子域/b23.tv，任何重定向仍须满足白名单。

Bilibili 状态通过当前官方播放器 `window.player.getManifest()` 的 bvid、aid、p、cid，与 URL 和相应 `__INITIAL_STATE__.videoData.pages` 核对；AV 链接只在其 aid 与运行态一致时归一为 BV。PlayerState 增加 provider、cid（字符串）。P/CID 切换清理旧 seek token、句末 cue 和字幕 URL 登记；不将旧 P 的可播放 video 当作新 P ready。学习 CSS、快捷键、真正 seeked 回执及句末 pauseOnExit 与原有学习状态机复用；若页面使用不支持 TextTrack 的媒体实现，精确句末暂停明确失败，不降级到轮询猜测。

`captionTracks` 对 Bili 返回 `provider:'bilibili', videoId:canonicalKey, cid, format:'bilibili-json'`。宿主仅在当前运行态身份一致后访问精确 `https://api.bilibili.com/x/player/wbi/v2?bvid=…&cid=…`，该请求可附匹配的 WK cookies；响应回到主线程后再读一次运行态，拒绝已经切换的 P。仅从匹配响应登记具体 HTTPS 字幕 URL；目前 CDN 主机限 i0/i1/i2/aisubtitle.hdslb.com，路径限 `/bfs/subtitle/…json` 或 `/bfs/ai_subtitle/…json`。后端 `fetchCaptions` 只有当前 BV/P/CID 下已登记的完整 URL 才能获取 Bili 字幕；CDN 不附任何账号 Cookie，禁止跨主机重定向。不提供 mediaCookies/getMediaCookies 或账号 Cookie 文件接口；匿名媒体不可用时走明确错误，不能将 Chrome 凭据交给 Node/yt-dlp 下载过程。

远端采用 `WKWebsiteDataStore(forIdentifier:)` 专用持久资料。随机 UUID 写到当前 dataDir 的 `browser-store-id`（0600），重启复用；另一个 dataDir 使用另一 UUID。本机 appView 继续 nonPersistent。Chrome 导入仅处理目标平台域及其真正子域，Google 其他服务的 Cookie 不读取/导入。

本机新增 `listChromeProfiles()` 返回 `{id,name,isDefault}[]`，以及 `importChromeLogin({provider,profileId?})` 返回 `{imported,skipped,status}`。它们由 Swift 本地处理，绝不转发后台。默认选 Chrome 的 last_used；用户可选择明确 profile；不合并多个 Chrome profile。原生全局 importBusy 覆盖整个 helper 读取、旧平台 Cookie 删除及新 Cookie 安装过程，离开/重入设置仍不能并发导入。替换只清理所选平台的旧记录；没有取得有效条目时保留原有登录。

`ChromeLoginTask` 以固定 bundled Python `-I -B` 启动 `chrome-login.py`，私有 stdin/stdout JSON，关闭 stdin 后读取。只读 SQLite `mode=ro`/query_only，SQL 按目标 host 边界筛选后才解密，无数据库复制；保留 live WAL 一致性，不使用 immutable。只支持已验证的 macOS v10 AES-CBC，严格 PKCS7 及 v24 SHA256(host_key)；未知版本拒绝。分区 Cookie 跳过并计数，不扁平化；保留 HttpOnly、Secure、SameSite、host-only、path、session/expiry，Swift 在写入 WebKit 前再次校验。Chrome Safe Storage 通过系统正常授权读取，不改 ACL/条目；钥匙串访问在 helper，主窗口不阻塞，退出终止 helper 及其 security 子进程。Cookie/密钥只存在 helper、Swift 私有内存与 WK CookieStore，不能进入 renderer、后台、日志或普通文件。

构建额外复制 `dist/chrome-login.py`，打包对应 `Resources/chrome-login.py`。CLI 合成测试包括 SQLite WAL/域筛选/严格解密、Cookie 属性保留、独立持久 store UUID、跨 P/CID/AV 播放绑定。解密计数通过不等于网站已接受登录，真实账号态与 WebKit 播放仍需原生界面验收。

Chrome Cookie 属性兼容：Foundation 对 Secure 与 Discard 采用键是否存在的语义，false 时必须省略键；持久 Cookie 必须回读 isSessionOnly=false 且 expiresDate 与输入一致。Foundation 无法保留 SameSite=None，因此 None 和 unspecified 显式收紧为 Lax，禁止将 nil 当作 None。该策略限制跨站发送，不放宽原 Cookie 权限。

前端学习队列调用 player(command, selectedVideoId)，原生在执行前与当前 canonical key 比较，并向页面传同一 expectedVideoID。play/rate/seek 均检查页面 runtime 身份，pause 可用于防御性停止。已开始应用恢复命令时出现新 ready 视频必须启动新generation，取消旧队列剩余命令。

在线转写设置独立于翻译：`transcriptionBaseUrl` 非空时只使用 `transcriptionApiKey`；为空时服务地址和密钥一起继承翻译配置。两个密钥分开加密保存，不能把翻译密钥回退发送到独立转写域名。`transcriptionProtocol` 支持 OpenAI multipart 与 Gemini 原生音频。在线音频按约 45 秒分块、最多2路并发，字幕时间累加真实分块时长。

`VideoRecord.captionStatus` 为 `translating` 或 `ready`，旧记录缺省视作完整。每批原文和中文均完成后通过 video 事件发布。`caption-drafts` 保存续译状态。`saveVideo(progress, 'progress')` 仅传视频 ID、进度、倍率、字幕偏好和时间戳，成功时不返回字幕。旧客户端传完整记录时仍只更新进度字段，并返回当前记录供旧调用方使用。人工修正优先于迟到的翻译结果。 后台分句与续译遇到模型 HTTP 502、503 或 504 时，原请求最多再试两次，共用原超时；取消也会中止等待。认证失败或限额错误直接报告。

进度只在学习页记录，离开前保存；浏览同视频不会将缓存学习位置覆盖为0。播放器 ready 需有限且大于0的时长。seeked 必须确认实际位置与目标相差不超过0.25秒，`play:false` 在事件处理完成后再次暂停；失败的恢复保留原进度，等待用户重试或主动定位。

## 0.3.14 原声校对与分句

平台字幕使用本机私有 PCM 缓存。自动字幕按词对齐本机识别结果，人工字幕只补未覆盖的人声段。每个模型窗口选择 `dialogue`、`turns`、`punctuated` 或 `continuous`。文字模型可提出句界和标点，程序将结果映射回同一批词。校对结果带有可选的 `CaptionWord.heardMark`、`CaptionWord.needsReview` 和 `Caption.needsReview`。人工改过的行不显示机器复核提示。

`Caption.audioChecked` 标识已处理的草稿，`pendingOrganization` 表示还要整理。窗口以已发布末尾加 180 秒为目标，初读额外 15 秒，末句不完整就继续读。按已消费词的出现次序保留尾部，逐句校验 ID、时间、词序和重复。每批定稿后并发翻译，已验证的译文按 ID 或相同来源、时间和原文复用。模型服务短暂失败时保持已发布的双语前缀，续译不改动手动修正和录音。分句没有 50 词或 12 秒的硬拆分。

## 0.2.5 朗读、快捷键与语义断句

本机桥新增 listSpeechVoices()、speak({requestId,text,voiceId?})、stopSpeech()、onSpeech(callback)。Swift AVSpeechSynthesizer 只使用已安装标准英语声音，最多 4000 字符；事件状态为 speaking/finished/cancelled/error。替换或停止请求同步失效旧回调，开始超时明确报错。外部网页不可调用语音桥。播放原声、跳转、导航、离开学习模式和退出均停止语音；普通暂停不停止语音。前端在暂停成功后才朗读，读完不自动恢复视频。

远端学习快捷键在 documentStart 的 window capture 注册，与 documentEnd 的播放器状态采集分开；重复按下和对应 keyup 不再交给平台默认处理。本地 capture 统一排除可编辑、IME 和组合键，range 方向键保持可用。前端播放意图跨 IPC 回执保留；显式暂停立即执行，取消旧 seek，失效旧队列 play/seek，后续操作等待取消收束。对旧 videoId 的迟到暂停不影响新视频。

Caption 可含 words[{text,start,end,estimated?,joinLeft?}] 与 sentenceVersion:1。joinLeft 为可缺省布尔字段，true 表示与前词之间不插入空格，用于保留日文、数字和英文缩写混排的实测词起点；既有数据保持原行为。语义模型只提供连续覆盖词索引，不生成时间或改写原文。源中无逐词时间时明确标 estimated。修改原文或时间会清除旧 words/sentenceVersion。organizeCaptions(videoId) 通过已有模型整理旧字幕，成功后原子替换；取消、失败、并发字幕修改及新录音不会覆盖原记录。人工修正与录音对应片段受保护，收藏快照不迁移。保存进度仍只更新位置/偏好。

## 0.2.6 字幕来源与局部重新同步

- `CaptionWord.estimated` 表示起点仅为段内或粗锚估算，`endEstimated` 单独标识词尾推算；`cueId` 用于追溯来源，不等同于自然句边界。
- `VideoRecord.captionPipelineVersion:2` 表示从新版独立规范化路径生成；`captionRevisionId` 对应本机私有来源历史。旧草稿不会直接被标成新版；旧成品保持可读，但重新断句须先显式修复来源。
- `resyncCaptions(videoId,{captionIds,anchorCaptionId,targetTime,expected,duration?})` 只接受连续范围，以第一个 ID 为锚。`expected` 是完整选中 Caption 快照，后台原子比较；时间整体平移，文字、译文、ID、精度与关联保留。改变的句子标 `timingAdjusted`，后续整理保护它。范围外字幕不调整，不允许隐式越过范围外字幕。
- `undoCaptionSync(videoId,revisionId)` 只撤销当前 `lastCaptionSync` 指向的记录，受影响字幕再次编辑后拒绝覆盖；范围外的新编辑保留。两项 RPC 不获取音频、不调用模型、不触发全片生成。
- 原生仅将这两项暴露给本机受信页面，播放器远端桥不能访问。界面进入同步前停止 TTS/录音回放、暂停视频；正在麦克风录音时禁用入口。
- `caption-history` 使用私有目录与 0600 文件，保存原始正文、安全来源字段、规范化计数及词流、模型分句往返和最终版本；没有请求认证头、Cookie、模型配置或带签名字幕 URL。写入失败先报错，不提交新版本。发布包扫描拒绝该目录。

## 0.2.7 旧课保护、统一时间边界与证据驱动规范化

- 打开已有课程（含 `captionStatus:'translating'`）只读取本地存档，不自动发起模型或网络请求。显式 `continueTranslation(videoId)` 固定原有句界、时间与 ID，仅补空译并分批落盘，兼容旧版与 v2 课程。
- 显式修复或重新整理使用独立 `.repair.json` 草稿；只有获取、分句与翻译全部完成且期间无并发手改时才原子替换正式课程，并写入单课回退快照 `.rollback.json`（`hasCaptionRollback:true`），可通过 `rollbackCaptions(videoId)` 回退。导入英文字幕标记 `imported:true`（`source` 仍为 `'automatic'`），模型不可用时保留原双语课或先发布英文草稿。
- `Caption` 分离 `sourceTiming`、`userOffset` 与实际播放边界（`derivePlaybackBounds`）。`resyncCaptions` 允许所选范围内任意 `anchorCaptionId`；单句或范围调整触碰 `endEstimated` 显示尾巴时仅收缩播放边界并保留邻句 `sourceTiming`，触碰可信发声词时提示扩大范围。`undoCaptionSync` 保留同步后手改的中文译文；英文或词时间变更导致无法安全撤销时自动清除 `lastCaptionSync`。恢复原始文本保留后续本地同步偏移。
- 原生桥白名单新增 `continueTranslation` 与 `rollbackCaptions`。`playerCommandScript` 对冷启动首次偏离目标超过 0.25s 的 `seeked` 重试一次目标时间；前端点句跳转在收到对应 `SeekReceipt` 前锁定目标句，并吸收音频帧级落地偏差。

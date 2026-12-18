# Echo · 听句

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Echo 是面向中文用户的 macOS 精听软件，支持 YouTube、Bilibili 与腾讯视频。桌面窗口和独立视频页面采用 Swift AppKit 与 WebKit；学习界面使用本机 React 页面，Node 进程负责字幕、模型调用与本地存储。应用不使用 Electron。

在软件内选择平台后浏览或搜索，选定视频后查看中英字幕。普通观看时，点击句子会从句首重听原声，并继续后续内容。单词与短语查询、单句或片段循环、收藏、字幕修正、听写、跟读录音和收藏复习均有独立入口。Bilibili 不同分 P 使用独立学习记录。

## 下载 macOS 版

从 [GitHub Releases](https://github.com/catmo-h/echo/releases/latest) 下载应用 ZIP。适用于 Apple 芯片及 macOS 14 或更新版本。解压后将 Echo.app 拖入「应用程序」。首次使用自动字幕、音频识别或 Chrome 会话导入前，双击压缩包里的「安装媒体工具.command」，完成后重新打开 Echo。本地识别及原声校对模型会在首次使用时下载。若从旧版升级且媒体工具已安装，请再次运行新版安装脚本更新识别组件。

## 0.3.14 分批原声校对与整句学习

新课程按约三分钟发布双语字幕。每一批先多读约 15 秒，遇到没有说完的句子就再向后读。上一批结束于完整的句尾，已读但未发布的词留给下一批。已保存的旧课不会自动重排。要用新版流程重听已保存视频，可在字幕菜单选择「修复字幕来源与重复」。只选「按完整句整理」会沿用原有词和时间。

- 有人工字幕时，保留底稿，只对缺少字幕的人声区间做本地识别。平台自动字幕按时间与本机 Whisper 结果对照，再复听分歧处的短片段。默认英文校对使用`small.en`（首次使用时下载），个人选择的其他非 tiny 模型沿用原设置。字幕有疑问时显示「待核对」，鼠标移到当前句的标签可看相关词。
- 每个窗口根据内容选择短对话、多人轮流发言、已有标点或连续讲述的策略。模型初分后再复核相邻句，程序校验词序、出现次数和时间。完整长句可以在界面换行，仍可整句播放、收藏和跟读。
- 短句处理借鉴 [Netflix 英文字幕规范的词组保护原则](https://partnerhelp.netflixstudios.com/hc/en-us/articles/217350977-English-USA-Timed-Text-Style-Guide)和 [Deepgram 对语音停顿的处理](https://developers.deepgram.com/docs/understand-endpointing-interim-results/)。停顿是判断线索，只有语义连贯时才采用对应边界。没有为此增加在线语音服务。
- 断句和翻译使用设置中选定的文字模型。翻译请求附带相邻原文，按字幕 ID 匹配结果，保留已通过检查的译文。视频原声校对在本机运行，仍需联网获取视频音频。首次准备增加了本地识别和模型复核时间。用户已选的无字幕在线识别服务仍按设置工作。

开发验证可执行 `npm test`、`python3 tests/proofread_test.py`、`npm run build`、`node scripts/test-native.mjs` 和 `node scripts/check-frontend.mjs`。合成样例覆盖词序、跨批长句和重试等边界，真实视频仍要单独验收。

## 0.3.12 视频获取组件

Echo 的媒体工具包含 [yt-dlp 2026.12.12](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) 和 [yt-dlp-ejs 0.9.0](https://github.com/yt-dlp/ejs/releases/tag/0.9.0)。安装媒体工具后即可使用新的下载器。

启动时 Echo 在后台向 PyPI 查询 yt-dlp 的正式版本。查询只请求公开的版本信息，不附带视频链接、登录会话或模型密钥。成功结果会缓存 24 小时。检查失败时，已有版本仍可使用。

- 在「设置 → 本机工具状态」点「重新检测」可立即检查版本。有新版时点「立即更新」，Echo 会下载经过配对的两个组件。设置了自定义视频获取程序路径时，Echo 优先使用该程序并跳过组件更新。
- 如果播放器发生变化，字幕任务会提示「更新并重试」。升级成功后会重试当前视频。对于已保存完整字幕的课程，只更新组件。请在字幕菜单里另行确认「修复字幕来源与重复」。
- 新组件需要通过文件校验和启动检查才能启用。更新失败会保留可用版本。如果更新文件损坏，程序会尝试上一可用版本或内置版本。用户学习记录和平台登录数据独立保存。
- 网络连接、平台登录、限流、视频下架或访问受限会分别提示。组件更新无法解决所有平台访问问题，仍可导入自己已有的字幕。

## 设置与语音识别

「设置」首页保留四个入口。「管理模型」打开原生文字模型面板。「设置语音识别」选择音频转字幕的模型。「管理平台登录」选择 Chrome 配置并逐个平台导入会话。「重新检测」检查已保存路径下的本机工具。网络代理、视频获取程序、音频转换程序和本地识别程序路径都在「高级设置」中。

### 语音识别

默认使用本地 Whisper。`tiny.en` 用于 YouTube 英语视频，`small.en` 用于英文原声校对。Bilibili 和腾讯视频自动使用多语种 `tiny`。使用自定义识别程序时，在「高级设置」填写程序路径，在「设置语音识别」填写模型文件路径。

在「识别服务」选择在线厂商和模型，填写该厂商的密钥。点「测试连接」会发送一段约 2.5 秒的内置合成音频，可能产生费用。实际使用在线识别时，视频音频会分段发送到所选服务。启用本机回退后，从第一个失败片段开始使用本地识别。点「完成」回到设置页，再点「保存设置」生效。取消和 Esc 会放弃这次弹窗内的修改。

| 服务 | 模型 | 时间定位 |
| --- | --- | --- |
| 阿里云百炼 | [Qwen Audio ASR 3.1 与 3.0 Flash](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-http-api)、[Fun-ASR-Flash](https://help.aliyun.com/zh/model-studio/fun-asr-flash-recorded-speech-recognition-http-api) | 句和词。可填[业务空间专属地址](https://help.aliyun.com/zh/model-studio/base-url) |
| 火山引擎 | [豆包录音文件识别极速版](https://docs.volcengine.com/docs/doubao-voice/large-model-recording-file-lite-recognition-api?lang=zh) | 分句和分词，需开通极速版，使用新版控制台密钥 |
| Groq | [Whisper Large V3 Turbo、Large V3](https://console.groq.com/docs/speech-to-text) | 音频片段 |
| Deepgram | [Nova-3](https://developers.deepgram.com/docs/utterances/) | 分句和单词 |
| OpenAI | [gpt-4o-transcribe-diarize、whisper-1](https://developers.openai.com/api/docs/guides/speech-to-text) | 说话人片段或普通片段。官方计划于 2027 年 2 月 26 日停用这两个模型 |
| Google Gemini | [3.8 Flash](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash)、[3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) | 音频理解模型估计的时间，可能有偏差 |

预设仅提供接口配置。在线权限、额度、可用地域与识别效果需用自己的账户核实。「自定义在线服务」可选择转写协议，填写基础地址和模型 ID。仅当文字服务同时提供对应的音频接口时，才勾选复用地址和密钥。更换服务地址后需要重新填写密钥。

### 文字模型

在「设置 → 管理模型」打开原生面板。点击当前模型可展开偏好。常用入口下的「展开」列出更多厂商。应用会保留当前使用的本机服务，打开面板不会自动切换模型或发送测试请求。

在厂商页粘贴 API Key，按需展开「高级设置」选择接口、修改地址和模型。预设仅供选择，具体权限以厂商实际返回为准。「获取模型列表」和「测试连接」使用当前草稿发送请求。测试连接会发送简短的对话请求，可能产生费用。服务没有模型列表时，可直接填写模型 ID。

「保存」暂存厂商配置，「设为默认模型」同时选中它。回到模型设置点「保存并完成」，只写入文字模型的改动。语音和工具路径草稿保留在设置页。厂商密钥在本机加密保存，加密密钥由系统钥匙串保护。旧版配置组随原有设置保留。

问答和导读用于查词与句子解释，字幕翻译用于字幕断句与翻译。两者可跟随默认模型，或从已配置厂商中单独选择，也可手动指定模型 ID。「深度思考」目前控制 DeepSeek 官方对话接口。精翻会加强对语境、指代和术语的要求。后台情景精修默认关闭，打开后每批字幕发布前会再调用模型校对，增加用量与等待时间。校对失败时沿用初译。

单独检查 SwiftUI 状态可运行 `node scripts/test-model-panel.mjs`。设置 `TINGJU_PANEL_PREVIEWS="$PWD/work/model-previews"` 可额外输出测试数据渲染的界面截图。

## 开发环境

- Apple 芯片的 Mac，macOS 14 或更新版本。
- 已安装 Xcode Command Line Tools，能够运行 `xcrun` 和 `swiftc`。
- Node 22.19 或更新版本，以及 npm。
- 准备便携媒体环境时需要 `uv`；安装依赖和首次下载语音模型需要网络。

```bash
npm ci
node scripts/setup-media.mjs --portable --download-model --multilingual
npm run build
npm start
```

媒体准备脚本仅修改项目 `.media` 下的独立 Python。若 `uv` 不在 PATH，可加 `--uv /绝对路径/uv`。若网络需要代理，为当前命令设置 `HTTPS_PROXY` 和 `HTTP_PROXY`，并为本机服务保留 `NO_PROXY=localhost,127.0.0.1`。

`npm run build` 生成下列产物：

| 产物 | 用途 |
| --- | --- |
| `dist/Tingju` | Swift AppKit 与 WebKit 桌面宿主 |
| `dist/renderer` | 本机学习界面 |
| `dist/backend.cjs` | Node 后台服务 |
| `dist/chrome-login.py` | 仅供原生进程调用的 Chrome 导入组件 |

## 学习数据与网络服务

Echo 将课程、收藏、录音和字幕修正存放在本机，默认路径为 ~/Library/Application Support/听句。平台会话可从 Chrome 按需导入。密钥在本机加密，主密钥由 macOS 钥匙串保存。

使用在线翻译、查词或语音识别时，Echo 会把对应文本或音频发送到用户选择的服务。首次启用组件更新检查后，Echo 会向 PyPI 查询公开版本信息。组件安装须手动发起。

## 测试与打包

~~~sh
npm test
node scripts/test-native.mjs
node scripts/check-frontend.mjs
npm run package -- --media-on-demand --zip-only --output-dir ./outputs
~~~

界面测试依赖本机 Chrome，可用 TINGJU_CHROME_PATH 指定可执行文件。打包需要 Apple 芯片版的官方独立 Node 运行时。公开包附带媒体工具安装脚本，可单独下载上游工具。构建和打包默认使用本机 ad hoc 签名。证书配置方式见[代码签名说明](scripts/LOCAL_SIGNING.md)。

## 许可证

Echo 项目源码采用 [MIT 许可证](LICENSE)。[模型服务图标](public/model-icons/LICENSE.txt)来自 LobeHub，保留其原始许可和版权声明。依赖、下载的媒体工具及模型适用各自的许可证。

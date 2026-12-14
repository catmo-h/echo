# Echo 贡献规则

- 使用 Swift AppKit、WebKit、React 和 TypeScript。Node 运行本地后台服务。
- 外部视频页面仅能报告播放器状态。只有应用的本地页面能调用应用桥。
- 保留手动修正、跟读录音和已发布字幕。Bilibili 按 BV、分 P 和 CID 隔离学习状态。
- 测试使用合成配置和字幕。提交前检查日志、密钥、录音、课程状态和登录数据是否进入 Git。
- 运行 npm test 验证字幕和后台行为。运行 node scripts/test-native.mjs 验证原生应用桥及窗口行为。

# macOS 代码签名

构建和打包默认使用 ad hoc 签名，方便在自己的 Mac 上构建和测试。要使用个人开发证书，请在当前终端设置 ECHO_SIGNING_IDENTITY，值为本机钥匙串中代码签名证书的 40 位 SHA-1 指纹。以下命令列出本机可用身份。

~~~sh
security find-identity -v -p codesigning
~~~

Swift 可执行文件和应用包使用同一个签名配置。签名步骤通过 macOS 钥匙串调用证书，不需要导出私钥。应用分发证书和 Apple 公证由发布者另行办理。

~~~sh
codesign --verify --deep --strict /path/to/Echo.app
codesign -d --entitlements - /path/to/Echo.app/Contents/Resources/node
~~~

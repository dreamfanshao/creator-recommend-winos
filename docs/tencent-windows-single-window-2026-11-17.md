# 腾讯云 Windows 单窗口验证（2026-11-17）

实测结论：日本环境 1 的登录态可以从 Mac 复制到原腾讯云香港 Windows 服务器；关闭重开后仍保持登录，项目的采集流程可在服务器运行。这里只验证了一个窗口和一次短时采集，未完成整个管理台的正式部署，也未验证长期或多窗口运行。

## 环境与结果

| 项目 | 结果 |
| --- | --- |
| 服务器 | 腾讯云香港，124.156.141.30，lhins-krs3adb9，Windows Server，2 核 / 4 GB |
| 测试窗口 | 日本环境 1，japan-1@example.com |
| 内核 | 两边均为 CloakBrowser 145.0.7632.109.2；浏览器返回版本 145.0.7632.109 |
| 指纹种子 | 两边均为 697959549（只核对种子，不代表跨操作系统的全部指纹指标相同） |
| 出口 | 两边均为 133.169.1.91 / JP；服务器浏览器通过 ipinfo、ip.sb、ip-api 实测一致 |
| 语言 / 时区 | ja-JP / Asia/Tokyo |
| 登录态 | 导入 11 个 Instagram Cookie 和 1 个 origin 的 localStorage；身份哈希一致，登录界面元素确认通过 |
| 持久化 | 关闭服务器窗口后重新打开，无需密码或验证码，账号身份仍一致 |
| 采集 | 12 页，131 个去重博主；state=stopped，endReason=time，error=null |
| 社交操作 | 本次关注、取关、收藏均为 0 |

运行编号 `1794916329652`。北京时间 19:52:09 启动，19:52:29 开始采集，19:55:21 完全结束。时间条件设置为 2 分钟；收尾并非到时立即退出，因此实际采集阶段到完全结束约 2 分 51 秒。

## 服务器独立测试目录

目录为 `C:\cloak-window-test`，ACL 限定 Administrator 和 SYSTEM。没有部署到原比特浏览器目录，也没有复制本地数据库或其他窗口。

- Node：便携版 24.22.3，下载后核对官方 SHA-256。
- 浏览器：官方同版本 Windows 内核，下载器通过 Ed25519 签名和 SHA-256 校验。
- 引擎：`engine`，运行数据与登录态位于 `data`。
- 入口：`start-engine.ps1`；手动计划任务 `CloakSingleWindowTest`，没有定时触发器，需要 Administrator 交互会话。
- 采集：`engine\test-collector.cjs`，由本项目 GrowRunner 打包；使用独立 `collector-result`，未启动项目主 API。
- 结果：`collector-result\test-status.json`、`runs.jsonl`、`collected.jsonl`。
- 采集包 SHA-256：`d11249b571c8c1dd0fbef30315b80740a94482f5e822794e7a8d0118d9bd7bca`。

采集进程的配置为 `GROW_ENGINE_URL=http://127.0.0.1:50329`、`GROW_ENGINE_TOKEN_FILE=C:\cloak-window-test\data\cloak-api-token`。

## Windows 代理适配

首次尝试直连带认证的 SOCKS5 代理时，Windows Chromium 返回 `ERR_NO_SUPPORTED_PROXIES`。当时出口校验失败是网络请求失败，不是测到了其他国家或 IP；用不含登录态的临时窗口完成了诊断。

服务器增加 `engine\start-with-bridge.mjs`，仅监听 `127.0.0.1:50330`，只允许连接环境定义中配置的代理地址。引擎设置为 `chainEnabled=true`、`systemProxyOverride=127.0.0.1:50330`，由原有代理链代码处理 SOCKS5 认证。引擎 API 只监听 `127.0.0.1:50329`。两端口均未对公网开放。

Windows 上 Mac 专用的隐藏窗口方法会记「隐藏窗口失败(不影响运行)」，本次采集不受影响。

## 本地运行与版本范围

本次操作没有修改本地业务源码、`.env`、数据库或重启本地服务。只短暂打开了已停止、未在轮动队列中的日本环境 1，导出后立即关闭；服务器始终在本地窗口关闭后才打开。

测试期间另有源码更新：`rotation.ts` 修改时间为 19:48:58，`runner.ts` 为 19:52:55，本地 API 进程随后于 19:52:56 重新启动。此次线上运行使用此前已生成的采集包，因此结论不覆盖这些后续源码修改。

## 清理与后续

两端的原始登录态导出文件、含代理凭据的环境导出文件均已删除；服务器环境目录内正常持久化的登录态保留。临时网络诊断窗口已删除。测试结束后日本窗口在两端均关闭。

临时新增的腾讯云与 Windows SSH 白名单规则，以及本机 Surge 临时路由均清理；原有规则保留。停止 Windows 计划任务时，子 Node 进程可能继续监听，需再按 `C:\cloak-window-test\` 的可执行文件路径确认并停止，不能只看计划任务的 Ready 状态。

最终在 Windows 交互终端确认：测试目录下 Node 进程数为 0、50329/50330 监听数为 0、临时 Windows 防火墙规则数为 0。腾讯云控制台确认临时规则已移除，Surge 返回无临时规则。

控制台在验证时提示服务器「今天到期」，本次没有续费。正式使用前需要确认服务器有效期，并明确由哪一端使用这个账号，避免同时运行相同登录态。

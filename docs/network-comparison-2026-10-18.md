# Mac / 腾讯云网络对比（2026-10-18）

本轮只做匿名网络诊断，没有提交 Instagram 凭据，没有进行购买或修改 Surge 全局配置。原手工登录窗口已被用户删除，以下是新建诊断窗口的结果，不能追溯证明历史登录当时的路由。

## 已确认的关键差异

Mac 的 Surge 当前处于规则模式。同一窗口访问不同域名，会走不同代理路径：

- `www.instagram.com`：Surge CLI `rule explain` 命中 `Instagram.list → Amy_USA → 美国 01 (AnyTLS)`。
- `ipinfo.io/json`：命中 `FINAL → US-Static (HTTP) → Static_Front`。US-Static 指向 `108.165.19.72:12323`，其保存凭据与比特配置在内存比对一致。
- 新诊断窗口通过 `127.0.0.1:6152` 请求 ipinfo，返回 `108.165.19.72`。这只验证该查询域名的出口，不能证明 Instagram 也使用该出口。
- 无 Cookie、无登录信息的 Instagram HEAD 请求经本地 HTTP 代理返回 200；HEAD 成功不代表登录成功。Surge 最近请求列表未提供可匹配记录，路由结论来自当前生效规则的解释结果，不是历史请求抓包；未取得 Instagram 实际看到的源 IP。

因此，“Mac 和 Windows 都使用 72、但只有 Windows 登录失败”尚不是成立的受控对比。不能据此断言虚拟机特征、WebRTC、DNS 或 IP 信誉是密码提示的原因。

## 新窗口实测

| 检查 | Mac：本地 Surge HTTP 6152 | Windows：72 SOCKS5 12324 | Windows：88 HTTP 12323 |
|---|---|---|---|
| 查询页出口 | 108.165.19.72，美国 Utah | 初测失败；16:37:41 UTC 复测 HTTP 200，108.165.19.72，美国 Utah | 88.209.229.141，美国 Minnesota |
| WebRTC | 未观察到额外 IP，候选地址栏为空 | 复测页面显示 No Leak，候选地址栏为空，未观察到腾讯云公网 IP | 页面显示 No Leak，候选地址栏为空，未观察到腾讯云公网 IP |
| WebGL | NVIDIA GTX 1060 3GB / ANGLE | 复测页面和 API 返回 NVIDIA GTX 1060，未显示 Basic Render / SwiftShader | 页面和 API 返回 NVIDIA GTX 1060；未显示 Basic Render / SwiftShader |
| DNS 标准测试 | 4 个中国联通解析器、1 个美国 Cloudflare 解析器 | 复测完成：3 个 Cloudflare 解析器，均标为美国 Boston | 补测完成：6 个 Cloudflare 解析器，均标为美国 Ashburn |
| 浏览器时区 / 语言 | Asia/Shanghai / zh-CN | America/Denver / en-US | America/Chicago / en-US |

限制：

- WebRTC 结果仅表示此次测试未观察到额外地址，并非所有场景下无泄漏的保证。
- DNS 测试看到的解析器归属不等于目标站直接看到了宿主公网 IP，也不能单独证明登录失败原因。
- 新窗口沿用现有模板的部分指纹字段，但 Bit 自动生成的 platformVersion 不同，时区和语言也不同，不能称为完全一致的设备对照。
- 新窗口的 WebRTC 配置字段为 `3`；项目旧自动化配置为 `0`。不能把新窗口的实测结果追溯应用到已删除的历史窗口。
- Windows 的 WebGL 页面文字已读取，但截图时连接关闭。该报告 JSON 的 webgl 项保留了截图错误；独立 `local_surface` 中仍有实际 API 读取值。WebRTC 截图已保存。

## 恢复记录与后续

服务器 DNS 补测曾在 16:33:53 UTC 返回“token 失效，请检查登录状态”。用户重新登录后，16:36:45 UTC 完成 88 HTTP 的 DNS 标准测试，6 个解析器均标为美国 Cloudflare。没有重试 Instagram 登录。

同时复查服务器 `/checkagent`：16:36:03 UTC，72 的 HTTP 12323 和 SOCKS5 12324 均返回内层 success=true，出口 108.165.19.72。随后 SOCKS5 实际浏览器也恢复访问查询页、WebRTC 和 WebGL 页。此前失败与当前恢复是两个时间点的观测，不能断言重新登录本身修复了代理，也不能断言 72 仍持续不可用。

16:39:08 UTC，72 SOCKS5 的 DNS 标准测试也完成，3 个解析器均标为美国 Cloudflare。四类检查已完成；未观察到腾讯云公网 IP 泄漏或软件渲染器名称暴露。服务器先前代理失败的具体原因仍未确定，不能认定是代理白名单。

若继续比较登录，需要一个明确的账号和能核实路由的出口，在相同机器/窗口条件下逐项改变变量；当前结果不能判定 72 是否能登录 Instagram，也不能把此前六次错误提示简单归因于账号密码或代理信誉。

此前六次自动登录实际顺序使用同一个 88 HTTP 代理，不是六个独立出口；均未确认登录成功。原配置被删除后，主库原 profile ID 不应直接继续使用。真实推荐链路尚未通过，本轮没有新增推荐结果。

## 与 Claude 的复核

已将脱敏证据发给 VS Code 中的 Claude。Claude 已撤回“服务器泄漏最可能”的推测，确认 IP 查询不能自动代表 Instagram 出口。其初次回复中有一句把历史成功登录出口表述为“已确认美国 01”；经进一步复核，Claude 已接受纠正：只能确认当前规则，历史出口未知。

当前 `verifyEgress` 实际检测的是查询域名出口及浏览器时区/语言。若使用分流代理，应标注检测范围，或要求可审计的固定路由；仅按 127.0.0.1/局域网地址拒绝所有代理并不足以判断有无分流。本轮未实施猜测性指纹或业务代码修改，Human 输入提速尚未实施，dist 保持不变。

## 脱敏证据

- `../.local-review/network-mac.json`
- `../.local-review/network-windows.json`
- `../.local-review/network-windows-proxy88.json`
- `../.local-review/network-windows-proxy88-dns.json`
- `../.local-review/network-server72-check.json`
- `../.local-review/network-windows-proxy72.json`
- `../.local-review/network-surge-routing.json`
- `../.local-review/network-surge-requests.json`
- `../.local-review/network-mac-webrtc.png`
- `../.local-review/network-mac-dns.png`
- `../.local-review/network-windows-proxy88-webrtc.png`

诊断窗口为 `diag-mac-network-1018` 和 `diag-windows-network-1018`。未复制账号 Cookie 或会话；原用户窗口未修改。Windows 诊断副本最后配置为原 72 SOCKS5 代理。
# 实际登录窗口补测（13:03–13:07 EDT）

本轮复查实际登录窗口 `bf9020cd76034b84bf55a84ea6de0e2f`，未更改其指纹。配置为 72 SOCKS5:12324、America/Denver、en-US、webRTC=0；实际 JavaScript WebGL 为 Intel HD Graphics 630，与此前匿名窗口的 NVIDIA 配置不同。

- ipinfo 返回 108.165.19.72 / Utah / America/Denver。
- WebRTC 页面显示 Remote IPv4 为 72，Local/Public WebRTC 地址为空，未观察到腾讯云地址；不代表所有场景均无泄漏。
- 后续 WebGL 和 DNS 检查页导航均返回 ERR_SOCKS_CONNECTION_FAILED，DNS 本轮未完成。
- 随后服务器 Bit checkagent：HTTP:12323 失败，SOCKS5:12324 成功返回 72。尚无法判定是白名单、代理服务、网络路径还是检测站问题，也不能据此解释 Instagram 拒绝登录。
- 本轮两个测试窗口已确认关闭。

证据：`.local-review/network-actual-login72.json`、`.local-review/known72-proxy-recheck.json`、`.local-review/real72-profile-lifecycle.json`。

# 22:09 EDT 以后补测：Surge 与比特代理路径

用户要求确认是否必须经过 Surge，以及比特是否填写错误。本轮仅匿名网络诊断，未提交 Instagram 登录、未变更代理或指纹、未改 Surge 全局规则。

## 证据

- 活跃 Surge 配置 `wangfeifan-static` 的 US-Static：HTTP、108.165.19.72:12323、underlying-proxy=Static_Front；当前 Static_Front 选择“美国 01”。从本地活跃文件在内存比对，用户名和密码与项目加密代理均一致。CLI 导出的 effective profile 会遮罩地址和凭据，不能用遮罩值比较；最初该比较已标记无效，以活跃原文件审计为准。
- 实际服务器登录 profile：SOCKS5、108.165.19.72:12324；其用户名和密码与原始 72 profile 完全一致。
- Windows 绕过比特，用 curl 直接请求 72：HTTP 对 ipinfo/Instagram 均在 CONNECT 阶段收到 403；SOCKS5 对两站均 exit=97，尚未获得目标网站 HTTP 响应。
- 为区分认证与目标访问限制，又通过 Windows 原生 TCP socket 做 SOCKS5 握手：两个目标均 TCP 成功、选中用户名密码方法 02、认证结果 00、CONNECT 回复 02。这表明认证被接受，后续连接被代理规则拒绝。依据 RFC 1928，REP=02 为 connection not allowed by ruleset；RFC 1929 的认证 STATUS=00 表示成功。
- Mac 经 Surge HTTP 127.0.0.1:6152，ipinfo 成功返回 72。当前规则对 Instagram 仍命中 Amy_USA → 美国 01，未经过 72；Instagram 匿名 HEAD 200 不能作为 72 登录成功证据。
- Mac 开启 Surge 增强模式，系统到 72 的路由为 utun4；对 72:12323 的规则解释也命中 US-Static。因此 Mac 的显式代理 curl 失败不能称为“绕过 Surge 的真正直连”，也不能据此判定 Mac 本地网络拒绝。
- Surge 的指定策略 http probe 在两个策略下均报 HTTP/2 bodyless-response 协议错误，测试无结论；external-ip 测试不支持 HTTP 代理 UDP，亦不能用来证明代理故障。

## 结论与边界

比特和 Surge 使用的 72 凭据一致，服务器 SOCKS5 认证成功，当前不能归因于比特字段填写错误。Surge 有一层前置连接，而腾讯云是直接连接 72；目前直接路径的目标连接被代理规则拒绝，链式 HTTP 路径能访问 IP 检测站。并非技术上必须安装 Surge；需要代理服务允许服务器直接连接，或在服务器建立经验证的前置代理链。源 IP 白名单、地区限制、目标规则等具体原因仍需代理商后台确认，不能仅凭 REP=02 断定某一项。

这些结果属于当前时点，不能倒推此前 13:01 已获得 Instagram 登录拒绝页面的唯一原因。此轮没有更改应用登录记录或绕过冷却。

证据：`.local-review/proxy-direct-windows.jsonl`、`.local-review/proxy-handshake-windows.jsonl`、`.local-review/proxy-compare-mac.json`、`.local-review/surge-config-compare.json`。

协议参考：[RFC 1928](https://www.rfc-editor.org/rfc/rfc1928)、[RFC 1929](https://www.rfc-editor.org/rfc/rfc1929)；[Surge underlying-proxy 官方说明](https://manual.nssurge.com/policies/parameters.html)。


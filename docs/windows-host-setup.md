# Windows 宿主搭建手册（腾讯云 Lighthouse 香港 · Windows Server 2025）

当前实例是腾讯云轻量应用服务器 Lighthouse（香港），公网 IP 124.156.141.30。方案最初按阿里云编写，步骤基本相同。

这台机器只是宿主。账号身份由比特浏览器每个环境绑定的住宅代理决定，机房 IP 永远不用来登录 Instagram。

## 1. 云防火墙（Lighthouse「防火墙」页）

- 入方向只保留 **TCP 22**，来源填控制面（本后端）的出口 IP。
- **不开放 3389 到公网**。需要远程桌面时，临时放行本人 IP，用完立即删除。
- 恢复通道不依赖 22 和 3389：控制台的 OrcaTerm/VNC 登录，以及 TAT（自动化助手）执行命令。脚本不会修改这两条通道。
- 在管理台「宿主 → 公网 IP」填 124.156.141.30，系统用它识别「代理掉线后直连机房」。

## 2. OpenSSH 加固：`ops/windows/setup-host.ps1`

1. 控制面机器上生成专用密钥：`ssh-keygen -t ed25519 -f ~/.ssh/igcloud -C igcloud`
2. 把脚本放到服务器上，用**管理员** PowerShell 执行。也可以通过 TAT 执行，TAT 以 SYSTEM 身份运行，同样满足管理员权限要求。**先跑 `-DryRun`**：

   ```powershell
   powershell -ExecutionPolicy Bypass -File setup-host.ps1 -ControlPlaneIp <控制面出口IP> -PublicKey "<~/.ssh/igcloud.pub 的整行>" -DryRun
   powershell -ExecutionPolicy Bypass -File setup-host.ps1 -ControlPlaneIp <控制面出口IP> -PublicKey "<~/.ssh/igcloud.pub 的整行>"
   ```

   多个 IP 用逗号分隔：`-ControlPlaneIp 1.2.3.4,5.6.7.0/24`。`-SshUser` 默认 Administrator。

脚本行为（可重复执行；任何一步失败都会自动回滚）：

| 步骤 | 做法 |
|---|---|
| 前置检查 | 必须以管理员身份运行；IP 和 CIDR 格式校验，拒绝 0.0.0.0/0；公钥必须是单行 OpenSSH 格式 |
| 防火墙（**在 sshd 启动之前**） | 禁用系统自带的「任意来源放行 22」规则（OpenSSH-Server-In-TCP），新建或更新 `winos-ssh-control-plane`，只放行控制面 IP。RDP 规则默认不动；传 `-RestrictRdpTo` 时，按稳定的规则名 `RemoteDesktop-*` 收紧，不依赖中英文显示组名 |
| 宿主密钥（首次启动路径） | 当前实例没有 `sshd_config`，sshd 处于停止/手动状态且从未启动。脚本用 `ssh-keygen -A` 生成宿主密钥（必要时单独生成 ed25519），私钥 ACL 只给 SYSTEM 和 Administrators；**全程不启动 sshd**，因此不会出现「用默认的允许密码配置运行」的窗口 |
| 公钥 | **只追加，不覆盖**：已有密钥全部保留，相同密钥不重复写入。同时写入 `administrators_authorized_keys` 和该用户的 `~/.ssh/authorized_keys`，这样即使中文系统的管理员组名导致 `Match Group administrators` 不生效，登录也不受影响。ACL 按 SID 设置（S-1-5-32-544 / S-1-5-18），中文系统同样适用 |
| sshd_config | 托管块 `# BEGIN/END winos-managed` 插在**文件最顶部**，位于所有 `Match` 块和其他全局项之前（sshd 取第一次出现的值）。后面接现有 sshd_config；**不存在时用 `sshd_config_default`**。内容：只允许密钥登录、`PasswordAuthentication no`、`PermitEmptyPasswords no`、`AllowTcpForwarding local`、`PermitOpen 127.0.0.1:*`、`GatewayPorts no`、`AllowAgentForwarding no`。微软列出的 Windows 版 OpenSSH 不支持的选项（`AllowStreamLocalForwarding`、`X11Forwarding`、`PermitTunnel`、`KbdInteractiveAuthentication`/`ChallengeResponseAuthentication` 等）一律不写 |
| 校验后再启动 | 候选文件先通过 `sshd -t -f`，再用 `sshd -T -f -C user=…,addr=<控制面IP>` 检查实际生效值；写入正式位置后再校验一遍。**两次都通过后**才把 sshd 设为自动启动并首次启动 |
| 启动与验证 | 首次启动（已在运行时则重启）后，确认 22 端口在监听，并再次用 `sshd -T` 检查生效值 |
| 回滚 | 停止 sshd；原来有 sshd_config 就恢复备份，原来**没有**就删除；删除本次生成的宿主密钥，还原密钥文件和防火墙规则；启动类型恢复为原值（当前实例为 **Manual**） |
| 报告 | 开始前和结束时各输出一次 Windows 防火墙 Domain/Private/Public 三个配置文件的 `Enabled` 和 `DefaultInboundAction`；有配置文件关闭时给出警告（这时本脚本建的规则不生效）。**脚本只报告，不会启用配置文件，也不会修改默认动作。** 另外检查比特 API 是否只监听 127.0.0.1:54345，并输出宿主 ed25519 公钥指纹 |

注意：

- `-DryRun` 不改动任何东西。宿主密钥还不存在时，它会在 %TEMP% 生成一把临时密钥，供 `sshd -t`/`-T` 校验候选配置，用完即删，不写入 ProgramData。
- 脚本不修改 Windows 账户密码，不影响 RDP 和 TAT。万一 SSH 不通，可以用 OrcaTerm/VNC 或 TAT 查看 `C:\ProgramData\ssh\sshd_config.winos-bak-*` 并恢复。

> 实测（2026-10-18，Codex）：本脚本在腾讯云实例 124.156.141.30 上先 `-DryRun` 通过，再正式执行 EXIT 0。sshd 为 Running/Automatic；云防火墙和 Windows 防火墙的 TCP 22 都只允许 `108.165.19.72/32`；专用密钥 + 固定 known_hosts 的 SSH 登录成功，`SSH_CONNECTION` 来源与白名单一致。

> **实测发现（2026-10-18，Codex）：这台腾讯云镜像的 Windows 防火墙 Domain、Private、Public 三个配置文件都是 `Enabled=False`。** 因此 `setup-host.ps1` 建的 `winos-ssh-control-plane` 白名单规则（以及后面要加的 54345 入站阻止规则）**目前不生效**。真正起作用的只有腾讯云防火墙：TCP 22 只放行 `108.165.19.72/32`，且没有放行 54345。
> - 启用 Windows 防火墙（`Set-NetFirewallProfile -Profile Domain,Private,Public -Enabled True`）会影响 RDP 等现有入站，须由用户明确授权后再执行，执行前先确认 RDP/TAT 恢复路径（RDP 规则需要存在且已启用，TAT 是出站连接，不受影响）。**目前尚未执行，自动审批已拒绝，正在等待用户授权。**
> - 在 Windows 防火墙启用之前，54345（比特默认监听 0.0.0.0）和 CDP 端口的保护**完全依赖云防火墙**，云防火墙上不得放行这些端口。
>
> **更新（Codex，用户明确授权后执行）**：
> - Domain、Private、Public 三个配置文件都已**启用**，默认入站动作为 Block；保留了 RDP 和 SSH 白名单规则。
> - 在 10.5.0.6 网卡上显式阻止 TCP 54345 入站。
> - 之后新的 SSH 连接和 API 调用均通过。

3. 在控制面固定宿主公钥（防中间人）：
   ```bash
   ssh-keyscan -t ed25519 124.156.141.30 > ~/.ssh/igcloud_known_hosts
   ssh-keygen -lf ~/.ssh/igcloud_known_hosts      # 与脚本输出的指纹逐字核对
   ssh -i ~/.ssh/igcloud -o UserKnownHostsFile=~/.ssh/igcloud_known_hosts Administrator@124.156.141.30 "echo ok"
   # 验证只能转发到本机端口：
   ssh -N -L 127.0.0.1:15434:127.0.0.1:54345 -i ~/.ssh/igcloud -o UserKnownHostsFile=~/.ssh/igcloud_known_hosts Administrator@124.156.141.30
   ```

## 3. 比特浏览器

1. 在服务器上安装比特浏览器（bitbrowser.cn），注册并登录。免费版包含 10 个环境和本地 API。
2. 打开 设置 → 本地 API：确认已开启；能设置监听地址时设为 **127.0.0.1:54345**。如果设置了 API 密钥，记下请求头名和值，填进管理台「宿主 → 比特 API 鉴权」。

   > **实测注意（7.1.5）**：比特默认监听 **0.0.0.0:54345**，即所有网卡。当前云安全组没有放行 54345，公网暂时进不来，但不能只靠这一层。要求如下：
   > - 能在比特设置里改成只监听 127.0.0.1，就改。
   > - 改不了，就在 Windows 防火墙加一条入站**阻止**规则，阻止非本机来源访问 TCP 54345。示例：`New-NetFirewallRule -Name winos-block-bit-api -DisplayName 'WinOS: block BitBrowser API from network' -Direction Inbound -Protocol TCP -LocalPort 54345 -Action Block -Profile Any`。本机回环流量默认不经过 Windows 防火墙过滤，所以 SSH 隧道（sshd 连接 127.0.0.1:54345）不受影响。加完后用 `pnpm bit:probe` 验证。
   > - 同样的风险也适用于比特每次打开环境时临时开的 CDP 调试端口：确认这些端口也只能本机访问（入站阻止规则可以覆盖）。
   > - `setup-host.ps1` 末尾的报告会对非回环监听给出警告。
   > - 核查结果：Windows 防火墙三个配置文件都处于关闭状态，所以上面的阻止规则只有在用户授权启用防火墙后才会生效（见 §2 的实测发现）。
3. 比特浏览器要保持登录并运行。建议设置成开机自启（任务计划程序 → 登录时启动）。服务器重启后需要登录一次 Windows 会话。

### 3.1 已知问题：比特 7.1.5 安装包在 Windows Server 2025 上启动即崩溃（2026-10-18 实测，已用组合方案解决）

> **已实测解决（Codex，2026-10-18）**：以下三项**同时**满足时，安装完整成功，安装进程退出码 0，比特登录页正常出现：
> 1. 安装包本身放在短路径 `C:\BitTemp\setup.exe`，**工作目录**也设为 `C:\BitTemp`。
> 2. 安装子进程的 TEMP/TMP 设为 `C:\BitTemp`（只对这个进程生效）。
> 3. 在安装界面选择「**所有用户安装**」，默认目录为 `C:\Program Files\bitbrowser`。
>
> 只改短 TEMP **单独无效**。目前**不能断定**是哪一个因素起了作用：可能是路径和工作目录、按机器安装的分支、内存布局，或它们共同作用。以后在新机器上安装，或升级比特时，请按同样的组合操作；如果再次崩溃，退回下面的 7-Zip 解包方案。全程没有关闭或削弱任何系统安全保护。


**现象**（Codex 在 124.156.141.30 的交互桌面实测）：

- 官网 BitBrowser 7.1.5 x64 安装包的 SHA256 校验一致，Authenticode 签名有效，签名方为北京元宇蓝图科技有限公司。
- 双击后不出现任何窗口就退出，退出码 `3221225477`（即 `0xC0000005`，访问违例）。
- 应用程序日志事件 1000：出错模块是 NSIS 插件 `System.dll`，偏移 `0x1581`。该模块从 `%TEMP%\ns*.tmp` 加载，而临时路径里带 8.3 短名 `ADMINI~1`（Administrator 用户目录的短名）。

**同类案例**（崩溃特征相同：`System.dll`、`0xc0000005`、偏移 `0x1581`）：

- [usebruno/bruno#9273](https://github.com/usebruno/bruno/issues/9273)：同样是 Windows Server 2025（build 26100）。从带 8.3 短名的路径运行必崩，复制到 `C:\temp` 等短路径后同一个安装包能装上。该 issue 尚未关闭，也未查明根因。
- [electron-builder#10296](https://github.com/electron-userland/electron-builder/issues/10296)：给出的根因是 electron-builder 的 NSIS 模板 `multiUser.nsh` 中 `setInstallModePerUser` 用 `System::Call '*$2(&w${NSIS_MAX_STRLEN} .s)'` 定长复制一个短字符串，造成堆越界读取。是否崩溃取决于内存布局，所以表现为间歇性。只在「按用户安装」且注册表里还没有 `InstallLocation` 时触发（首次安装或崩溃后重试）。维护者称已在 electron-builder 26.12.0（#9769）修复。
- 其他相同偏移的报告：[logseq#13524](https://github.com/logseq/logseq/issues/13524)（Windows 11 24H2/25H2）、[ReCut PR#10](https://github.com/jelloshooter848/ReCut/pull/10)（Windows Server 2025 runner，升级 electron-builder 后解决）。

**补充实测**（Codex）：只把子进程的 TEMP/TMP 改成 `C:\BitTemp` 后，安装选项页出现过一次，但约 20 秒后仍以 `0xc0000005` 退出。第二次的事件 1000 显示模块路径已是 `C:\BitTemp\nsh1CFA.tmp\System.dll`。**因此短 TEMP 不能解决，也不能把原因归到用户目录的 8.3 短名上。**（正在把 EXE 本身和工作目录都放到 `C:\BitTemp\setup.exe` 再验证一次，结果待补。）

**判断（未证实，不作为单一根因）**：比特浏览器是 Electron 应用，这个安装包可能用的是 electron-builder 26.12 之前的 NSIS 模板。同类案例认为，问题出在按用户安装时 `setInstallModePerUser` 的堆越界读取（electron-builder#10296），是否触发取决于内存布局。本机的实测只能说明「短路径 + 工作目录 + 所有用户安装」这个组合可行，无法区分各因素的贡献，比特官方也未确认原因。

[logseq#13524](https://github.com/logseq/logseq/issues/13524) 的实测：
- 同一偏移 `0x1581`，GUI 安装、`/S`、`/S /NCRC` 全部崩溃。
- 用 7-Zip 解出 `$PLUGINSDIR/app-64.7z` 后得到「完全可用」的程序。
- 上游把 electron-builder 升到 26.17.0 后问题消失。

**处理方案**（都不关闭任何系统安全保护）。当前实例已经用上面的组合方案解决；以下是组合方案再次失败时的备选，按把握从高到低排列：

1. **用 7-Zip 解包，不运行 NSIS 引导脚本**（logseq 实测有效，首选）：
   1. 从 7-zip.org 下载 7-Zip，并核对它的签名。
   2. 解开安装包：`7z x C:\BitTemp\setup.exe -oC:\BitTemp\x`。
   3. 解出程序：`7z x "C:\BitTemp\x\$PLUGINSDIR\app-64.7z" -o"C:\Program Files\BitBrowser"`。解出的程序放到 Program Files，普通用户不可写。
   4. 运行前，用 `Get-AuthenticodeSignature` 确认主程序签名有效、签名方仍是北京元宇蓝图科技有限公司；记录版本号和 SHA256。
   5. 运行主程序，登录比特，开启本地 API，确认它只监听 `127.0.0.1:54345`。

   代价：没有卸载项、快捷方式和协议注册，应用内自动更新可能失效。之后升级就重复以上步骤（先关闭比特，替换目录）。环境数据在用户的 AppData 下，不在程序目录，替换程序不会丢环境。
2. **在选项页选「为所有用户安装」（per-machine）**：如果安装选项页能看到「所有用户 / 仅为我」，选所有用户，或在命令行加 `/allusers`。缺陷在按用户安装的分支里，按机器安装可能绕开它，但没有现成的实测证据。另外选项页约 20 秒后才崩，必须在崩溃前完成选择，所以只能作为第二选择。
3. **预先写入按用户安装位置（未验证）**：据 electron-builder#10296，注册表里已经有 `InstallLocation` 时（`HKCU\Software\<APP_GUID>`）不会触发越界读取。但这需要先查出比特的 APP_GUID：可以从 7-Zip 解出的文件里找，或在另一台能装上的机器上看注册表。步骤复杂、把握低，放在后面。
4. **在能正常安装的机器上装好，再复制程序目录**：本质和第 1 步相同，只是多走一圈。只在 7-Zip 解包不可行时用。
5. **向比特官方反馈**：附上事件 1000 的信息（System.dll、偏移 0x1581、Windows Server 2025 build 26100、短 TEMP 也会崩），以及 electron-builder#10296、logseq#13524 的链接。请对方用 electron-builder 26.12 或更新版本重新打包，或者提供 MSI/便携版。

**已排除**：

- 只改短 TEMP，不改安装包路径和安装模式（Codex 实测仍崩）。
- `/S` 和 `/S /NCRC` 静默安装（logseq 实测仍崩）。

**不做的事**：

- 不关闭 Defender / SmartScreen。
- 不在 Exploit Protection 里关闭 DEP、ASLR、CFG。
- 不用兼容模式或降低安全设置的 shim。
- 不在生产机上开 PageHeap / AppVerifier。
- 不改用户名或用户目录。

**安装成功后要记录**：

- 比特版本号、主程序签名和 SHA256。
- 用的是哪种方式（1–4）。
- 本地 API 是否只监听 `127.0.0.1:54345`（`Get-NetTCPConnection -LocalPort 54345`）。

## 4. 验证 API 合同（里程碑 M1）

在控制面执行（只读，不打开任何环境）：

```bash
pnpm bit:probe -- --host <服务器IP> --user Administrator --key ~/.ssh/igcloud --known ~/.ssh/igcloud_known_hosts
```

输出的是 `/health`、`/browser/list` 的**字段结构**（只打印字段名和类型，不打印值）。

手动建一个测试环境后，带上 `--profile <环境ID>` 再跑一次，确认 `/browser/open` 返回的 `data.ws` 形如 `ws://127.0.0.1:<端口>/devtools/browser/<id>`。

字段和 `server/infra/bitbrowser-client.ts` 不一致时，只改这一个文件，并把实测结果记录在本节末尾。

> 实测记录（2026-10-18，Codex，经 SSH 隧道）：
> - 比特 7.1.5，**尚未登录**。
> - `/health`：HTTP 200，返回 `success` 和 `data`（data 为字符串）。
> - `/browser/list`：HTTP 200，但 `success:false`，msg 为「token 失效，请检查登录状态」（未登录）。**这不算 M1 通过。** 早期的 `bit:probe` 只打印字段结构，退出码仍是 0，会误报成功，现已修复：必需调用必须同时满足 HTTP 2xx、返回合法 JSON 对象、`success===true`，否则输出 `M1 probe: FAIL (...)` 并以退出码 1 结束。
> - **用户登录比特后**：`/health` 和 `/browser/list` 都返回 `success:true`，`bit:probe` 输出 **PASS，退出码 0**。M1 的 API 部分完成。
> - 仍待补：`/browser/open` 返回的 `data.ws`、`/checkagent` 的远端返回结构（等单号单代理测试环境建好后）。

### 4.1 已知问题：API 创建的环境 `/browser/open` 返回「窗口被限制打开」（2026-10-18，**原因已确认**）

> **原因已确认（用户截图，比特客户端首页红色横幅）**：「您的账号已触发免费用户风控策略（禁止虚拟机登录），窗口打开次数已调整为 0，请合理使用！开通套餐解除风控。」同一页面显示「已用 1 / 总数 10，今日打开 0 / 总数 0」。
>
> 结论：比特**免费版禁止在虚拟机或云服务器上使用**，每日打开次数被降为 0。这与我们的 API 字段、内核版本 130、Server 2025 都无关。下面的原因分析和对照实验已不再需要，保留作排查记录。
>
> 可选出路：
> 1. **购买比特付费套餐**。横幅写明开通套餐可以解除风控。第三方资料称入门价约 50 元/月（含 50 个环境），我没找到官方价目表核对，以官网为准。改动最小，代码不用改。
> 2. **更换明确支持服务器部署的指纹浏览器**，例如 Kameleo（官方提供 Windows Server 和 Linux 的 Docker 镜像，本地 API，Playwright 通过 CDP 连接）。需要新写一个浏览器适配层。
> 3. **开源 Camoufox**：没有账号限制，但基于 Firefox，需要改连接层，而且项目仍不稳定。


**现象**（Codex 实测）：
- 通过 API 创建环境成功（seq 5），`/checkagent` 返回 country=US。
- `/browser/open` 返回 HTTP 200，但 `success:false`，msg 为「窗口被限制打开」。浏览器没有启动，也没有提交任何 Instagram 凭据。
- 创建参数中 `coreVersion` 为 130（`BIT_CORE_VERSION` 的默认值），比特实际生成的 `fingerprint.version` 是 129。
- 该比特账号共 10 个环境额度，原有 4 个。

**官方资料核对**：
- 官方文档里**查不到**「窗口被限制打开」这条消息，也没有列出 `/browser/open` 的失败原因码。文档只说 `success:false` 时，具体原因写在 msg 里。
- **内核版本**：官方英文 API 文档中 `browserFingerPrint.coreVersion` 的可选值是 `126 | 124 | 122 | 118 | 112 | 104`。较旧的中文文档写的是「默认 104，可选 92」。第三方 SDK 把 Chrome 默认写成 130。**130 不在官方列出的取值里。** 另一份第三方指南说，`coreVersion` 必须是客户端已经下载的内核版本（这一点官方没有明确说明）。
- `version` 是 UA 中的浏览器版本，与内核版本是两个字段。我们创建时没有传 `version`，所以 UA 129 和内核 130 不一致属于正常现象，不能单独证明它就是失败原因。
- **系统兼容**：官方只写明 Win7、Win8、Server 2012 不支持 109 及以上的内核，**没有提到 Server 2025**。
- **账号风控**（非官方，仅作线索）：一篇社区帖子报告，比特账号「在虚拟机登录过」后被风控，客服给的唯一办法是付费。云服务器属于虚拟化环境。这只是个案，无法证实与本问题有关。
- 更正：官方**中文**文档包含 `/browser/pids/alive`，官方英文新文档包含 `queue` 参数。不同语言版本的文档列出的接口不一样，某个版本没列出某个接口，不代表它无效。`CloudPcClient` 使用 `/browser/pids/alive` 有官方依据。

**可能的原因**（按可验证程度排序，均未证实）：
1. 内核版本 130 不在官方取值内，或服务器上没有下载这个内核。
2. 账号或环境层面的限制：云服务器/虚拟机风控、团队权限，或该账号免费版的打开限制。这些都与我们传的字段无关。
3. 环境状态异常，例如上次打开失败后状态没有复位。

**后续实测（Codex，2026-10-18 08:35–08:37 EDT）**：
- 用户已处理 Edge 首次运行和外部应用许可的提示。之后新的 login 任务仍然返回 `bit_rejected`「窗口被限制打开」。
- 只带最少参数的 `/browser/open {id, args:[]}`（不带 queue 等可选参数）也返回同样的结果，说明可选参数不是原因。
- 08:37 的宿主连通性测试（health + list）返回 `ok:true`。远端客户端首页显示已登录，套餐为**永久经典版 10 个环境**。
- 用户截图中有一个 Google 回调的 JSON：`code 50000`、message `Error`，回调路径里含 `null`。这**不代表**当前客户端已退出登录（登录状态由上面的 list 结果确认），它与本问题的关系未知。
- 正在请用户在客户端界面里手动打开唯一新建的测试环境 `ig-gst-0e0913`，查看更具体的原因。
- 按要求暂不改内核版本、重试逻辑和采购配置。

**下一步建议**（只读或低风险，由 Codex 和用户执行；我不调用远端，也不动账号）：
1. 在比特客户端界面里手动打开这个环境（seq 5），看界面上更完整的提示；同时在「设置 → 内核管理」查看已下载的内核版本。
2. 用 API 打开一个**原有的、在界面里创建的**环境，作为对照。如果也提示「窗口被限制打开」，说明是账号或环境层面的限制，与我们的字段无关；如果能打开，说明是我们创建时的字段有问题。注意：每次打开都会占用当天的打开次数。
3. 用 `/browser/detail` 对比新旧两个环境的 `coreProduct`、`coreVersion`、`version` 字段（`bit:probe --profile` 只输出字段结构，不输出值）。
4. 如果是内核问题：把 `BIT_CORE_VERSION` 设为界面里已下载、且在官方取值内的版本，新建一个环境再试。暂时不改代码默认值。
5. 如果是账号限制：联系比特客服，提供 msg 原文、系统版本（Windows Server 2025）和账号套餐信息。

## 5. 人工验证（M1 验收）

1. 在比特里手动建一个环境：
   - 代理：按代理商订单的协议填写。IPRoyal 当前订单 **HTTP 实测成功**，同端口 SOCKS5 超时，所以填 HTTP。
   - 时区：**America/Chicago**；语言：en-US。
2. 打开环境，访问 https://ipinfo.io/json，确认 IP 是住宅 IP、country 是 US。
3. 登录一个不重要的 Instagram 号，确认网页版首页、Explore、Reels 都能正常浏览。
4. 删除这个测试环境（以后的环境都由系统创建）。

> 实测记录（2026-10-18，Codex）：
> - 住宅代理 HTTP 成功，出口为 US / Minnesota / America/Chicago；同端口 SOCKS5 超时。
> - 比特 `/checkagent` 的 `data.data` 返回 `countryCode=US`、`timeZone=America/Chicago`，适配器解析正常。
> - 该检测在本机比特上完成，**不算远端完成**。远端当时状态：sshd 已停止且为手动启动，22 和 54345 都没有监听，没有比特进程，没有 authorized_keys。
>
> 在管理台登记这条代理时，时区必须填 **America/Chicago**，协议填 **HTTP**。
>
> 注意：会话开头的出口核验检查出口 IP、国家，以及「浏览器时区/语言」是否与**登记值**一致，**不比较** IP 查询页返回的时区。如果误登记为 America/New_York，核验不会拦截，但浏览器时区会和 IP 所在地（芝加哥）不一致，增加风控风险。是否把 ipinfo 的 timezone 也纳入核验，留作后续代码改动（本次只改脚本和文档）。

## 6. 接入管理台

管理台 → 宿主 → 添加：

| 字段 | 填写 |
|---|---|
| SSH 地址/端口/用户 | 服务器 IP / 22 / Administrator |
| 私钥路径 | 控制面上的 `~/.ssh/igcloud` 绝对路径 |
| known_hosts 路径 | `~/.ssh/igcloud_known_hosts` 绝对路径 |
| 公网 IP | 服务器公网 IP |
| 同时打开 / 并发任务 / 每日打开上限 | 3 / 2 / 45 |

保存后点「连通性测试」。依次检查 SSH 隧道、比特 `/health`，以及比特登录状态（`/browser/list` 必须返回 `success:true`）。显示「隧道、比特本地 API 与登录状态正常」即接入完成。如果显示「比特本地 API 可达，但未登录或登录已失效：…」，请先在服务器上登录比特。

## 7. 运行期规则

- 环境建好后保持打开。系统只在超过「同时打开」上限时，按最近最少使用关闭空闲环境。
- 系统按天统计打开次数，到 45 次就停止打开新环境（免费版每天 50 次）。
- 不要在比特里手动修改系统创建的环境的代理、时区或语言。会话开头的出口核验发现不一致，会终止任务，并把账号标记为「代理异常」。

## 8. 做自定义镜像（里程碑 M6）

确认稳定运行后，在腾讯云 Lighthouse 控制台把这台机器做成自定义镜像（阿里云同理），以后扩容直接用镜像创建。镜像里不要保存比特的登录态，新机器启动后重新登录比特。

扩容方式有两种：

- **加环境**：同一台机器，最多 10 个环境，同时打开 2–3 个。
- **加机器**：新建宿主，在管理台添加；系统会把新账号分配到绑定账号最少的宿主上。

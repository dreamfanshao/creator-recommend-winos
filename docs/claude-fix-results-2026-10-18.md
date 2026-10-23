# 2026-10-18 Claude 修复结果（对应 test-review-2026-10-18.md R1–R8）

修改范围只在 creator-recommend-winos。backend、node_modules、`.env`、`.local-review`、`.data-test-review*`、`scripts/review-http.cjs` 和 Codex 的进程都没有动。没有真实购买，也没有调用 `submit`。供应商只做了只读诊断，输出里没有凭据。

## 总体结果

```
scripts/node.sh scripts/check.mjs
✔ typecheck web / server / tests
ℹ tests 42  pass 42  fail 0        （原 33 项 + 本次 9 项回归，连跑 3 次稳定）
✔ build server / build web          （Vite 大包警告仍在，不影响功能）
```

本次回归测试集中在 `tests/fixes-2026-10-18.test.ts`。单独运行：

```
scripts/node.sh node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.server.json --test tests/fixes-2026-10-18.test.ts
```

> 说明：`2836` 是账号鸭店铺展示的货号，代码与诊断使用的是商品 ID `1521721822754662402`（`duckProductId`），两者指同一商品。

## 逐项

| ID | 修复 | 文件 | 回归测试 |
|---|---|---|---|
| R4 | 去掉 finally 里无条件 `goto(首页)` 的逻辑。会话结束时，无论成功、失败、限制还是取消，工作页一律停到 `about:blank`，不发任何 Instagram 请求。出口核验失败时额外调用比特 `/browser/close` 关闭该环境。空闲的已打开环境也不再停在 Instagram 页面上。 | `server/services/sessions.ts`（`parkPage`） | 3 项：①出口是宿主 IP → `gotos==['about:blank']`，环境被关闭，账号 `proxy_lost`，代理 `egress_mismatch`；②首页导航跳到 `/challenge/` → 只有那一次会话导航，之后只有 about:blank，账号 `cooling/challenge`；③任务体抛错、取消、成功三种情况都以 about:blank 结束，取消时零 Instagram 请求 |
| R1 | `openTz` 写入前用 `Intl` 校验 IANA 时区。列表接口遇到历史坏数据时按 UTC 计日，并返回 `tz_valid:false`，不再 500。打开次数配额也改用 `safeDayIn`。 | `server/core/util.ts`（`isTimezone`、`safeDayIn`）、`server/services/hosts.service.ts` | `Not/A_Timezone` 写入被拒；直接插入的坏行不影响列表 |
| R2 | `expiresAt`、`exitIp` 为空字符串时统一转为 null。错误改为每个字段一句话，例如 `expiresAt：到期时间须为带时区的 ISO 时间…`，不再输出整段 Zod 正则。 | `server/services/proxies.service.ts`（`blankToNull`、`shortIssues`）、`web/forms.ts`（`proxyBulkPayload`） | 空到期时间导入成功；非法到期时间返回短消息（<120 字） |
| R3 | `parseProxyLine` 改为返回 `{ok,error}`，不再抛异常。`%ZZ` 只报这一行错误，后面的合法行照常导入。批量导入整体移进 service，逐行 try。**没有协议前缀的行必须在表单里显式选择协议**，不再按端口默认 SOCKS5。支持 `socks5h://`。 | 同上 + `server/api/controllers.ts`，管理台批量添加表单新增「无前缀行的协议」，默认 HTTP | 4 行混合输入：坏编码 / 合法 / 无协议 / ftp，逐行结果正确；选择 http 后无前缀行导入成功 |
| R5 | 只读诊断定位到两处真实失败：①首选商品（商品 ID `1521721822754662402`，即店铺货号 2836）当前 `isOnSale=false`，返回 `supplier_product`，说明商品下架或停售，适配器没坏；②回退扫描目录时，商城首页 HTML 超过 512 KB，触发 `supplier_shape(response:too_large)`，这才是报告里看到的 supplier_shape。修复：目录页单独放宽到 6 MB 上限（只读 GET）；回退扫描时，无法定价的商品（带规格、缺字段、额外费用、404）跳过而不是让整个报价失败；所有 `supplier_shape` 抛出点都加了固定位置标签（`detail`，不含供应商值），管理台错误信息会附带这个标签。新增只读诊断：`POST /api/admin/procurement/diagnose` 和 `scripts/duck-diagnose.ts`（只接受数据库副本目录）。客户端必须以 `allowPurchase=false` 打开，从不调用 submit。 | `server/procurement/account-duck-client.ts`、`account-duck.service.ts`、`scripts/duck-diagnose.ts` | 本地脱敏夹具：2836 下架 → 回退成功；700 KB 目录页可解析；带规格的商品被跳过；只有 GET 请求；`submit` 返回 `purchase_disabled`；报告不含密码 |
| R6 | 新增纯函数映射：`purchaseEnabled → allowPurchase`（显示）和 `allowPurchase → POST body`（保存）。注册国家去空格并转大写；密码留空则不提交，保留原值。表单按 API 状态加 key，保存后会重新同步。 | `web/forms.ts`、`web/main.tsx` | 默认关闭，保存后 API 仍是 `purchaseEnabled:false`、`autoPurchase:false`；API 为 true 时表单开关也显示 true |
| R7 | 宿主新增「编辑」入口，走 PUT。列表返回 `key_path`、`known_hosts_path`、`has_token`、`tz_valid`，不返回 token。表单新增比特鉴权头和密钥两个输入，密钥只写不读：留空保持原值，填写则替换，打开开关则清除。 | `web/forms.ts`、`web/main.tsx`、`server/services/hosts.service.ts` | 添加 → 留空保存仍保留 → 替换 → 清除；列表 JSON 里不出现密钥 |
| R8 | 新增 `scripts/node.sh`，按 PATH → `$NODE_BIN` → 本机 codex runtime 的顺序找 Node。新增 `scripts/check.mjs`，不依赖 pnpm，跑三份类型检查、测试和构建，加 `--no-build` 只跑检查和测试。新增 `pnpm-lock.yaml`，从 creator-recommend-cloudos 复制，两边依赖和版本完全一致，cloudos 本身未修改。新增 `check:local` 脚本。README 写明了软链接导致 pnpm 报错的原因和部署方式。 | `scripts/node.sh`、`scripts/check.mjs`、`pnpm-lock.yaml`、`package.json`、`README.md` | 上面的全量命令。**`pnpm install --frozen-lockfile` 在这台机器上没有验证**（这里没有 pnpm） |
| 附加 | `DATA_DIR=:memory:` 原先会被 `resolve()` 成项目根目录下名为 `:memory:` 的真实目录。现在保持内存库。Codex 的进程 59468 目前就是这样在项目根生成了 `:memory:` 目录和锁文件，我没有删除，需要的话请 Codex 自行清理。 | `server/config.ts` | 子进程断言 `config.dataDir===':memory:'` |

## 实测诊断（只读，在 `.data-test-review-http` 的**副本**上执行，副本已删除）

```
DATA_DIR=<scratchpad 副本> scripts/node.sh node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.server.json scripts/duck-diagnose.ts
configured:true purchaseEnabled:false autoPurchase:false
authenticate ok · member loginFlag/balanceParsed ok
product 1521721822754662402（货号 2836）: productBlock/productIdMatches/scalars 全部 true, productModelsCount 0, onSale false → quote supplier_product
payments: Code 200, 6 methods, 1 balance method
修复前 catalog: supplier_shape(response:too_large)
修复后 catalog: 56 个 Instagram 商品；fallbackQuote ok，productId 1505099353390344194，unitCents 212，stock 12297
```

结论：现在预检不会再报 `supplier_shape`。由于回退商品的单价 212 分超过 `maxUnitCents=168`，任务会停在「采购预检未通过：单价超过采购上限」，不会购买。是否提高单价上限，或者等商品 1521721822754662402（货号 2836）重新上架，由用户决定。**回退商品的交付格式不一定是 `用户名:密码:2FA`**，购买前需要向商家确认；如果格式不符，订单会进入 `needs_review`，原文加密保留，不会入库。

## 行为变更（复测时请注意）

1. 新增代理时必须提供 `protocol`。单条接口去掉了默认 socks5；批量导入时，无前缀行必须指定协议。
2. 会话结束后工作页停在 about:blank，下次会话开头仍会先核验出口，再进入首页。
3. 账号鸭错误信息末尾可能带位置标签，例如 `（response:too_large）`。

## 建议 Codex 复测

- 用新代码重启隔离服务（3110），重复 R1、R2、R3 的 HTTP 用例，以及 `GET /api/admin/hosts`、`POST /api/admin/proxies/bulk`。
- 调用 `POST /api/admin/procurement/diagnose`，对照上面的诊断结构核对。只读，不会下单。
- 打开管理台「采购」：开关的显示与 API 一致；保存后购买仍为关闭。「宿主 → 编辑」可以添加、保留、清除比特鉴权头。
- 远端 M1/M2 仍被前置条件阻塞：腾讯云 124.156.141.30 上 sshd 已停止、22 和 54345 没有监听、没有比特进程、没有 authorized_keys。本机比特的测试结果不算作远端验证。

## 追加：ops/windows/setup-host.ps1 审阅与重写（只改本地，未在远端执行）

| 问题 | 处理 |
|---|---|
| 全局选项追加在默认 `Match Group administrators` 之后，会落进 Match 块，可能导致 `sshd -t` 失败或只对管理员生效 | 托管块 `# BEGIN/END winos-managed` 插到**文件最顶部**，位于所有 Match 和其他全局项之前（sshd 取首个值）；原内容保留；重复执行时替换旧托管块 |
| `Set-Content` 覆盖 authorized_keys | 改为只追加：已有密钥全部保留，相同密钥不重复写入，修改前备份 `*.winos-bak-<时间>` |
| 中文系统的管理员组名、Remote Desktop 显示组名 | ACL 按 SID 设置（`*S-1-5-32-544`、`*S-1-5-18`）；公钥同时写入用户 `~/.ssh/authorized_keys`，组名本地化导致 Match 不命中时也能登录；RDP 规则按稳定的规则名 `RemoteDesktop-*` 匹配，且默认不改（用 `-RestrictRdpTo` 才改） |
| 幂等与失败回滚 | 先写候选文件，跑 `sshd -t -f` 和 `sshd -T -f -C user,addr` 生效值断言，通过后才备份并替换；重启后检查 22 端口在监听并再次断言。任一步失败都会恢复 sshd_config、密钥文件、防火墙规则、服务状态和启动类型 |
| 22 端口只对控制面开放 | sshd 启动**之前**就禁用自带的任意来源规则 `OpenSSH-Server-In-TCP`，并建立仅限控制面的 `winos-ssh-control-plane`；拒绝 0.0.0.0/0；支持用逗号分隔多个 IP 或 CIDR（兼容 `-File` 传参） |
| 禁止密码登录，只允许本机转发 | `PasswordAuthentication no`、`ChallengeResponseAuthentication no`、`AllowTcpForwarding local`、`PermitOpen 127.0.0.1:*`，并关闭 GatewayPorts、X11、隧道、代理转发和 Unix 套接字转发 |
| 不破坏 TAT 和 RDP 恢复通道 | 不改账户和密码，不改 RDP（除非显式传参），不涉及 TAT 和 OrcaTerm |
| 其他 | 新增 `-DryRun` 模式（主机密钥存在时也会跑 `sshd -t` 和 `-T`）；文件以 UTF-8 无 BOM 写入；必须以管理员身份运行（TAT 的 SYSTEM 身份也可以）；最后报告比特 API 是否只监听 127.0.0.1，并输出宿主 ed25519 指纹 |

验证情况：这台 Mac 上没有 PowerShell，**脚本没有实际执行过**。只做了逐行静态审阅和括号/引号配平检查（`{}` `()` `[]` 均配平）。请 Codex 先在远端运行 `-DryRun` 并查看输出，再正式执行。

文档：`docs/windows-host-setup.md` 改为以腾讯云 Lighthouse（124.156.141.30）为主；写入实测结果（HTTP 代理成功，出口 US/Minnesota/America/Chicago；SOCKS5 超时）；代理登记要求时区填 America/Chicago、协议填 HTTP。并说明出口核验不比较 IP 查询页返回的时区，因此登记错时区不会被拦截，只会造成指纹不一致。是否把这一项纳入核验，留作后续代码改动。

### 再次修改：首次启动路径（实机反馈：没有 sshd_config，sshd 处于停止/手动且从未启动）

- 删除「先 `Start-Service` 生成宿主密钥」这一步。改为 `ssh-keygen -A` 生成宿主密钥（失败时单独生成 ed25519），私钥 ACL 只给 SYSTEM 和 Administrators，sshd 不启动。
- 以 `sshd_config_default` 为基础，在顶部加托管块，形成最终的禁密码配置。候选文件放在 %TEMP%，先跑 `sshd -t` 和 `sshd -T`；写入 `C:\ProgramData\ssh\sshd_config` 后再校验一次。两次都通过后，才设为 Automatic 并**首次**启动。
- `-DryRun` 遇到没有宿主密钥的情况，用 %TEMP% 里的临时密钥配合 `-h` 完成校验，用完即删，不写 ProgramData。
- 删除 `AllowStreamLocalForwarding`。同样在微软「Windows 版 OpenSSH 不支持」列表里的 `X11Forwarding`、`PermitTunnel`、`ChallengeResponseAuthentication`/`KbdInteractiveAuthentication` 也一并删除；关闭密码登录靠 `PasswordAuthentication no`。
- 回滚：先停止 sshd；原来没有 sshd_config 就删除新写入的文件；删除本次生成的宿主密钥；还原追加的密钥文件和防火墙规则；StartupType 恢复为原值（Manual）；本次创建的 `C:\ProgramData\ssh` 如果为空就删除；原来没在运行的 sshd 不会启动。
- 仍然只做了静态审阅和配平检查（本机没有 PowerShell），未在远端执行。

### 远端实测结果（Codex 回报，2026-10-18）

`ops/windows/setup-host.ps1` 已在腾讯云 Lighthouse Windows Server 2025（124.156.141.30）上实测通过：

- `-DryRun` 通过；正式执行 `EXIT 0`。
- sshd 状态 Running，启动类型 Automatic。
- 腾讯云防火墙和 Windows 防火墙都只放行 TCP 22，来源 `108.165.19.72/32`。
- 使用专用密钥并固定 known_hosts，真实 SSH 登录成功；`SSH_CONNECTION` 的来源地址与白名单一致。

**SSH 远端链路（M1 前半段）已实测成功。**

比特浏览器 Windows 7.1.5 官方安装包正在上传服务器。本地 API 字段核对（`pnpm bit:probe`）、CDP 接管和真实采集尚未进行，等 Codex 报告后再修改代码或部署配置。

### 远端问题记录：比特 7.1.5 安装包崩溃（Codex 回报，2026-10-18；只记录和研究，未改代码，未动服务器）

- 现象：官网 7.1.5 x64 安装包的 SHA256 和 Authenticode 签名均有效，签名方为北京元宇蓝图科技有限公司。在 Windows Server 2025 的交互桌面启动后不出现任何窗口就退出，退出码 `3221225477` (`0xC0000005`)。事件 1000 显示出错模块是 NSIS `System.dll`，偏移 `0x1581`，临时路径带 `ADMINI~1`。
- 同类案例：usebruno/bruno#9273（同一系统、同一特征，短路径可以绕过）；electron-builder#10296（`multiUser.nsh` 的 `setInstallModePerUser` 堆越界读取，只在按用户首次安装时触发，26.12.0 修复）。
- 处理方案和「不做的事」写在 `docs/windows-host-setup.md` §3.1。顺序：只给安装子进程设置短 TEMP 并从短路径运行（Codex 进行中，可重试）→ 加 `/allusers` → 用 7-Zip 解包后直接运行，并核对签名 → 预写 `InstallLocation`（未验证）→ 向比特反馈。全程不关闭 Defender、DEP、ASLR、CFG 或其他安全保护。
- 对项目的影响：比特本地 API 和环境创建的核对（`pnpm bit:probe`）推迟到比特装好之后。应用代码不受影响。

#### 更新：短 TEMP 无效，处理方案重新排序

- Codex 实测：子进程 TEMP/TMP 改为 `C:\BitTemp` 后，选项页出现过一次，约 20 秒后仍以 `0xc0000005` 退出；第二次事件 1000 的模块路径已是 `C:\BitTemp\nsh1CFA.tmp\System.dll`。结论：与用户目录的 8.3 短名无关。EXE 和工作目录都放到 `C:\BitTemp\setup.exe` 的验证正在进行。
- 新证据（logseq#13524）：同一偏移下 GUI、`/S`、`/S /NCRC` 全部崩溃；**用 7-Zip 解出 `$PLUGINSDIR/app-64.7z` 后程序完全可用**；electron-builder 升到 26.17.0 后问题消失。
- 新顺序（`docs/windows-host-setup.md` §3.1）：
  1. 7-Zip 解包到 Program Files，核对签名和 SHA256 后直接运行（首选）。
  2. 在选项页选「所有用户」或加 `/allusers`（没有现成实测证据）。
  3. 预写 `HKCU\Software\<APP_GUID>` 的 InstallLocation（未验证）。
  4. 在其他机器装好后复制程序目录。
  5. 向比特反馈。

  已排除：短 TEMP、`/S`。全程不削弱任何安全设置。

#### 比特安装：组合方案已实测解决（Codex，2026-10-18）

- **安装成功**：三项同时满足——安装包和工作目录都在 `C:\BitTemp\setup.exe`；安装子进程的 TEMP/TMP 设为 `C:\BitTemp`；在界面选择「所有用户安装」（默认目录 `C:\Program Files\bitbrowser`）。安装完整完成，进程退出码 0，比特登录页已出现，等待用户登录。
- **只改短 TEMP 单独无效。** 不断定单一根因（路径/工作目录、按机器安装分支、内存布局都可能起作用）。文档已把「electron-builder 越界读取」改为「未证实的推断」，组合方案写为首选，7-Zip 解包等其余方案作为备选。
- **经 SSH 运行 `bit:probe`（未登录）**：`/health` 返回 HTTP 200（success、data 为字符串）；`/browser/list` 返回 HTTP 200（success、msg）。
- **安全注意**：比特默认监听 `0.0.0.0:54345`。云安全组没有放行该端口，但仍需在本机加固：比特里能改成 127.0.0.1 就改，改不了就加 Windows 入站阻止规则（本机回环流量不受影响），CDP 端口同样处理。Codex 正在核查并限制非回环入站。文档 §3 第 2 步已写明。
- 本次只改文档，未改代码。

### R9 修复：`scripts/bit-probe.ts` 误报 M1 成功（Codex 实测发现；已通过 Codex 独立验收）

- **问题**：旧脚本只打印字段结构，不判断结果。远端未登录时 `/browser/list` 返回 HTTP 200 但 `success:false`（msg「token 失效，请检查登录状态」），旧脚本照样退出码 0。
- **修复**：判定逻辑抽成纯函数 `server/infra/bit-probe.ts`，脚本只负责建隧道和输出。
  - 必需调用有：`/health`、`/browser/list`；带 `--profile` 时再加 `/browser/detail`、`/browser/pids/alive`、`/browser/open`。每一个都必须同时满足 HTTP 2xx、合法 JSON 对象、`success===true`。`/browser/open` 还要求 `data.ws` 是本机 DevTools 地址。
  - 任一必需调用失败：输出原因码（`http_<状态>`、`invalid_json`、`not_object`、`success_false`、`success_missing`、`network`、`ws_invalid`），最后打印 `M1 probe: FAIL (...)`，退出码 1。登录或列表一失败就不再调用 detail/open，避免白占比特当天的打开次数。
  - 输出脱敏：只打印字段结构和数量。数组只给条目数和首个元素的字段名；以环境 ID 为键的对象折叠为 `{map:N}`；消息截到 120 字，并去掉疑似 token 的长串和 URL；`ws` 只报告「valid loopback /devtools/browser/[redacted]」。不输出 token、完整 ws、端口、环境 ID、账号或环境列表。
- **测试**：新增 `tests/bit-probe.test.ts`，4 项：
  1. 用远端未登录的真实响应 → FAIL，且不再调用后续接口。
  2. 登录成功的完整链路 → PASS，并逐一断言输出里不含名称、密码、端口、ws、环境 ID。
  3. 7 种失败原因码。
  4. 消息脱敏。
- **全量检查**：`scripts/node.sh scripts/check.mjs`，46/46 通过，三份类型检查和构建都通过。脚本本身要连 SSH，没有在本机端到端运行；退出码由 `runProbe().pass` 决定，这一点已有测试覆盖。

### 记录：Windows 防火墙未启用（Codex 实测）

- 云镜像的 Windows 防火墙 Domain、Private、Public 三个配置文件都是 `Enabled=False`，所以 `setup-host.ps1` 建的 SSH 白名单规则目前**不生效**。实际只靠腾讯云防火墙：22 只放行 `108.165.19.72/32`，没有放行 54345。
- 启用 Windows 防火墙被自动审批拒绝，已向用户申请明确授权，**尚未执行**。Claude 不执行任何远端防火墙操作。
- 建议（未实施）：
  - `setup-host.ps1` 的报告应检查 `Get-NetFirewallProfile`：三个配置文件都关闭时给出警告；可选提供 `-EnableFirewall` 参数，前提是用户授权，并先确认 RDP 规则已存在且启用。
  - 管理台「宿主 → 连通性测试」目前只调用 `/health`。比特未登录时它也会显示正常，应改为同时检查 `/browser/list` 的 `success`。

  这两项都要改代码，等你确认后再做。

### R9 验收（Codex 独立复核，2026-10-18）

- 新增的 4 项测试全部通过。
- 对远端真实执行 SSH `bit:probe`，比特处于未登录状态：`/health` 正常，`/browser/list` 返回 `success_false`，输出 `M1 probe: FAIL`，**退出码 1**，符合预期。
- `scripts/node.sh scripts/check.mjs` 完整通过：3 份类型检查、46/46 测试、server 和 web 构建。
- 验收记录见 `docs/test-review-2026-10-18.md`。

### 当前状态（本轮修复收口）

| 项 | 状态 |
|---|---|
| R1–R8 | 已修复并通过复测 |
| R9（bit-probe 误报） | 已修复，Codex 独立验收通过 |
| `setup-host.ps1` | 远端实测通过，SSH 白名单登录成功 |
| 比特 7.1.5 安装 | 组合方案实测成功：短路径 + 工作目录 + 短 TEMP + 选「所有用户」 |
| 比特登录 | **等待用户在远端登录** |
| Windows 防火墙 | 三个配置文件都处于关闭状态，**等待用户明确授权启用**；在此之前只靠腾讯云防火墙（22 只对白名单开放，未放行 54345） |
| M1 `bit:probe` PASS | 未达成：需要比特先登录 |
| 真实采集（M2 起） | **未开始** |
| 待确认的代码改动（未实施） | 管理台「连通性测试」增加 `/browser/list` 的 success 检查；`setup-host.ps1` 报告防火墙关闭并提示风险 |

本轮之后不再修改代码，也不执行任何远端操作。等用户登录比特、授权启用防火墙，Codex 报告真实采集结果后，再继续。

### R10/R11：连通性测试检查登录状态 + setup-host 报告防火墙状态（用户确认后修复）

- **R10，管理台「宿主 → 连通性测试」**
  - 问题：原来只调 `/health`，比特未登录时也显示正常。
  - 修复：`BitBrowserClient` 新增 `loginCheck()`，调用 `/browser/list`（page 0，pageSize 1），只返回环境数量，不返回名称或 ID。`HostsService.test()` 依次检查 health 和登录状态。比特返回 `success:false` 时，宿主状态记为 error，消息为「比特本地 API 可达，但未登录或登录已失效：<比特返回的 msg>」。health 不通时不再调用 list。
  - 改动文件：`server/infra/bitbrowser-client.ts`、`server/services/hosts.service.ts`。
- **R11，`ops/windows/setup-host.ps1`**
  - 新增只读函数 `Write-FirewallProfileReport`，在执行计划阶段和最终报告阶段各调用一次：输出三个配置文件的 `Enabled` 和 `DefaultInboundAction`；有配置文件不是 True 时给出警告（这时本脚本建的规则不生效）。
  - **不调用 `Set-NetFirewallProfile`**，不启用配置文件，不改默认动作，也没有新增其他防火墙修改。
- **回归测试**：新增 `tests/host-check.test.ts`，3 项：
  1. 用远端未登录的真实响应（health 成功，list 返回 `success:false`「token 失效」）→ `ok:false`，宿主状态为 error。按旧代码这一项会误判为 ok。
  2. 已登录时 → `ok:true`，消息正确，列表内容不落库；health 不通时不调用 list。
  3. 静态检查脚本：`Get-NetFirewallProfile` 有调用，报告函数定义一次、调用两次，且没有 `Set-NetFirewallProfile` 或 `netsh advfirewall set`。
- **检查**：`scripts/node.sh scripts/check.mjs --no-build` 通过：三份类型检查、**49/49 测试**。PowerShell 脚本做了括号和引号配平检查（本机没有 PowerShell，未实际执行）。**按要求没有重建 dist**，以免影响正在运行的真实任务。新代码要在下次构建并重启服务后才生效。
- 未触碰 `.env`、`.data*`、`.local-review`、远端和账号。

### 状态更新

| 项 | 状态 |
|---|---|
| Windows 防火墙 | 用户授权后由 Codex 启用：三个配置文件都已启用，默认入站 Block；保留 RDP 和 SSH 白名单；10.5.0.6 网卡显式阻止 54345。之后新的 SSH 和 API 均通过 |
| 比特登录 / M1 `bit:probe` | 用户已登录；health 和 list 都返回 `success:true`，**PASS，退出码 0** |
| R10、R11 | 代码已修复，回归测试通过；dist 未重建，等 Codex 复核 |
| 真实采集 | Codex 正在用一个账号、一条代理创建测试环境 |

### R10 小修（Codex 复核意见）

- `HostsService.test()`：只有比特明确返回 `success:false`（`bit_rejected`）时，才提示「未登录或登录已失效」。`/health` 成功后，列表请求遇到网络、HTTP 或返回结构错误时，提示改为「比特本地 API 可达，但登录状态校验失败：…」。
- 删除了重复的旧注释（之前 `test()` 上方有新旧两条 docstring）。
- 网络错误的文案原来是「客户端未登录或隧道断开」，同样会被误读为未登录，已改为「客户端未运行或隧道断开」。
- 回归测试：`tests/host-check.test.ts` 新增 1 项，覆盖网络、HTTP 502、非 JSON 三种情况，断言消息为「登录状态校验失败」且不含「未登录」。
- 检查：`scripts/node.sh scripts/check.mjs` 全部通过：三份类型检查、**50/50 测试**、server 和 web 构建。真实任务已停止，按 Codex 的说明这次重新构建了 dist。

### 新问题研究：`/browser/open` 返回「窗口被限制打开」（只做研究，未改代码，未调用远端）

详见 `docs/windows-host-setup.md` §4.1。要点：

- 官方文档查不到这条 msg；官方列出的 `coreVersion` 可选值是 126、124、122、118、112、104。**我们代码默认的 130 不在其中。**
- UA `version` 和内核 `coreVersion` 是两个字段，129 和 130 不一致不能单独解释失败。
- 社区有「虚拟机登录后账号被风控」的个案，只能作为线索。
- ~~官方文档没有 `/browser/pids/alive`~~ **更正**：官方中文文档包含 `/browser/pids/alive`，英文新文档包含 `queue`。各语言版本的文档内容不一致，不能因为某个版本没列出就判定接口无效。
- 建议的对照实验：在界面里手动打开这个环境、用 API 打开一个原有环境、对比两者 `/browser/detail` 的字段、查看已下载的内核版本。根据结果决定是改 `BIT_CORE_VERSION`、改代码默认值，还是联系比特客服。

确认原因前不改代码默认值。可能的后续代码改动（等实测结论后再做）：
- `BIT_CORE_VERSION` 默认值改为不传（由比特决定）或官方取值内的版本。
- `/browser/open` 失败时，不计入我们记录的当天打开次数。

### 状态更新

| 项 | 状态 |
|---|---|
| R10 小修 | 完成，50/50 通过，已构建 |
| 「窗口被限制打开」 | 原因待对照实验确认；未提交 Instagram 凭据 |
| 真实采集 | 被上一项阻塞 |

### 阻塞记录：「窗口被限制打开」仍未解决（Codex 实测，2026-10-18 08:35–08:37 EDT）

已确认的事实：
- 用户处理了 Edge 首次运行和外部应用许可的提示后，08:35 新的 login 任务仍返回 `bit_rejected`「窗口被限制打开」。浏览器没有启动，Instagram 凭据没有提交。
- 最小请求 `/browser/open {id, args:[]}` 结果相同，与 `queue` 等可选参数无关。
- 08:37 宿主连通性测试（health + list）返回 `ok:true`。远端客户端首页显示已登录，套餐为**永久经典版 10 个环境**。
- 用户截图中 Google 回调返回 JSON `code 50000`、message `Error`，回调路径含 `null`。这不代表当前客户端已退出登录，与本问题的关系未知。
- 正在请用户在界面里手动打开唯一新建的测试环境 `ig-gst-0e0913`，查看更具体的原因。

验收进展：
- Codex 已独立通过最新的 4 项 host-check 测试。
- R11（防火墙状态报告）已在实机验证通过。

当前阻塞：**API 打开环境被拒，原因待用户在界面手动打开后确认。** 在此之前不改内核版本、重试逻辑和采购配置，真实采集暂停。

更正：此前「官方文档没有 `/browser/pids/alive`」的说法不对。官方中文文档包含这个接口，英文新文档包含 `queue`。`/browser/pids/alive` 不再列为待改项。

### 根因确认：比特免费版禁止虚拟机（用户截图，2026-10-18）

- 比特客户端横幅：「您的账号已触发免费用户风控策略（禁止虚拟机登录），窗口打开次数已调整为 0……开通套餐解除风控。」页面显示「今日打开 0 / 总数 0」。
- 「窗口被限制打开」由此确认，和我们的代码、API 字段、内核版本都无关。之前列出的待定代码改动（内核默认值、打开失败不计次数）先不做。
- 阻塞点改为**商业决策**，二选一：
  1. 购买比特套餐：代码零改动，按现有流程继续 M1、M2。
  2. 换成明确支持服务器的指纹浏览器（首选 Kameleo），需要新写浏览器适配层，并重新验证 M1。

  等用户决定。

### 背景（Codex 实测，2026-10-18 09:31 EDT）

- 用户已为原比特账号充值，界面显示 50 个环境、每日 5000 次打开。原 `ig-gst-0e0913` 的绑定已恢复。
- 比特打开环境和 CDP 连接成功，浏览器内 ipinfo 确认出口是已购的美国 IP，时区 America/Chicago。
- 随后 SessionRunner 第一次访问 Instagram（`goto` 首页）时遇到 `rate_limited`，会话立即停止。数据库记录 sessions=1、logins=0、ever_logged_in=false，**凭据未提交**，cooldown_until=2026-10-19T16:03Z。
- 按要求没有调用实机，没有清除限制，也没有换号重试。

### R12：限制触发证据（只记录脱敏信息）

- **问题**：RestrictionGuard 遇到真实 HTTP 429 能立即停止，但只记录了 `rate_limited` 这个代码，看不出是哪个请求、在哪个阶段触发的。
- **修复**：
  - `RestrictionError` 新增 `evidence`（同时放进 `details.evidence`），字段为：`source`（http_status / api_payload / response_url / page_url / page_text / api_get / collector）、`httpStatus`、`host`、`route`（路由类别）、`resourceType`、`method`、`stage`。
  - `routeCategory()` 只保留主机名和白名单内的路径段：例如 `graphql`、`api_v1/users`、`accounts/login`、`explore/search`、`post`；用户名路径一律归为 `profile`，未知路径归为 `other`。**不记录查询参数、用户名、短码或 ID、响应正文、请求头和 Cookie。**
  - 以第一个限制信号为准，后来的信号不覆盖它。
  - 停止行为和以前完全一样：一旦触发就终止会话。没有增加任何请求。
  - 阶段标记由 `InstagramPage.setStage()` 设置，SessionRunner 依次设为 `open_home`、`identity`、`login`、`body:<任务类型>`。`apiGet` 遇到 429 时记为 `api_get`，采集拦截器发现限制时记为 `collector`。
  - 证据会写到三个地方：
    - run_event：message 末尾附一行摘要，例如「HTTP 429 · www.instagram.com · graphql · xhr · 阶段 open_home」；data 字段为 `{code, evidence}`。
    - `jobs.result`：任务失败时写入 `{evidence}`。没有关联 run 的养号任务也能查到。
    - 日志 `restriction` 事件。
- **改动文件**：`server/core/errors.ts`、`server/instagram/restriction.ts`、`server/instagram/web-page.ts`、`server/services/sessions.ts`、`server/services/jobs.service.ts`、`server/services/handlers.ts`。

### R13：首登前账号全部冷却时，任务提示要写清楚

- **问题**：账号在首登前进入冷却后，任务仍显示 `logging_in`「等待首次登录」。
- **修复**：新增 `coolingMessage()`。当任务的所有可用账号都在冷却时，`prepare()` 和 `work()` 都会显示：「账号冷却中：sec***（rate_limited）至 2026-10-19 16:03 UTC。最早 2026-10-19 16:03 UTC 到期，**调度运行时继续**（调度关闭时需手动推进），任务不取消、不自动采购」。
  - 任务保持原阶段：没登录过显示 logging_in，登录过显示 warming，采集阶段仍是 collecting 或 verifying。不进入 needs_attention，不取消任务，不触发采购，不新建任务。
  - 用户名脱敏显示。
  - 冷却结束、账号恢复后，提示自动回到正常状态。
- 按 Codex 意见，把文案从「到期后自动继续」改成「调度运行时继续（调度关闭时需手动推进）」，避免当前关闭调度做手动实测时产生误解。测试断言已同步，并断言不再出现「自动继续」。
- **改动文件**：`server/services/runs.service.ts`。

### 回归测试与检查

- 新增 `tests/r12-r13.test.ts`，5 项：
  1. 路由分类：10 类 URL，确认用户名、查询参数、ID 都不会保留。
  2. 守卫：真实 429 仍立即停止，并带上证据；以第一个信号为准；证据里不含用户名、doc_id、variables、Cookie 或 token；页面 URL 触发时也只记路由类别。
  3. 会话：第一次访问 Instagram 就遇到 429 → 立即停止，导航只有一次，随后停到 about:blank；账号进入冷却（rate_limited），sessions=1、logins=0；run_event 带证据且不含用户名。
  4. 任务队列：失败任务的 `jobs.result` 和 run_event 里保留证据。
  5. R13：首登前全部冷却 → 状态仍是 logging_in，文案准确；没有新任务，没有采购报价；冷却结束后提示恢复；只有部分账号冷却时不显示冷却提示。
- `scripts/node.sh scripts/check.mjs` 通过：三份类型检查、**55/55 测试**、server 和 web 构建（dist 已更新）。
- 没有调用实机，没有访问 Instagram，没有动账号，也没有触碰 `.env`、`.data*`、`.local-review`。主库状态由 Codex 用 `runs.advance` 更新。

### R14：种子 → 主题 → 采集 → 核验 → 结果流程审查与修复（只改源码和隔离测试，未构建 dist）

背景：用户要求用两组美国种子做真实测试（3C：ed.techsource、booredatwork、uravgconsumer、andru、austinnotduncan；美妆：roseandben、makeupbynikkilarose、alexandra_anele、katiejanehughes、christendominique）。种子数据存在 `evals/real-seeds-2026-10-18.json`（Codex 写入，我未改动）。

查出的明确问题和修复：

| # | 问题 | 修复 | 位置 |
|---|---|---|---|
| 1 | 同时给了需求文字和种子、但还没有已登录账号时（正是当前情况），`plan()` 直接用文字生成主题，**之后再也不读种子** | 新增 `runs.seed_state`（pending/applied/skipped）。没有账号能读种子时，先用文字主题准备账号，同时把种子标为 pending；账号登录后在 `prepare()` 里先跑 `seed_read`，读完由 `analyzeSeeds` 得到种子主题，**替换**文字主题，并更新本任务账号的 topic、清掉缓存的关键词计划。**种子处理完成前不进入采集**（`work()` 和 `prepare()` 都会拦住） | `server/services/runs.service.ts`（`plan`、`seedStep`、`applySeeds`、`seedReader`），`server/core/schema.ts`（`ALTER TABLE runs ADD COLUMN IF NOT EXISTS seed_state`） |
| 2 | `seed_read` 失败后既不重试也不报错，任务永远停在「等待参考主页读取」 | 失败后 30 分钟重试一次；再失败则在任务事件里写明原因，有需求文字就改用文字主题继续（seed_state=skipped），没有则转人工处理（seed_read_failed） | 同上 |
| 3 | 种子只接受完整 URL，直接给用户名会被拒 | 接受 `name` / `@name`，统一转成 `https://www.instagram.com/name/` 后再校验 | `runInput` |
| 4 | 主题来自种子时，账号的 topic 带有 supportingUsernames 但没有样本，`VerticalIntelligence.plan` 每次都抛错，稳定期养号永远拿不到搜索关键词 | `warmupPlanTopic()`：生成关键词计划时清空 supportingUsernames，改由主题本身推导 | `server/services/handlers.ts` |
| 5 | 读种子主页没有计入当天的主页读取次数；失败原因不可见 | `seed_read` 计入 `profile_reads`，并返回成功数、读取数和按原因分类的跳过数 | 同上 |
| 6 | 种子排除逻辑写在采集流程内部，没有测试 | 抽出 `seedUsernames()`：大小写、`@`、`?hl=` 等写法都能识别；采集规则层用它拒绝种子作者，**种子本身不会成为推荐** | `server/services/collect-pipeline.ts` |

未发现「编造结果」的路径：合格结果只来自核验阶段 `filterCandidates` 返回的 accepted，模型返回未出现过的用户名会被拒；采集只记录 Instagram 响应里真实出现过的作者。

回归测试：新增 `tests/seeds-flow.test.ts`，4 项：
1. 用户名形式的种子被规范化，种子作者在规则层被拒（原因码 `seed`）。
2. 需求文字加种子、起初没有已登录账号：先用文字主题，账号登录后读一次种子，种子主题替换文字主题，账号重新打上种子主题，读完之前不建采集任务。
3. 种子读取失败：先提示 30 分钟后重试，第二次失败后写明原因并回退到文字主题，**不会卡住，也没有生成任何候选**。
4. 种子主题下关键词计划可以生成（修复前会抛错）。

检查：`scripts/node.sh scripts/check.mjs --no-build` 通过：三份类型检查、**59/59 测试**。**按要求未构建 dist**（诊断进程仍在运行）。

### 待定：Instagram 登录表单选择器（等 Codex 补齐证据后再改）

- Codex 诊断：同一比特环境、同一出口，匿名访问首页时主文档 HTTP 200，页面是新版登录表单；429 只出现在 `route=ajax` 的 XHR POST 上，页面没有限制提示。旧选择器 `input[name=username]` / `input[name=password]` 匹配数为 0，但两个输入框肉眼可见。
- 处理原则：**不一刀切忽略 ajax 上的 429，也不放宽业务 429 的判定**。等 Codex 补齐 ajax 的具体路径和输入框结构（不含任何值）后，再改 `instagram/selectors.ts` 和 `instagram/login.ts`，并针对两项分别补测试：ajax 遥测接口的 429 如何分类，以及新登录表单的定位。

### R15：启动页保护（窄范围，默认关闭）和环境泄漏修复

- **实测**（Codex）：比特启动时有一个标签页 `targetInfo.url=""`、`Page.getFrameTree.frame.url=":"`（标题 Untitled），Playwright `connectOverCDP` 一直等它，直到超时。在远程桌面手动关掉这个页面后，浏览器不重启，`connectOverCDP` 立即成功（14:04:48Z，reused=true）。`NO_PROXY` 只设回环地址不能解决。
- **保护**：新增 `server/infra/cdp-preflight.ts`，在 Playwright 接管之前，用原始 CDP 只关闭「卡住的启动页」。
  - 判定条件很窄：类型为 page、URL **严格等于** `""` 或 `":"`、间隔约 1.5 秒两次读取都还是这样。
  - 不碰：about:blank、chrome://、http/https、扩展页、devtools、非 page 类型的目标。正在跳转的标签不会被误关。
  - 要关的是最后一个页面时，先新建 about:blank。卡住的超过 3 个，或新建失败，就一个都不关，报 `cdp_startup_target_unstable`。
  - 开关 `CDP_STARTUP_TARGET_GUARD`**默认关闭**（`.env.example` 已加），由 Codex 实测后决定是否开启。没有使用未经实测的 `workbench` / `ignoreDefaultUrls` 参数。
- **连接失败的诊断**：改报 `cdp_connect_timeout`，附带脱敏的目标统计（只有数量和类别，没有 URL）。
- **不泄漏环境**：
  - 连接失败时，**只关闭本次新打开的环境**，原来就在运行的环境（reused）绝不关闭。
  - Codex 复核指出：`alive()` 查询失败时，原代码会当成「未运行」，可能误关用户已打开的环境。现在查询失败直接报 `bit_status_unknown`，不打开、不计次数、不关闭任何环境。
- **测试**：`tests/cdp-preflight.test.ts` 6 项，`tests/login-appshell.test.ts` 中 1 项（`alive()` 失败）。

### R16：首页登录表单（新旧两种版式，严格识别）

- **实测**（Codex）：新版表单的输入框是 `name=email`（`type=text`，`autocomplete="username webauthn"`）和 `name=pass`（`type=password`）；同一个 form 里有 DIV `role=button`、`aria-label="Log In"`（文字 Log in），另有 Facebook 按钮和一个隐藏的 submit。旧选择器匹配数为 0。直接打开 `/accounts/login/` 报 `ERR_HTTP_RESPONSE_CODE_FAILURE`，首页的表单正常。
- **修复**（`server/instagram/login.ts`、`server/instagram/selectors.ts`）：
  - 先用首页的表单。页内只返回表单结构（字段名、类型、是否可见、是否为空），**不读取字段的值**。
  - `chooseLoginForm()` 的严格条件：
    - 页面上只能有一个含登录字段的 form；
    - 这个 form 里恰好一个可见的用户名框（`username` 或 `email`）和一个可见的密码框（`password` 或 `pass`）；
    - 所有登录字段（包括隐藏的重复字段）都必须为空；
    - 恰好一个可见、文字为「Log in」的按钮（Facebook 按钮和隐藏 submit 都不算）。
  - **只有 `no_login_form`（首页根本没有登录表单）才回退到 `/accounts/login/`**。字段非空、有歧义、多个表单时直接停止，不换页面绕过（Codex 复核意见）。
  - 输入框定位到所选 form 内部，输入前再核对一次数量和是否为空，依旧只提交一次。
- **测试**：`tests/login-appshell.test.ts` 共 4 项，覆盖新旧表单、11 种拒绝情况，以及首页直接使用和失败不绕过；`tests/login-polling.test.ts` 中 1 项（字段非空或多个表单时不回退）。

### R17：精确路径的 app-shell 429 只记录诊断

- **实测**（Codex）：所有 429 都来自精确路径 `POST /ajax/bulk-route-definitions/`（xhr）。`/ajax/bz`、`/ajax/qm`、`/ajax/bootloader-endpoint/` 都返回 200。首页主文档 200，表单正常，页面上没有限制提示。
- **修复**：`isAppShellRouteDefinitions429()` 只认同时满足以下条件的请求：https + `www.instagram.com` + 路径**恰好**是 `/ajax/bulk-route-definitions/`（允许带查询参数）+ POST + xhr/fetch。命中时只计数，并记录第一条脱敏证据（`source=app_shell_429`），不触发限制。会话结束时写一条 `app_shell` 任务事件和日志，提示「属于静态路由定义，不视为账号限制」。
- **范围之外的仍然严格停止**：GET 同一路径、document 类型、少斜杠、子路径、其他主机、`/ajax/bz` 等其他 ajax、业务 API、graphql、首页文档、未知路由的 429，以及 challenge URL 和页面上的限制提示，都照常立即停止。不拦截、不改写响应，也不重试。
- **测试**：`tests/login-appshell.test.ts` 2 项，覆盖完整的路由差异，以及 app-shell 429 之后 challenge/Please wait 仍然会停止。

### R18：登录和验证码轮询每轮都检查限制守卫（Codex 复核意见）

- **问题**：`awaitTransition` 和 `submitTotp` 的轮询只截取页面状态，不检查守卫。真实的业务 429 会被一直等到超时，判成 `login_unconfirmed`，账号被当作登录被拒，代理也被释放，等于误判坏号。
- **修复**：新增 `pollGuard()`，每轮都执行 `ig.guard(false)`（网络 429、受限 API 返回、challenge URL、取消、超时）。页面上出现「Please wait」或「Action blocked」时，也直接作为 RestrictionError 抛出，带 page_text 证据，由会话执行器按限制处理（冷却）。凭据和验证码依旧只提交一次。
- **审查中顺带修复的两点**：
  - 默认短信方式的 2FA 页面（有验证码输入框，并显示「Enter the code we sent to …42」）原来会先被判成 phone_verification，来不及切换到验证器。现在只要有验证码输入框，就先当作 2FA 步骤处理。
  - 60 秒内没有明确结果（`login_unconfirmed`）**不再判为登录被拒、也不释放代理**，改为冷却到第二天（原因 `login_unconfirmed`），当天不再提交。
- **测试**：`tests/login-polling.test.ts` 6 项，用页面替身加假时钟：
  1. 凭据提交后遇到业务 429 → RestrictionError，只提交 1 次。
  2. 出现 Please wait 时抛错，单独的 app-shell 429 不抛错。
  3. 验证码提交后遇到 429 → RestrictionError，凭据和验证码各提交 1 次。
  4. 短信 2FA 页面被识别为 2FA 步骤。
  5. 表单非空或多个表单时不回退到其他登录页。
  6. 会话级：没有明确结果 → 冷却，代理保留。

### 检查与构建

- `scripts/node.sh scripts/check.mjs` 通过：三份类型检查、**78/78 测试**、server 和 web 构建。Codex 通知真实诊断已结束，**这次已构建最终 dist**。
- 没有读取 `.local-review` 里的凭据，没有调用实机，没有改 `.env` 或 `.data*`。历史上被误判的事件由 Codex 保留并人工纠正。

### 状态（Codex 复核后）

| 项 | 状态 |
|---|---|
| R14–R18 | Codex 已独立复核新增的 23 项测试（种子和 CDP 共 10 项，登录 13 项），连同全量 78/78 和构建均通过 |
| 主库真实登录 | Codex 正在运行 `acceptance-run.cjs retry-after-fix`：使用**原账号，不换号**，保留历史事件，只纠正已有证据证明的静态资源误判 |
| 约束 | 真实进程运行期间，Claude 不构建、不修改 dist，也不访问实机；等 Codex 反馈下一个真实问题 |

### R19：首次输入用户名前 `scrollIntoViewIfNeeded` 超时（真实登录 214e9ed9）

- **已确认的现象**（`.local-review/last-job-error.json`，Codex 提供）：`TimeoutError: locator.scrollIntoViewIfNeeded: Timeout 1276.86ms exceeded`，调用链为 `Human.click`（human.js:33）→ `Human.type`（:50）→ `loginWithPassword`（login.js:158）。发生在第一次输入用户名之前，审计里**没有** `submitting_credentials`。脱敏后的页面结构显示 email/pass 表单正常。原因**只确认到** `scrollIntoViewIfNeeded` 超时；远程窗口在后台时 `requestAnimationFrame` 可能停滞，但**没有证实**这就是根因，也不是服务端稳定性问题。
- **修复**（`server/instagram/human.ts`）：
  - `Human.click` 不再调用 Playwright 的 `scrollIntoViewIfNeeded`，也不做它的稳定性等待。改为在页面内直接读几何信息（`GEOMETRY`）：元素是否仍在页面上、是否可见、点击区域（每边 30–70%）是否在视口内。只有不在视口内时，才调用普通的 `element.scrollIntoView({block:'center'})` 再读一次。**不用 force 点击。**
  - 原有安全检查全部保留：
    - 目标唯一（`ambiguous_control`）；
    - 仍在页面上（`control_detached`）；
    - 可见（`control_hidden`）；
    - 滚动后仍不在视口内则不点（`control_offscreen`）；
    - 点击点上最上层的元素必须是目标本身、目标内部元素，或绑定该目标的 `<label>`（`HIT_TEST`），否则报 `page_obstructed`。
  - Codex 要求新增的两项：
    - **按下鼠标前再做一次遮挡检测**：鼠标移动过程中布局变了就报 `page_changed_before_click`，不按下。
    - **打字前检查焦点**：`document.activeElement` 必须就是目标，并且仍是空值，否则报 `control_not_focused` / `control_not_empty`。**之后每个字符之前也检查焦点**，焦点被抢走就报 `control_focus_lost` 并立即停止，按键不会落到其他控件上。
  - Playwright 的原生异常会转成稳定的错误码：页面跳转或销毁 → `page_changed`；超时或元素已移除 → `control_detached`。附带的 details 里只有 errorName。
  - `warmup-driver` 中唯一另一处 `scrollIntoViewIfNeeded` 也改成了普通的 `scrollIntoView`。
- **登录错误可以诊断**（`server/instagram/login.ts`）：登录过程记录当前阶段（open_root、dismiss_dialogs、inspect_form、fallback_login_page、locate_form、type_username、type_password、submit、await_result、totp）。非 AppError 的异常一律转成 `login_step_failed`，details 为 `{stage, errorName}`，**不带原始消息**（其中可能有选择器或 URL），也不会出现输入的值。之后不会重复提交。
- **计数区分「尝试」和「实际提交」**：
  - `account_days.login_attempts`（新列）：每进入一次登录流程计 1。
  - `account_days.logins`：只在 `LoginHooks.beforeSubmit` 里计数，即打完字、最后检查完守卫、**点击提交按钮之前**。
  - **首登也受每日一次提交的限制**：当天 `logins ≥ 1` 时报 `login_submitted_today`，不打字、不计尝试、不改账号状态。`prepare()` 在当天已提交时也不再建登录任务。
  - 迁移**保留历史值**，不自动清零。主库里有两次是提交前失败、却被旧逻辑误计进 `logins` 的记录，由 Codex 做一次有审计的纠正。
- **测试**：
  - `tests/human-dom.test.ts`：**真实 DOM**，用本机 Google Chrome 无头模式跑 `setContent` 生成的静态页，不联网；找不到 Chrome 时跳过，可用 `CHROME_PATH` 指定路径。共 6 项：
    1. 视口内带占位 label 的 email/pass 能正常输入，且全程不调用 `scrollIntoViewIfNeeded`（一旦调用就让测试失败）。
    2. 首屏以下的按钮先用普通滚动带入视口，再点击。
    3. 歧义、隐藏、被遮挡的控件都不会被点击。
    4. 鼠标移动期间出现遮罩时，不按下鼠标。
    5. 焦点被抢走或字段已被预填时不输入，抢走焦点的控件里什么也没收到。
    6. 输入两个字符后焦点被抢，立即停止。

    Codex 已独立复跑，6/6 通过、0 跳过。
  - `tests/login-polling.test.ts` 计数回归：
    - 提交前失败（用户名框报 detached）→ `attempts=1`、`logins=0`，没有打字也没有提交。
    - 提交后遇到业务 429，或提交后出现非预期异常（`login_step_failed`，阶段 `await_result`）→ `logins=1`、`attempts=1`；当天再登录会被 `login_submitted_today` 拦住，不打字。
    - 当天已经提交过 → 直接拦截，`attempts` 不再增加，已有的值保持不变。
    - 编排器在当天已提交时不建登录任务，没有提交时照常建。
    - `login-appshell` 中的意外异常现在会转成 `login_step_failed`（阶段 `type_username`），消息里不含原始文本。
- **检查与构建**：`scripts/node.sh scripts/check.mjs` 通过：三份类型检查、**88/88 测试**（含 6 项真实 DOM），server 和 web 构建完成。全程没有访问实机或主库。

### R20：新版首页的凭据错误文案没有识别，被误判为 login_unconfirmed（job ef11b2c5）

- **实测证据**（`.local-review/last-session-surface.json/png`，所有输入框都已遮罩；Codex 提供）：
  - 14:33:37Z 记录 `submitting_credentials`，14:35:08 记录 `credentials_pending`。
  - 页面明确显示「The login information you entered is incorrect. Find your account and log in.」
  - 旧的 `incorrectPassword` / `noAccount` 正则都没覆盖这条文案，结果按 `login_unconfirmed` 冷却到第二天。尚未进入 TOTP。
- **修复**：
  1. `selectors.ts` 新增 `LOGIN.loginInfoIncorrect = /the login information you entered is incorrect/i`，只精确匹配这一句，不区分大小写。`classifyLoginState` 遇到它判为 `incorrect_password`，属于明确的凭据结论，账号会进入 credential_rejected。「Find your account and log in」单独出现时**不匹配**。
  2. **能读到这条提示**：`surfaceText` 只读对话框、alert 和标题，页面正文短于 3000 字符时才读整页；新版首页正文较长（页脚、语言列表），而这条提示是表单旁的普通文字。现在登录状态快照会额外读取 `LOGIN_AREA_TEXT`：每个 form 及其父容器的 innerText（最多 5 个 form、6000 字符）。innerText 不包含输入框的值。
- **回归测试**（`tests/login-polling.test.ts`，新增 3 项）：
  1. 文案识别：完整句、大写写法、只有前半句都能识别；4 个相似但无关的句子（「Find your account and log in.」「Forgot password?」等）**不会**匹配；旧文案「Sorry, your password was incorrect」仍然识别。
  2. 流程：提示只出现在表单区域、`surfaceText` 为空时，结果是 `incorrect_password`，只提交一次，不进入 TOTP。不读表单区域的话，这一项会一直等到超时，变成 `login_unconfirmed`。
  3. 会话：账号变为 `credential_rejected`，原因 `incorrect_password`；`logins=1`、`attempts=1`。
- **检查与构建**：`scripts/node.sh scripts/check.mjs` 通过：三份类型检查、**91/91 测试**，server 和 web 已构建。没有操作主库或实机。
- 后续：用户已允许把无效账号换成库存账号。被误判的那个账号由 Codex 根据截图纠正为 credential_rejected，再用另一个待登录账号继续，不重复使用原账号。TOTP 判定和延迟优化（上一轮方案的一、二、三）稍后处理。

### R21：高延迟下 TOTP 时序、输入后页内相等校验、自适应鼠标步数、SSH 超时可配置

- **实测证据**（Codex 提供，dist 未改动期间测得）：
  - 每次 CDP 往返约 0.7 秒。
  - 首次 type 共 139855 ms，其中 click 30087 ms、moveTo 14945 ms；第二次 click 27247 ms、moveTo 12187 ms。
  - 备用账号 los\*\*\*：用户名 type 139855 ms，密码 type 91188 ms，提交 click 30264 ms。同一时间服务器 CPU 5%、可用内存 839864 KB，**没有 CPU 满载的证据**。
  - 该账号被正确识别为 `credentials_incorrect_password`，job 进入 credential_rejected，没有进入 2FA。
  - 按这样的耗时，逐字符输入验证码再移动鼠标去点确认，很可能在 30 秒窗口内过期；本地过期又会被误判为坏号。
- **修复**：
  1. **输入后页内相等校验**（凭据）：用户名和密码输入完后，在页面内比较 `el.value === expected`，**只返回布尔值**，不读出也不记录值。任一不相等就在提交前抛出 `typed_value_mismatch`：不提交，`logins=0`、`attempts=1`，不会被判为凭据错误。这样漏键不会造成错误的坏号结论。
  2. **TOTP 流程**：
     - 先聚焦空的验证码框（`focusEmpty`），把鼠标移到确认按钮上（`prepareClick`，含几何、视口、hit-test 检查），之后才生成验证码。
     - 剩余有效期少于 5 s + 6×RTT 时，先等到下一个窗口再生成。
     - 生成后只用一次 `keyboard.insertText` 写入 6 位码（仅用于 OTP），写入前检查焦点和空值，写入后做页内相等校验，不相等就是 `totp_input_mismatch`。
     - 按下确认前（`pressPrepared` 的 `beforePress`）：先过限制检测 `guard`，再确认剩余有效期 ≥ 5 s，然后重新做 hit-test 并按下。从生成到按下之间不再移动鼠标。
     - 剩余有效期不足时不按下，只清除本次自动输入且未提交的码：要求焦点仍在框内且值恰好等于刚输入的码，然后逐字符退格并检查焦点，清完必须为空；否则报 `control_value_changed` / `control_clear_failed`。清除后最多再填一次，**实际提交确认最多一次**。
     - 两次都来不及时，结果是 `totp_window_missed`，不按下确认。
     - 提交后 Instagram 提示「验证码无效」时：按下时剩余有效期 < 10 s 判为 `totp_uncertain`，≥ 10 s 才判为 `totp_rejected`。
  3. **非结论原因**：`totp_window_missed`、`totp_uncertain`、`totp_input_mismatch`、`login_unconfirmed` 统一归入 `NON_VERDICT_REASONS`。这些情况下账号冷却到次日 09:00 加随机延时，保留代理，**不判为 credential_rejected**。
  4. **自适应鼠标步数**：用 EWMA 估算每次往返耗时。RTT > 0 时步数取 `clamp(round(1200/RTT), 3, 28)`，即 700 ms 时 3 步、100 ms 时 12 步、低延迟时 28 步；只有 RTT < 100 ms 时才在步间停顿。仍然沿曲线移动，按下前仍做最终 hit-test。普通凭据依旧逐字符输入，并在每个字符前检查焦点。
  5. **SSH**：
     - 建连超时改为可配置：`SSH_CONNECT_TIMEOUT_S`（默认 30，范围 5–120）和 `SSH_TUNNEL_READY_TIMEOUT_MS`（默认 35000，范围 5000–180000）。
     - 新增日志 `ssh_tunnel_ready` / `ssh_tunnel_failed`，字段为 `{remotePort, elapsedMs, bucket(lt5s|5to12s|12to35s|ge35s), phase(spawn_error|process_exited|not_listening), exitCode}`。错误 `ssh_unavailable` 的 details 带 phase、elapsedMs、exitCode。日志中不含主机密钥、路径或凭据。
- **回归测试**：
  - `tests/login-polling.test.ts`：新增 7 项。fake 现在模拟焦点、按键、insertText、Backspace，每次远程调用加入延迟。
    1. 700 ms 延迟：从生成到按下之间鼠标移动 0 次；insertText 1 次；确认按下 1 次；按下时的码在当时有效。
    2. 本地来不及：退格恰好 6 次，再填一次，仍然只按一次。
    3. 两次都来不及：结果为 `totp_window_missed`，从未按下确认；会话进入 cooling，原因 `totp_window_missed`，代理保留。
    4. 余量充足时为 `totp_rejected`，余量约 6 s 时为 `totp_uncertain`。
    5. 凭据漏键：结果为 `typed_value_mismatch`，0 次提交，`logins=0`、`attempts=1`，不是 credential_rejected。
    6. 自适应步数：延迟 700/100/10 ms 分别为 3/12/28 步。
    7. SSH：默认 `ConnectTimeout=30`，也可设为 20；13 s 才就绪的隧道在默认 35 s 期限内成功；能区分 `process_exited`（exitCode 255）和 `not_listening`；分桶正确。
  - `tests/human-dom.test.ts`（真实 Chrome）：新增 3 项。
    1. 准备鼠标位置不会抢走焦点；insertText 后页内相等返回真假布尔；`beforePress` 否决时不按下；清除后再填写并按下一次。
    2. 值被外部改动后，`clearOwnInput` 拒绝执行，外来内容保持不变。
    3. 键盘事件里漏掉的键能被 `valueEquals` 发现。
- **检查与构建**：用户确认主库和实机都已关闭后，运行 `scripts/node.sh scripts/check.mjs`：三份类型检查通过，**101/101 测试**（含 9 项真实 DOM），server 和 web 已构建。dist 已包含 `typed_value_mismatch`、`insertText`、可配置的 `ConnectTimeout`。没有访问实机、主库、`.env` 或 `.local-review`。
- **下一步**：用最后一个库存待登录的 US 账号 rk\_\*\*\* 实测（由用户或 Codex 执行）。

### R22：高延迟下 Human.typeFocused 逐字符检查改为复用同一个 ElementHandle（仅源码，未构建）

- **实测证据**（Codex 提供，用的是 R21 的 dist）：
  - 第 6 个账号 abd\*\*\*：用户名 type 共 119982 ms，click 17922 ms，moveTo 1987 ms。
  - 之前 los\*\*\*：用户名 type 139855 ms，密码 type 91188 ms。
  - 鼠标移动经 R21 的自适应步数后已经降到约 2 秒，type 的耗时主要在逐字符循环里。修复前，每个字符都要先执行一次 `Locator.evaluate(FOCUS_STATE)`，而每次 `Locator.evaluate` 都会重新解析 `form >> nth=i >> input[name=…]:visible`，在远程页面上要多次 CDP 往返。
  - 这里只修有实测证据的部分，不改动登录拒绝分类、网络或指纹配置。
- **修复**（`server/instagram/human.ts`）：
  1. 流程没变：`focusEmpty` 照常完成点击，并确认控件已聚焦、为空。之后 `typeFocused` 先用 `target.elementHandle()` **只解析一次**元素，拿不到就报 `control_detached`，不输入。
  2. 每个字符之前，都在**同一个 handle** 上执行 `HANDLE_STATE`，每个字符一次往返，计入 RTT 估计：
     - 元素已不在文档中（被重渲染替换或移除），立即报 `control_replaced` 并停止；
     - 元素还在但不是当前焦点，立即报 `control_focus_lost` 并停止。
  3. **不会重新解析选择器去新元素里继续输入**。即使替换出来的新元素选择器相同，并且已经获得焦点，也不会往里打字。
  4. 键盘仍是逐字符的真实 `keyboard.type`，字符间隔和偶尔的停顿都不变。handle 在 `finally` 中释放。
  5. 下面这些都保持不变：
     - 输入后的页内相等校验（`valueEquals`，结果只有真/假，不一致时报 `typed_value_mismatch`，不提交）；
     - 提交前的 guard 和 `beforeSubmit`；
     - 只提交一次；
     - TOTP 的一次性 insertText 流程；
     - 登录拒绝分类。
- **回归测试**：
  - `tests/human-dom.test.ts`，用真实 Chrome，新增 3 项：
    1. 输入到第 3 个字符时，页面用一个同名的新 input 替换原元素，并让新元素获得焦点：结果为 `control_replaced`，新元素中**没有收到任何字符**。
    2. 替换后不把焦点给新元素：结果为 `control_replaced`，新元素和其他输入框都是空的。
    3. 统计 `Locator.prototype.evaluate` 的调用次数：逐字符输入期间是 **0 次**（每个字符都通过 handle 检查），输入后 `valueEquals` 为真。
    - 原有的"输入中途焦点被抢走 → `control_focus_lost`，只输入了 2 个字符"那一项，在新实现下仍然通过。
  - `tests/login-polling.test.ts`：替身新增 `elementHandle`，并统计调用次数。新增 1 项：模拟每次远程调用 700 ms，输入 8 个字符时，每个字段只取 1 个 handle，handle 检查正好 8 次，输入期间 `Locator.evaluate` 为 0 次，总耗时不到 20 秒。
  - 一起运行 `human-dom`、`login-polling`、`login-appshell` 三个文件：**40/40 通过**，0 跳过。server 和 tests 两份类型检查都通过。
- **未做的事**：
  - **没有构建，也没有运行全量 check**；dist 仍是之前的构建（不包含本项修改）。
  - 没有读取 `.env`、真实凭据或主库，也没有操作实机。
  - 本项只减少每个字符的往返次数，实际耗时要等 Codex 在构建后实测确认。
- **全量检查与构建**：Codex 通知主库和实机都已关闭后（上一轮新库存账号在输入密码时被 Codex 主动关闭窗口，任务以 `page_changed` 退出，没有提交，这是人为中止，不是产品缺陷），运行 `scripts/node.sh scripts/check.mjs`：三份类型检查通过，**105/105 测试**通过，server 和 web 已构建。已确认 dist 中的 `human.js` 包含 `elementHandle` 和 `control_replaced`。之后 dist 保持冻结，由用户指定的账号经服务器 72 代理复测。

### R23：通用"登录信息不正确"改为非最终判定；空闲代理计数与 bind 条件一致；无代理的旧环境重新走 provision

- **实测证据**（Codex 提供）：
  - **登录提示**：用户指定了一个据称在 Mac 上手工登录成功的账号，走 Tencent Windows + 72 SOCKS5 独立 profile，只提交一次。job 75b99106 在 17:01:33Z 记为 `credentials_incorrect_password`。页面原文是通用提示「The login information you entered is incorrect. Find your account and log in.」。`/graphql` POST 返回 200，没有识别到信号；app_shell_429 共 37 次，不是业务 429。
    - 原代码把这句通用提示和明确的密码错误合并成 `incorrect_password`，导致三个结论都比证据强：提示文案写成"密码错误"；账号进入终态 credential_rejected；代理被解绑。
  - **代理计数**：`ProxiesService.freeCount` 没有过滤 `available_from`，`bind` 却过滤了。刚释放、要到明天才可用的 72 和 88 仍被计为 2 条空闲代理。
  - **账号准备**：`RunsService.acquire` 选中了一个先前被手动停止、`proxy_id` 为 NULL 的 provisioned 账号。`prepare` 只要看到 `bit_profile_id` 存在就跳过 provision，任务因此一直停在 logging_in。
  - 独立网络复核（不作为修改依据）：本次 profile 测到 ipinfo 为 72/Utah，WebRTC 没有额外 IP。**本轮没有修改任何指纹字段。**
- **修复**：
  1. **登录分类**（`login.ts`、`selectors.ts`、`account-state.ts`）：
     - 这句通用提示单独归为 `login_information_rejected`，事件记为 `credentials_login_information_rejected`，提示为「Instagram 提示登录信息不正确，原因未确认，未重复提交」。
     - 该原因加入 `NON_VERDICT_REASONS`，按现有非最终规则处理：账号冷却到次日 09:00 加随机延时，`status_before_cooling` 为 provisioned；**账号和代理都保留**，不解绑也不烧毁。
     - 计数不变：`logins=1`、`attempts=1`，当天再登录仍被 `login_submitted_today` 拦住，不打字。
     - 明确的密码错误文案（"Sorry, your password was incorrect"）和"用户名不存在"文案，仍按原来的 `incorrect_password` → credential_rejected 处理。同一页面同时出现明确文案和通用提示时，以明确文案为准。
     - 没有声称平台在暗中风控，也没有新增任何自动重试。
  2. **代理计数**（`proxies.service.ts`）：`freeCount` 和 `bind` 共用同一个 `BINDABLE` 条件，包含 `available_from<=今天(UTC)`。
  3. **无代理的旧环境**（`runs.service.ts`、`handlers.ts`）：
     - `prepare` 现在对"有环境但 `proxy_id` 为 NULL"的账号也提交 provision，不会再停在 logging_in。
     - 已登录过的账号如果没有代理，不会自动换绑，任务进入 `needs_attention`（`proxy_rebind_review`）。
     - `provision` 对这类账号走 `rebindProfileProxy`，按审查意见采用保守方案：
       - 只绑定时区和语言都与原环境（`accounts.timezone/locale`）完全相同的代理。没有这样的代理时报 `no_matching_proxy`，不绑定；原环境时区/语言未记录时报 `profile_identity_unknown`，不绑定。
       - 写入的是**同一个环境**（`/browser/proxy/update`，只改代理字段），不新建环境，不改指纹。
       - 写入之前，必须先从宿主测得新代理的出口 IP 并存入 `exit_ip`。这样即使更新没有生效，会话开始时的出口检查也会拒绝旧出口。测不到出口 IP 时报 `proxy_check_required`；国家不一致时沿用原有的 `egress_mismatch`。
       - 任一步失败都会撤销本次绑定：代理恢复为 available，账号的 `proxy_id` 恢复为 NULL。
     - `prepare` 遇到 `no_matching_proxy` 和 `profile_identity_unknown` 时，分别转为 `need_proxies` 和 `proxy_rebind_review`，等人工处理。
- **回归测试**（全部离线，不触发任何真实登录）：
  - `tests/login-polling.test.ts`：
    - 改写了原来的 3 项（之前断言通用提示是 incorrect_password），新增 1 项。
    - 分类：通用提示的 3 种写法都判为 `login_information_rejected`；4 个相似但无关的句子仍是 pending；明确的密码错误和用户名不存在文案仍是 `incorrect_password`；两种文案同时出现时，明确文案优先。
    - 流程：返回值的原因和提示文案与要求一致，事件中没有出现 `incorrect_password`，只提交一次。
    - 会话：账号进入 cooling，原因 `login_information_rejected`，`status_before_cooling` 为 provisioned；代理仍是 bound、未烧毁、仍属于该账号；`logins=1`、`attempts=1`；当天手动解除冷却后再登录，仍被 `login_submitted_today` 拦下，没有提交。
    - 明确的密码错误文案在会话层仍判为 credential_rejected。
  - `tests/r23-provision.test.ts`（新增 5 项）：
    1. 两条要明天才可用的代理：`freeCount` 为 0，`bind` 为 null。日期为今天或没有日期的代理才计入；已绑定的不计入。
    2. `prepare`：有环境但没有代理的 provisioned 账号只生成 provision 任务，不生成登录任务。已登录过的账号进入 needs_attention，不生成任何任务。
    3. 换绑：跳过创建时间更早、但时区不同的代理，绑定时区和语言相同的那条；调用顺序是先检测、再更新原环境；没有新建环境；先写入 `exit_ip`。
    4. 没有同时区和语言的代理、原环境时区未记录、账号已登录过：三种情况都拒绝，没有调用比特接口，也没有绑定。
    5. 测不到出口 IP、更新原环境失败：两种情况都撤销绑定，代理恢复 available，没有新建环境。
- **检查与构建**：`scripts/node.sh scripts/check.mjs` 通过：三份类型检查、**111/111 测试**，server 和 web 已构建。已确认 dist 中包含 `login_information_rejected`、`rebindProfileProxy`/`no_matching_proxy` 和 `BINDABLE`。没有访问主库或实机，也没有触发登录。
- **剩余限制**：
  - **历史记录没有改**：已经因为通用提示被记为 `credential_rejected`/`incorrect_password` 的账号保持原值，由用户审计主库后自行修正。
  - **冷却到期后会按现有规则重新排登录**：调度器把账号恢复为 provisioned 后，处于活动中的任务会在代理时区 9–23 点再排一次登录（每天最多一次）。这是现有冷却规则，本轮没有新增也没有阻止；如果这类账号需要人工确认后才能再登录，需要另外加一道闸。
  - **`/browser/proxy/update` 还没在实机验证**：这个接口和它的字段只在离线测试中用替身验证过。是否生效，由会话开始时的严格出口检查兜底；没生效的话会停在 `egress_mismatch`，不会进入 Instagram。
  - **前端显示的是原因代码**：账号列表里原因直接显示 `login_information_rejected`，没有新增中文标签。
  - **通用提示的真实原因仍未确认**：这次改的只是记录方式和处理后果，没有给出原因。

### R24：登录分诊、额外验证停号、已有会话保护与失效窗口绑定（Claude 复核 Codex 修改并补全）

- **复核起点**：Codex 在 R24 已改了 `account-state.ts`、`sessions.ts`、`selectors.ts`、`login-polling.test.ts`、`orchestrator.test.ts`，这些修改都保留，在其基础上补全。
  - 已经正确的部分：额外验证后停号并换下一个库存号；限制事件不再写"冷却到明天"。
  - 发现的问题见下文，都已修复。
- **发现的问题与修复**：
  1. **分诊后仍会自动重新提交密码**：Codex 版本把 IP/网络待查也写成 `cooling`，并设了次日的 `cooldown_until`。调度器 `releaseCooldowns` 到期后会把账号恢复为 provisioned，活动任务随后会再排一次登录，等于自动重新提交密码，不符合"不自动重复提交"。
     - 新增账号状态 `ip_network_review`（界面标签为"待排查IP/网络"）。
     - 进入方式：`incorrect_password`、`account_not_found`、`login_information_rejected` 三种结果都进入这个状态。原始错误码保存在 `status_reason`；`cooldown_until` 为 NULL；回退目标记在 `status_before_cooling`。
     - 保留的内容：账号、绑定代理（不解绑、不烧毁）和当天的提交计数。
     - 这个状态只能人工解除（新增 `release_review` 操作和界面上的"排查完成"按钮）：
       - 调度器不会自动释放它；
       - SessionRunner 拒绝在这个状态下打开任何会话；
       - `proxies.expireDue` 不会用 proxy_expired 覆盖它，以免丢掉原始错误码。
     - 解除后计数不变，当天仍被 `login_submitted_today` 拦住。
     - 运行事件写的是"按测试规则优先排查 IP/网络，原因未确认；不判为坏号，保留账号与代理，不自动重新提交，等待人工排查"，不写"冷却到"。所有文案都没有声称 IP 问题已被证实。
     - 任务层面：这类账号不再算可用，编排器换用下一个库存账号。事件分开写明"N 个待排查 IP/网络（保留账号与代理，不自动重新登录）"和"N 个已停止使用（登录被拒/需额外验证/代理异常）"。
     - 其他非最终结果（`login_unconfirmed`、TOTP 本地时间窗相关）仍按原规则冷却到次日。
  2. **"账号不存在"没有保留自己的原始错误码**：原代码把"用户名不存在"合并进了 `incorrect_password`。现在单独归为 `account_not_found`（事件记为 `credentials_account_not_found`，提示"Instagram 提示账号不存在，未重复提交"）。三类文案各自保留错误码，判断顺序是明确的密码错误、账号不存在、通用提示。
  3. **额外验证停号后缺少一致的事件**：2FA 后仍要求邮箱或手机验证时，账号进入 `credential_rejected`，`status_reason` 为 `email_verification` 或 `phone_verification`。首登账号的代理按原规则释放，任务换下一个库存号。补了运行事件"……；该账号已停止使用，等待替换账号"。没有再尝试验证码，也没有绕过验证。
  4. **已有会话可能被覆盖或被输入账号**（已证实的缺陷）：`SessionRunner.run` 把 `identity_unverified`（Cookie 中有会话，但读不到本人主页、无法确认身份）和 `logged_out` 一起交给 `recoverLogin`。后果是：
     - 登录过的账号：会用备份 Cookie 覆盖环境里现有的会话；
     - 首登账号：会进入密码登录流程，把账号状态改成 logging_in，并增加 `login_attempts`。

     修复后，只有 `logged_out`（环境里没有 Instagram 会话）才会恢复 Cookie 或输入密码。`identity_unverified` 改为直接停止，报"环境内已有 Instagram 会话但无法确认是该账号，已停止；未覆盖会话、未输入账号"。`identity_mismatch`（登录的是别的账号）原本就会停止。身份一致时直接复用，不输入、不提交、不计数。出口核验和限制检测都在身份核验之前，没有改动。
  5. **失效窗口绑定会误关其他窗口、浪费打开额度**（已证实的缺陷）：主库仍引用已删除的旧窗口。原来的 `CloudPcClient.connectProfile` 在 alive 结果为"未运行"时，会直接 `evict`（可能关掉别的正在运行的窗口）、`countOpen`（消耗当天打开次数），然后才去 `open`，到这一步才因为窗口不存在而失败。
     - 现在先调用 `/browser/detail` 确认窗口存在（bit-probe 已把这个接口列为必需调用）。
     - detail 被拒时，再用 `loginCheck` 区分：客户端已登录，就报 `bit_profile_missing`（"账号绑定的比特窗口不存在……未打开、未新建环境、未关闭其他窗口；请人工核对账号与窗口绑定"）；客户端未登录（所有调用都会被拒），就保留原始的 `bit_rejected`，不断言窗口不存在。
     - 两种情况都不会 evict、计数或打开。
     - 重复创建环境的风险：只有 `bit_profile_id` 为空时才会建新环境；无代理时换绑写回同一个窗口（R23）。所以失效的窗口 ID 不会导致自动新建环境。
     - 旧 72 代理：如果只把 `bit_profile_id` 改指向新窗口而不更新代理记录，会话开始时的出口检查会因为出口 IP 不等于 72 停在 `egress_mismatch`，不会进入 Instagram。
  6. **测试日期依赖**（测试缺陷，不是产品缺陷）：`counters: once a submission happened today…` 用固定时钟的 2026-10-18 记录提交，但 `dayIn()` 使用 `new Date()` 取真实日期，不受测试替换的 `Date.now` 影响。日期跨到 10-19 后就失败了。改为按产品代码同样的方式计算"今天"，断言没有放宽。
- **数据库结构**：`schema.ts` 中账号状态的 CHECK 加入了 `ip_network_review`。已有数据库在启动时会执行 `DROP CONSTRAINT IF EXISTS accounts_status_check` 再重新添加放宽后的约束。这一步只改约束，不改任何行。**下次用主库启动服务时会生效**，本轮没有启动服务，也没有访问主库。
- **修改的文件**：
  - 源码：`server/domain/account-state.ts`、`server/instagram/login.ts`、`server/services/sessions.ts`、`server/services/runs.service.ts`、`server/services/accounts.service.ts`、`server/services/proxies.service.ts`、`server/infra/cloud-pc-client.ts`、`server/core/schema.ts`、`web/api.ts`、`web/main.tsx`
  - 测试：`tests/login-polling.test.ts`、`tests/orchestrator.test.ts`、`tests/infra.test.ts`、`tests/cdp-preflight.test.ts`（替身补 `detail`）、新增 `tests/r24-schema.test.ts`
- **回归测试**：
  - 分类：三类文案各自的原始错误码都正确；明确文案优先于通用提示；相似但无关的句子仍是 pending。
  - 会话：
    - 通用提示：账号进入 `ip_network_review`，原因 `login_information_rejected`，`cooldown_until` 为空，代理仍绑定、未烧毁，`logins=1`、`attempts=1`。运行事件文案和 data 正确，不含"冷却到"。处于这个状态时 SessionRunner 不打开环境；人工解除后当天仍被 `login_submitted_today` 拦住，没有提交。
    - 密码错误、账号不存在：各 1 项，进入 `ip_network_review`，原始错误码正确，代理保留，`logins=1`。
  - 已有会话：
    - 身份一致：直接复用，没有输入、提交或写 Cookie，计数为 0。
    - 无法确认身份、登录的是别的账号：分首登和已登录两种情况，共 4 项。都直接停止，没有输入、提交或写 Cookie，计数为 0，状态不变。在旧实现下，"无法确认身份"那几项会因为 attempts 变成 1、状态被改、恢复了 Cookie 而失败。
  - 编排器：
    - 待排查账号经过 18 轮调度仍保持原状态，代理仍属于它，只登录过 1 次，由替换账号完成任务，事件文案正确，没有采购。
    - email/phone 额外验证：换号事件写"已停止使用……换用下一个库存账号"，所有事件都不含"冷却到"。
  - 失效窗口：客户端已登录时报 `bit_profile_missing`，调用顺序只有 alive、detail、loginCheck，计数为 0。客户端未登录时报原始的 `bit_rejected`，同样没有打开。
  - 数据库迁移：在带旧约束和已有数据行的库上，启动后能写入新状态，已有行没有变化，约束仍是封闭列表，只有一条。
- **检查与构建**：在本机运行 `scripts/node.sh scripts/check.mjs`：三份类型检查通过，**126/126 测试通过，0 跳过，0 失败**（包含 12 项真实 Chrome 页面测试和供应商本地监听测试），server 和 web 已构建（Vite 大包提示照旧）。
  - Codex 记录的 13 项失败（`listen EPERM`、Chrome 无法启动），在可以监听本地端口、可以启动 Chrome 的环境里都能通过，属于它执行沙箱的限制，不是代码缺陷。
  - 已确认 dist 中包含 `ip_network_review`、`account_not_found` 和 `bit_profile_missing`。
- **本轮没有做的**：没有访问服务器，没有登录或采集 Instagram，没有读写 `.data` 主库、凭据或代理配置，没有修改主库中的绑定，没有购买，也没有执行关注。模拟测试里返回的推荐**不算**真实采集验收。
- **留给 Codex 的真实环境验收事项**：
  1. **接管前核对新窗口**：只读核对窗口 87f4c7bd…（序号 10）的实际代理、时区和语言，在窗口内测得出口 IP，确认 Instagram 是否已登录、登录的是哪个账号。
  2. **主库接管**：
     - 为 140.174.108.96 新建代理记录，填写实测的 exit_ip，时区和语言必须与窗口指纹一致，否则出口检查会报 fingerprint_mismatch；
     - 把目标账号的 `bit_profile_id`/`host_id`/`proxy_id` 指向新窗口和新代理；
     - 旧窗口 ID 和旧 72 代理不要再使用。
     - 首次用主库启动服务时，会自动放宽状态约束，这一步不改任何行。
  3. **首个会话应满足**：出口核验通过，并且是在访问 Instagram 之前完成；如果窗口里已有该账号的会话，身份一致就直接复用，不输入、`logins` 不增加。如果出现 `identity_unverified` 或 `identity_mismatch`，说明窗口里登录的不是目标账号，或者无法确认，应停下人工处理。
  4. **验证失效绑定的报错**：如果有账号仍指向已删除的旧窗口，应得到 `bit_profile_missing`，并且没有关闭其他窗口、没有消耗打开次数。
  5. **人工处理 che\*\*\* 的历史记录**：它目前是 cooling / login_information_rejected。由用户决定是否转为 `ip_network_review`，或者在 IP 更换后人工解除。
  6. **真实推荐验收**：读取 5 个数码参考主页，采集、筛选、核验，保存真实推荐证据；然后测试美妆主题。种子本身不能计为推荐，模拟结果不能计为验收。

### R25：新版验证器 2FA 页面没有被识别；可从已确认的 2FA 页面继续（不重输密码）

- **实测证据**（Codex 提供，见 `docs/r25-new-totp-form.md`，以及 `.local-review/r25-new-totp-evidence/` 下的 surface JSON、截图、job 错误和响应结构）：
  - 环境：腾讯云 Windows、比特窗口序号 10、新代理 140。pha\*\*\* 只提交了一次密码，页面进入"Go to your authentication app"；没有提交过验证码。
  - 页面结构：
    - form 内唯一的 `input[type=text]`，没有 name 和 aria-label，`autocomplete=off`，为空；form 内另有一个 `input[type=submit]`；
    - form 外有 checkbox（Trust this device）；
    - form 外有 role=button 的 DIV，文字为 "Continue" 和 "Try another way"；
    - 路由类别为 `accounts/login`，不是 `two_factor`。
  - 原代码判断 2FA 只看 `input[name=verificationCode]` 或 URL 中的 `two_factor`，提交按钮只认 Confirm/Submit。所以页面没有被分类为 2FA，60 秒后报 `login_unconfirmed`。
- **修复**：
  1. **确认 2FA 页面**（`selectors.ts`、`login.ts`）：
     - 新增 `LOGIN.authAppPage`，只匹配验证器页面的原文："Go to your authentication app"，或"Enter the 6-digit code (for this account) from the (two-factor) authentication app"。
     - `classifyLoginState` 中，原有规则（`verificationCode` 输入框、`two_factor` URL）不变。新文案规则放在"已登录"判断**之后**：只要 `sessionid` 和 `ds_user_id` 都已存在，就判为已登录，避免页面上残留的 2FA 文字让登录成功卡在 totp。
     - 普通的邮箱验证码页面（"Enter the code we sent to …@…"）仍判为 `email_verification`；只有"Code"加 Continue 的页面判为 pending，不当作 2FA。
  2. **严格定位唯一控件**：
     - 在页面内运行 `INSPECT_TOTP_CONTROLS`，只返回结构，不返回任何值。
     - `chooseAuthAppTotp` 的条件：
       - 整个页面恰好有一个可见、可编辑的文本类输入框（text/tel/number）；
       - 这个输入框没有 name（或 name 为 verificationCode），位于 form 内，并且为空；
       - 整个页面恰好有一个可见按钮的文字完全等于 "Continue"（或"继续"）。
     - 不满足时，分别返回 `totp_input_missing`、`totp_input_ambiguous`、`totp_input_unexpected`、`totp_input_not_in_form`、`totp_input_not_empty`、`totp_continue_missing` 或 `totp_continue_ambiguous`。
     - 之后用 Playwright 以同样的条件再定位一次，两边的数量都必须是 1。
     - 旧版表单（`verificationCode` 加同一 form 内的 Confirm）走原来的路径。
     - 不会把任意文本框或任意 Continue 当成验证码控件；checkbox 和 "Try another way" 都不会被点击。
  3. **控件结构识别不了时，不判坏号**：原来报 `totp_unavailable`，会被判为 credential_rejected。现在改为 `totp_form_unrecognized`，加入 `NON_VERDICT_REASONS`，结果是冷却、保留账号和代理，不输入任何验证码。
     - "页面不是验证器、也没有 Try another way"和"找不到身份验证应用选项"这两种情况仍是 `totp_unavailable`，保持原有策略。
  4. **验证码提交计数与可继续标记**（`schema.ts` 新增两列，只增加列）：
     - `account_days.totp_submits`：在 `beforePress` 里，等有效期检查和限制检查都通过后，才通过新的 `beforeTotpSubmit` 钩子计数。
     - `account_days.totp_pending`：如果结果是 `totp_form_unrecognized` 或 `totp_window_missed`，并且当前确实还在 2FA 页面，就把当天标记为待继续。这次会话结束时**保留这个页面**，不跳转到 about:blank，并记录事件"停在已确认的 2FA 页面（未提交验证码），页面保留以便继续；不重输密码"。真正提交验证码时，清除这个标记。
  5. **从已确认的 2FA 页面继续**（`sessions.ts`、`login.ts` 中的 `continueFromTotpPage`）：
     - login 会话在出口核验之后、跳转首页**之前**，先检查工作页是否是已确认的 2FA 页面。是的话就留在当前页面，走 `resumeTotp`：
       - 要求当天已提交过密码（`logins>=1`），否则报 `totp_page_without_submit`；
       - 要求当天还没提交过验证码（`totp_submits=0`），否则报 `totp_submitted_today`；
       - 不跳转、不输入账号密码，生成新鲜验证码，最多按一次；
       - 结果的处理和正常登录完全相同：额外验证则停用该账号，凭据类提示进入 IP/网络排查，成功则核验身份并备份会话。
     - 2FA 页面已经不在时：当天有提交记录并且标记为待继续，报 `totp_context_lost`："……窗口已不在该页面：需要恢复登录上下文；未重输密码，未清除今日提交计数"。不会自动重新提交，也不会清零任何计数。
  6. **保持不变的部分**：SMS 默认页的切换流程（Try another way → 身份验证应用 → Continue/Next）；先聚焦空输入框、先把鼠标移到 Continue，再生成验证码；一次 insertText 加页内相等校验；有效期不足时只清除本次输入的码、最多再填一次；提交前和轮询中的限制检测；额外的邮箱或手机验证仍停用账号并换号。
- **回归测试**：
  - `tests/r25-totp-dom.test.ts`：新增 8 项真实 Chrome 测试。页面通过 `page.route` 在本地提供，不访问网络，结构按脱敏证据搭建。
    1. 新版验证器页面：只按了一次 Continue，按下时的码等于当时生成的新码，"Try another way"没有被点，最终登录。
    2. 旧版表单：仍然可以完成。
    3. 普通邮箱"Code"页面加 Continue：不被当作 2FA 页面，没有输入、没有按下，分类为 `email_verification`。
    4. 多一个可见文本框：拒绝，原因 `totp_input_ambiguous`。
    5. 输入框里已有值：拒绝，原因 `totp_input_not_empty`。
    6. 两个 Continue 按钮：拒绝，原因 `totp_continue_ambiguous`。
    - 第 4 到 6 项都没有输入、没有按下。
    7. 按下 Continue 后要求邮箱验证：结果 `email_verification`，只按了一次。
    8. SMS 默认页：经 Try another way 切到身份验证应用，然后使用新版表单，只按一次。
  - `tests/login-polling.test.ts`：新增 6 项会话层测试，替身新增"起始页面"和"控件结构"两个参数。
    1. 分类：验证器页面文案判为 totp；邮箱验证码页面判为 email_verification；只有 Code 加 Continue 判为 pending。
    2. 首登到新版 2FA：密码提交 1 次，验证码按 1 次，计数为 `logins=1, attempts=1, totp_submits=1, totp_pending=false`，状态 warming。
    3. 控件识别不了：只提交了密码，没有输入验证码；页面保留，没有跳到 about:blank；`totp_pending=true`；状态为 cooling，原因 `totp_form_unrecognized`。人工解除冷却后，同一天再跑一次：从保留的页面继续，没有跳首页，没有再输入账号密码，验证码按 1 次；`logins` 仍为 1，`attempts` 仍为 1，`totp_submits=1`，待继续标记已清除，状态 warming。
    4. 2FA 页面已经不在：报 `totp_context_lost`，没有输入、没有提交，计数不变。
    5. 当天已按过验证码：报 `totp_submitted_today`。
    6. 当天没有密码提交：报 `totp_page_without_submit`。
    - 第 5、6 项都没有输入、没有按下。
  - 修复过程中发现了分类器的排序问题："已登录"判断要放在验证器文案规则之前，见上面第 1 点。改正后测试才通过，没有放宽任何断言。
- **检查与构建**：`scripts/node.sh scripts/check.mjs` 通过：三份类型检查，**140/140 测试，0 跳过，0 失败**（含 20 项真实 Chrome 测试），server 和 web 已构建。已确认 dist 中包含 `authAppPage`、`totp_form_unrecognized`、`continueFromTotpPage` 和 `totp_pending`。
- **本轮没有做的**：没有访问服务器、`.data`、`.env`、accounts.txt 或任何凭据；只读了 Codex 指定的 R25 证据；没有登录、购买或关注。
- **留给 Codex 复测**：
  1. **pha\*\*\* 当前的状态**：它是 R25 时的 `login_unconfirmed` 冷却，当天 `logins=1`。旧版本在会话结束时把页面跳到了 about:blank，`totp_pending` 也没有记录，所以那个 2FA 页面已经不存在了。是否在合适的日期重新走一次完整登录（每天仍只提交一次密码），或者先换一个库存号，由用户决定。不要为了恢复去清零计数。
  2. **新版本在真实页面上应看到的事件**：`credentials_totp` → `typing_totp` → `submitting_totp`，只按一次 Continue，然后进入首页并核验身份。如果出现 `totp_form_unrecognized`，事件里会写明是哪一条严格条件不满足，页面会被保留。
  3. **之后再做真实推荐验收**。模拟测试的结果不算验收。

### R26：2FA 已通过，但身份核验请求遇到真实 429；先处理"保存登录信息"页，未解决就停止

- **实测证据**（Codex 提供；只读了 `docs/r26-post-totp-identity-429.md`、`.local-review/last-job-error.json`、`last-session-surface.json`、`last-auth-responses.json`）：
  - seh\*\*\* 由人工交接到验证器页面（今日 `logins=1` 来自人工提交密码），用 R25 的 `continueFromTotpPage` 只按了一次 Continue（06:55:13Z）。
  - 页面随后进入 `/accounts/onetap`，内容为"Save your login info?"，有 BUTTON "Save info" 和 DIV "Not now"。这说明 2FA 已通过，并不是额外的邮箱或手机验证。
  - 06:55:24Z，stage 为 `totp_resume`，GET fetch `api_v1/users` 返回 HTTP 429，触发 `rate_limited` 并停止。同期页面上的 GraphQL 请求返回 200，但不能因此忽略这次 429。
- **审查结论**：
  1. **429 的来源是我们自己的身份请求**。错误堆栈停在 `apiGet` 中 fetch 之后的那次 `guard`（dist `web-page.js:156`），调用链是 `finishLogin` → `verifyOwnIdentity`；路由类别 `api_v1/users`、GET、fetch 与 `web_profile_info` 一致。这是真实的用户接口限流，**没有降级为框架请求，也没有忽略**。
  2. **流程顺序问题（已证实）**：2FA 刚通过、页面还停在 onetap 时，`finishLogin` 就立即发出了额外的 `web_profile_info` 请求，没有先像真人那样关闭"保存登录信息"页。
  3. **被动身份来源**：按审查边界，被动身份信息必须来自明确的 viewer/current-user 路径，不能递归匹配任意 `{id, username}`（那可能是推荐给你的其他用户）。我们手上没有真实 Instagram viewer 字段路径的证据，所以**不采用任何被动来源**；没有可验证来源时，身份保持"未核验"。草稿阶段写过一个递归收集器，已经完整撤回，`identity.ts` 和 `web-page.ts` 恢复原逻辑，只在核验函数上补了注释说明这一点。
  4. **人工交接接口**：按用户补充的边界，本轮不扩展管理台交接功能。
- **修复**：
  1. **`dismissSaveLoginInfo`**（`login.ts`，选择器 `LOGIN.notNow='Not now'`）：
     - 只在 `/accounts/onetap` 上执行。先找文本完全等于"Not now"的唯一 role=button；找不到就找文本完全等于"Not now"的唯一元素（证据中它是普通 DIV）。"Save info" 永远不点。点击后最多等 15 秒离开 onetap。前后都会检查限制。
     - 返回三种结果：
       - `not_shown`：本来就不在 onetap，继续原流程；
       - `dismissed`：已离开 onetap；
       - `unresolved`：原因为 `not_now_missing`（没找到）、`not_now_ambiguous`（不唯一）或 `still_on_onetap`（点击后仍未离开）。
  2. **`finishLogin` 的顺序**（`sessions.ts`）：登录成功后依次是：
     - 阶段 `post_login`：处理"保存登录信息"页；
     - 如果是 `unresolved`：以非凭据结论停止，报 `save_login_prompt_unresolved`。账号冷却到次日，账号、代理和浏览器会话都保留。**不发身份请求，不备份，不采集**；
     - 阶段 `identity_after_login`：`verifyOwnIdentity`。`apiGet` 在发请求前会先检查，已经出现过限制就不再发出任何请求。
  3. **"身份待核验"的记录**：从处理提示页到身份核验，整个过程中任何异常（包括真实 429）都会写日志 `identity_pending_after_login` 和运行事件："登录已通过（2FA 已通过），身份待核验（{code}），已停止；未备份会话、未采集，不重放密码或验证码"，然后原样抛出。限制错误仍由 `run()` 的 `restrict()` 处理：当天标记 restricted，账号冷却，记录限制事件。**不清除限制，不修改冷却，不重放密码或验证码**。身份未核验时，不会把会话当作已核验账号备份，也不会进入采集。
- **测试**：
  - `tests/r26-onetap-dom.test.ts`：新增 7 项真实 Chrome 测试。页面在本地提供，不访问网络。点击记录用 context 绑定加初始化脚本实现，跳转页面后记录不会丢失。
    1. Not now 是普通 DIV（与证据一致）：结果 `dismissed`，跳回首页，点击记录恰好是 `['Not now']`，Save info 为 0 次。
    2. Not now 是 role=button 的 DIV：结果和断言同上。
    3. 两个 Not now：`unresolved`/`not_now_ambiguous`，没有任何点击，页面仍在 onetap。
    4. 没有 Not now：`unresolved`/`not_now_missing`，没有任何点击，页面仍在 onetap。
    5. 点击后页面不跳转：`unresolved`/`still_on_onetap`，点击记录恰好是 `['Not now']`。
    6. 不在 onetap 的页面上有 Not now：`not_shown`，没有点击。
    7. `web_profile_info` 返回 429：抛出 `RestrictionError rate_limited`，证据中的 route 为 `api_v1/users`、stage 为 `identity_after_login`；再调用一次 `verifyOwnIdentity`，没有发出新的请求（请求计数仍为 1）。
  - `tests/login-polling.test.ts`：新增 5 项会话层测试。
    1. 从 2FA 页面继续，Continue 后进入 onetap，身份请求返回 429：
       - 动作顺序是"填码 → 按一次 → Not now → 一次身份请求"；
       - 当天计数 `logins=1, login_attempts=0, totp_submits=1, restricted=true, restriction=rate_limited`；
       - 账号状态 cooling/rate_limited，`ever_logged_in=false`，没有会话备份，事件含"身份待核验"；
       - 再开会话报 `restricted_today`，没有打开浏览器。
    2. 到 4. 提示页未解决（没找到、不唯一、不跳转）：报 `save_login_prompt_unresolved`，**身份请求 0 次**，没有备份，状态 cooling，不是 credential_rejected 或 ip_network_review，计数不变，事件含"身份待核验"。
    5. 登录后不在 onetap：照常核验身份，状态 warming。
  - **测试稳定性问题（已确认原因并修正，生产代码的保护没有放宽）**：
    - 全量运行时，新顺序测试有一次失败，实际为 `['insert','insert','press','not_now','identity_get']`，期望为 `['insert','press',…]`。原因是 `withClock` 没有重置虚拟时间，前面的测试累加了时间，再加上 Human 的随机停顿，验证码在本地过期，走了合法的"清除后重填"分支（设计上最多本地填 2 次，真实按下只有 1 次）。旧的第 466 行测试把 inserts 写死为 1，同样可能失败。
    - 修正测试前提：`withClock` 每次重置到同一个窗口起点，并在测试期间固定 `Math.random` 种子。
    - 修正断言：新增 `assertOneTotpPress`，从第一次填验证码开始截取，因为密码提交也会记为 press，不能算在内。断言内容是：
      - 真实按下恰好 1 次；
      - 本地填写 1 到 2 次；
      - 每次重填前恰好删除 6 位；
      - 最后一次填写之后的顺序严格固定。
    - 原来的 `st.submits===2` 保留。不固定种子、并且故意把时间放在窗口末尾运行，这些断言也都成立；临时探测用的测试文件已经删除。
- **检查与构建**：`scripts/node.sh scripts/check.mjs` 通过：三份类型检查，**152/152 测试**，server 和 web 已构建。已确认 dist 中包含 `dismissSaveLoginInfo`、`save_login_prompt_unresolved` 和 `identity_after_login`，不包含已撤回的被动核验代码（`IdentityWitness`、`hydrationIds`）。
- **边界**：没有访问服务器；没有读取 accounts.txt、`.env`、`.data` 或备份；没有任何真实请求。seh\*\*\* 按真实 429 保留冷却和当天的限制，不清除、不重测、不重放。源码和 dist 已冻结，等待独立复测。
- **验收状态**：本轮的单元测试、DOM 测试和流程测试通过，**不代表真实登录或采集通过**。真实环境中 seh\*\*\* 已通过 2FA，但身份 GET 遇到真实 429，身份仍未核验，真实推荐为 0。源码、tests 和 dist 已冻结，由 Codex 独立复测。

### R27：按用户决定取消"429 锁到次日"，改为暂停并由人工解除；已有会话也先处理"保存登录信息"页

- **依据**：`docs/r27-manual-rate-limit-retry.md`。用户明确要求"取消这个保护策略再次测试"，所指的是本系统"一次业务 429 就把账号锁到次日"这条规则。真实 429 仍然停止当前会话，不忽略，也不循环重试。
- **修复**：
  1. **`SessionRunner.restrict`**：
     - `rate_limited` 仍写入 `account_days.restricted=true` 和 `restriction`，限制事件和证据照常记录。账号状态为 `cooling`，但 `cooldown_until=NULL`，也就是暂停、没有结束时间，不再生成次日的时间。
     - 事件文案为"已停止；本次接口限流已暂停该账号，可人工解除后重试，调度不会自动重试"。
     - 调度器的 `releaseCooldowns` 只释放 `cooldown_until<now()` 的账号，所以不会自动解除，也不会自动重试。
     - challenge、checkpoint、please_wait、action_blocked 等其他限制保持原规则（次日冷却，首登时转为 credential_rejected）。
  2. **人工解除**（已有的 `clear_cooldown` 操作，`accounts.service.ts`）：
     - 当天限制是 `rate_limited` 时：把当天的 `restricted` 清为 false，`restriction` 文字保留作为历史；状态恢复到冷却前的状态（`logging_in` 恢复为 `provisioned`），原因记为 `admin_clear_rate_limit`。
     - 当天限制是其他类型时：报 `restriction_not_clearable`，不做任何改动。
     - 当天没有限制标记的普通冷却：保持原来的行为。
     - `logins`、`login_attempts`、`totp_submits` 都不会减少。原始限制事件保留在 run_events，并在该账号所有活动中的任务里追加一条审计事件："人工解除接口限流（rate_limited），可重试；今日提交计数不变，原限制记录保留"。
  3. **`coolingMessage`**：`rate_limited` 并且没有结束时间时，显示"本次接口限流已暂停，可人工解除后重试"和"调度不会自动重试"，不显示"未知时间"或"到期""次日"之类的说法。有结束时间的冷却仍显示原来的文案。
  4. **已有会话路径**（`SessionRunner.run`）：打开首页 → `dismissKnownDialogs` → 新增 `dismissSaveLoginInfo` → 身份核验。已有会话打开首页时，也可能被带到整页的"保存登录信息"页，现在会先关闭它。关不掉时，走和 `finishLogin` 相同的 `stopOnUnresolvedPrompt`：不发身份请求，状态为非凭据冷却，事件写"身份待核验"。登录成功之后的路径也改为共用这个处理。
- **聚焦测试**（`tests/login-polling.test.ts`，新增 4 项，使用隔离的内存数据库；替身新增"访问首页时被带到的页面"参数）：
  1. 已登录会话被带到 onetap：顺序是"跳转 → Not now → 身份请求"，没有输入、没有提交。同一路径上提示页关不掉时，报 `save_login_prompt_unresolved`，**身份请求 0 次**，状态 cooling，事件含"身份待核验"。
  2. 真实 429：身份请求只发 1 次，没有重试；状态 cooling/rate_limited，**`cooldown_until=null`**；当天 `restricted=true, restriction=rate_limited`；事件写"暂停，可人工解除"，不含"冷却到"。调度器连续 5 次释放检查后仍是 cooling；运行提示含"本次接口限流已暂停，可人工解除后重试 / 调度不会自动重试"，不含"未知时间、到期、次日、明天"。
  3. 人工解除：返回 `clearedRateLimit:true`；状态 provisioned，原因 `admin_clear_rate_limit`；当天 `logins=1, login_attempts=1, totp_submits=1` 不变，`restricted=false`，`restriction='rate_limited'` 保留；限制事件 2 条（原始触发和人工解除审计）。解除后重试时直接复用已有会话，没有提交、没有输入。
  4. please_wait 仍有次日的冷却时间；人工解除报 `restriction_not_clearable`，当天限制和账号状态都不变。
  - 第 3 项第一次运行失败，原因是测试的 SQL 用了 `run_events` 里不存在的 `created_at` 列（这张表的时间列叫 `at`），改为按 `id` 排序后通过，不是产品问题。聚焦测试 58/58 通过（login-polling、r12-r13、orchestrator）。没有做随机压力循环。
- **检查与构建**：运行一次 `scripts/node.sh scripts/check.mjs`：三份类型检查通过，**156/156 测试**通过，server 和 web 已构建。dist 中已包含 `admin_clear_rate_limit` 和"本次接口限流已暂停"。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env`、`.data` 或备份。上面都是离线测试，**不代表真实登录或采集通过**。源码、tests 和 dist 已冻结。Codex 对当前账号的真实重试顺序应为：先人工执行 `clear_cooldown`（当天提交计数不变），再用已有会话进入，期间不提交密码或验证码。

### R28：用真实页面里明确的 viewer 数据核验本人身份，不再请求容易被限流的资料接口

- **依据**：`docs/r28-observed-viewer-identity.md` 和 `.local-review/current-viewer-observation.json`（只读诊断，结果已脱敏，只有路径、键名和真假比对）。
  - R27 之后，用已有会话真实复测时，资料接口 GET `api_v1/users` 仍返回 429，但首页本身正常。
  - 首页服务端下发的 `application/json` 里，有两处数据的用户名和 id 与目标账号、`ds_user_id` 都严格一致：
    1. `jsonScript[14].require[0][3][0].__bbox.define[356][2].data`，同一行的 `[0]` 是 `PolarisViewer`；
    2. `jsonScript[21].require[0][3][0].__bbox.require[0][3][1].__bbox.result.data.xdt_viewer.user`，键为 `username,id,profile_pic_url`。
  - R26 撤回被动核验是对的，当时没有真实字段证据；现在有了，这是实际观察到的结构。
- **修复**（只改本人身份核验，`server/instagram/identity.ts`）：
  1. **`VIEWER_RECORDS_SRC`**：在页面内执行的只读脚本。脚本以字符串形式注入，参数用 `JSON.stringify` 嵌入，不拼接代码，也避免 tsx 注入 `__name` 辅助函数。**只读上面两条明确的路径**：
     - `root.require[*][3][*].__bbox.define[*]` 中 `[0]==='PolarisViewer'` 的那一行，取 `[2].data`；
     - `root.require[*][3][*].__bbox.require[*][3][*].__bbox.result.data.xdt_viewer.user`。
     - script 序号和数组下标都不写死。每一层都设了上限：最多 300 个 script，单个 3MB，require 500 条，参数 20 个，define 5000 条，记录 20 条。只解析包含 `"PolarisViewer"` 或 `"xdt_viewer"` 的 script。
     - **没有泛递归**：其他路径上的 `{username, id}`（推荐用户、目标主页用户等）一律不读。
     - 要求 `username` 和 `id` 都是字符串，否则忽略。
     - 只回传 `{source, usernameMatches, idMatches}` 这样的真假结果，不回传任何值，也不写日志。
  2. **`verifyOwnIdentity` 的顺序**：
     - 先检查限制（guard）；
     - 再要求 `sessionid` 和数字的 `ds_user_id` 都存在；
     - 读取 viewer 记录：
       - **任意一条不一致**（用户名或 id 不同，或两处来源互相矛盾）：报 `identity_mismatch` 并停止，不发额外请求，也不回退到接口；
       - **全部一致**：再检查一次限制，然后返回 `{userId: ds_user_id, source}`；
       - **没有 viewer 记录**：沿用原来的 `web_profile_info` 接口，`apiGet` 发请求前会先检查限制。
     - 只有 Cookie 或页面跳转，不算核验通过。
  3. 参考主页 `readProfile` 没有改，等 Codex 采集到真实页面的结构证据后再处理，不编造字段。
- **测试**：
  - `tests/r28-viewer-dom.test.ts`：新增 9 项真实 Chrome 测试，页面在本地提供。夹具只还原观察到的两条路径，并把它们放在不同的 script 位置和下标。
    1. PolarisViewer 那一行（放在第 6 个 script、define 下标 41）通过，身份请求 0 次。
    2. xdt_viewer 通过，身份请求 0 次。
    3. 两处都一致（用户名大小写不同）通过，身份请求 0 次。
    4. 只在别的路径（profile user、PolarisProfileUser）出现匹配的 `{username, id}`：**不采信**，回退到接口，请求 1 次。
    5. viewer 用户名不同：`identity_mismatch`。
    6. viewer id 不同：`identity_mismatch`。
    7. 两处来源互相矛盾：`identity_mismatch`。
    - 第 5 到 7 项都没有发出身份请求。
    8. 页面自己先收到一次 429：即使 viewer 数据有效，也报 `RestrictionError rate_limited`，不再发出新的请求。
    9. 非法 JSON、结构不对、id 为数字：不崩溃，也不采信，回退到接口。
  - `tests/login-polling.test.ts`：新增 1 项。已有会话、资料接口设为 429、viewer 两处都一致：身份核验通过，**接口请求 0 次**，当天没有被标记受限。viewer 不一致时报 `identity_mismatch`，请求 0 次，没有输入。替身新增 viewer 参数，默认为空，所以原有测试仍然走接口路径。
- **检查与构建**：聚焦测试 70/70 通过（login-polling、r25、r26、r28）；运行一次 `scripts/node.sh scripts/check.mjs`：三份类型检查通过，**166/166 测试**通过，server 和 web 已构建，dist 中已包含这两条路径的读取逻辑。没有做压力循环。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env`、`.data` 或备份。这些都是离线测试，**不代表真实采集通过**。源码、tests 和 dist 已冻结，等 Codex 真实复测。

### R29：参考主页改为从正常主页的可见 header 读取，不再调用资料接口

- **依据**：`docs/r29-observed-profile-header.md`，以及两份真实的只读观察：`.local-review/reference-profile-observation.json`（`/ed.techsource/`）和 `.local-review/reference-header-observation.json`（`/booredatwork/`）。
  - 两个正常主页上，唯一的可见 `<header>` 里有一个 H2，文字正好是用户名。header 文本包括：名字、"1,559 posts / 347K followers / 2 following"（另一个是 "3,879 posts / 273K followers / 1,639 following"）、类别、简介、链接、Options（role=button 的 DIV）、Follow（BUTTON）、Message 和 Similar accounts（DIV），以及精选快拍。
  - 页面 JSON 里只有路由参数中的 username，没有能核验的目标用户资料对象。
  - 原来的 `readProfile` 无条件调用 `web_profile_info`，也就是 R26 到 R28 中返回 429 的那个接口。
- **修复**（只改资料读取，`server/instagram/profile-reader.ts`；过滤阈值和候选都没有改）：
  1. **`readProfile`**：
     - 用 `ig.goto(URLS.profile(username))` 正常打开主页，进入和离开时都检查限制；
     - 等待 header 出现（见下）；
     - 页面跳到登录页时返回 `login_required`；URL 不是 `/{username}/`（比如被重定向到别人的主页）时返回 `profile_identity_unconfirmed`；
     - 在页面内运行 `PROFILE_HEADER_SRC`，统计"可见、并且含有全字等于目标用户名的 H2"的 header 个数，侧栏里自己的账号和推荐他人都不算。0 个返回 `profile_unavailable`，多于 1 个返回 `profile_header_ambiguous`；恰好 1 个时才读取它的可见文本，上限 4000 字。
     - **不再请求资料接口**：dist 版本的 `profile-reader.js` 里已经没有 `web_profile_info`。
  2. **等待 header 渲染**（按复核意见补充）：header 是异步渲染的，所以先等，最长 `HEADER_WAIT_MS=12s`，每 `HEADER_POLL_MS=500ms` 检查一次。等待期间不重载页面，也不发请求。每一轮都会：
     - 先检查限制、取消和截止时间，并核对 URL；
     - 在 evaluate **之后、任何提前返回之前，再检查一次**。这样即使限制正好出现在最后一轮或结果无效的那一轮，也会向上抛出，不会被当成跳过。
  3. **`profileFromHeader`**（纯函数）：
     - 证据范围为 `visible_profile_text`。`ui` 项是完整的 header 可见文本，只去掉整行等于 Follow、Message、Options、Similar accounts 等控件文字的行；`metadata` 项是带明确标签的计数原文。
     - `facts`：`id=null`；名字、类别、简介不按位置拆分（`fullName=''`、`category=''`）；只有精确整数才解析为数字（"1,559 posts" 解析为 1559，"347K followers"、"1.2M" 为 null，原文保留在 metadata 里）。
     - 不编造帖子文案、帖子 ID、国家或商业地址。
  4. **私密主页**：主内容区出现 "This account is private" 时返回 `private_profile`，并且不打开 About。这一条是按私密主页的常见文案判断的，本轮证据里没有私密主页的样本。
  5. **About this account**：在当前页面上读取，不重复打开主页。依次点 header 内唯一的 Options、唯一的 "About this account"，然后读取 dialog 里的 "Account based in"。读不到就是 null，不根据语言、IP 或任务要求的国家推断。只读，不关注、不发消息。原来的 `.catch(()=>null)` 改为：`RestrictionError` 和取消、截止时间都向上抛出，只吞掉 UI 层面的失败；返回证据前、关闭 dialog 后都再检查一次限制。
- **测试**（`tests/r29-profile-dom.test.ts`，15 项真实 Chrome 测试，页面在本地提供，header 按两份观察重建；点击记录用 context 绑定，跳转后不丢失）：
  1. booredatwork：证据范围、`ui` 文本内容（名字、类别、简介、快拍）、不含侧栏 viewer、Follow 或 Message 行；metadata 为三条计数原文；`facts` 为 `id=null, posts=3879, followers=null, following=1639`；没有 caption、location 等编造的项；资料接口请求 0 次；没有任何点击。
  2. ed.techsource：posts、followers、following 为 `[1559, null, 2]`。
  3. 到 6. 以下情况都跳过，没有证据，资料接口请求 0 次：
     - 被重定向到别人的主页：`profile_identity_unconfirmed`；
     - 两个目标 header：`profile_header_ambiguous`；
     - 没有 header：`profile_unavailable`；
     - 只有别人的 H2：`profile_unavailable`。
  7. 私密主页：`private_profile`，没有点击。
  8. About 读到国家：`United States`，点击记录恰好是 `['Options','About this account']`。
  9. About 里没有国家：结果为 null，资料仍然正常读取。
  10. 点击 About 时遇到 429：`RestrictionError` 向上抛出。
  11. 读取前就已有限制：不导航。
  12. header 约 3 秒后才出现：等到后正常读取，页面只加载了一次，资料接口请求 0 次。
  13. 等待期间遇到 429：读取停止。
  14. **最后一轮**才出现限制（header 一直没出现）：`RestrictionError`，而不是 `profile_unavailable`。
  15. 检查结果无效的那一轮出现限制：`RestrictionError`，而不是跳过。
  - 没有这次修复，第 14、15 两项都会以"跳过"结束，测试会失败。
  - 第 1 项第一次运行失败，原因是夹具把 Follow、Message、Similar accounts 做成了行内元素，`innerText` 拼成了一行。真实证据里这些控件各占一行，改为分行后通过，过滤逻辑和断言都没有放宽。
- **检查与构建**：最后一次运行 `scripts/node.sh scripts/check.mjs`：三份类型检查通过，**181/181 测试**通过，server 和 web 已构建。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env`、`.data` 或备份。只改了资料读取，没有改过滤，也没有加入候选。这些都是离线测试，**不代表真实采集或推荐通过**。源码、tests 和 dist 已冻结。

### R30：固定页面的只读导航改为直接打开网址，不再点击会重渲染的侧栏链接

- **依据**：`docs/r30-readonly-navigation.md`，以及 `.local-review/r30-navigation-evidence/job-error.json`、`surface.json`。
  - R29 真实读取 5 个参考主页全部成功，主题已应用。真实采集 job 6414ee59 在第一次切换采集页面时失败，报 `control_detached`。调用链是 `Human.pressPrepared` ← `Human.click` ← `InstagramPage.open` ← `WebJobHandlers.collect`。
  - 页面停在 root，没有 429，没有提交新的密码或验证码；侧栏为 Home/Reels/Messages/Search/…，身份来源为 `polaris_viewer`。
  - 原因：`open()` 先点侧栏链接，鼠标移过去时侧栏重新渲染，按下前的再次 hit-test 发现目标元素已被移除。
- **修复**（只改 `InstagramPage.open`，`server/instagram/web-page.ts`）：
  - home、explore、reels、people 都有固定的网址，统一放在冻结的 `OPEN_TARGETS` 中（取值都来自 `URLS`）。`open()` 只做正常的页面加载（`page.goto`），仍在同一个比特浏览器和代理内，不是直接抓接口。
  - **不点侧栏，也不读取任何 href**，所以侧栏重新渲染或链接被篡改，都不会影响导航。
  - 已经在目标页时，正常刷新一次，不会循环刷新。
  - 加载前检查限制、取消和截止时间；加载后先检查一次，再处理已知对话框，最后再检查一次（读取页面文字）。
  - `Human` 的点击、输入、验证码时效和严格的控件检查都没有改动；登录、关注、点赞等按钮都没有加模糊重试。
- **测试**：
  - `tests/r30-navigation-dom.test.ts`：新增 5 项真实 Chrome 测试。页面在本地提供；侧栏按观察到的结构搭建，鼠标移入就重新渲染；点击和加载都有记录。
    1. 鼠标先经过侧栏，再调用 `open('explore')`：到达固定网址，**侧栏链接点击 0 次**，加载记录为 `['/','/explore/']`。旧实现会点侧栏链接，所以这一项在旧实现下会失败。
    2. 侧栏 href 被改成 `https://evil.example/…` 和 `/accounts/edit/`：只加载 `/explore/` 和 `/reels/`，外站请求 0 次，点击 0 次。
    3. 已经在目标页：恰好刷新一次。
    4. 目标页返回 429：`RestrictionError`，之后没有再加载任何页面；后续再调用 `open()` 也在加载前就拒绝。
    5. 已有限制，或者任务已取消：在任何导航之前就拒绝（分别是 `RestrictionError` 和 `cancelled`）。
  - **聚焦回归 101/101**：r30、human-dom、login-polling、r25、r26、r28、fixes-2026-10-18、core，0 跳过。三份类型检查都通过。按约定没有重跑全量（R29 的全量 181/181 刚通过，本轮只改了 `open()`）。
- **构建**：分别运行 `tsc -p tsconfig.server.json` 和 `vite build`，都通过；dist 已重建，server 中包含 `OPEN_TARGETS`，已不再点击侧栏链接。
- **范围风险提示**：`selectors.ts` 里的 `NAV` 常量已经没有地方使用，保留着没有删。采集流程里的其他点击（帖子、关注等）本轮没有改动。如果后续在真实页面上发现其他控件也会重新渲染，会作为单独的问题处理。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env`、`.data` 或备份。这些都是离线测试，**不代表真实采集通过**。源码、tests 和 dist 已冻结。

### R31：养号 driver 的关键词网格等待，以及帖子作者原文（不混入评论）

- **依据**：`docs/r31-native-post-and-keyword-wait.md`，以及只读诊断 `.local-review/keyword-search-observation.json`、`keyword-post-observation.json`、`keyword-post-wait-observation.json`、`post-shape-observation.json`。
  1. **关键词网格是异步渲染的**：`q=tech reviews` 正常页面上有 24 个帖子链接，但 driver 立刻检查 tiles，没看到就回退，结果 `openedKeywordPost=false`；在同一页面等到可见网格后，成功打开了 DVMjSD5j0nH（作者 mkbhd）。
  2. **`current().caption` 混入了评论**：读到了 Apple、Samsung 相关的他人评论。作者原文只有一句"Genuinely impressive display feature"。
  3. **帖子的原生数据**：在 `/p/DVMjSD5j0nH/` 页面 JSON 中，路径为 `…__bbox.require[*][3][*].__bbox.result.data.xdt_api__v1__media__shortcode__web_info.items[0]`，包含 `code, user, caption, image_versions2, is_paid_partnership, sponsor_tags,…`，同时也有 `organic_tracking_token`、`logging_info_token` 等追踪令牌。页面上没有 article 和 h1；弹层里的 video 是 blob；页面上还有评论的 GIF 和头像图片。
- **修复**（只改 `server/instagram/warmup-driver.ts`。`WebWarmupDriver` 只在养号流程中使用，collect 和 FeedInterceptor 都没有改；互动条件、作者归属判断、点赞和关注保护也都没有改）：
  1. **关键词等待**：打开关键词页后调用 `waitForTiles`，最多等 `TILE_WAIT_MS=12s`，每 500ms 检查一次可见 tile；每一轮在检查前后都核对限制、取消和截止时间，不重载页面，也不发请求。超时仍没有结果才回退到 tag 页，tag 页同样等待。打开 tile 时的严格控件条件保持不变。
  2. **原生帖子记录**：
     - 根字段为 `POST_ROOT='xdt_api__v1__media__shortcode__web_info'`，**只认 code 等于当前帖子的那一条**。
     - 两个来源：
       - 页面自己发出的 GraphQL 响应，只看 `data.<POST_ROOT>.items`（被动监听，只在 driver 内部，不主动请求）；
       - 页面 JSON 中观察到的路径（`NATIVE_POST_SRC`，下标不写死，每一层都设上限）。
     - 只返回公开字段白名单（`NATIVE_WHITELIST_SRC`，页面和 Node 共用同一份纯 JS 源码）：code、媒体类型、作者用户名/名称/认证/关注状态、`caption.text`、最多 10 个 `image_versions2` 候选、付费合作标记、点赞数和评论数。**不包含追踪令牌、预览评论或原始数据**。结果再交给原有的 `normalizeMedia`。
  3. **`current()`**：
     - 作者、文案和封面依次取自：当前 code 的原生记录 → FeedInterceptor 记录的同一 code → 都没有时，**文案为空、封面为 null**。不再收集 `h1/span` 的文本（那会混入评论），也不根据搜索词或作者名气补主题。
     - URL 里已有 code 时，不再读取 `/p/` 链接；找链接时设 2 秒上限。原来缺少这个链接时会一直等到 Playwright 默认的 30 秒，测试中单项因此要 34 秒，修正后为 4 到 5 秒。
     - 返回前检查一次限制。
  4. **`image()` 在没有原生封面时**：只截取当前项里尺寸至少 200×200 的 video 画面。**任何 img 都不用**，因为可能是头像或评论里的 GIF；没有符合条件的 video 就返回 null。
- **测试**（`tests/r31-warmup-dom.test.ts`，7 项；夹具按观察到的结构重建，故意包含追踪令牌、预览评论、他人评论、头像和评论 GIF）：
  1. 网格约 3 秒后才出现：`openSurface` 返回 true；`current()` 恰好返回 `{key, author:'mkbhd', caption:'Genuinely impressive display feature', coverUrl:cover320, surface}`，不包含任何令牌。
  2. 原生记录来自页面 JSON，其中另有一条其他 code 的记录被忽略。
  3. 只有其他帖子的原生记录：文案为空（没有评论），封面为 null；页面上只有头像和评论 GIF 时，`image()` 返回 null。
  4. 没有原生封面但有帖子 video：取 video 画面。
  5. 等待网格期间遇到真实 429：抛出 `RestrictionError`，**不回退到 tag 页**。
  6. 等待期间任务被取消：报 `cancelled`。
  7. 白名单单元测试：只有指定的 10 个键，没有令牌或评论；没有 code 或没有作者时结果为空。

### R32：真实采集在离线拼图阶段 setContent 超时

- **依据**：`docs/r32-offline-composite-timeout.md`。真实任务 8d3a606b 在 08:33:13Z 报 `page.setContent: Timeout 15000ms exceeded`，调用链是 `buildFeedScreen` → `filterCandidates` → `collect`。同期没有新的 429，账号仍是 warming。Codex 随后在同一台 Windows、同一比特 context 中，只用 320×480 的有效 canvas JPEG 离线调用 R30 的 `buildFeedScreen`，**完全复现**了这个超时（`.local-review/r32-composite-before.json`，原有窗口都保留着）。所以问题出在等待页面生命周期事件，与图片本身无关；为什么在这个环境里等不到 `load`，没有下结论。
- **修复**：
  1. **`server/ai/feed-composite.ts`**：
     - `setContent` 改为 `waitUntil:'commit'`，**不再等待 load**；之后用有上限的 `waitForFunction`（10 秒）确认我们自己写入的卡片 DOM 已经就绪。
     - 每张图片调用 `img.decode()`，并要求 naturalWidth 和 naturalHeight 都至少为 `MIN_COVER_SIDE=32`，整体限时 8 秒。
     - 解码失败或尺寸无效的卡片**不送 AI**，写入 `failed`，页面只用有效卡片重新渲染；没有有效卡片时 `screen=null`。
     - 版面坐标会再校验一遍：header 和 media 都要存在，media 至少 32px。
     - 渲染失败时抛出明确的 `composite_render_failed` 或 `composite_decode_timeout`。
     - 页面只允许 data 图片，其他请求一律中止。
     - 只关闭拼图自己新建的那个标签页。
     - 所有在页面里执行的脚本都改为纯字符串，原因同 R28：tsx 会注入浏览器里不存在的 `__name`。原来布局读取那段也有这个问题，只是以前没在 Chrome 里跑过这条路径。
  2. **`server/services/collect-pipeline.ts`**：`sheet` 的返回值改为 `SheetResult {screen, failed}`。
     - `failed` 中的卡片标记为 `feed_unknown`，写明原因。
     - 某一组拼图抛出 `composite_*` 时，只把这一组标记为 `feed_unknown`（"拼图失败，未送 AI 判图"），其他组照常处理。
     - **其他异常照常向上抛出**（限制、取消、AI 错误等）。
     - 过滤标准、判图额度、账号计数都没有改，也没有通过删掉封面来绕过判图。
- **测试**（`tests/r32-composite-dom.test.ts`，5 项；`ai.test.ts` 的替身改为新的返回格式）：
  1. 4 张有效 canvas JPEG：拼图成功；每张卡片的 header 和 media 坐标有效，media 至少 32px，并且在 header 下方、画面之内；只关闭了拼图页，工作页还在，内容没变。
  2. 模拟真实环境中"load 永远不来"的标签页（让 `setContent` 等待 load 时永不返回），再给每个页面注入一个无关的外部图片：拼图照样完成，用时不到 10 秒。旧实现在这种情况下会超时。
  3. 损坏的 JPEG 和 1×1 PNG：都进入 `failed`，不出现在拼图里，其余卡片正常渲染；全部无效时 `screen=null`。
  4. 流水线：失败的卡片标记为 `feed_unknown`，不送 AI；第 2 组拼图失败只影响第 2 组，第 1 组的结果保留。
  5. 流水线：拼图步骤抛出 `RestrictionError` 或 `cancelled` 时，照常向上抛出。
- **R31 和 R32 的聚焦回归**：r31、r32、ai、r30、orchestrator、seeds-flow、instagram、human-dom，**56/56 通过**，0 跳过。三份类型检查都通过。按约定没有重跑全量。
- **构建**：真实 collect 进程停止后，按通知进行构建：`tsc -p tsconfig.server.json` 和 `vite build` 都通过。dist 中 `feed-composite.js` 的 setContent 已改为 `waitUntil:'commit'`，`warmup-driver.js` 中包含 `POST_ROOT` 和 `TILE_WAIT_MS`。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env`、`.data` 或备份，也没有请求 AI。这些都是离线测试，**不代表真实采集通过**。下一步由 Codex 在服务器上用同一个离线脚本做 after 测试，然后再开始真实 collect。源码、tests 和 dist 已冻结。

#### R32 补充：服务器离线 after 测试仍超时 → 不再使用 `page.setContent`

- **证据**：
  - `.local-review/r32-composite-after.json`：R32 第一版（`setContent` 加 `waitUntil:'commit'`）在服务器上离线运行，仍然报 `composite_render_failed`（离线拼图页面写入失败，TimeoutError）。
  - `.local-review/r32-composite-direct.json`：同一个函数，只把 `setContent` 临时换成 `page.evaluate(markup=>{document.open();document.write(markup);document.close();}, html)`，之后沿用 R32 的 DOM 等待、解码和截图，结果 `success=true`，用时 15705ms，画面 1112×900，header 和 media 坐标有效，原有标签页和账号状态都保留。
- **代码层面的原因**（Playwright 1.64，`coreBundle.js` 中 `Frame.setContent`）：不论 `waitUntil` 取什么值（包括 `commit`），`setContent` 都会先在 utility world 里执行 `document.open(); console.debug(tag); document.write(html); document.close();`，然后**等待 Playwright 收到这条 console.debug 消息**（`_consoleMessageTags`），收到后才开始等待生命周期事件。如果这条 console 消息到不了 Playwright，`setContent` 不管怎么设置都会卡住。这和 before、after 两次都超时、而 direct 写入成功的现象一致。至于比特浏览器里这条 console 消息具体是怎么丢失的，没有下结论。
- **修复**（`server/ai/feed-composite.ts`）：
  - 改用**固定的页面内写入函数** `WRITE_DOCUMENT=(markup)=>{document.open();document.write(markup);document.close();}`，HTML 作为数据参数传入 `page.evaluate`，**不拼接成代码**。
  - 写入过程外面加 10 秒上限，超时报 `composite_render_failed`（TimeoutError）。
  - 之后的 DOM 就绪等待（10 秒上限）、逐张解码和尺寸检查（8 秒上限）、无效卡片不送 AI、版面坐标校验、只关闭自己的标签页，都和 R32 第一版相同。
  - 所有 `setContent` 都已从生产代码中移除，dist 中 `feed-composite.js` 里没有 `setContent(`。
- **测试更新**（`tests/r32-composite-dom.test.ts`）：
  - 测试 context 中新建的页面会模拟服务器的情况：`setContent` 无论什么参数都**永远不返回**，并记录调用次数。
  - 有效拼图、"setContent 卡住加上注入的无关资源"、坏图和 1×1 图片这三项，都断言 **`setContent` 调用 0 次**，并且只关闭了拼图页。
  - 流水线的两项保持不变：失败的卡片标记为 `feed_unknown`、某一组拼图失败不影响其他组；限制和取消照常向上抛出。
  - R32 加 ai 的聚焦测试 **14/14** 通过。三份类型检查都通过。按要求没有重跑 R31 全套。
- **构建**：`tsc -p tsconfig.server.json` 和 `vite build` 都通过。
- **验收状态**：离线测试通过，**不代表服务器环境已经修复**。需要由 Codex 在服务器上用同一个 after 脚本复测，通过后再进行真实 collect。源码、tests 和 dist 已冻结。

### R33：主页核验的排队顺序和整批读取

- **依据**：`docs/r33-verification-priority.md` 和 `.local-review/current-candidates-review.json`（只含公开的作者、主题和计数）。
  - R32 的真实 collect（bc6dd7bb）已完成：共 85 条、81 位作者，规则拒绝 5、图片判定拒绝 22、未知 33、等待主页核验 21；没有新的 429。
  - 等待核验的 21 位里，**前 19 位都是 people 来源、没有封面的大众明星**，最后 2 位才是已通过图片主题判断（`feed_decision.verdict=accepted`）的作者。
  - 原来的 `verify` 按 `created_at` 取前 15 位，读完后一次性交给 AI。这样会把 15 个主页读取额度用在明星上；即使目标只要 1 位，也会先读满 15 位再判断。另外，读取计数是在任务结束时才写入的。
- **修复**：
  1. **新文件 `server/services/verify-pipeline.ts`**：
     - `VERIFY_QUEUE_SQL` 只调整排序：先是 `feed_decision->>'verdict'='accepted'` 的候选，再是其他有封面的候选，最后是 people 来源，同一层内按 `created_at, id` 排。没有去掉 people 来源，也没有改任何接受标准，没有写死任何作者。
     - `runVerification` 按小批核验，每批人数为 `min(3, 还需要的人数)`，还需要的人数在每批开始前重新计算（任务目标减去已接受的人数）。达到目标立即停止；真实读取额度用完、会话时间不够时也停止。
     - 有缓存的主页不占读取额度。读不到的主页立即标记为 `unknown`，并写明原因。
     - 本次没有核验到的候选，以及 AI 没有给出结论的候选，**保持 `verify_pending`**，不强行接受。
     - 读取过程中的限制、取消等错误照常向上抛出。
  2. **`handlers.verify`** 改为调用这个流程，依赖仍是原来的：`readProfile`、`creator_cache`、`CreatorIntelligence.filterCandidates`，国家和主题的严格核验都不变。读取间隔 40 到 90 秒保持不变。
     - **每次真实读取完成后，立即**把 `profile_reads` 加 1。即使后面出现限制，前面已读的次数也不会丢；没有减少或重置任何计数。
     - 返回值的格式不变：`{read, evaluated, skipped, accepted}`。
- **测试**（`tests/r33-verify.test.ts`，8 项，使用隔离的内存数据库和替身，不启动浏览器、不访问服务器）：
  1. 排序：数据按实际顺序插入（19 位 people 在前，1 位有封面但没有图片判定的，2 位图片判定通过的）。查询结果为 `feed_ok_1, feed_ok_2, covered_no_feed`，然后是 19 位 people，22 位都在。
  2. 目标 1、第一位合格：**只读 1 位**，AI 只判断一次，其他候选保持 pending。
  3. 目标 1、第一位被拒、第二位读不到：继续往下逐位读，直到有人通过。
  4. 每批人数为 min(3, 还需要的人数)；AI 没有回答的候选保持 pending，不会被强行接受。
  5. 有缓存的主页不占额度；额度用完后，剩下的候选保持 pending。
  6. 会话时间不够时，在读下一个主页之前停止。
  7. **真实的 handler**（用替身页面模拟 `readProfile` 的正常 header 读取）：先读 `feed_ok_1`，目标 1 时只读 1 位，`profile_reads=1` 当场写入，其余 21 位保持 pending。
  8. **真实的 handler**：第 2 个主页读取时遇到 429，`RestrictionError` 向上抛出；第 1 次读取的计数保留（`profile_reads=1`），`feed_ok_1` 的判定结果已保存，其余候选保持 pending。旧代码在任务结束时才写入计数，这一项在旧代码下会失败。
  - 相关回归：r33、orchestrator、seeds-flow、ai、fixes，**38/38 通过**。三份类型检查都通过。按要求没有重跑浏览器全套和全量。
- **构建**：`tsc -p tsconfig.server.json` 和 `vite build` 都通过；dist 中的 `handlers.js` 已使用 `VERIFY_QUEUE_SQL` 和 `runVerification`。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env` 或 `.data`；没有降低国家或主题标准，没有写死作者，没有加入诊断用的账号。这些都是离线测试，**不代表真实核验通过**。源码、tests 和 dist 已冻结，可以开始真实 verify。

### R34：按 5 个参考博主的共同主题定向养号（只改源码，未构建）

- **依据**：`docs/r34-seed-directed-warmup.md`。用户指出：参考博主不应只用于过滤，应先按他们的共同主题养号，再获取推荐。当前 run 的 `skipWarmup=true` 只是链路基线。已确认三个断点：
  1. 观察期（observe）不生成关键词计划；`runWarmupSession` 只有到 stable 阶段才会进入 `keyword_search`。所以冷启动账号前 3 天只会随机浏览。
  2. `warmupPlanTopic` 清空了 `supportingUsernames`，把参考主页的画像降级成 `requested_topic`，绕过了 `VerticalIntelligence.plan` 对每位参考博主的支持校验；`applySeeds` 也没有保存 `analyzeSeeds.samples`。
  3. 就绪只看日历，过了 7 天就会标成 ready。
- **修复**：
  1. **保存逐位样本**（`schema.ts` 只新增列：`runs.seed_samples`、`accounts.topic_samples`、`account_days.directed_warmup_sessions`）：
     - `applySeeds` 把 `result.samples` 和画像一起写入 run，并同步给这个 run 的账号（`topic_samples`，清空旧 plan）。
     - 分配账号、设置画像时，`topic_samples` 也跟着主题一起写入；按需求描述生成的画像为 null。
  2. **一次性补齐**（`RunsService.backfillSeedSamples`，在 step 中触发，条件是 `seed_state='applied'`、有 `seed_evidence`、`seed_samples` 为空）：
     - 只对**已保存的 seed_evidence** 重新做一次 AI 分析，不登录、不打开浏览器、不重新读取那 5 个主页，也不替换已应用的画像。
     - 分析结果主题相同时保存样本，并清空这个 run 的账号的旧 plan；主题不同或分析失败时保存空数组，并记录 warn 事件（"养号关键词不使用参考博主支持"）。这样关键词计划会拒绝生成，而不是冒充"参考博主共性"。
  3. **关键词计划**（`handlers.warmup`）：删除 `warmupPlanTopic`。**每个阶段（包括 observe）**都调用 `plan(a.topic, a.topic_samples)`。参考博主支持不足时，`plan` 照原规则拒绝，错误写入 `planError` 并返回，**不会退化成无参考博主的主题**。按需求描述生成的主题，原本就允许走 `requested_topic`。
  4. **定向浏览**（`runWarmupSession`）：只要有关键词计划，**从第 1 天起**就把 `keyword_search` 放在第一个浏览面。互动仍按阶段预算：observe 阶段点赞和关注都是 0，所以前 3 天只搜索、观看，不调用 AI 判图。主题内容停留 18 到 30 秒，离题内容 8 到 14 秒，这是原有规则；配额、取消、限制和单次会话时长都没有改。
  5. **养号证据**：progress 和 job 结果都会写入以下内容，**不声称 Instagram 的推荐算法一定已被训练**：
     - `plan`：计划来源和关键词；
     - `keywordObserved`：主题搜索中实际看到的条数；
     - `topicalObserved`：文案命中主题的条数；
     - `directed`：只有存在计划，**并且**在主题搜索里至少看到 `DIRECTED_MIN_ITEMS=3` 条，才计为定向养号；
     - `planError`；
     - 互动确认数；
     - 未计为定向养号的原因。

     这个会话计入定向时，`account_days.directed_warmup_sessions` 加 1。
  6. **就绪判断**（`isReady`）：在"满 7 天、最近两天没有限制"之外，还要求**至少有 7 个不同的日子做过定向养号**。只靠日历时间不会变成 ready，也没有改起始日期或伪造观察记录。
  - 判图、主题、国家的接受标准都没有改；没有购买账号或代理，没有加入候选，代码里没有写死任何 run、账号或作者。
- **测试**：
  - `tests/r34-warmup.test.ts`：新增 6 项。
    1. 第 1 天 observe、有计划：第一个浏览面是 `keyword_search:<计划关键词>`；**点赞、关注和 AI 调用都是 0**；`keywordObserved=6`、`topicalObserved=4`，计为定向；主题内容停留 18 到 30 秒，离题内容 8 到 14 秒。
    2. 没有计划：不搜索，不计为定向，原因写明"本次仅为普通浏览"。
    3. 主题搜索只看到 2 条：不计为定向，写明原因。
    4. 主题搜索页打不开：不算成功，不计为定向。
    5. 补齐、主题相同：run 和账号都保存了 5 个样本，旧 plan 被清空，画像没有变，没有 seed_read 任务（没有重新读取），只调用了一次 AI。
    6. 补齐、主题不同：保存空数组，记录 warn 事件。
  - `tests/seeds-flow.test.ts`：原来那项测试断言的是绕过行为，现在改为：没有样本时**拒绝**生成计划；有真实样本时得到 `shared_seed_content`，每个关键词至少有 3 位参考博主支持。
  - `tests/domain.test.ts`：就绪判断补充了"30 天但只有 2 天或 6 天定向，不能 ready"等断言。
  - 聚焦回归：r34、seeds-flow、domain、ai、orchestrator，**31/31 通过**；三份 `--noEmit` 类型检查都通过。按要求**没有构建，也没有删除 dist**（dist 仍是 R33 那次的构建），没有做全量或压力循环。
- **数据库迁移**：启动时只增加三个可空列或默认值为 0 的列，不改任何已有行。已应用参考主页、但缺少样本的 run，会在下一次推进时自动补齐一次（只做 AI 分析，并清空它的账号的旧 plan）。
- **现有 run 切回正式流程**：
  - 当前测试 run 是 `skipWarmup=true`，它的候选只能作为**养号前的基线**。注意，同一个 run 里已接受的候选会计入 `accepted`，可能直接让它完成。所以正式验收建议用**新的 run**：
    - 关闭 `skipWarmup`；
    - 复用已有的 5 个 `seed_evidence`，也就是由运维把它们复制进新 run，并设 `seed_state='applied'`，这样新 run 只会做一次补齐分析，不会重新读取主页；
    - 账号分配给新 run 后，保持 warming。
  - 如果改为在原 run 上把 `request.skipWarmup` 改成 false，要先确认基线候选不会被算作养号后的推荐。
  - 打开调度器后，`planWarmups` 会每天为 warming 账号安排养号：observe 阶段每天 2 次、只搜索观看，第 4 到 7 天按 light 阶段的配额小量互动。7 个不同的日子都有定向记录后，账号才会转为 ready，然后才进入采集。
  - 这一步需要由控制面按计划跑满 7 天，本会话不会假装已经完成。
- **验收状态**：只完成了源码和聚焦测试，**尚未构建**；等真实 verify 停止后，收到通知再构建。还没有任何一次真实的定向养号被验证过。

### R35：单会话快速定向模式（覆盖 R34 中"7 天后才采集"的要求，仅限快速模式）

- **依据**：`docs/r35-quick-single-session.md`，以及过程中补充的边界：
  - 拜访参考主页要真实计入资料读取额度，并为后续核验保留额度；
  - 互动由每个 run 单独显式授权，不受 `WARMUP_FOLLOW_ENABLED` 影响；
  - 点赞和收藏只能作用于当前帖子的唯一操作栏；
  - 相似账号只取展开后的唯一容器；
  - 主题阶段出现限制时，整个快速会话停止；
  - 登录时间未知时不关注；
  - 只能对 AI 判断过的那一条内容执行动作；
  - 帖子必须真的打开、作者是这位 seed、关闭后回到 seed 主页，才计为观看；
  - 快速模式立即排队，不受活跃时段限制；
  - 快速会话失败或取消后不自动继续；
  - 复用参考主页时，计划用的是**本 run** 的画像和样本。

  证据：`.local-review/reference-similar-observation.json`、`post-control-observation.json`。R34 的逐位样本保存和补齐保留不变。
- **默认参数**（`server/services/quick-session.ts` 中的 `QUICK`）：
  - 会话硬上限 **55 分钟**（SessionRunner 截止时间），定向部分约 20 到 25 分钟。
  - **参考主页阶段**：最长 14 分钟。每位 seed 依次做：
    - 打开主页，严格核对 URL 和唯一 header；
    - 网格最多等 10 秒，看 2 到 3 条真实帖子，每条 15 到 30 秒；
    - 在主页上合计停留 60 到 90 秒；
    - 关注（需要授权，最多 5 个，两次关注至少间隔 90 秒，距真实登录至少 8 分钟；登录时间未知时不关注）；
    - 读取相似账号，每位 seed 最多 20 个。

    **每次拜访都实际计入 `profile_reads`**；拜访数量为"当天剩余读取额度减去 3"，这 3 次留给核验。
  - **主题浏览阶段**：最多 9 分钟，两个计划关键词各搜一次；主题内容停留 18 到 30 秒，离题内容 3 到 5 秒。看到至少 24 条、其中主题相关至少 8 条时**提前结束**。点赞最多 3 次、收藏最多 4 次，只针对 AI 判定 matched 的内容。剩余时间少于 22 分钟时跳过这一阶段，把时间留给采集和核验。
  - **采集阶段**：explore 和 home，加上 people，以及参考博主的相似账号；**剩余时间不少于 16 分钟才加入 reels**，时间不够时先砍 reels，不砍核验。
  - **核验阶段**：按 R33 的优先级、按还差的人数分小批核验，目标为 1 时达到即停。
- **已支持的动作**：
  - 只对本 run 的参考博主做关注，绑定在该博主的唯一 header 上；已经关注则记为 already，不会取消。
  - 在主题搜索中，对 matched 的内容点赞和收藏。
  - 读取参考博主的相似账号。

  任何一次动作未确认（5 秒内没有看到状态变化），**本会话后续的所有互动都停止**，只继续浏览、采集和核验，不重复点击。

  遇到真实 429、Action Blocked、checkpoint 等限制，或者主题阶段的 AI 在画面中看到限制提示，**整个快速会话立即停止**，不采集、不核验，只保留证据。

  没有时间锁，需要人工处理。
- **实现**：
  - `server/services/quick-session.ts`：纯函数 `runQuickSession`，所有浏览器和数据操作都通过参数注入。
  - `server/instagram/seed-actions.ts`：
    - `openSeedProfile`、`onSeedProfile`：固定 origin 加路径、唯一 header、没有弹层。
    - `watchSeedPosts`：只有"弹层真的打开、URL 是这个 tile 的 code、弹层里有该 seed 的作者链接"才计数；关闭后必须回到 seed 主页，否则停止。
    - `followSeed`：只认 header 里的 Follow BUTTON，确认依据是同一个 header 里出现 Following 或 Requested。
    - `similarAccounts`：必须**恰好有一个**正文以 "Suggested for you" 开头、并且含有链接的最内层容器。如果它已经展开，就**直接读取，不再点击**（再点会把它折叠）；如果还没有，就点击 seed header 里唯一的 Similar accounts 按钮，然后等它出现。只取这个容器内的链接，主页其他位置的链接不计入；有多个容器时返回 unavailable。
  - `server/instagram/warmup-driver.ts`：
    - 新增 `actionBar`：同时包含 Comment、Share、Save 的唯一最内层操作栏。
    - `like`、`save`、`follow` 只在这个栏内操作，并且先确认当前仍是 AI 判断过的那一条（`stillCurrent`：帖子 key 和作者都一致）。
    - 这项改动也收紧了长周期模式原来的 `like`：以前用的是 `first()`，可能点到评论里的 Like。
  - `server/services/warmup-session.ts`：新增收藏，以及快速模式参数：离题停留时长、指定浏览面、`enough` 提前结束条件、一次未确认即停止全部互动、跨阶段共享的停止标记。每次确认的点赞和收藏都通过 `onProgress` **立即计数**。
  - `server/services/handlers.ts`：
    - 新增 `quick` job，在**一次** SessionRunner 会话里串联上述阶段（`ALLOWED.quick=['warming','ready']`）。
    - collect 和 quick 共用 `collectInto`；相似账号使用独立来源 `source:'similar'`，label 为 `Similar account of @seed`，不冒充首页推荐。
    - verify 和 quick 共用 `verifyWith`。
    - `quickPlan` **只用本 run 的 profile 和 seed_samples** 生成计划，不使用账号上可能过期的 topic、plan 或 samples。
  - `server/services/runs.service.ts`：
    - 输入新增 `mode: 'long' | 'quick'`（默认 long）、`quickInteractions`（默认 false，只能在 quick 模式下使用）、`reuseSeedsFrom`（只能在管理台使用；要求参考主页完全一致；**只复制 profile、seed_evidence、seed_samples，不复制候选和已接受数**）。
    - quick 模式强制 `skipWarmup=false`。
    - `workQuick`：**立即**排队（不受 09 到 23 点活跃时段限制，也不走养号日计划），每个 run 只跑一次快速会话。会话正常结束（done）后，如果还有待核验的候选，只追加普通 verify；会话失败或取消则**不自动继续**，等人工处理。
    - 长周期模式的规则没有改。
  - **数据库结构**：jobs 的 kind 约束放宽，加入 quick（与 R24 相同的做法，不改任何行）；新增 `account_days.saves`。
  - **管理台**：创建表单新增"模式"选项；选择快速模式时显示互动授权开关；新增"复用任务的参考主页证据"输入框。
- **测试**：
  - `tests/r35-quick.test.ts`：15 项。
    - 编排：顺序为 seeds → topic → collect → verify；只关注 seed，最多 5 个，间隔至少 90 秒，每位停留至少 60 秒；收藏 4 次、点赞 3 次的预算；相似账号去重，并排除 seed 和 viewer。
    - 未授权：不关注，主题阶段预算为 0。
    - 登录时间未知或距登录太近：不关注。
    - 关注未确认：后续全部停止。
    - 已关注：记为 already，不计为新关注。
    - 读取额度预留：剩 6 次时只拜访 3 位。
    - 主题阶段出现限制、打开 seed 时遇到 429：整个会话停止，不采集、不核验。
    - 没有计划：跳过主题阶段，但照常采集和核验；时间不够时不加入 reels。
    - 创建：各项输入规则正确；复用参考主页不复制候选。
    - 调度：**在 09 到 23 点之外也立即排队**，只排一次 quick；quick 正常结束后只追加 verify；quick 失败或取消后不追加任何任务。
    - 数据库：旧库启动后可以写入 quick 类型的 job。
    - **复用接线测试**：来源 run 没有样本、账号已有旧的 topic 和 plan 也没有样本，补齐后 run 有 5 个样本；quick 计划用的是 run 的样本，基础为 `shared_seed_content`；没有样本时拒绝生成计划。
  - `tests/r35-seed-dom.test.ts`：8 项真实 Chrome 测试。
    - 关注：只点 header 里的 Follow；已关注不点；状态没变化时只点一次并报 unconfirmed；不在 seed 主页或有弹层时报 unavailable。
    - 帖子：网格晚出现时会等待；只计入真正打开、作者是这位 seed 的帖子；结束后回到 seed 主页。
    - 相似账号：只取唯一容器内的链接，主页其他位置新出现的链接不计入，seed 和 viewer 被排除；两个容器时报 unavailable。
    - 相似账号列表已经展开：**不点击**，直接读取，也不混入主页其他链接（第 8 项，按复核意见补充）。
    - 点赞和收藏：只点帖子操作栏里的按钮，评论里的 Like 和另一个 Save 都不碰；传入的不是当前那一条时不操作；已点赞或已收藏时报 already。
  - **测试发现的真实缺陷**：相似账号容器匹配用了 `^Suggested for you\b`，但 `textContent` 会把相邻元素的文字直接拼在一起，变成 "youSee all"，`\b` 不成立，导致永远匹配不上。已去掉 `\b`。
  - 受影响的回归：r35、r34、r33、r31、ai、orchestrator、seeds-flow、domain、login-polling、r24，**115/115 通过**。加入"已展开"分支后又跑了 r35 的两个文件，23/23 通过；三份类型检查都通过，并重新构建。
- **构建**：`tsc -p tsconfig.server.json` 和 `vite build` 都通过；dist 中已包含 `quick-session.js`、`seed-actions.js` 和 `case 'quick'`。
- **实测入口**：
  - 管理台"一键开启全流程"：模式选"单会话快速定向"，按需打开互动授权；"复用任务"填入已读过同一组 5 个参考主页的旧任务 ID（会补齐一次样本，不重新读取主页），目标 1，国家 US。
  - API：`POST /api/v1/runs` 时带上 `mode:'quick', quickInteractions:true`。API 不能复用参考主页，所以会先由 seed_read 读取一次参考主页。
  - 需要调度器在运行，或者手动推进任务。
- **边界**：没有访问服务器，没有读取凭据、`.env` 或 `.data`；离线测试**不代表真实快速会话已经通过**，也不能保证 Instagram 的推荐会在几分钟内改变，结果以报告中的实际指标为准。源码、tests 和 dist 已冻结。

#### R35 真实关注只读诊断（"关注确认为 0"，只读源码，没有改源码、tests 或 dist，没有访问服务器）

- **现象**（Codex 实测中）：真实快速任务已拜访 5 位参考博主（`profile_reads` 17→21 时是第 4 位，计数正常），**新增关注确认为 0**，没有 429，也没有报错。只读快照 `.local-review/live-quick-ui.json`（09:45:15Z）显示：当时停在 `/p/Deb-RAqgE91/`，有 1 个弹层；背后 uravgconsumer 的 header 存在，其中 Follow 是 BUTTON，Similar accounts 是 role=button 的 DIV（svg 标签为 "Similar accounts"）；弹层里的作者链接正确。
- **结论**：下面几条路径都会导致"关注为 0 并且不报错"，每条在 seed 报告（事件 `快速模式·参考主页` 的 `data.seeds[].follow`）里留下的 `follow` 值不同，等阶段报告出来即可确定是哪一条。
  1. **最可疑：帖子弹层关闭后没有回到 seed 主页**（报告中 `follow` 和 `similar.state` 都会是 `unavailable`）。
     - `watchSeedPosts` 看完帖子后只按一次 `Escape`（`seed-actions.ts` 第 60 行），然后最多等 5 秒检查 `onSeedProfile`：URL 必须正好是 `/<seed>/`、没有可见弹层、header 唯一。不满足时返回 `stopped:'did_not_return_to_seed'`。
     - 但 `quick-session.ts` 第 75 行只取了 `.codes`，**丢掉了 `stopped`**。之后照常停留，然后调用 `followSeed`。`followSeed` 一进来就检查 `onSeedProfile`，不满足直接返回 `unavailable`，不点击也不报错；`similarAccounts` 同理返回 `unavailable`。
     - 所以如果 Instagram 没有因为 Escape 关闭弹层，或者关闭了但 URL 仍停在 `/p/…/`，结果就是关注为 0、没有错误，和现象一致。快照只能证明当时正在看帖子，证明不了 Escape 之后有没有回到主页。
  2. `follow:'not_authorised'`：run 的 `request.quickInteractions` 不是 `true`（`handlers.ts` 第 265 行）。如果是通过 RunsService 创建的，需要确认请求里带了这一项。
  3. `follow:'login_time_unknown'`：账号的 `last_login_at` 为空（`quick-session.ts` 第 83 行）。正常复用会话的首登会用 `coalesce(last_login_at, now())` 写入；但如果账号是由人工交接或审计脚本标记为 `ever_logged_in` 的，这个字段可能为空。
  4. `follow:'already'`：账号原本就关注了这位 seed，只记录、不算新增。快照中 uravgconsumer 显示的是 Follow，所以至少这一位不是这种情况。
  - 如果是 `unconfirmed`（点击后 5 秒内没有看到 Following），会设置 `interactionsStopped`，后面的 seed 会记为 `stopped`，事件里也会写明，这和"没有报错"的描述不太一致。
  - 第 2 到 4 条只影响关注，不影响相似账号的读取；第 1 条会让相似账号也变成 `unavailable`。
- **阶段报告出来时请核对**：每位 seed 的 `follow`、`similar.state`、`posts`（为 0 说明帖子没有打开，或者作者核对没有通过）；run 的 `request.quickInteractions`；账号的 `last_login_at` 是否为空。
- **确认后可能的修复**（目前不做）：
  - 把 `watchSeedPosts` 的 `stopped` 原因写进 seed 报告；
  - 关闭帖子时改用弹层里唯一的 Close 控件，或者在没回到主页时正常重新打开一次 seed 主页，确认回来后再关注和读取相似账号；
  - 补对应的真实 DOM 回归测试。

### R36：根据真实快速实测修正关注状态识别和相似账号栏选择，并新增显式运维续跑

- **依据**：
  - `docs/r36-real-follow-and-similar.md`；
  - R35 真实任务 `1a545d79…` 的 job `20e2ccb0…` 已通过协作停止标志正常取消（不是强杀），没有新的 429、密码或验证码提交；
  - `.local-review/current-candidates-review.json`：5 位 seed 都真实观看过，帖子数依次为 2/2/2/3/2，停留 174/148/166/217/176 秒；ed.techsource 的 follow 为 `unconfirmed`，其余 4 位为 `stopped`；similar 全部为 `empty`；
  - `.local-review/r36-follow-similar-observation.json`（只读核对，没有再次关注、点赞或收藏）。
- **修复**：
  1. **关注状态**：真实的已关注按钮是 BUTTON，文字为 "Following"，里面有一个 `aria-label="Down chevron icon"` 的 svg，所以可访问名称是 **`Following Down chevron icon`**。旧的精确匹配一个都匹配不到，导致 ed.techsource 实际已关注成功，却被判为 `unconfirmed`，进而按规则停止了后续所有互动。
     - `POST.following` 改为 `^(Following|Requested|已关注|已请求)(\s*Down chevron icon)?$`：只多接受这一个确切的图标后缀，不接受任意以 Following 开头的文字。`\s*` 是因为在测试夹具中 Chrome 计算出的名称是 "FollowingDown chevron icon"，中间没有空格。
     - `followSeed` 和 driver 的 `follow` 共用这条规则。5 秒确认、只点击一次、已关注不再点击，这些规则都不变。
  2. **相似账号栏**：真实结构是 SECTION > DIV（列表）> [标题 DIV "Suggested for you / See all"] + 账号卡片。**标题 DIV 只链接到 seed 自己**。旧规则取的是"含任意链接的最内层容器"，正好选中了标题层，排除 seed 后就成了空。
     - 新规则（`similarScript`）：只把"正文以 Suggested for you 开头，**并且至少含一个有效、未被排除的账号链接**"的容器作为候选，然后取其中最内层的那个。排除 seed、其他 seed、viewer 和保留路径。
     - 已经展开就直接读取，不点击；有多个有效容器时报 unavailable；主页其他位置的链接不计入。
     - 页面脚本里的正则写成 `\\/` 和 `\\s`，并实际检查了页面收到的脚本，确认正则正确。
     - 相似账号仍然**不能被当作同主题**，照常经过严格过滤和核验。
  3. **显式运维续跑**（`server/services/quick-resume.ts`、`RunsService.resumeQuick`、`POST /api/admin/runs/:id/quick-resume`，请求体 `{"fromJobId":"<已结束的快速 job id>"}`）：
     - **服务端校验**（不信任客户端传来的"已观看"之类的标记）：来源 job 的类型是 quick；状态为 cancelled、failed 或 done，并且已有 finished_at；与本次同一个 run、同一个账号；结束时间在 **2 小时内**；只读取**来源 job 自己的 run_events**，也就是在它运行期间写入的、并且没有带别的 jobId 的事件。每位 seed 必须是 visited，**帖子至少 2 条、停留至少 60 秒**，才能复用；复用过的记录不能再被复用（不会链式复用）。
     - 账号必须已经登录过、状态为 warming 或 ready、当天没有受限、没有进行中的任务。满足后**只排一个** quick job，payload 为 `{reuseObservationFrom}`；quick handler 会再校验一遍。不自动续跑；旧的取消 job 及其记录都不改。
     - 新会话中，被复用的 seed **仍然实际打开主页、核对 URL 和唯一 header，并计入 `profile_reads`**，然后只停顿 4 到 8 秒，不再重看 2 到 3 条帖子，也不再做 60 到 90 秒的固定停留。报告中 `posts=0`，`reused` 字段写明来源 job、帖子数和停留秒数，**本次新增观看为 0，不重复计算**。
     - 关注总数仍最多 5 个，两次关注至少间隔 90 秒，距登录至少 8 分钟，5 秒内确认，未确认就停止全部互动；遇到真实限制照常停止。之后照常进行关键词浏览、采集和严格核验。
  4. **观测性**：
     - 每位 seed 完成后都会写一条进度事件："参考主页 @seed：复用/观看情况、关注状态、相似账号状态和数量、观看中止原因"。
     - 所有 quick 事件都带上 `jobId`。
     - `watchSeedPosts` 返回的 `stopped` 不再被丢掉，会写入 seed 报告的 `watchStopped`。
- **测试**：
  - `tests/r35-seed-dom.test.ts`：新增 3 项真实 Chrome 测试，共 11 项。
    1. 带 chevron 图标的 Following 识别为 `already`，不点击；点击 Follow 后出现带图标的 Following，识别为 `followed`；"Follow Back" 报 `unavailable`；别人 header 里的 Following 不算。
    2. 标题层只链接 seed 时不会被选中，取到的是它外层的真实列表（3 个账号）；主页其他位置新出现的链接不混入。
    3. 真实列表已经展开时不点击、直接读取；两个真实列表时报 `unavailable`。
  - `tests/r36-resume.test.ts`：新增 5 项，使用隔离数据库。
    1. 合法来源（旧事件没有 jobId，按来源 job 的运行时间窗口匹配）：5 位都可复用。
    2. 其他账号、其他 run、未结束、超过 2 小时：都拒绝；帖子少于 2 条或停留少于 60 秒的 seed 不复用。
    3. 带有其他 jobId 的事件、来源 job 运行窗口之外的事件：都被忽略。
    4. `resumeQuick`：只排一个 job，payload 正确，旧 job 保持 cancelled；再调用一次时报 `account_busy`。
    5. 带复用的会话：5 个主页都打开并计数，没有重看帖子，新增观看为 0 并带有来源标记；第一位 `already`，另外 4 位关注成功，间隔都至少 90 秒；有 5 条逐位进度事件。
  - 受影响的回归：r36、r35（编排、调度、DOM）、r31、ai、orchestrator、instagram，**61/61 通过**；三份类型检查都通过。
- **构建**：`tsc -p tsconfig.server.json` 和 `vite build` 都通过；dist 中已有 `quick-resume`，`selectors.js` 中已包含新的 Following 规则。
- **续跑入口**：在管理台的会话下（与其他 admin 接口相同的认证），调用 `POST /api/admin/runs/1a545d79-50f0-461f-b781-dac35f378632/quick-resume`，请求体为 `{"fromJobId":"20e2ccb0-283b-4db5-9b68-7c5c03ec575e"}`。返回值为 `{jobId, reusedSeeds}`。需要在旧 job 结束后 2 小时内调用。
  - 读取额度：每位 seed 仍会实际读取一次，所以 5 位还要占用 5 次，另外至少保留 3 次给核验。按当前 23/25 的状态，需要按计划由运维用环境变量临时调高上限。
  - 第一位 ed.techsource 会被识别为 `already`，不会再点击。运维根据只读证据补记的那 1 次关注，由运维自行审计，代码不会把它当作新的关注。
- **边界与验收状态**：只读取了上述公开证据和源码，没有访问服务器，没有读取凭据、`.env` 或 `.data`。这些都是离线测试，**不代表真实续跑已经通过**。源码、tests 和 dist 已冻结。

#### R36 实测只读诊断：booredatwork 实际已关注，却被判为 unconfirmed（只读，没有改源码、tests 或 dist）

- **现象**：续跑 job 15fb81bb 中，第 1 位 seed 为 `already`，相似账号 ok/9；第 2 位 booredatwork 的 follow 为 `unconfirmed`，相似账号 ok/9，于是按规则停止了后续所有互动。但 `.local-review/live-quick-ui.json`（10:13:43Z）显示同一页面上，seed header 里已经是 `BUTTON "Following"`，并带有 `Down chevron icon` 图标。
- **快照结构**：seed header 里共有 55 个按钮。自己的关注控件只有一个 **BUTTON**（Following）；header 内还**嵌着整个推荐栏**，其中有 9 张卡片，每张都有一个 **DIV role=button "Follow"** 和一个 DIV "Dismiss"，外加推荐栏的 BUTTON "Next"。
- **对照源码**（`followSeed`）：
  1. 点击前 `header.getByRole('button',{name:/^Follow$/})` 的结果为 1：此时推荐栏还没展开，所以点击了 seed 本人的 Follow。
  2. 点击后等待 `following.first()` 出现：成功，seed 本人的按钮已经变成 Following。
  3. **最后一步**用 `header.getByRole('button',{name:/^Follow$/}).count()===0` 来确认。点击 Follow 后，Instagram 会在 header 内自动展开推荐栏，带出 9 个卡片 Follow，于是数量为 9，不等于 0，**被误判为 `unconfirmed`**。
  - 结论：booredatwork 的关注**实际已经成功**，是确认步骤的作用范围太宽（整个 header），被嵌套的推荐卡片干扰了。同样的范围问题也可能影响开头的 `already` 判断：推荐卡片里如果出现 Following，会被误判为本人已关注；也可能影响点击前的 Follow 计数：推荐栏已经展开时，数量不是 1，会返回 `unavailable`。
- **修复方案**（等实测结束、收到通知后再改）：把关注状态的识别和确认**限定在 seed 本人的关注按钮**上：
  1. **本人控件的定位**：在 seed header 内，只取**不在推荐栏里**的元素。推荐栏用与 `similarScript` 相同的规则识别（正文以 "Suggested for you" 开头，并含有有效账号链接的容器）。写法上可以用 XPath 排除"祖先文本以 Suggested for you 开头"的元素；也可以先在页面内标出推荐容器，再用 `hasNot`/`and` 组合。同时按证据**限定标签为 BUTTON**：本人的 Follow 和 Following 都是 BUTTON，卡片里的 Follow 是 DIV role=button。最终用 `.and(header.getByRole('button',{name}))` 校验可访问名称。
  2. **状态判断**：本人的 Following 恰好 1 个时为 `already`；本人的 Follow 恰好 1 个时才点击；其他情况为 `unavailable`。
  3. **确认**：点击后 5 秒内，**本人范围内**出现 Following 恰好 1 个、Follow 为 0，才算 `followed`；推荐卡片里的 Follow 一律不计。仍然只点击一次，5 秒规则和"未确认就停止全部互动"都不变。
  4. **测试**：真实 DOM 中点击 Follow 后，在 header 内注入 9 张 DIV 卡片（每张有 Follow 和 Dismiss），并有 Next 按钮，结果应为 `followed`；推荐栏预先展开时，`already`/点击判断不受卡片干扰；卡片里出现 Following 时，不应判为本人已关注。
- **对本次实测的影响**：booredatwork 应按只读证据由运维计为 1 次真实关注，并做审计；代码不会重新点击。之后的 seed 按规则 `stopped`，浏览、采集和核验照常进行。

### R37：seed 关注只认本人 BUTTON；AI 判图名额跨来源均衡；显式重判与续跑时缩短主题浏览（已构建）

- **依据**：`docs/r37-seed-own-follow-controls.md`（修复方案，已按 CDP 往返延迟的反馈修订），以及 R36 续跑 job 15fb81bb（10:35:36Z 协作取消、正常退出）的证据：
  - booredatwork 实际已关注，但 seed header 里嵌套着 9 张推荐卡片，每张都有一个 DIV Follow，导致误判为 `unconfirmed`。运维已按只读证据审计补记，当天 follows=2，不能再点击这一位。
  - `.local-review/current-candidates-review.json`：95 条已保存；图片判定几乎全是 explore（21 条拒绝，2 条通过但国家不符）；首页 5 条、Reels 13 条全部是 `feed_unknown`。
- **修复**：
  1. **只认 seed 本人的关注控件**（`seed-actions.ts`）：
     - 新增 `ownButtons`：在 seed header 内取 `button` 元素，排除 header 内文本以 "Suggested for you" 开头的祖先块里的元素，并在同一元素上用 `.and(getByRole('button',{name}))` 校验可访问名称。
     - `followSeed` 只按本人控件的**数量**判断，不用 nth 或 first：本人 Following = 1 且 Follow = 0 → `already`；本人 Follow = 1 且 Following = 0 → 点击；其他情况 → `unavailable`。
     - **确认阶段只做一次浏览器端的 `following.waitFor({visible, 5s})`**，靠严格模式保证唯一（两个就报错，判为 `unconfirmed`），然后**再做一次** `follow.count()===0`，最后检查一次限制。不轮询，以适应约 1–2 秒的 CDP 往返。
     - 5 秒规则、只点击一次、未确认就停止全部互动、90 秒间隔、8 分钟门槛都不变。只改了 seed 本人的控件，其他阶段没有动。
  2. **AI 判图名额跨来源均衡**（`collect-pipeline.ts` 的 `balancedQueue`）——**实际原因已确认**：快速模式的采集顺序是 explore → home → reels，`filterCandidates` 去重后保持这个顺序，再直接 `slice(0,24)`，所以 explore 占满了 24 个名额。
     - 现在仍是 24 个名额，但按 **feed（首页）→ reels → explore → 其他**的顺序轮流取，每个来源内部保持原有顺序。按真实的构成（21 / 5 / 13）计算，送判的是首页 5、reels 10、explore 9。AI 总量不变，接受标准也不变。
     - 快速模式的采集顺序也改为先首页和 reels（`['home','reels','explore']`，时间不够时为 `['home','explore']`）。
     - 超额未判的原因统一为常量 `FEED_QUOTA_REASON`。
  3. **显式重判**（只能由运维触发）：
     - `WebJobHandlers.rejudgeFeedQuota`：只取**本 run** 中 `stage=feed_unknown`、`reason=FEED_QUOTA_REASON` 并且有 `cover_url` 的旧候选，用已保存的封面和文案，按同样的规则、同样的 24 个均衡名额重新送 AI 判图。结果**直接更新原来的行**（原因前加"重判："），**不新增候选，不计 collect_sessions**。图片判定通过的只会进入 `verify_pending`，仍要经过严格的主页核验，**不会默认合格**。封面链接如果已经过期，照常记为"封面下载失败"。
     - 入口有两个：
       - 单独重判：`POST /api/admin/runs/:id/rejudge-feed`，会排一个 collect job（payload `{rejudgeFeedQuota:true}`）；
       - **续跑时一起做**（按你的建议，推荐）：`POST /api/admin/runs/:id/quick-resume`，请求体 `{"fromJobId":"…","collectMode":"rejudge_quota"}`。在**同一个 SessionRunner 会话**中，采集阶段改为补判已有的超额候选。事件会写明"补判已有的超额度未判真实候选（不重新采集，不新增候选；本次读到的相似账号不入库）"。这个选项只能由管理员显式传入；普通的新快速任务不受影响。
  4. **续跑时缩短主题浏览**：经过校验、复用了参考主页观看记录的续跑，主题浏览改为 **`QUICK.resumeTopicMinutes=3` 分钟**；新的快速任务仍是 9 分钟。参考主页的观看不会再重复 14 分钟。
- **测试**：
  - `tests/r35-seed-dom.test.ts`：新增 8 项 R37 真实 Chrome 测试，共 19 项。覆盖：
    1. 点击后自动展开 9 张卡片 → `followed`（旧代码在这种情况下为 `unconfirmed`）；
    2. 推荐栏预先已展开 → 只点击本人按钮（旧代码为 `unavailable`）；
    3. 卡片里出现 Following → 不判为 `already`；
    4. 本人是带 chevron 的 Following → `already`，不点击；
    5. 卡片里的 Follow 是 BUTTON 标签 → 被排除；
    6. 本人范围内有两个 Follow → `unavailable`；
    7. 点击后本人按钮不变 → 只点一次，`unconfirmed`；本人范围内出现两个 Following → 严格模式报错，`unconfirmed`；
    8. 每次往返加 1 秒延迟 → 确认阶段只有 `['waitFor','count']`。
  - `tests/r37-rejudge.test.ts`：新增 5 项。
    1. 按真实构成均衡取样：首页 5、reels 10、explore 9，共 24 个；
    2. `filterCandidates` 送判 24 个，其余 15 个记为超额未判，其中没有首页候选；
    3. 续跑主题浏览 3 分钟，新的快速任务 9 分钟；
    4. 重判只处理超额、并且有封面的行；原行就地更新；候选总数不变；通过图片判定的只到 `verify_pending`；已判定过的行和没有封面的行不变；不计 collect_sessions；
    5. `resumeQuick` 的 `collectMode` 写入 payload；没有可重判的行时拒绝；非法的 mode 也拒绝。
  - `tests/r35-quick.test.ts`：主题阶段的预算对象现在多了 `minutes` 字段，两处断言按新结构更新，断言没有放宽。
  - 受影响的回归：r37、r36、r35（编排和 DOM）、r32、r33、ai、orchestrator、seeds-flow，**78/78 通过**；三份类型检查都通过。
- **构建**：`tsc -p tsconfig.server.json` 和 `vite build` 都通过；dist 中已包含 `IN_SUGGESTED`、`balancedQueue`、`rejudge_quota` 和 `resumeTopicMinutes`。
- **建议的接续方式**（同一个 run，一个会话完成）：
  - 调用 `POST /api/admin/runs/1a545d79-50f0-461f-b781-dac35f378632/quick-resume`，请求体 `{"fromJobId":"20e2ccb0-283b-4db5-9b68-7c5c03ec575e","collectMode":"rejudge_quota"}`。需要在 20e2ccb0 结束后 2 小时内调用；如果已经超过，可以用 15fb81bb 作为来源，但它的逐位事件都是复用记录，按设计不能再次复用，所以超时就需要重新观看。
  - 会话流程：
    1. 5 位 seed 都会实际打开主页并计数；前 2 位应识别为 `already`，后 3 位按 90 秒间隔点击，并在 5 秒内确认；
    2. 主题浏览 3 分钟；
    3. 对 29 个超额未判候选做均衡补判，最多 24 个，其余仍记为超额；
    4. 按 R33 的规则严格核验，目标为 1 时达到即停。

    当天的读取、关注、采集计数都保留，不清零；读取上限由运维按计划临时设为 45。
- **边界与验收状态**：没有访问服务器，没有读取凭据、`.env` 或 `.data`。这些都是离线测试，**不代表真实续跑已经通过**。源码、tests 和 dist 已冻结。

#### R37 实测只读诊断：关键词浏览中两条帖子 caption 和 cover 都为空（只读源码和证据，没有改源码、tests 或 dist）

- **现象**：续跑 job c68d166d 的主题浏览（3 分钟）只观察到 2 条：`DSd731Ok4dh@ayaanreviews7` 和 `Dc-zgrbuhbj@techrohann`。`driver.current()` 返回的 caption 为空、`coverAvailable=false`，所以主题相关为 0，没有调用 AI，也不计为定向（`.local-review/r37-real-quick-resume.log` 第 155 和 160 行）。同一时间段的被动响应记录（`.local-review/r38-passive-post-shape.json`）**没有**抓到这两条帖子的原生记录；不能据此推测存在新的 root。
- **源码中的数据来源**（`warmup-driver.ts` 中的 `current()`）：author、caption、cover 只来自以下两处：
  1. `nativePost(code)`：被动监听的 GraphQL 响应中的 `data.xdt_api__v1__media__shortcode__web_info.items`（R31 观察到的 root），或者页面 JSON 中观察到的同一路径；
  2. FeedInterceptor 记录的同一 code（只识别 explore_grid 以及 timeline 和 clips connection）。

  两处都没有记录时，按 R31 的规则**文案留空、封面为 null**，不用 DOM 或评论填充。作者回退为弹层里第一个个人主页链接（所以 author 有值）。因为 caption 为空，`captionMatches` 判为不相关，也就不会调用 AI 判断。
- **可能的数据缺口**（按可能性排序，**都还需要取证**）：
  1. **关键词结果页的帖子数据来自另一个 root，而我们没有解析它**：r38 中同一时间段有一个响应的 dataKeys 为 `xdt_viewer, xdt_fbsearch__top_serp_graphql`，这个响应的 `postRecords` 为空。可能是这个 root 的结构与记录器匹配的路径不同，也可能它本来就不含 caption 或封面——**目前无法判断**。driver 的被动监听只认 `POST_ROOT`，FeedInterceptor 也不认识 `top_serp`。
  2. **从搜索网格打开弹层时，Instagram 没有另外请求帖子详情**：r38 的时间段内没有出现 `xdt_api__v1__media__shortcode__web_info` 响应，所以被动监听拿不到；弹层显示的可能是搜索结果中已有的数据。
  3. **页面 JSON 中没有这条帖子**：弹层是通过 pushState 打开的，页面里的 script 仍是搜索页的，`NATIVE_POST_SRC` 当然返回 null。只有完整加载 `/p/` 页面时，才会有 R31 观察到的那条路径。
  4. **时序**（可能性较低）：被动监听是异步处理的（`void this.onNative`），`current()` 在打开后 0.8 到 1.6 秒内读取。如果帖子详情的响应来得晚，就会错过。不过 r38 显示根本没有这类响应，所以这条更可能不成立。
- **最小取证计划**（只读，0 次额外请求，不输出凭据或评论正文，只记录结构）：
  1. **搜索结果的结构**：在下一次关键词搜索加载时，对 dataKeys 含 `xdt_fbsearch__top_serp_graphql` 的响应，记录这个 root 下**含 `code` 字段的对象路径**（数组下标归一为 `*`），以及每个对象是否有 `user.username`、`caption.text` 的长度（不记录正文）、`image_versions2.candidates` 的数量、`media_type`；同时记录这些 code 是否与网格 tile 的 href 一致（只记真假）。
  2. **打开弹层后的响应**：点击 tile 后 10 秒内的所有响应，只记录 dataKeys，以及其中是否有对象的 `code` 等于当前打开的 code（只记路径）。
  3. **页面 JSON**：在搜索页上，统计 `script[type=application/json]` 中出现当前 code 的结构路径（只记路径，有数量上限）。
  4. **对照**：这两条帖子在网格中的 tile 数据，与弹层 URL 中的 code 是否一致。
- **取证后的最小修复方向**（需要先有第 1 或第 2 步的结构证据，**不会先写猜测的路径**）：如果确认 `top_serp`（或者弹层的某个响应）里，在明确的路径上有 code、user、caption、image_versions2，就在 driver 的被动监听中**增加这一个明确 root 的解析**：按观察到的路径读取，复用 `nativeWhitelist` 白名单，并且要求 code 等于当前帖子。这一改动只用于养号和快速模式，不改动 collect，不用 DOM 或评论填文案，也不放宽主题判定。如果证据显示这个 root 本来就没有 caption，那么这类帖子保持 caption 为空，属于正确的保守处理，需要改为从别的阶段获取主题证据。

### R38：接入关键词搜索的原生数据源；判图改用当前帖子的真实截图；关键词结果作为独立来源；按日累计互动上限；"从主题阶段继续"续跑（**源码和测试已完成，尚未构建**）

- **依据**：
  - `docs/r38-keyword-native-evidence.md` 和 `.local-review/r38-keyword-native-observation.json`：搜索页的 `POST /api/graphql` 返回 `data.xdt_fbsearch__top_serp_graphql.edges[*].node.items[*]`，每一项都有 code、user.username、caption.text 和 image_versions2。
  - 从搜索结果里打开 `/p/Dd2iC3iR-i9/`（canoopsy）时，`current()` 拿到的 caption 长度为 0、没有封面；但响应中实际有长度 532 的文案和封面。完整打开同一个帖子后，旧的 `NATIVE_POST_SRC` 能正确读取。
  - R37 实测（job c68d166d）主题浏览中的两条帖子 caption 和 cover 也都是空的，原因相同。
- **修复**：
  1. **搜索原生数据**（`warmup-driver.ts`）：
     - 新增 `SERP_ROOT` 和 `serpItems`，**只读取观察到的这一条精确路径**（edges 最多 50 个，每个 items 最多 20 个），不做泛递归。
     - 被动监听解析后复用 `nativeWhitelist`，按 code 写入原生记录表。
     - 读取当前帖子时，如果响应还在解析中，**最多等 3 秒**（`NATIVE_WAIT_MS`），不额外发请求。
     - 新增**作者一致性**校验：记录中的作者必须在当前容器里有对应的个人主页链接，否则不使用这条记录（文案留空）。
  2. **判图图片与 judge 的约定**：judge 要求从画面上读出作者和作者自己的文案，而原来的 `image()` 只给一张裸封面，这在原理上就很难判定为 matched。
     - 现在 `image(item)` 先确认当前帖子仍是被判断的那一条（stillCurrent），然后截取**当前帖子自己容器的真实截图**（弹层或 article：包含作者头部、主体媒体和作者文案），不做任何拼接；如果当前帖子已经变了，返回 null。
     - judge 的指令新增一句："只依据主体媒体和作者自己的文案；忽略评论区、评论作者、评论 GIF 或贴纸、头像、推荐账号及其他界面元素"。
     - judge 原有的校验不变：作者必须一致，文案摘录必须出自原生 caption，置信度不低于 0.85。
  3. **广告标记**（按复核意见）：`nativeWhitelist` 把 `ad_metadata` 对象折算进 `is_paid_partnership` 布尔值，只保留"是广告"这一事实，不输出广告内容。
  4. **关键词结果作为独立来源**：
     - 在快速模式的主题阶段，搜索响应里的真实结果按 term 记录为 `source:'keyword'`，label 为 `Keyword search: <term>`。
     - 采集阶段把它们加入，和其他候选一起走**正常过滤**：排除 seed、本人、已关注、广告和已处理过的，然后进入图文 AI 判断和严格的美国主页核验。
     - 在判图名额中，keyword 排在首页和 reels 之后、explore 之前，参与轮流取样。
     - 不冒充个性化推荐，代码里不写死任何账号名。
  5. **互动上限按日累计**：快速模式的关注 5、点赞 3、收藏 4 改为**当天的总量**（新增依赖 `dayCounts`）。当天已经关注 5 个，就不会再新增关注；点赞和收藏的预算为"上限减去当天已用"。
  6. **"从主题阶段继续"续跑**（只能由管理员调用）：`POST /api/admin/runs/:id/quick-resume`，请求体 `{"fromJobId":"<上一个快速 job>","start":"topic"}`，可选加 `"collectMode":"rejudge_quota"`。
     - **服务端校验**（`loadCompletedSeeds`）：同一 run、同一账号；来源 job 已结束，并且在 2 小时内；来源 job 自己写的事件里，**每一位 seed** 都是 `visited`，并且关注状态为 `already` 或 `followed`。只要缺一位，或者有任何一位是 `unconfirmed` 或 `stopped`，就拒绝。
     - 校验通过后，只排一个 quick job（payload `{startAt:'topic',seedsCompletedBy}`），handler 会再校验一次。
     - 新会话**完全跳过 seed 阶段**：不打开 seed 主页、不计入读取、不新增关注、不记新的观看。事件写明"前序任务 … 已完成全部 5 位参考主页及关注（already/followed），本次不再打开、不新增关注、不计新观看，仅继续主题浏览与采集"。
     - 之后依次是 3 分钟主题浏览、关键词原生结果加正常采集、严格核验。
     - 普通的新快速任务不受影响，也不会自动续跑。
- **测试**（83/83 通过，三份类型检查都通过；**没有构建，dist 仍是 R37 的 06:43 版本**）：
  - `tests/r38-keyword-dom.test.ts`：新增 3 项，真实 Chrome。
    1. `serpItems` 只读取精确路径；
    2. 搜索响应故意延迟 1.5 秒，读取当前帖子时，caption 和 cover 来自搜索响应中**这一个 code** 的记录；没有额外的详情请求；`image()` 是弹层的真实截图，帖子已经切换时返回 null；`keywordResults` 带有正确的 term 标签，没有令牌；
    3. 记录中的作者与弹层作者不一致时，不使用这条记录。
  - `tests/r38-quick.test.ts`：新增 4 项。
    1. `ad_metadata` 被折算为广告标记，广告内容不外泄；
    2. judge 指令包含"忽略评论、GIF、头像"；
    3. keyword 来源会按规则排除 seed、本人、已关注和广告，并且参与均衡取样；
    4. 当天已关注 5 个时，不再关注；点赞和收藏预算为"上限减去当天已用"。
  - `tests/r38-resume-topic.test.ts`：新增 4 项。
    1. 合法来源可以从主题阶段继续；
    2. 缺少 seed、存在未确认或已停止的 seed、来源过期、来源属于其他 run 或其他账号：都拒绝；
    3. `resumeQuick` 的 payload 和事件正确；条件不满足时不排任务；
    4. 从主题阶段继续的会话中，只调用了 topic、collect 和 verify，主题浏览为 3 分钟，没有任何关注。
  - 原有测试中的相应调整：快速模式的测试替身补上 `dayCounts`（当天还没有任何互动）。R31 中"只有头像或 GIF 时 image 返回 null"这一项，按新的约定改为"返回当前帖子的真实截图；帖子已切换时返回 null"。这是本轮有意的约定变更，断言没有放宽。
- **构建**：R37 真实进程（c68d166d 已正常结束：day profile_reads=45、follows=5、collect=2，likes 和 saves 都为 0，未受限；本轮 verify 9 个，累计核验 11 个：5 个拒绝、6 个未知，accepted 为 0）和 R38 只读探针都已正常退出，收到通知后才构建：`tsc -p tsconfig.server.json` 和 `vite build` 都通过。已确认 dist 中包含 `xdt_fbsearch__top_serp_graphql`、`loadCompletedSeeds`（runs.service 和 handlers）、`ad_metadata` 折算为广告标记，以及 judge 的"Ignore the comment section"指令。源码、tests 和 dist 已冻结。
- **接续方式**：c68d166d 结束后 2 小时内，调用 `quick-resume`，请求体 `{"fromJobId":"c68d166d-3a80-4c83-a2de-735eecacb51d","start":"topic","collectMode":"collect"}`（Codex 计划采用的方式；当天读取计数保留为 45，本次读取上限按计划临时设为 60，默认 25 不变）：跳过 5 位已完成的 seed，主题浏览 3 分钟（关键词结果现在有文案和封面，AI 判图用的是真实截图），然后进行关键词原生结果加正常采集，最后严格核验，目标为 1 时达到即停。当天已关注 5 个，不会再新增关注；点赞最多 3 次、收藏最多 4 次，只针对判定为 matched 的帖子。

#### R38 补充：判图截图前必须先证明当前容器里有这条帖子自己的主体媒体（已构建）

- **复核意见**：`image()` 不能只要容器尺寸不小于 200 就截图，否则当容器里没有主体媒体时，会把只含评论 GIF 或头像的截图交给 AI。原来"只有头像或 GIF 时返回 null"的保护必须保留。
- **修复**（`warmup-driver.ts`）：
  - 在截取整条帖子的真实视图之前，先在页面内运行 `MAIN_MEDIA_SRC_FN`，只统计当前容器里的两类元素：
    - **可见并且不小于 200×200 的 video**；
    - **可见并且不小于 200×200 的 img，其 CDN pathname 与当前原生封面的 pathname 完全一致**。比较时忽略 query 中的签名和尺寸参数（`stp`、`_nc_sig` 等）。头像和评论 GIF 尺寸较小或路径不同，不会被计入。
  - **只有恰好 1 个 video，或者没有 video 并且恰好 1 张与封面匹配的大图时**，才截取整条帖子的视图（包含作者和文案，不只截媒体）；没有主体媒体或者有歧义时，返回 null。
  - 帖子已经切换（stale）时仍然返回 null。
  - 页面函数用 `new Function` 写成纯函数体，避免 tsx 注入 `__name` 辅助函数。
- **测试**（`tests/r31-warmup-dom.test.ts`，10 项，真实 Chrome）：
  - **恢复原有断言**：只有头像和 200×200 的评论 GIF 时返回 null。
  - 有帖子视频时返回截图；帖子已切换时返回 null。
  - 新增 3 项：
    1. 大图的 pathname 与原生封面一致（query 签名不同）→ 返回截图；
    2. 大图的 pathname 不同 → null；
    3. 两个大 video（有歧义）→ null。
  - 受影响的回归：r38（关键词 DOM、quick、resume-topic）、r31、ai、r35-quick，**45/45 通过**；三份类型检查都通过。
- **构建**：`tsc -p tsconfig.server.json` 和 `vite build` 都通过；dist 中已包含 `MAIN_MEDIA_SRC_FN`。源码、tests 和 dist 已冻结。接续方式与上文 R38 相同（c68d166d、start=topic、collectMode=collect）。

## R39：候选只取空查询 /explore/ 推荐网格；修复判图截图（已构建）

### 1. 本轮候选来源与核验队列（写清楚）

- **候选来源只有一个**：正常打开 `https://www.instagram.com/explore/`，不输入任何检索词，像真人一样滚动推荐网格。
  - 只记录网格里**可见的帖子 tile**（`EXPLORE_TILES_SCRIPT`；只在 `/explore/` 路径下读取，宽或高小于 40 的不算）。
  - 每个网格帖的作者、文案和封面，**只取这条帖子自己的原生记录**，按以下顺序：
    1. 如果页面自己发出过 explore_grid 响应，就被动解析它；
    2. 如果没有，就做一次**只读的完整加载** `/p/<code>/`，再用 `NATIVE_POST_SRC` 读取恰好这个 code 的记录（`readPostRecord`）。
  - `readPostRecord` 的条件：
    - URL 必须仍然是这个 code；
    - 记录里的 code 必须相等；
    - 记录作者必须在该帖页面的 main 中有链接；
    - 对于在网格里打开过的帖子，记录作者还必须等于网格弹窗里的作者。
    - 不点击任何东西，不发起我们自己的请求（不用 apiGet）。
  - 数量和时间上限：
    - 每次采集最多 20 次帖子页加载（`QUICK.explorePostReads`），每两次之间停顿 4–9 秒；
    - 剩余时间少于 15 分钟（`QUICK.exploreReadReserveMs`，留给核验）就停止。
  - 打开 `/explore/` 时 domcontentloaded 超时（Codex 实测出现过一次 30 秒超时）：记录为 `exploreOpenTimeout`，**不重试**。限制、取消等 guard 错误照常抛出。
- **快速模式不再使用的候选来源**：home、reels、people、keyword、similar。
  - 种子页上的 Similar accounts 仍然会读取，作为训练行为，**但不入库**；事件里写明数量。
  - `collectInto`（普通 collect job 使用）没有改动。
- **训练与采集分开**（采纳用户/Codex 后来的范围补充）：
  - 短主题阶段保留 R38 的**有种子证据支持的关键词浏览**作为训练：
    - 使用原生 SERP 记录；
    - 判图截图已修复；
    - 只有 AI 判定为 matched 的帖子才点赞（≤3）或收藏（≤4）。
  - 训练中看到的关键词结果**绝对不进入候选**：`keywordResults()` 不再被读取。
  - 原因：实测 Explore 内容大多是食品和服装，3 分钟的随机 Explore 可能完全没有数码相关的正向信号。
  - "定向"仍按原规则计算，没有因为 Explore 改动。
  - 如果主题阶段在 Explore 上浏览，driver 会把**从网格打开的帖子**作为 Explore 候选交给采集（`exploreResults()`）。当前快速模式的训练是关键词浏览，所以这一路为空。
- **本轮核验队列限定**：
  - 快速会话开始时取数据库时间作为本轮起点 `round.since`。
  - 核验只读取满足以下两个条件的 `verify_pending`：
    - `source = ANY(['explore'])`（`QUICK_SOURCES`）；
    - `updated_at >= round.since`，也就是本轮新入库或本轮重判的行（`VERIFY_QUEUE_ROUND_SQL`）。
  - 目标剩余量也只统计本轮范围内的 accepted（`ACCEPTED_ROUND_SQL`）。所以旧的 home、reels、people、similar、keyword 候选，以及旧的 accepted，都**不会冒充本轮结果**。
  - 旧数据全部保留，没有删除，也没有改写。
  - 核验规则（严格的美国个人 3C 博主核验）不变。
  - `rejudge_quota` 续跑在快速模式下只补判 `source='explore'` 的超额度行。
- **事件**：
  - 采集事件写明：推荐入口仅为 `/explore/` 空查询推荐网格；网格帖数量、帖子页读取数量（含无记录和未读的数量）、候选数（含有封面和有文案的数量）、待核验数；未使用首页、Reels、People、关键词和相似账号。
  - 核验事件写明：只核验本轮 Explore 候选 N 位，旧的其它来源候选保留为历史。

### 2. 判图截图的根因与修复

- **根因**（`.local-review/r39-explore-image-diagnostic.json`）：
  - `locator.screenshot` 抛出 `TimeoutError`，调用日志停在 "attempting scroll into view action → waiting for element to be stable"（字体已加载完成）。
  - 当时帖子、作者和 325×577 视频（readyState 4）都正常，主体媒体守卫也已通过。
  - 元素截图要等元素稳定，而稳定判断依赖动画帧。远端后台窗口或正在播放的帖子容器达不到稳定，于是超时，之后被 `catch` 吞掉，返回 null。
- **修复**（`WebWarmupDriver.image()`）：
  - 改为 `page.screenshot({clip})` 截整页。clip 取当前容器的 boundingBox 与视口的交集，宽和高都必须不小于 200。
  - `stillCurrent`、作者一致性和主体媒体证明（`MAIN_MEDIA_SRC_FN`）全部保留，没有拼接封面。
  - 截图失败时记录 `post_screenshot_failed`，包含 errorName 和截断到 160 字的 message，不再静默吞掉。

### 3. 主题浏览中 Explore 帖子缺少原生记录时（driver，有上限）

- 证据：
  - 网格帖在 SPA 中打开时，没有详情请求；
  - `/explore/` 的内嵌 JSON 中媒体记录为 0（`.local-review/r39-explore-hydration.json`）。
- 处理方式：
  - **每个 driver 会话最多做 8 次**（`EXPLORE_POST_READS`）只读完整加载，加载的是这条帖子自己的页面（`readPostRecord`，作者必须与网格弹窗中的作者一致）。
  - 加载成功后，当前条目就是这个帖子页（container 为它唯一的 `<main>`，并且只在 URL 仍是该 code 时有效）。
  - 失败时不展示这一条。
  - `next()` 用一次正常加载回到 `/explore/`，再打开下一个没看过的 tile。如果回到网格时超时，本次 Explore 浏览结束，不重试。
- 后到的原生记录：如果某条最初存成了空记录，之后同一 code、同一作者的记录到达时，会替换为真实的文案和封面；其他作者的记录不会被采用。

### 4. 标签接线修复（复核发现）

- 问题：真实 `FeedIntelligence` 的 `candidateSchema.recommendationLabel` 原本只接受六个 "Suggested…/推荐" 标签。`collect-pipeline` 用 `as` 强制断言标签类型，所以 R38 的 `Keyword search: …` 标签和新的 Explore 标签都会导致整屏抛出"首页推荐证据格式无法确认"。
- 修复：
  - 新增 `RECOMMENDATION_LABELS` 和 `SHEET_LABELS`，加入 `Explore grid post` 和 `Explore grid post (opened)`。标签按真实来源命名，**不冒充 Suggested UI**。
  - AI 指令改为"Home feed，或 recommendationLabel 以 Explore grid post 开头的 Explore 网格帖子"，并且明确不能只凭推荐标签就判通过。
  - `filterCandidates` 改为检查标签而不是强制断言：不在送判范围内的标签记为 `feed_unknown`（原因"推荐来源标签不在判图范围，未送判"），不送 AI。

### 5. 测试

- 新增 `tests/r39-explore.test.ts`，共 5 项，使用真实 Chrome 和内存 PGlite：
  1. `EXPLORE_TILES_SCRIPT`：用 `new Function` 解析通过，正则保留了转义（复核发现的单反斜杠 SyntaxError 已修复），并且做了真实的 `page.evaluate`；1×1 的 tile 被忽略，重复只计一次，能识别 `/<user>/reel/` 形式；不在 `/explore/` 时返回空数组。
  2. Explore 主题浏览：没有记录的网格帖只做一次完整页加载，读到它自己的文案和封面。断言了**移动中的容器上 `locator.screenshot` 确实以 "stable" 超时**（复现真实根因），而 `image()` 能拿到截图。同时验证：帖子已切换时返回 null；同一帖子不会重复加载；`next()` 回到网格并打开下一个 tile；另一位作者的记录不被采用；后到记录的填充规则。
  3. `readPostRecord`：code 不一致、作者没有在页面中链接、作者与网格作者不一致、没有记录、非法 code，全部拒绝。
  4. Explore 标签走**真实合成图加真实 FeedIntelligence schema**（AI 替身只负责作答，解析和归属校验都由 FeedIntelligence 自己完成），结果为通过并进入 `verify_pending`；`Keyword search: …` 不送判。
  5. `collectExplore`：
     - 候选只有可见 tile 中带自身记录的帖子，加上主题阶段打开过的帖子；
     - 页面自己的 timeline 响应和作者不一致的记录都不入库；
     - 7 条历史行原样保留；
     - 本轮核验队列和 accepted 计数只覆盖本轮的 Explore 行；
     - 快速模式的重判只处理 Explore 行。
- 调整 `tests/r38-quick.test.ts` 中的 1 处断言：`Keyword search: …` 标签现在不送判，与真实 schema 一致。其余规则断言（seed、本人、已关注、付费排除）不变。
- 三份 `--noEmit` 类型检查都通过。
- 相关回归共 14 个文件（r39-explore、r31、r35-quick、r35-seed-dom、r36、r37、r38 三份、r33、r32-composite、ai、orchestrator、seeds-flow），**104/104 通过**，无跳过。日志在 Claude 的临时目录。

### 6. 构建与冻结

- 先完成 `tsc -p tsconfig.server.json` 和 `vite build`，之后才跑上面这轮回归。dist 中已包含 `collectExplore`、`VERIFY_QUEUE_ROUND_SQL` 和 `readPostRecord`；`EXPLORE_TILES_SCRIPT` 在 dist 中能正常解析。
- **源码、tests 和 dist 已冻结**。真实任务 55f63152 使用 Codex 复制的 `.local-review/runtime-r39` 冻结副本；运行期间不重建，也不改动这个副本。

## R40：Explore 采集断点持久化、传输关闭的明确错误与显式续跑

### 1. 真实故障（证据）

- job 55f63152 于 12:06:52 读取第 12 个网格帖 DekYtnNSGhn 时，页面内读取被 `catch` 吞掉返回 null，随后 `Human.pause` 报出 "Target page, context or browser has been closed"，任务记为 `internal_error`。
- 前 11 条 Explore 原生记录（文案、封面都有）**只保存在内存中**，任务结束时全部丢失；没有任何候选入库，计数没有变化。
- 服务器只读核查（`.local-review/r40-server-state.json`）：BitBrowser 已登录，同一 profile 进程仍在，CDP 端口正常，原工作页仍停在该帖。所以更像是 SSH/CDP 传输断开，**不能**认定浏览器被关闭或崩溃。

### 2. 修复

- **断点持久化**（新表 `explore_observations`：run、account、job、code、state、username、record、reused_from、observed_at、seq）：
  - 每读到一个网格 tile 就写入 `tile`；
  - 每读到一条帖子自己的公开记录就写入 `record`（只保存白名单字段，不含 token）；
  - 帖子页确实没有记录时写入 `no_record`。
  - 状态只会从 `tile` 升级，不会被覆盖回去。这些都是服务端在读取当下写入的证据。
  - **页面或连接中途关闭不算 `no_record`**：`readPostRecord` 遇到页面已关闭时直接抛出，该 code 仍保持 `tile`，留待续跑时读取。
- **明确的中断错误**：采集中途遇到 Playwright 的 target closed 类错误时，抛出带部分进度的明确错误，不再记为 `internal_error`：
  - 判定为 SSH 断开或 CDP 断开时，错误码为 `transport_closed`；
  - 判定为页面或上下文本身关闭时，错误码为 `browser_target_closed`。
  - details 包含已保存的 tile、record、no_record 数量、帖子页读取次数，以及脱敏的连接诊断。
  - 同时写一条 error 事件，说明可由管理员显式续跑 `start=collect`。
  - 这批不完整的数据**不送判、不入库为候选，也不计 collect_sessions**。
  - 限制（RestrictionError，包括真实 429）以及我们自己的 AppError 都不会被改写；不自动重试；不关闭窗口。
- **会话层**：`SessionRunner` 对其他阶段遇到的 target closed 也做同样的转换（`session_target_closed` 日志加上诊断），与 restricted 明确区分。
- **脱敏连接诊断**（`server/infra/connection-watch.ts`）：
  - 只记录时间：page close、page crash、context close、browser disconnected、SSH 隧道意外结束，以及当下的 `pageIsClosed`、`browserConnected`、`tunnelAlive`。
  - 判定取**最先出现**的信号；1.5 秒内的并列信号取更根本的原因（SSH > CDP > context > crash > page），因为传输断开时页面也会随之关闭。
  - 诊断前最多等待 1 秒，让 disconnected 事件到达。
  - 不包含 URL、页面内容或主机信息。
- **SSH 隧道生命周期日志**（`ssh-tunnel.ts`）：
  - 启动阶段原有的 ready/failed 日志保持不变。
  - 进入 ready 后，意外退出记 `ssh_tunnel_down`（aliveMs、kind、exitCode、signal）；我们自己调用 `close()` 记 `ssh_tunnel_closed`。
  - `Tunnel.ended()` 返回结束方式；`BrowserHandle` 携带隧道，供诊断使用。
- **管理员显式续跑**：`POST runs/:id/quick-resume`，请求体 `{"fromJobId":…,"start":"collect"}`。
  - 来源任务必须是同一 run、同一账号的快速任务，已结束，结束时间不超过 2 小时，并且有已保存的记录或待读 code。
  - collectMode 只能是 collect。
  - 新会话不打开参考主页、不训练、不关注，直接进入采集和核验。
  - 采集时，已保存的记录直接使用，不再加载帖子页；只读取未读的 tile；`no_record` 的 code 不再读取；不重新滚动 /explore/。
  - 本次读取上限 = 20 − 已复用的记录数。
  - 复用的行连同 `reused_from` 一起复制到新任务，可以继续链式续跑。
  - 候选 `ON CONFLICT DO NOTHING`；collect_sessions 只由完成入库的那次采集计 1 次。
  - 核验仍然只核验本轮的 Explore 来源，按严格的美国个人数码博主规则。
- **训练事件补充**（不保存模型原文）：主题训练事件新增判图数、无判图截图数、匹配数、点赞尝试/确认数、收藏确认数，以及 likesStopped、interactionsStopped 和结束原因。点赞控件本身没有改动。

### 3. 测试（`tests/r40-explore-checkpoint.test.ts`，4 项）

1. **读完 11 条后 CDP 传输断开，再显式续跑**（真实 Chrome，一个独立的浏览器在第 12 次帖子加载后断开）：
   - 中断时：错误码为 `transport_closed`，不是 RestrictionError；诊断的 verdict 为 `transport_closed`；已保存 tile 13、record 11；第 12 条保持 `tile`，不算无记录；没有送判、没有候选，collect_sessions 为 0；error 事件中不含 token。
   - 续跑校验：任务记为失败后，`resumeQuick start=collect` 的 payload 正确；`collectMode=rejudge_quota` 被拒绝；同一账号不能同时排两个；其他账号或超过 2 小时被拒绝。
   - 续跑采集：只加载 `/p/PostA12/` 和 `/p/PostA13/`，没有 /explore/，11 条记录都没有重复读取；13 位候选入库；collect_sessions 为 1，profile_reads 为 0；新任务的 13 行都带 `reused_from`。
2. `collectOnlyFrom`：只调用 collect 和 verify，不打开种子页、不训练、不关注。
3. 连接诊断：只关闭页面时判为 `page_closed`（连接仍在，`browser_target_closed`）；浏览器断开时判为 `transport_closed`；隧道先意外结束时判为 `ssh_tunnel_down`，我们自己关闭时不算断开；字段已脱敏；限制和我们自己的 AppError 不会被改写。
4. SSH 隧道：ready 之后意外退出（255），和我们自己 close（SIGTERM，`byUs`）能区分开，并分别写对应日志。

### 4. 回归中的修正

- 第一次跑相关的 22 个测试文件时，194 项中有 36 项失败：原因是 `ConnectionWatch` 在没有事件接口的测试替身（page/browser）上调用了 `.on`。修正后只在对象确实有 `on` 时才挂监听，`isClosed`、`isConnected`、`alive` 也先判断方法是否存在，真实 Playwright 对象的行为不变。
- R39 的 `collectExplore` fixture 补上了必需的 `{jobId}` 参数。perSurface 的断言只补了新增字段 `reusedRecords:0, reusedFrom:null`，原有的来源隔离断言全部保留。
- 从采集阶段续跑（`collectOnlyFrom`）时不再请求关键词规划（plan 和 planError 都为 null，因为没有主题阶段）；候选的 AI 判图和严格核验照常进行。
- 第二次跑：194 项中 193 项通过，唯一的失败就是上面那条 perSurface 新增字段的断言，已经修正。

### 5. 构建与冻结

- 已执行 `tsc -p tsconfig.server.json` 和 `vite build`，都通过。dist 中包含 `explore_observations` 表结构、`connection-watch.js` 和续跑代码；`EXPLORE_TILES_SCRIPT` 在 dist 中能正常解析。
- **源码、tests 和 dist 已冻结**。Codex 会复制为 runtime-r40，从 c68d166d 的已完成种子证据以 `start=topic` 启动一次新的真实采集。55f63152 没有服务端断点，**不能**用 `start=collect` 续跑，也不能从日志补候选。只有新一轮再次断开时，才用它自己保存的断点以 `start=collect` 续跑。
- 构建后复跑 R39 和 R40 两个测试文件：**9/9 通过**（R40 断连后持久化并续跑的场景用时 46 秒）。此前有一次复跑在 240 秒处超时，当时与 Codex 的全量检查同时运行本地 Chrome，资源争用只是推测，没有证据。Codex 独立全量检查为 3 份类型检查加 279/279 通过（`.local-review/r40-independent-full-check.log`）。

### 6. 真实验收结论（Codex 实测，2026-10-19；以下仅为记录，本节撰写时未改源码、dist、数据库或窗口）

- **目标达成**：job 42a041e4 状态为 done，run 为 completed，**accepted 1/1**。
  - 通过的博主是 **milesabovetech**：来源 `explore`，标签 `Explore grid post`；帖子原生内容为 Surface Laptop 开箱；Bio 为 "Your Tech Guy"；About 显示 United States。
  - 这位博主**不是种子，也不是手工加入的候选**。
- **本轮链路**：
  - 采集：只用空查询 `/explore/` 网格，共保存 38 条观测（`explore_observations`），涉及 37 位作者。
  - 过滤：规则拒绝 3，图文判断拒绝 17，未知 11，待核验 6。
  - 核验：读取第一位后即通过并停止（每次只核验本轮的 Explore 来源）。
- **HTTP 验收**：未登录请求返回 401；登录后 results 返回 200，结果中只有这一条（`.local-review/current-http-results.json`、`.local-review/r40-final-evidence.json`）。用户结果文件为 `docs/real-recommendation-result-2026-10-19.json`。
- **检查与版本一致性**：全量 3 份类型检查加 279 项测试全部通过；dist 中所有 server JS 与实际运行的 runtime-r40 完全一致。
- **最终计数**：profile_reads 46、collect_sessions 3、follows 5、likes 0、saves 0；未触发限制，没有新的密码或 2FA 操作；所有 job 都已退出，原窗口保留。
- **已知未完成（不宣称已完成）**：短训练阶段的点赞仍然**未确认**（judged 1、matched 1、尝试 1、确认 0，未确认后停止全部互动），directed=false。所以**不能宣称养号或定向训练已完成**。本轮不再为此增加任何账号动作。原因分析见上文（`like()` 在 SPA 弹层中提前返回，还是点击后没有生效，尚无证据可以区分）。可能的后续：先只读核查 SPA 弹层中的控件，再让 `like()` 和 `save()` 返回具体是哪一步失败。

## R41：长期模式只用 Explore 加断点、断开后自动续跑一次、点赞失败环节诊断、采购比价、账号按文件顺序使用

用户决定（2026-10-19）：长期模式也只用 Explore 并加断点（是）；断开后允许自动续跑一次（是）；买号时选账号鸭里最便宜且有库存的 Instagram 商品，但**暂时不买**；账号使用 `accounts.txt`，从上到下。

### 1. 长期模式：只用 Explore，并加断点

- 普通 `collect` 任务改为调用与快速模式相同的 `collectExplore`：
  - 只用空查询的 `/explore/` 网格；
  - 每条观测立即写入 `explore_observations`；
  - 帖子页最多读取 20 次；
  - 会话末尾保留 3 分钟（长期模式的采集会话里不做核验）。
- 采集事件写明：推荐入口只有 `/explore/`，以及网格帖数、帖子页读取数、无记录和未读数、复用记录数、候选数、待核验数。
- 删除了旧的 `collectInto`（首页、Reels、People 多来源，没有断点）。
- 补判（`rejudgeFeedQuota`）也只处理 Explore 来源的行。
- **所有模式的核验**只看 `source='explore'` 的候选（`CANDIDATE_SOURCES`，定义在 collect-pipeline）：
  - 待核验计数、"已通过"计数、补判计数都只算 Explore；
  - `verifyWith` 在没有轮次范围时，核验整个 run 的 Explore 候选，剩余目标也只按 Explore 的 accepted 计算；
  - 其他来源的旧行原样保留，既不会触发核验任务，也不计入结果。

### 2. 断开后自动续跑一次（只针对 `transport_closed`）

- **适用范围**：只处理 `transport_closed`，也就是 SSH 隧道或 CDP 连接断开。限制、真实 429、`browser_target_closed`（页面本身被关闭）、`internal_error` 都不会自动续跑，交给人工处理。
- **"只续跑一次"的含义**：
  - 每个被中断的任务最多续跑一次；
  - 自动续跑出来的任务如果再次断开，不会再续跑；
  - 编排器重复推进时不会重复排队（以 `payload.autoResumeOf` 作为幂等标记）。
- **前提条件**：
  - 同一账号；
  - 账号仍处于已登录状态（warming 或 ready）；
  - 当天没有受限；
  - 账号空闲。
- **排队时间**：新任务在 2 分钟后开始（`AUTO_RESUME_DELAY_MS`），给连接留出恢复时间。
- **快速模式的续跑起点**：选择服务端有证据可以支撑的最靠后的阶段：
  1. 这一轮的采集已入库（采集事件 `entry=explore_grid`），并且这一轮还有 Explore 待核验 → 新会话**只做核验**（`startAt:'verify'`）。轮次范围仍从原任务的开始时间算起；不打开参考主页、不训练、不采集。如果没有待核验，或当天读取额度已用完，就不排任务。
  2. 已保存了 Explore 观测 → 从**采集**继续（`startAt:'collect'`，与 R40 一致）。
  3. 原任务完成了全部参考主页，或者原任务本身就是接着一个已完成参考主页的任务继续的，并且那份证明仍在 2 小时内 → 从**主题训练**继续。
  4. 有可以复用的参考主页观看记录 → 重新进入参考主页阶段，但不重复观看。
  5. 以上都没有 → 不排任务，写一条事件，交给人工处理。
- **长期模式**：本 run 下这个账号最近一次 `collect` 任务因 `transport_closed` 失败时，自动续跑一次：
  - 有已保存的观测 → 带上 `exploreFrom` 复用（`loadExploreObservations` 指定 `kind:'collect'`，快速任务的记录不能拿来用）；
  - 没有 → 重新做一次 `/explore/` 采集。
  - 仍然受每天采集次数上限的约束。
- 事件写明：来源任务、续跑起点、开始时间，以及"若再次断开不再自动续跑"。

### 3. 点赞和收藏的失败环节诊断（行为不变）

- `like()` 和 `save()` 在返回 `unconfirmed` 时，会记录停在了哪一步：
  - `not_current`：判图之后条目已经变了；
  - `action_bar_count_N`：最内层操作栏不是恰好 1 个；
  - `like_button_count_N` / `save_button_count_N`：栏内按钮不是恰好 1 个；
  - `like_button_hidden`：按钮不可见；
  - `clicked_no_unlike_5s` / `clicked_no_remove_5s`：点击后 5 秒内图标没有变化。
- 记录内容只有环节名和数量，不包含页面内容。
- 写入位置：`WarmupProgress.interactionFailures`、快速模式的训练事件（"未确认环节：like:…"）、长期模式养号任务的结果。
- 点击逻辑、确认条件、"未确认就停止全部互动"的规则都没有改。

### 4. 采购：选最便宜且有库存的 Instagram 商品（不买）

- `DuckHttpClient.quote()` 不再优先原货号 2836：在店铺目录里所有可定价的 Instagram 商品中（2836 也在比较范围内），选库存足够且单价最低的一个。
- 单价、单笔、每日上限，以及"允许采购"和"自动采购"开关都不变。当前没有开启采购，所以不会下单。

### 5. 账号从上到下使用

- 管理端导入（`importLines`）保持文件顺序，跳过空行和只有空白的行，已存在的用户名会跳过。
- 分配顺序：先按状态排序（就绪 > 养号中 > 冷却中 > 待登录 > 新号），同一状态内按导入顺序（`created_at`，排序是稳定的），也就是文件从上到下。
- 新增 `scripts/import-accounts.ts [文件=accounts.txt] [--country=US]`：
  - 通过**正在运行的服务**的管理端导入接口导入（数据库只由服务写入）；
  - 只输出 `{lines, added, skipped}`，从不输出用户名、密码或 2FA 密钥；
  - 本轮没有运行这个脚本，也没有读取 accounts.txt 的内容。

### 6. 测试

- 新增 `tests/r41-automation.test.ts`，共 9 项：
  1. 快速模式采集中断 → 从观测续跑一次，延迟 2 分钟后开始，重复推进不会重复排队，续跑任务再次断开后交给人工；
  2. 续跑起点：只核验、无待核验时不排任务、从主题训练续跑、沿用前一个任务的完成证明、没有任何证据时不续跑；
  3. 只有 `transport_closed` 会续跑：restricted、browser_target_closed、internal_error、rate_limited 都不会；当天受限时也不会；
  4. 长期模式续跑一次（有观测和没有观测两种情况），续跑任务不会再被续跑；
  5. 长期 `collect` 任务：只用 Explore 加断点，从 collect 来源续跑，拒绝快速任务的记录，末尾保留 3 分钟；
  6. 核验只看 Explore 候选，其他来源的历史行保持不变；
  7. 训练诊断会记录未确认的环节；
  8. 采购：最便宜且有库存的商品（1.20 元）胜过原货号（1.68 元），更便宜但无库存的（0.90 元）被跳过；只读，不下单；
  9. 导入保持文件顺序，跳过空行。
- 在 `tests/r35-seed-dom.test.ts` 中新增 1 项真实 Chrome 测试：`like()` 和 `save()` 在 `not_current`、两个操作栏、点击后图标不变这三种情况下给出的环节名，并验证每次操作都会重置。
- **全量测试**（tests/*.test.ts，共 289 项）：第一次跑时 287 项通过、2 项失败。这 2 项的测试数据是 R39 之前写的，用的是非 Explore 来源（`similar` 和 `reels`）；按 R41 的规则这些来源不再核验，所以失败符合预期。修改如下：
  - `tests/r35-quick.test.ts`：先断言只有 `similar` 待核验时**不会**排核验任务，再加入一条 Explore 待核验，断言会排核验任务；
  - `tests/r33-verify.test.ts`：第二条图文通过的行改为 `explore` 来源。原有的排序、限制传播、计数断言都保留。
  - 修改后这两个文件 23/23 通过；三份类型检查都通过。
- **构建**：`tsc` 和 `vite build` 都通过。dist 中包含 `autoResumeQuick` 和 `autoResumeCollect`，`collectInto` 已不存在。源码、tests 和 dist 已冻结，等待真实验证。

## R41 复核修复（依据 `docs/r41-test-review-2026-10-19.md`）

### 1. 历史非 Explore 的 accepted 会让任务提前完成（P1）

- **原因**：`refreshAccepted()` 统计了所有来源的 accepted，`results()` 也没有按来源过滤。
- **修复**：完成计数、交付和展示统一只认 Explore，历史行保留不删：
  - **完成计数**：`refreshAccepted()` 只统计 Explore 来源的 accepted。列表、详情、完成和到期判定、webhook 回调都读 `runs.accepted`，所以口径一致。
  - **交付**：`results(id,'accepted')` 只返回 Explore 行；所有结果行都带上 `in_scope` 字段，其他列表里的历史行标为"范围外"。
  - **详情**：详情页的 `counts` 按 stage、verdict、`in_scope` 分组。
  - **管理台**：结果表中，范围外的行显示"历史，不计入"。
- **回归**（`tests/r41-review.test.ts`）：
  - 只有历史 feed accepted 时：任务不完成，accepted 为 0，交付为空，全部列表中该行标为 `in_scope=false`，行本身原样保留，`counts` 显示为范围外；
  - 加一条 Explore accepted 后：任务完成，accepted 为 1，交付中只有这一条 Explore；列表和详情都是 1；webhook 实际只发出 1 条，内容为 `state=completed, accepted=1`。

### 2. 自动续跑会引用已过期的断点（P2）

- **原因**：排队前只检查"有没有观测"（`hasExploreObservations`）和"采集是否完成"，没有检查时效。执行时的校验函数会以 `reuse_source_stale` 拒绝，结果白白消耗了唯一一次自动续跑机会。
- **修复**：排队前，每个候选的续跑起点都调用**与新任务启动时完全相同的校验函数**（同 run、同账号、已结束、2 小时内、有可用记录）：
  - 只做核验：`loadVerifyRound`；
  - 从采集续跑：`loadExploreObservations`；
  - 从主题训练续跑：`loadCompletedSeeds`；
  - 从参考主页续跑：`loadReusableObservation`。
  - 校验不通过的起点不会排队；所有起点都不通过时，记录一次"不自动续跑，需人工处理"（`autoResume:'refused'`）。
- **只决定一次**：任务本身或事件中只要已有 `autoResumeOf` 标记，就视为已经决定过（`resumeDecided`），编排器每 15 秒推进时不会重复写事件。
- **长期模式**：
  - 中断已超过 2 小时 → 不续跑，只记录一次；
  - 中断在 2 小时内，但观测已过期 → 重新做一次 `/explore/` 采集，不带过期的来源；
  - 中断和观测都在时效内 → 带 `exploreFrom` 从断点续跑。
- **两小时时效、计数都没有改动。**
- **回归**：
  - 快速模式：中断和 tile 都是 3 小时前 → 不排任务，只记录一次（推进 3 次仍为 1 条）；
  - 快速模式：中断是新的，但观测全部超过 2 小时 → 不排任务；
  - 快速模式："采集已入库"的证明已过期 → 不排只核验的会话；证明是新的 → 排只核验会话；
  - 快速模式：中断和观测都是新的 → 从采集续跑一次，并且排队的来源确实能通过执行时的校验；
  - 长期模式：上述三种情况。
  - R41 原测试中 1 处事件文案断言，改为检查 `autoResume='refused'` 标记。

### 3. 管理台创建任务后白屏（P1）

- **原因**：
  - `RunDetail` 在没有选中任务时，用 `/me` 作为占位请求，返回的是对象 `{ok:true}`；
  - 切换到新任务后，`useLoad` 在新数据回来之前仍然返回旧数据，于是 `usage.data` 还是那个对象，`.map` 就崩溃了；
  - 另外，旧路径的响应晚到时，还可能覆盖新任务的数据。
- **修复**（`web/main.tsx`）：
  - `useLoad` 允许传入 `null`，这时不发请求；
  - 返回的数据只属于**当前路径**（`state.path===path`）；
  - 只采用最新一次请求的结果：路径变化、组件卸载、或有更新的请求发出之后，到达的响应一律丢弃；
  - `RunDetail` 不再发占位请求；只有 `data.id===id` 时才渲染详情；表格和 AI 用量只接受数组。
- **回归**（`tests/r41-ui.test.ts`）：用真实 Chrome，加上真实的 Nest 应用（隔离的内存数据库，调度器关闭，没有 AI key，不采购），页面是现场构建的 web：
  - 登录 → 第一次创建快速任务后直接显示详情（不白屏，登录后没有占位的 `/me` 请求）→ 关闭 → 创建第二个任务 → 关闭；
  - 让任务 A 的详情、结果、用量都延迟 2.5 秒返回，打开 A 后立即切到 B：B 只显示 B 自己的结果，A 晚到的数据不会出现；
  - 在详情里取消 B，数据库中状态为 cancelled；重新打开 A，只显示 A 的数据；退出登录；全程没有页面错误。
  - **反向验证**：把 `web/main.tsx` 临时换回修复前的版本，同一个测试失败（创建后详情一直不出现）；之后已恢复为修复版本。

### 4. 检查、构建与冻结

- 三份 `--noEmit` 类型检查都通过。
- **全量测试**（tests/*.test.ts）**297/297 通过**，没有跳过。
- 构建：`tsc` 和 `vite build` 都通过。dist 中包含 `resumeDecided`、`loadVerifyRound` 和 `in_scope`；web 中剩下的 `/me` 只用于登录态检查（App），详情页已经不再请求它。
- **源码、tests 和 dist 已冻结交付**，由 Codex 建立新的冻结副本，进行独立复测和云端复测。`.local-review` 中的复现脚本固定引用旧的 runtime-r41，需要改为指向新副本后再重跑。
- 本轮没有读取 accounts.txt 和 .env，没有操作真实数据库、账号或浏览器，没有采购，也没有重置任何计数。

## R42：SPA 帖子弹层的分享图标是 "Share Post"（训练点赞和收藏 `action_bar_count_0` 的实证根因）

### 1. 证据（Codex 只读取证，`docs/r42-warmup-actionbar-evidence.md`、`.local-review/r42-spa-actionbar-readonly.json`）

- 取证路径与训练相同：`keyword_search` → 网格 → SPA 帖子弹层，帖子为 DeOKKmMhDNT。
- 页面上只有一个可见的 dialog，包含当前作者和媒体；Comment 和 Save 的公共祖先是容器内 article 下的 SECTION。**容器没有选错**。
- 弹层中的图标是 Like / Comment / Repost / **Share Post** / Save，**没有 "Share"**；另外还有一个隐藏的 Share Post。旧代码在弹层里的结果是 rawBars=0、inner=0。
- 完整加载同一帖子时，图标是 Comment / Share / Save；旧代码的结果是 rawBars=7、inner=1，能正确找到。

### 2. 最小修复（`server/instagram/warmup-driver.ts`）

- 新增 `SHARE_ICON='svg[aria-label="Share"], svg[aria-label="Share Post"]'`，只加入实测到的两种标签；`actionBar()` 的分享条件改为使用它。`like()` 和 `save()` 共用 `actionBar()`，所以两者都修好了。
- 以下都没有改：
  - Comment、Save/Remove/Unsave 的条件，以及只取最内层操作栏；
  - 操作栏必须恰好 1 个；
  - 栏内按钮必须恰好 1 个（`barButton`）；
  - 作者和帖子 code 的身份核验（`stillCurrent`）；
  - 5 秒确认，以及未确认就停止全部互动；
  - 没有退化成"全页第一个 Like/Save"，也没有接受实测之外的标签。

### 3. 真实 Chrome DOM 回归（`tests/r35-seed-dom.test.ts` 新增 4 项，按实测结构搭建夹具）

1. **SPA 弹层，含 Share Post**，同时有评论 Like、Comment Options、Repost 和一个隐藏的 Share Post：
   - 错帖（`not_current`）和错作者都不点击；
   - 点赞得到 `liked`，收藏得到 `saved`；点击记录只有 `post_like` 和 `post_save`，评论 Like 和分享控件都没被点；
   - 再次操作分别得到 `already`。
2. **两个含 Share Post 的操作栏**（有歧义）→ `action_bar_count_2`，不点击；**未经实测的分享标签**（"Send"）→ `action_bar_count_0`，不放宽。
3. **点击后点赞图标不变** → 只点击一次，得到 `clicked_no_unlike_5s`，不重试。
4. **完整帖子页**（"Share"，操作栏在 main 内、article 外，共有 4 个 Like 和若干 Clip）：唯一的最内层操作栏，其中的 Like 和 Save 都是本帖自己的。
- **反向验证**：把 `SHARE_ICON` 临时改回只认 "Share"，3 个 SPA 用例都失败（点赞返回 `unconfirmed`，复现了 `action_bar_count_0`），完整页用例仍然通过；之后已恢复。
- `r35-seed-dom` 共 24/24 通过；三份类型检查都通过。

### 4. 全量检查、真实复测与冻结

- **正式全量（串行）**：`scripts/check.mjs --no-build`（`--test-concurrency=1`）正常退出，exit=0。三份类型检查都通过，测试 **301/301 通过**，用时 458.8 秒。
- **构建**：`tsc` 和 `vite build` 都通过。dist 中有 61 个服务端 JS，`warmup-driver.js` 中包含 "Share Post"。**源码、tests 和 dist 已冻结交付**，由 Codex 与独立编译的 runtime-r43 逐个文件比对。
- **真实定点复测（Codex，`docs/r43-interaction-retest-2026-10-19.md`）**：
  - 走正常的 SessionRunner，身份和出口核验通过，图文由 AI 判图；
  - 搜索结果帖 DYoNgpWpMc2 被判为 matched，点赞尝试 1、确认 1，收藏确认 1，没有受限；
  - 当天点赞 0→1，收藏 0→1；关注、主页读取、采集计数都没有变化；
  - 只观察了 1 条，所以 directed=false，**不宣称养号训练成功**。
- **测试工具的遗留问题（根因未知，没有解决）**：
  - 用 node 的默认方式并行运行 `tests/*.test.ts` 时，`tests/r38-keyword-dom.test.ts` 的子进程不退出：持续 6 分钟以上，CPU 为 0，下面的 Chrome 空闲，也没有任何输出。同一文件单独运行时，3/3 项几秒内通过并正常退出；串行全量时也正常通过。
  - 更早还有两次并行或多文件运行留下了进程，十几个小时都没退出（其中一次 R39 运行中 `r35-seed-dom` 挂了约 15.3 小时），已经按 PID 核对确认是本会话启动的、只用内存数据库和本地 Chrome，然后结束了它们。
  - 那次卡住的现场在我看到"保留诊断"的要求之前就已经结束，所以现在**只能确定现象，不能确定原因**。在查明之前，正式全量以串行的 `check.mjs` 为准。

## R44：读参考主页后不改绑主题不兼容的账号；读参考主页遵守每天主页读取上限

背景是 `docs/r44-beauty-page-test-2026-10-20.md`（美妆参考主页的页面验收）。本次修改了产品源码，**没有改动正在运行的 runtime-r43**。

### 1. `applySeeds` 不再改绑主题不兼容的账号（`server/services/runs.service.ts`）

- **原来的问题**：读完参考主页得到主题后，代码会把本任务里的**所有**账号直接改成新主题。如果任务先用需求描述分配了已绑定数码主题的号，而参考主页的主题是美妆，这个数码号就会被改绑。
- **现在按账号分情况处理**：
  - 没有绑定主题 → 绑定为参考主页主题；
  - **本任务自己的临时绑定（有正向归属证据）** → 改为新主题，清空关键词计划，**即使主题大类不同也改**（这个号只是为本任务准备的）。判定依据是新增字段 `accounts.topic_run_id`：本任务在 `setProfile` 或 `acquire` 中**把空主题绑定上去时**写入任务 ID，并且只在 `topic IS NULL` 时写入，不会覆盖别人的绑定。三条必须同时满足：
    - `topic_run_id` 等于本任务；
    - 主题仍然逐字段等于本任务之前的主题（逐字段比较，因为 jsonb 不保留字段顺序）；
    - 没有其他未结束的任务在使用这个号。
  - 已有的老账号 `topic_run_id` 为空，**永远不会被推断为临时绑定**。
  - 已经绑定了兼容主题、但没有本任务的归属证据 → 留在本任务，**不改**它的主题和计划；
  - **主题不兼容**（主题 ID 不同，或被它自己的排除项排除）→ **不改绑**：主题、关键词计划、代理、比特环境都原样保留，账号移出本任务；只取消**本任务**给它排的、还没开始的任务；其他任务的任务和正在运行的任务都不动；写一条 warn 事件。如果剩下的账号不够，任务转回"分配账号"，重新分配兼容的账号。
- `prepare()` 中，`seedStep` 如果因为移出账号把任务转回了"分配账号"，这一轮就立即结束，不会再用已经移出的账号进入采集。

- 数据库迁移：`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS topic_run_id uuid`，已有的行保持 NULL，不改任何数据。

### 2. 读参考主页遵守每天的主页读取上限（`seedReader`、`seedStep` 和 `seedRead` 处理函数）

- **选读取账号**：账号要已登录、不在冷却、当天没有受限，并且**当天剩余的主页读取额度足够读完全部参考主页**（这个额度与核验共用 `VERIFY_DAILY_PROFILE_LIMIT`）。优先用本任务自己的账号，其次用其他账号。都不够时返回明确的等待原因，不借号：
  - 规划阶段 → 先用需求描述生成主题，参考主页标为待读，消息里写明"额度不足"，在读完之前不开始采集；
  - `seedStep` → 返回同样的等待说明。
- **`seedRead`**：
  - 开始前检查剩余额度是否够读完全部参考主页，不够就报 `seed_read_budget`，一个都不读；
  - 每次读取前再检查一次；**每读完一个主页就立刻计数 1 次**（原来是全部读完才一起计数，中途中断就会少计）；
  - 只有全部读完才写入 `seed_evidence`。额度中途用完、遇到限制、或连接中断时都不写，读了一半的证据不会被当成完整证据；已经完成的真实读取次数照常保留。
- `seed_read_budget` 这类因额度不足的失败，**不计入**"读取连续失败两次就改用需求描述"的次数。
- 登录、出口、身份等保护都没有为测试放宽。

### 3. 回归（`tests/r44-seeds-binding.test.ts`，12 项，内存数据库，AI 和浏览器用替身）

- 数码号所在的任务读出美妆参考主页：数码号不被改绑，主题、计划、代理、比特环境都不变，被移出任务；本任务排队中的任务被取消；任务转回"分配账号"，并重新分配到一个没有主题的号（绑定为美妆），数码号仍是数码。
- 被移出的账号在其他任务里排队的任务不会被取消。
- 兼容的情况：未绑定的号被绑定；本任务需求描述打上的同主题号被改为新主题（计划清空）；别处绑定的兼容号保持不变；没有移出事件。
- 同一主题但被账号自己的排除项排除 → 移出，不改绑。
- 选读取账号的边界：剩余 5 次（等于参考主页数）够用，剩余 4 次不够；当天受限的号跳过。
- 没有额度足够的号时：不排读取任务，参考主页标为待读，写明额度不足的事件，`seedStep` 返回等待说明。
- 两次 `seed_read_budget` 失败不会导致放弃参考主页。
- `seedRead`：5 个全部读完 → 计数 5，写入证据；额度不够 → 一个不读、不计数、不写证据；第 3 个主页时连接中断 → 前 2 次计数保留，不写证据；第 4 个主页时遇到限制 → 照常抛出，计数 3，不写证据；读的过程中其他任务用掉了额度 → 第 4 个读之前停下，计数不超过上限，不写证据。
- 新增：按归属证据判定：
  - 本任务通过真实的 `setProfile` 把空主题绑定上去（会写入 `topic_run_id`）→ 读出参考主页后改为 beauty；
  - **审查给出的反例**：主题内容恰好等于本任务之前的主题，没有任何历史任务（只建过环境、登录过），但没有归属证据 → 移出，主题和计划都不改；
  - 由更早的另一个任务绑定 → 移出；
  - 本任务绑定、但被其他未结束的任务使用 → 移出。
- 新增：`acquire` 只在绑定空主题时记录归属；已经绑定兼容主题的号，归属不变，主题也不改。
- 兼容用例中补充了"内容相同、但没有归属证据"的号 → 保持原样。数码号用例**不再**给账号补历史任务，完全依靠"没有归属证据"判定为移出。
- **第一次串行全量的失败（已修正）**：`check.mjs --no-build` 第一次跑是 313 项里 312 项通过，失败的是 `seeds-flow` 中"有参考主页、但没有已登录账号"那一项。原因是我最初的规则太严：需求描述先给一个全新的号临时绑定 lifestyle_daily，读出参考主页是数码后，这个号会被移出任务，结果刚准备好的号被浪费掉。这在真实流程里同样是错的（例如借来的号额度不够、任务先按需求描述准备 tam 时）。我一度改成"主题内容相同，并且只为本任务干过活"的推断规则，审查指出这仍然无法证明是本任务绑定的（反例：早已绑定、但没有历史任务的老号）。最终改为上面的**正向归属证据**（`topic_run_id`），`seeds-flow` 那条旧断言是通过真实的绑定路径满足的，不是靠漏洞。`seeds-flow` 和 R44 回归合计 18/18 通过。
- **反向验证**（另一项）：去掉 `topic_run_id` 检查、只比较主题内容时，反例那项测试失败（老号被留在任务里并改绑）；之后已恢复。
- **反向验证**：把冲突账号的处理临时改回"直接改绑"，第一项测试失败（数码号变成了 beauty、计划被清空）；之后已恢复。

### 4. R44 页面实测现状（Codex 记录，供交付参考；本次修复不涉及这部分）

- 美东时间 00:37，从系统账号页手动触发 tam 的首次登录，88 代理的出口核验通过。00:40:26 返回 `login_information_rejected` → `ip_network_review`，**只提交了一次密码**。系统保留了这个账号和代理，任务转为"补充账号"；但目前**没有空闲的 US 代理**，停在需要人工处理。美妆的养号和采集都还没开始，结果为 0/1。
- 服务器只读 curl（使用现有 profile 配置）：
  - 代理 140：ipinfo 和 Instagram 公开 GET 都是 SOCKS5 握手失败（curl 97，HTTP 000）；
  - 代理 88：ipinfo 返回 200 且出口正确，Instagram 公开 GET 返回 200。
- **只能确认两条代理的连通性不同，不能据此断定 88 登录被拒的根因是 IP 还是密码。** 证据：`.local-review/r44-proxy-readonly.json`、`.local-review/r44-ui-login-result.json`。
- 后续需要用户提供可用的代理，或者近期登录成功过的账号。

### 5. 测试夹具会访问真实网络：r29 的 302 重定向（已修复）

- **现象**：第三次串行全量（`r44-check3.log`）共 315 项，314 项通过，失败 1 项：`r29-profile-dom` 的 "redirected to another profile"，30 秒 TimeoutError。这个用例单独跑能通过（本机 5.5–8 秒，Codex 跑 10.55 秒）。
- **证据**：
  - Codex 在本机 Playwright 1.64 的 `coreBundle.js` 中找到实现：请求带有 `redirectedFrom` 时直接继续，不经过路由（route）；官方文档也写明 page.route 对重定向只拦截第一个 URL。
  - 我用临时诊断脚本把同一个夹具跑了 20 次：每次 17 个请求里只有 16 个经过路由，没经过的都是跳转后的 `GET https://www.instagram.com/someone_else/ (redirect)`，而最终 URL 就是这个地址。也就是说，**跳转后的页面来自真实的 Instagram**，并非本地夹具；单次耗时 4.3–12.2 秒。全量那次 30 秒超时与这次真实请求有关的可能性很大，但没有当时的现场，不能确认。诊断用的临时文件已删除。
- **修复**（只改测试，`tests/r29-profile-dom.test.ts`）：
  - 改为由本地夹具返回页面，在页面里做客户端跳转（`location.replace`），跳转后发出的是一个普通的新请求，同样由路由应答；
  - 夹具记录浏览器发出的所有请求（`context.on('request')`）和经过路由的请求，**每个用例都断言没有未经路由的请求**；
  - 跳转用例还断言：最终 URL 确实变成了 `/someone_else/`，并且跳转前后两个页面都来自 mock（`['/booredatwork/','/someone_else/']`）；
  - 原有的"跳过 `profile_identity_unconfirmed`、没有证据、没有调用 profile API"断言全部保留，没有加大超时。
- **结果**：单独连跑 3 次，每次 2.3–2.8 秒，15/15 通过。**反向验证**：把夹具临时换回 HTTP 302，新断言报告 `https://www.instagram.com/someone_else/` 未经路由，测试失败；之后已恢复。测试中已经没有其他 302 夹具。
- **迁移**（Codex 独立核对）：从冻结的 R43 内存结构执行两次新 schema，旧的主题、计划、环境、状态和计数都没有变化，`topic_run_id` 为 NULL（`.local-review/r44-migration-result.json`）。

### 6. 全量检查、构建与冻结

- **第四次串行全量**：`scripts/check.mjs --no-build` 正常退出，exit=0。三份类型检查都通过，测试 **315/315 通过**，用时 464.1 秒。日志在 Claude 临时目录的 `r44-check4.log`。
- 本轮各次全量的结果：
  - 第一次 312/313：`seeds-flow` 失败，规则过严，已修正；
  - 第二次在审查意见到达前跑的是旧规则，由我中途结束，结果不作数；
  - 第三次 314/315：r29 的 302 夹具访问了真实网络，测试已修复；
  - 第四次 315/315。
- **构建**：`tsc` 和 `vite build` 都通过。dist 中有 61 个服务端 JS，包含 `topic_run_id`（schema 和 runs.service）以及 `seed_read_budget`（handlers 和 runs.service）。
- **源码、tests 和 dist 已冻结交付。** 真实服务仍在使用 runtime-r43，没有被替换；部署时机由 Codex 决定，需要等真实任务空闲。新 schema 只增加 `topic_run_id` 这一列，已有的行保持 NULL。

## R45：首次登录被连接中断后保留"连接关闭"的分类；卡在"登录中"的号可以安全恢复；首登等待原因如实显示

### 1. 现象（Codex 页面实测；证据 `.local-review/r44-system-server-upgraded.log`、`r45-ui-kol-counters.json`、`r45-ssh-events.json`、`r45-ssh-stability.json`）

- 美妆 run b3f75339 自动选中 kol***，环境创建成功。首登任务 a3aa9949 在 05:26:19Z 开始；05:28:02.827Z CDP 的 SSH 隧道（remote 56631）意外退出，退出码 255，已存活 68,869 ms；**3 ms 后**任务以 `page_changed` 失败（errorName Error），而没有归为 `transport_closed`。
- 账号一直停在 `logging_in`：编排器只会给 `provisioned` 状态的号排首登，账号页的"登录"按钮也只对 provisioned/warming/ready 开放，所以既没有自动重试，也没法人工重试。任务页面一直显示"等待 9–23 点首登"。实际计数：logins=0（**密码没有提交**），sessions=1。
- SSH 方面：Windows 在这段时间内只有一条 05:26:45 的密钥认证事件；后来用相同参数做的 90 秒隧道正常；SSH 配置里没有 ProxyCommand/ControlMaster，keepalive 15/3 一致。**SSH 断开的根因仍然未知**，本轮不改全局 Surge/SSH 设置，也不换 IP。

### 2. 修复：分类在各层保留下来

- `Human.pageCall`：遇到 "Target page, context or browser has been closed"、"Target closed"、"Browser has been closed" 这类错误（`isTargetClosed`）时**原样抛出**，不再转成 `page_changed`；导航导致的上下文销毁、frame 分离仍然是 `page_changed`，超时或控件消失仍然是 `control_detached`。正则从 `Target (?:page|frame).*closed` 收窄为 `Target frame.*closed`。
- `loginWithPassword` 和 `continueFromTotpPage`：关闭类错误原样抛出，不再包装成 `login_step_failed`；其他意外错误仍包装为 `login_step_failed`，只带阶段名和错误名。
- `SessionRunner.run` 兜底：如果抛出的是操作类错误码（`page_changed`、`page_changed_before_click`、`control_detached`、`control_hidden`、`control_offscreen`、`page_obstructed`、`ambiguous_control`、`login_step_failed`、`login_form_unavailable`），**并且连接诊断确实观察到了关闭信号**（SSH 隧道自己退出、CDP 断开、上下文或页面关闭），就改判为 `transport_closed` 或 `browser_target_closed`，原错误码放在 `details.originalCode`，并写一条脱敏的 `session_target_closed` 日志（各信号的时间、判定结论、阶段名）。**没有观察到关闭信号的普通导航错误保持原来的错误码**。限制（RestrictionError）不受影响。
- `ConnectionWatch.settled()` 原来按 `Date.now()` 计时等待最多 1 秒，现在改为按循环次数计（10 × 100 ms），在时钟被冻结的测试环境里也不会一直等下去；行为不变。

### 3. 修复：首登被中断后的安全状态

- **新的中断（SessionRunner）**：首登以异常结束（不是限制），账号仍是 `logging_in`，并且**所有天合计**提交过 0 次密码、0 次验证码、没有待续的 2FA → 恢复为 `provisioned`（待首登），`status_reason=login_interrupted_before_submit:<最终错误码>`，写一条 warn 事件。只要提交过密码或验证码、或者有待续的 2FA，就**保持原状**，写明"结果不明确，不自动重复提交，需人工核对"。
- **已经卡住的号（例如 kol***，在旧的 runtime-r44 中失败）**：新增共用模块 `server/services/first-login-recovery.ts`，严格校验以下全部条件：从未登录成功；状态为 `logging_in`；没有排队或运行中的任务；**最近一次登录任务是失败结束**；所有天合计 logins=0、totp_submits=0；没有待续的 2FA；当天没有受限。全部满足才恢复，且**只改账号状态**：代理、环境、计数、原来那条失败任务的记录都不动，也不输入密码。恢复后会在所有列着这个号、还没结束的任务里写审计事件（执行者、最近一次登录任务、错误码、`submitted:false`）。有两个入口：
  - **账号页按钮"恢复待首登"**（`POST /api/admin/accounts/:id/recover_first_login`），会二次确认；不满足条件时返回 409 `first_login_not_recoverable` 并说明原因；
  - **编排器自动恢复**：`prepare()` 发现符合条件的号时执行同样的恢复，写同样的审计（执行者为 orchestrator）。之后登录仍按原规则：上次失败满 6 小时并且在代理时区的 9–23 点才自动排登录；人工可以随时从账号页发起。
- **任务页面的消息**（`firstLoginWait`）：不再统一显示"等待 9–23 点"，而是写明每个号的实际情况：首登已排队或进行中；停在"登录中"并且需要人工核对（附原因）；正在等代理时区（写出时区）的 9–23 点；今天已经提交过密码；上次失败的错误码以及几点后自动重试，同时提示可以人工重试。消息里只用绝对时间，不写倒计时，反复推进时消息不变，也不会重复写事件。

### 4. 现状如何恢复（部署新版本后，在页面上操作）

1. 部署本版本后，编排器下一次推进 run b3f75339 时，kol*** 如果满足全部条件（没有任务在跑、a3aa9949 是失败结束、所有天 logins/totp_submits 都是 0、没有待续 2FA、今天没受限），会**自动**恢复为"待首登"，并在任务时间线中留下审计事件；也可以在账号页手动点"恢复待首登"。
2. 任务消息会显示"上次首登失败（page_changed），<失败时间+6 小时> 后自动重试；也可在账号页人工重试"。
3. 想立刻复测，就在账号页对 kol*** 点"登录"，系统会正常发起首登。仍然是每天最多提交一次密码，guardian、出口核验、2FA 规则都不变。
4. 如果复测中再次出现连接中断：在提交密码之前 → 任务失败会归为 `transport_closed`，账号自动回到"待首登"；在提交密码之后 → 账号保持"登录中"，事件写明"需人工核对"，不会自动重复提交。

### 5. 测试

- `tests/login-polling.test.ts` 新增 5 项（真实的 SessionRunner、login、Human 链路，配合浏览器替身和冻结的时钟）：
  1. 输入用户名时目标关闭，同时 SSH 隧道已经自己退出 → `transport_closed`（判定为 ssh_tunnel_down），提交 0 次，账号回到 provisioned，代理和环境保留；
  2. 检查用户名字段时目标关闭，但没有其他关闭信号 → `browser_target_closed`，不是 `page_changed`，也不是 `login_step_failed`；
  3. 普通导航（"Execution context was destroyed"）：没有关闭信号时仍是 `page_changed`；SSH 隧道已断开时是 `transport_closed`，`originalCode` 为 page_changed；
  4. 提交密码之后连接关闭 → `transport_closed`，logins=1，账号保持 `logging_in`；当天再次登录在输入任何内容之前就被 `login_submitted_today` 拒绝；
  5. 首登过程中遇到真实的限制 → 仍是 RestrictionError，不会恢复为待首登。
- 新增 `tests/r45-first-login.test.ts`，6 项：
  1. 管理员恢复：校验通过 → provisioned；代理、环境、host、主题、计数、失败任务记录都不变；有审计；不排任何任务；之后可以正常点"登录"；
  2. 受保护的情况：提交过密码、提交过验证码、有待续 2FA、今天受限、有任务在跑、最近一次登录不是失败、已经登录过 → 一律拒绝，状态保持 `logging_in`；
  3. 编排器在 9–23 点内自动恢复并写一次审计；6 小时内不自动登录；消息写明重试时间、不提"9–23"；再次推进时消息不变，也不重复审计；
  4. 失败超过 6 小时并且在时段内 → 正常排登录；不在时段内时也会恢复，消息写出代理时区；
  5. 提交过密码的号：不恢复、不排任务，消息写明需人工核对；
  6. `pageCall`：三种关闭类错误原样抛出；导航和 frame 分离 → page_changed；超时和控件不在 DOM → control_detached；我们自己的 AppError 原样抛出。
- **反向验证**：
  - 把 `pageCall` 的两处修改（`isTargetClosed` 判断和收窄的正则）都还原成旧代码 → pageCall 测试失败；
  - 去掉 `loginWithPassword` 和 `continueFromTotpPage` 中的 `isTargetClosed` 判断 → login 包装那项测试失败；
  - 之后都已恢复。
  - 我第一次只还原了 `pageCall` 的一处修改，测试仍然通过（因为收窄的正则单独也能修好这个问题）；login-polling 中原名为 "Human.pageCall" 的那一项实际验证的是 login 这一层，已经改名为 "R45 login wrapper"。

### 6. 更正："release_review 缺少 return"是误报；改为加审计并补回归

- **更正**：我在上一版报告中说 `case 'release_review'` 末尾缺少 `return`、会落进 `case 'login'` 并自动排登录。**这是错的**：这一行末尾本来就有 `return {ok:true};`。我当时用 `cut -c1-260` 截断了输出，没有看到行尾，就下了结论。解除排查从来没有自动排过登录，原来的测试（login-polling 中"同一天解除排查后，登录仍在输入前被拒"）也一直是对的。
- 按用户要求，仍然加强并锁定这一行为（`server/services/accounts.service.ts`）：`release_review` 只把状态恢复为 `status_before_cooling`（默认 provisioned），清空 `status_before_cooling`，并在所有列着这个号、还没结束的任务里**写一条审计事件**（执行者 admin，状态从哪里恢复到哪里，原因；"未排登录、未提交密码"）。不建任何任务，计数不变，同一天仍只允许提交一次。动作名沿用页面正在使用的 `release_review`（按钮"排查完成"）。
- 回归核验（`tests/r45-first-login.test.ts` 第 7 项，真实的 `AccountsService.action`；**这是对已有行为的回归核验，不是修复了一个已证实的 fallthrough**）：状态从 ip_network_review 恢复为 provisioned，`status_reason=admin_release_review`；**jobs 表中没有新增任何任务**；计数不变；**代理绑定、比特环境、host 不变，代理行本身（仍绑定该账号、未标记 burned）也不变**；有审计；第二次调用返回 `not_in_review`；之后**显式**调用 `login` 才会生成一个排队中的 login 任务。Codex 也独立核对过：runtime-r44 编译产物 `accounts.service.js` 第 81–85 行就已有 `return {ok:true}`。
- 另外说明：R45 早先那次串行全量（`r45-check.log`）只记录到三份类型检查通过，测试还没跑完就因 Claude Code 进程退出而中断。原因是我结束旧 check 进程时，误把它的父进程（Claude Code 自身）也一起结束了，导致会话以 143 退出。之后只按逐个核对过的具体 PID 结束进程，不再结束父进程。那次运行**不计为**全量结果。随后的 `r45-check2.log` 是我为了补代理断言而主动结束的（exit=143，按 PID 只结束了 check.mjs 及其子进程），同样**不计为**结果；正式结果见 `r45-check3.log`。

### 7. 全量检查、构建与冻结

- `r45-check3.log`：正常结束，**exit=1，327 项通过 326 项，失败 1 项**：`login-polling` 的"提交后出现异常，logins 仍为 1"。这项测试的夹具在提交密码后抛出的，正好是关闭类文本 "Target page, context or browser has been closed"，却仍然期望 `login_step_failed`，与 R45 的设计目标（关闭类错误一路保留到 SessionRunner）冲突。**只修改了测试**：
  - 关闭类错误单独作为一个用例，期望 `browser_target_closed`；
  - 真正的通用错误（`Protocol error: unexpected response`）单独作为一个用例，期望 `login_step_failed`，并且消息中不含原始错误文本；
  - 业务 429 用例保持不变；
  - 三个用例都断言：提交 1 次、logins=1、当天第二次登录在任何输入之前就被 `login_submitted_today` 拒绝（没有输入、提交 0 次）。
  - 修改后 `login-polling` 全文件 51/51 通过，`r45-first-login` 7/7 通过。
- **构建**（产品源码自 check3 以来没有改动）：`tsc` 和 `vite build` 都通过。dist 中有 62 个服务端 JS，包含 `first-login-recovery.js`、sessions 中的 `CLOSURE_MASKABLE`、accounts 中的 `recover_first_login`，以及网页上的"恢复待首登"按钮。**源码、tests 和 dist 冻结。**
- **修正后的最终串行全量**（`r45-check4.log`，与 Codex 的页面实测同时运行）：`scripts/check.mjs --no-build` 正常退出，**exit=0**。三份类型检查都通过，测试 **327/327 通过**，0 失败，用时 483.7 秒。运行期间产品源码、tests 和 dist 都没有改动，所以这个结果对应的就是已经部署的冻结版本。

### 8. R45 部署后的真实页面验证（Codex 记录）

- 冻结的 126 个文件已部署到 3101，62 个服务端 JS 与独立编译的结果完全一致。
- 页面上看到：kol*** **自动恢复为"待首登"**，原来那条失败任务（a3aa9949）保留，任务页显示的等待原因正确。
- 在账号页点了**一次**"登录"，生成新任务 1ec694f1；复用了原来的比特环境（c423…，reused=true），这次 SSH 没有断开。06:02:38Z 的真实结果是 `login_information_rejected` → `ip_network_review`。页面计数：sessions 2、logins 1，其余都为 0。没有进入 2FA，也没有采集。38 代理的出口核验是通过的。
- **原因未知**：不能据此断定是密码错误，也不能断定是 IP 有问题。按规则，账号和代理保留，不自动重新提交，等待人工排查；目前没有解除排查、没有改数据、没有换代理，也没有排任何真实任务。下一步需要用户提供一个近期手工登录成功过、还没绑定主题（或绑定的是数码主题）的库存账号。

## R46：管理台"换号重试"（只限从未登录成功的账号；预检 → 确认；关闭源环境后才转移代理；建好环境后等人工登录）

依据 `.local-review/r46-claude-request.txt`。用户在本轮明确指定从 joeet_bathanei / sehilsverma98 / rk_oahul_03 / lostinmountpinxs.ig 中选一个号，接管美妆 run b3f75339，继续使用 38 代理，优先 los，保留已经在养数码号的 seh。这个业务操作由 Codex 通过 ego 页面执行；我没有用脚本改真实数据库，也没有排任何任务。

### 1. 入口

- 任务详情页新增"换号重试"按钮（任务未结束时可见）。流程是：选择源账号（本任务的号）→ 选择目标账号（只列出从未登录成功、且不在本任务里的号，显示状态、时区和原主题）→ "预检" → 由服务端返回检查结果和变更后果并显示 → **只有预检通过才能点"确认换号"**。
- 接口：`POST /api/admin/runs/:id/replace-account/preview`（只读）和 `POST /api/admin/runs/:id/replace-account`（必须带 `confirm:true`）。服务实现在 `server/services/account-replacement.service.ts`。

### 2. 服务端检查（预检时和执行时各做一次，执行时在事务里对任务、两个账号和代理加 `FOR UPDATE` 锁）

- 任务未结束，并且已有主题画像；源账号在本任务里；目标账号不在本任务里，也不在其他未结束的任务里；源账号和目标账号不是同一个。
- 源账号：从未登录成功；绑定着代理；该代理确实属于它、状态为 bound、国家与任务一致。
- 目标账号：从未登录成功（所以 seh 被排除）；状态属于 new / provisioned / ip_network_review / credential_rejected / proxy_lost / proxy_expired 之一（不能是 retired 或在用状态）；没有绑定其他代理；没有开始养号；所有天合计的养号、采集、点赞、关注、收藏次数都为 0；在**新代理时区的今天**没有提交过密码或验证码；任何一天都没有待续的 2FA；今天没有受限；不在冷却中。
- 两个账号都没有排队或运行中的任务。
- 任何一项不通过 → 返回 409 `replacement_refused`，列出全部不通过的原因；**不关闭任何环境，也不改任何数据**。

### 3. 执行顺序

1. 先把全部检查做完；
2. **在动任何数据之前**，通过比特浏览器关闭源账号的环境，避免两个号同时用同一个代理。关闭失败 → 返回 `source_close_failed`，什么都不改；
3. 在一个事务里加锁、重新检查一遍，然后：
   - 往 `account_history` 写入两份快照（源账号和目标账号原来的状态、原因、代理、比特环境、host、时区、语言、主题、计划、`topic_run_id`；**不含凭据和会话**）；
   - 源账号（kol）：只解除代理绑定，状态（ip_network_review）、原因、计数、环境记录都保留；
   - 代理：`account_id` 改为目标账号（一个代理只绑一个号）；代理本身的时区、语言、出口都不改；
   - 目标账号：旧环境引用存档后清空；时区和语言按代理设置；状态改为 `new`（`status_reason=admin_reassign`）；主题改为本任务画像，`topic_run_id` 记为本任务，计划清空；设置 `login_hold`；
   - 任务：账号列表中用目标账号替换源账号，状态回到 provisioning；写一条 warn 审计事件（来源、目标、代理、旧主题和新主题、旧环境、源环境已关闭、历史记录 ID）。
- 凭据、计数、历史任务（包括 kol 那条失败的登录）都不改；不删除账号，不改密码，不伪造成功，**不提交密码**。

### 4. 只建环境、不自动登录（`login_hold`）

- 编排器照常给目标账号建环境（provision 使用已转过来的代理，按代理时区新建比特环境）。环境建好后，**只要账号带有 `login_hold`，就不会自动排登录，在 9–23 点内也一样**。任务消息显示"换号后等待人工在账号页点'登录'（不自动提交密码）"，账号列表显示"等待人工登录"标签。
- 只有在账号页人工点"登录"才会排登录任务。**首次登录成功后**，`finishLogin` 清除 `login_hold`，任务照常继续；登录失败时 hold 保留。

### 5. 回归

- `tests/r46-replace-account.test.ts`，6 项（内存数据库，真实的服务和编排器，比特关闭用记录型替身），场景按实际情况搭建：kol 在待排查、38 在洛杉矶时区、今天已提交 1 次；los 是 credential_rejected、芝加哥时区、10-18 提交过 1 次；seh 已登录、养过号；joe 在待排查、纽约时区：
  1. 预检（只读）：los 通过，后果列出，数据没有任何变化，没有关闭环境；
  2. 执行 kol → los：关闭发生在任何修改之前（关闭那一刻 kol 仍绑着 38）；代理转给 los；kol 保持待排查并保留环境记录；los 时区改为洛杉矶、主题改为 beauty、`topic_run_id` 为本任务、计划清空、带 hold；凭据不变；**所有账号的计数、所有任务记录、代理的元数据都不变**；seh 和 joe 的整行数据都不变；历史快照有 2 条且不含凭据；任务账号改为 [los]、状态为 provisioning；有审计事件；
  3. 编排器（代理时区在 9–23 点内）：只排了 provision；环境建好后推进 3 次都没有排登录；消息为等待人工；人工点"登录"后才排出 login 任务；
  4. 12 种拒绝情况（seh 已登录、目标在另一个任务里、源或目标有排队任务、新代理时区今天已提交密码或验证码、2FA 待续、今天受限、冷却中、有养号记录、已停用、源账号登录过），外加"同一个号"、"源账号不属于该任务"、缺少确认：都准确拒绝，**数据完全不变，也没有关闭环境**；
  5. 关闭源环境失败 → 不解绑、不做任何修改；
  6. joe 作为备选也能通过（按真实历史重新核对过）。
- `tests/login-polling.test.ts` 新增 1 项：首次登录成功后清除 `login_hold`；登录失败时保留。
- **反向验证**：去掉编排器对 `login_hold` 的判断后，第 3 项失败（会自动排登录）；之后已恢复。
- 迁移：新增 `accounts.login_hold` 列和 `account_history` 表，已有数据不变。
- 三份类型检查都通过；构建通过，dist 中有 63 个服务端 JS（新增 `account-replacement.service.js`），网页中有"换号重试"。串行全量（`r46-check.log`）正在和 Codex 的页面实测同时运行，结果出来后补记。

### 6. 审查修正：真实任务的 `account_ids` 已经为空

- **问题（Codex 审查发现）**：kol 进入 ip_network_review 后，`prepare()` 已经把它移出了任务，真实 run b3f75339 的 `account_ids=[]`。旧实现有两个问题：
  - 源账号下拉用的是 `data.accounts`，列表为空，没有可选项；服务端的 `ids.includes(from)` 会**永远拒绝**；
  - 执行时用 `map` 替换空数组，结果仍是空数组，目标账号不会进入任务。
- **修正**：
  - **源账号要有正向关联证据**：要么在任务当前的 `account_ids` 里，要么在 jobs 中有 `run_id` 为本任务、`account_id` 为它的任务记录。真实情况下，kol 的首登任务 a3aa9949 就是 prepare 为本任务排的。不满足 → "源账号与该任务没有关联证据"。代理归属仍然单独校验：代理行的 `account_id` 必须是源账号，状态为 bound。
  - **新增 `GET /api/admin/runs/:id/replace-account/sources`**：列出满足证据的账号，附带证据说明（"在任务账号列表中"或"有该任务的任务记录 N 条（最近 xxxxxxxx）"）。从未登录成功并且绑着代理的才可选，其余显示为不可选并注明原因。页面的源账号下拉改用这个接口。
  - **执行时**：`account_ids` 先去掉源账号（如果还在）和目标账号，再追加目标账号。真实情况下结果就是 `[目标账号]`。
- **回归**（`tests/r46-replace-account.test.ts` 新增 3 项，共 9 项）：
  1. **真实空列表**：候选源只有 kol（seh、joe、los 都没有本任务的证据），证据是"有该任务的任务记录 1 条（最近 <kol 的首登任务>）"；预检通过；执行后 `account_ids=[los]`、状态为 provisioning，代理转给 los，kol 的环境先被关闭；
  2. 绑着代理、但与本任务没有任何关联证据的账号（只有**其他任务**的任务记录）：不出现在候选源中；预检和执行都以"没有关联证据"拒绝，数据不变，也没有关闭环境；
  3. 有任务证据、但代理行已经不属于 kol：以"代理当前不属于源账号"拒绝，数据不变，也没有关闭环境。
  - 原来"源账号不属于该任务"的断言改为新的提示文案。
  - **反向验证**：把账号列表的计算改回 `map` 替换后，第 1 项失败；之后已恢复。
- 另外两条审查点（`login_hold` 防止 9–23 点内自动登录、目标账号不能在其他未结束任务中）在上一版已经实现，并有回归和反向验证（第 3、4 项）。
- **审查补充的反向验证**（每项改回后都已恢复，并用 cmp 确认和改回前完全一致）：`diagName` 改回原样输出名字 → 第 7 项失败；`diagPhase` 改成接受任意字符串 → 第 7 项失败；去掉 start=collect 的 `!jobId → account_busy` → 第 8 项失败。
- **Codex 独立针对性日志 `.local-review/r49-targeted-independent.log`（7/8，canary 得到 `sheet_error:CANARY_SECRET_9f3b`）不是最终结果**：这份日志写于 08:16:23Z，正好在上面第一项反向验证期间，当时 `errors.ts` 被故意改成原样输出名字；08:16:24Z 已恢复。最终源码以之后的冻结版本为准。
- 三份类型检查都通过（exit 0）；在最终源码上重新构建通过（exit 0，`dist/server/core/errors.js` 含 `UnexpectedError`，controllers 含 `collect-resume/preview`，网页上有"从采集断点恢复"）。
- 08:12Z 启动的 `r49-check.log` 早于 08:14Z 的审查修改，已经停止，**不是最终源码的全量结果**；最终串行全量见 `r49b-check.log`（scratchpad）：**367/367 通过，0 失败，exit 0**；跑完后再核对，9 个 R49 文件和 dist 整体的 SHA-256 与冻结时一致（dist 汇总哈希前 12 位 4a1867271275）。
- 7311db6c 在 08:04:54Z 结束，复用期限到大约 10:04:54Z（以服务端的 `expiresAt` 为准）。源码、测试和 dist 已冻结，交给 Codex 部署后在页面上操作"从采集断点恢复"。业务是否成功以页面最终推荐为准。

## R50：页面"补判超额未判断候选"（复用 R37 重判，一批 24）

依据 `.local-review/r50-strategy-review.txt`、`.local-review/r49-ui-all-candidate-stages.json` 和 `.local-review/r50-review.txt`。

### 0. 判断（纠正上一轮）

上一轮我根据"61 条文案里简单美妆正则只命中 1 条"，判断判图额度不是瓶颈。这个判断**不对**：真实 UI 逐页核对 116 位候选，结果是 feed_rejected 41、rule_rejected 7、核验拒绝 3、feed_unknown 65。其中 **61 位是"超过本次 AI 判图额度，未判断"**，另外 4 位是 `feed_response_rejected`。文案正则不能代替图文判断，所以先把这 61 位补判完，是当前信息增益最大、而且不需要任何 Instagram 采集或互动的一步。补判结果不代表兴趣画像已经改变，也不承诺一定有合格结果。

### 1. 实现（服务端已有的 `rejudgeFeedQuota`，没有另造旁路）

- **预检** `POST /runs/:id/rejudge-feed/preview`：显示账号（脱敏）、因额度未判断的 Explore 候选数、本批最多 24、之后剩余、封面链接已过期数（按链接自带的 `oe=` 判断）、其它原因未判断数（不处理）、今天的主页读取数/上限，以及后果说明。**不排任务、不写审计、不改状态。**
- **确认** `POST /runs/:id/rejudge-feed {confirm:true}`（现在必须显式确认）。确认后排一个 collect 任务，payload 为 `{rejudgeFeedQuota:true}`，并写审计；run 显示"补判已排队"。
- **三处校验一致**（预检、确认、任务启动）：
  - 账号：`checkFreshExploreAccount`——已登录、warming/ready、当前仍在任务里、不在冷却、今天没受限、没有其他任务在跑，任务也没有结束；
  - 候选：只处理 Explore 来源、原因是"超过本次 AI 判图额度"、有封面链接的行；
  - **quick 模式（审查第 1 点）**：`checkQuickRejudge` 要求最新的 quick 会话是正常 `done`。最新会话失败、取消或者根本不存在时一律拒绝：前两种情况保留"失败会话不自动继续"的规则，后一种避免补判结束后排出完整的快速会话（训练）。long 模式不变。
- **排队竞争**：`enqueue` 返回 null 时抛 `account_busy`，不写审计、不改状态。
- **执行**：沿用 R37 的重判逻辑。用已保存的封面链接和文案送图文 AI，最多 24 位；规则和阈值不变；只**原地更新**原有的行，不新增候选，也不计采集次数。封面下载失败的行记为"重判：封面下载失败"，不会被当作通过。其余未判断的行保留，可以下一批再补判。
- **之后的核验**：图片通过的行变为 `verify_pending`。最新 quick 是 done 时，`workQuick` 照原规则排 verify 任务，做严格的主页和国家核验（受每日主页读取上限约束）。补判期间，run 显示"补判已排队/进行中"。
- **页面**：任务详情页新增按钮"补判超额未判断候选"，先预检，确认后才排队。
- `MAX_FEED_CARDS=24` 移到 `collect-pipeline.ts`，数值不变。

### 2. 回归（`tests/r50-rejudge-page.test.ts`，6 项）

1. `coverLinkExpired`：只有能解析、而且已经过去的 `oe=` 才算过期；
2. 预检得到 30/24/6/过期 2/其它 2，不排任务、不写审计、不改状态；确认时必须带 `{confirm:true}`，确认后的 payload、审计和状态正确，计数不变；
3. 预检和确认的拒绝一致：账号不在任务里、冷却、今天受限、有其他任务、没有可补判的行、任务已结束、**最新 quick 失败（transport_closed / internal_error）、被取消、存在更新的失败 quick、根本没有 quick**。每种情况都不排任何类型的任务（包括 quick/训练），不写审计，不改状态；
4. `enqueue` 返回 null → `account_busy`，不写审计、不改状态；
5. 任务启动时再校验一次：确认之后账号进入冷却，或者最新 quick 被取消 → `rejudge_refused`，一张都不判。正常时一批最多 24 位，只处理 Explore；reels 行、没有封面的行、`feed_response_rejected` 行都不动；剩下 6 位留给下一批；封面链接过期的行记为"封面下载失败"；图片通过的行变为 verify_pending；不新增候选，也不计采集次数。封面替身用 `coverLinkExpired` 判断是否过期（审查第 2 点：不再比较当前秒的字符串）；
6. 补判排队时 run 显示"补判已排队"；补判结束后，已有的 verify 任务继续核验图片通过的行。

- **反向验证**（每项改回后都已恢复，并用 cmp 确认）：去掉启动时的再校验 → 第 5 项失败；去掉 `!jobId → account_busy` → 第 4 项失败；去掉账号校验 → 第 3 项失败；去掉预检/确认里的 `checkQuickRejudge` → 第 3 项失败；去掉启动时的 `checkQuickRejudge` → 第 5 项失败。
- 相关测试 r37/r39/r40/r49/r50 共 28 项全部通过（审查修改之前）。
- 三份类型检查都通过（exit 0）；构建通过（exit 0，63 个服务端 JS；controllers 含 `rejudge-feed/preview`，网页上有"补判超额未判断候选"）。串行全量 `r50-check.log`（scratchpad，包含审查修改后的最终源码）：**373/373 通过，0 失败，exit 0**；跑完后核对，7 个 R50 文件和 dist 整体的 SHA-256 与冻结时一致（dist 前 12 位 757c132a13d8）。已冻结，交给 Codex 独立复测和部署；业务是否成功以页面最终推荐为准。

## R51：策略判断（不做"只看参考主页 + 补关注 rose"的试验）与核验状态文字

依据 `.local-review/r51-strategy-and-status.txt`、`.local-review/r50-ui-verify-queue.json` 和 `docs/r50-quota-rejudge-page-test-2026-10-20.md`。

### 1. 判断：只看参考主页 + 补关注 rose 的试验，信息增益不足，**不实现**

- **已确认的数据**：两次 Explore 一共 116 位候选。AI 已经判断了 112 位，图片通过的只有 4 位，严格核验后 4 位全部不在美国（UK 1、India 3），还有 4 位是 `feed_response_rejected`。这 4 位候选来自两次 Explore：一次是在参考主页观看 + 4 个关注之后**约 21 分钟**（R47：最后一个参考主页 06:53:29Z，首次新采集 07:14:51Z；R52 更正，原文"约 1–2 小时"有误），一次是在 17 分钟定向训练 + 点赞 3、收藏 4 之后约 1 分钟（R48），两次都没有向美国美妆偏移。
- **提议的试验只多了很小的增量**：参考主页的被动观看已经做过一次，这次只多 1 个关注（rose），而且同样是在"做完立刻采集"。这和前两次是同类信号，也是同样的极短间隔；结果大概率还是不合格，而且即使不合格，也区分不了"信号不够"和"还没生效"。所以对后续决定几乎没有新信息，不值得为它新建页面模式。
- **真正还没测过的变量是时间间隔**：目前任何一次 Explore 读取，距离上一次定向动作都不超过约 21 分钟。如果继续用 los，唯一还有信息增益的一步，是在最后一次定向动作之后隔较长时间（12–24 小时只是一个**可以测试的等待窗口假设**，不是已经验证的必需下限）（最好是 LA 的下一天），**先**做一次不训练、不互动的空查询 Explore 采集，再严格核验。时间大约 10–15 分钟。如果仍然以印度内容为主，就可以把 los 的历史画像当作外部限制，停止在 los 上投入。现有入口做不到这一步（直接采集需要 2 小时内、看全所有参考主页的来源任务），需要一个最小的"延时重采样"入口；**等用户确认后再做**。
- **4 位响应未采用的候选**：只做一次 AI 重判的预期收益接近 0（图片通过率约 4/112，而且全部不在美国），所以暂时不做；如果用户要求完整处理，再按"同一份已存证据、明确操作、最多一次、严格校验"来实现。
- **外部资源（决定性的一步）**：另一个美国静态住宅代理，以及一个从未登录、最好由商家确认注册国家为美国的库存账号。现有的 38 代理绑定在已经登录的 los 上。R46 换号操作不处理曾经登录的源账号，这是**该操作的产品保护边界**，不是技术上不能顺序使用现有代理（R52 更正：见 R52 显式暂停并顺序转移代理的模式）；但代理不能并发共享。新账号有自己当天的互动额度，也没有印度历史。但即使这样，也不能保证在多少分钟内拿到合格推荐。

### 2. 状态文字修正（只改显示）

- 真实情况：08:53–08:55 本任务的 verify 任务在运行，而概述显示"快速模式：等待可用账号"。
- 修改：`workQuick` 最后那句"等待可用账号"之前，如果**本任务**有排队/运行中的 verify 任务，就显示 `verifying`："主页核验已排队/进行中：待核验 N 位（已合格 x/y）"。循环和排队逻辑没有改动，也不会新增或修改任务；账号被**其他任务**的 job 占用时，仍然显示"等待可用账号"。
- 回归 `tests/r51-verify-status.test.ts`（2 项）：本任务 verify 排队 → "已排队"，运行 → "进行中"，任务列表不变；其他任务的 job 占用 → 仍然显示"等待可用账号"，任务列表不变。
- **反向验证**：去掉这段判断后，第 1 项失败；已恢复，并用 cmp 确认。
- 三份类型检查都通过（exit 0），构建通过（exit 0，63 个服务端 JS）。串行全量 `r51-check.log`（scratchpad）：**375/375 通过，0 失败，exit 0**；跑完后核对，冻结的文件和 dist 整体（前 12 位 a2faa65d19d7）都没有变化。R51 的边界快照（源码、测试、dist 及清单）保存在 scratchpad 的 `r51-boundary/`；R52 在此之后作为新版本实现。

## R52：管理员显式模式"暂停已登录测试号并顺序转移代理"，以及按当前账号判断最新 quick

依据 `.local-review/r52-sequential-stock-trial.txt` 以及之后的三条审查补充：关闭确认、换号后 quick 阻塞、严格的 alive 响应。R51 边界保持不变：R51 全量 375/375（exit 0），快照在 scratchpad 的 `r51-boundary/`。R51 文档中 R47 的间隔已经更正为约 21 分钟，12–24 小时改为"可以测试的假设"。R46 的规则是该操作的产品保护边界，不是技术上不能转移代理。

### 1. 新模式（`server/services/account-replacement.service.ts`；R46 默认模式行为不变）

- **请求体**：`{fromAccountId,toAccountId,mode:'pause_logged_in_source',confirm:true}`。不传 `mode` 时就是 R46 默认模式，仍然拒绝曾经登录的源账号；只接受这两种模式。
- **预检、事务内复检、执行用同一套规则**：
  - **源账号**：当前在本任务的账号列表中（只有任务记录不够）；成功登录过；状态是 warming/ready（cooling、排查、登录被拒、代理异常都不行）；不在冷却中；**今天和昨天都没有触发限制**（不能借换号绕过限制或挑战）；有环境记录；不在其他未结束的任务里。
  - **代理**：确实绑定在源账号上，状态为 bound；出口已经核验；没有过期；国家与任务一致；时区有效，并且和源环境的时区一致。
  - **目标账号**：与 R46 相同——从未成功登录，没有养号或互动，代理时区的今天没有提交过密码或验证码，没有待继续的 2FA，没有冷却或限制，没有绑定其他代理，不在本任务或其他未结束的任务里。
  - **任务**：源账号、目标账号以及本任务的任何账号都没有排队或进行中的任务。
- **执行顺序**：
  1. 所有检查都通过之后，才关闭源账号的比特环境；
  2. **确认关闭**：用 `CloudPcClient.profileRunning` → `BitBrowserClient.aliveStrict` 有限次轮询（6 次，间隔 1 秒）。只有合法的"环境 ID → PID"映射中确实没有源环境，才算已关闭。比特仍然报告进程在运行，或者查询失败、返回内容不合法（null、数组、缺少 data、PID 无效 → `bit_contract_mismatch`），都记为 `source_close_unconfirmed`（alive/unknown）：不转移代理，也不改数据库。原来宽松的 `alive()` 没有改动，其他地方照常使用；
  3. 在加行锁的事务里复检，然后：
     - 源账号改为 `proxy_lost`，原因 `manual_proxy_transfer`，`proxy_id` 清空；凭据、加密会话、环境引用、主机、时区、主题、计划、登录和养号时间、计数、任务和事件都**保留**。历史记录 `paused_proxy_transferred` 只保存会话和凭据的 sha256 摘要（前 16 位），不保存密文；
     - 代理 38 改为属于目标账号，代理本身的信息不变；任何时候都只有一个账号绑定它；
     - 目标账号与 R46 相同：旧环境引用存档，按代理的 LA 时区和 en-US 新建环境，主题改为本任务主题，设置 `login_hold`；
     - 任务的 `account_ids` 改为 `[目标账号]`；写审计 `pause_source_transfer_proxy`。
- **暂停之后的源账号**：调度器和账号池都只选正常状态的账号；`sessions.run` 在打开环境之前就会拒绝没有代理或状态不允许的账号；账号页的"登录"按钮拒绝 `proxy_lost`；"恢复代理"要求账号还绑着代理，所以也会拒绝。系统不会自动重绑、首登或养号。**残留风险**：源账号的比特环境里仍然配置着代理 38，**不要在比特浏览器里手动打开它**。**恢复条件**：目标账号停止使用 38 并关闭环境之后，再做一次明确的管理员操作把 38（或另一个同时区的美国代理）绑回源账号。本版本没有一键恢复，但恢复所需的数据都还在。
- **页面**："换号重试"对话框新增模式选择（默认 / 显式暂停）。源账号的可选范围随模式变化（`eligiblePause` 要求在任务列表中、已登录、有代理）。预检会显示源账号状态变化、已登录/已养号/有加密会话（保留）、代理出口是否核验和后果说明（包括恢复条件和"新号不复用源账号证据或额度"）。

### 2. 换号后新账号的首个快速会话（审查补充）

- `workQuick` 和 R50 的 `checkQuickRejudge` 里的"最新 quick"，改为只看**任务当前账号**的 quick。原因：换号后 los 那个已经 done 的 quick 会让 Joe 登录后直接显示"未自动重复会话"，一次都没有训练就无法启动。旧的 los 任务和证据都保留，不删除。
- 同一账号的保护不变：已经完成的会话不自动重复，失败的会话不自动重跑。观看记录复用、直接采集、断点续跑这些入口本来就要求同一账号并且仍在任务列表中，所以 Joe 不能复用 los 的种子、观看或 Explore 证据；每日额度按账号计算，Joe 的额度全部是 0。

### 3. 回归（`tests/r52-pause-transfer.test.ts`，11 项）

1. 默认模式仍然拒绝已登录的源账号，不关闭、不修改；不能传未知模式；
2. 显式模式预检只读：joe 和 rk 都能通过，seh 不行；`eligiblePause` 正确；
3. los → joe：在 los 仍然绑着 38 时先关闭环境，轮询到第 3 次才确认进程退出；los 的 17 个敏感/身份字段、计数和任务都不变；38 只属于 joe，代理信息不变；joe 的状态、时区、语言、主题和登录保持正确；任务账号是 `[joe]`；历史里只有摘要，没有密文和会话值；审计正确；
4. 关闭成功但每次轮询都报告进程还在 → `alive`，正好轮询 6 次，什么都不改；
5. alive 查询失败 → `unknown`，不修改；关闭失败 → 不轮询、不修改；
6. 22 种拒绝情况在预检和执行时一致，都不关闭、不修改：今天受限、昨天受限、cooling 状态、冷却时间、IP 排查、不在任务列表、从未登录、源账号忙、目标账号忙、本任务其他账号有任务、源账号在其他任务、目标账号在其他任务、目标账号有互动、目标账号今天提交过、2FA 待继续、目标账号冷却、出口未核验、egress_mismatch、代理过期、时区不一致、没有环境记录、任务已结束；
7. 暂停之后：推进任务时不会给 los 排任务；"登录"和"恢复代理"被拒绝；los 不在账号池，也不在调度器的选择范围里；
8. **完整链路**：暂停 → 只排 provision → 环境建好后不自动登录 → 人工点"登录" → 模拟登录成功 → **joe 自己的第一个 quick 已排队**（payload 不含任何复用或跳过字段，从参考主页开始，包含训练）。在此之前 R50 补判会被拒绝（joe 还没有 quick）。joe 的额度为 0；los 的任务保留；joe 的会话完成后不会自动重复，失败后也不会重跑；
9. 从 los 的 quick 直接采集或续跑都会被拒绝（不在账号列表或不是同一账号），不会排队；
10. `aliveStrict`：空映射 → 没有进程在运行；合法的数字或数字字符串 PID 会被接受；13 种畸形响应（null、数组、ID 数组、缺少 data、字符串、数字、PID 为 null、0、负数、文本、对象、小数、true）→ `bit_contract_mismatch`；宽松的 `alive(null)` 仍然返回 `{}`（行为未改）；
11. 用真实的 `aliveStrict` 走完整个转移：null、数组、无效 PID → `unknown`，什么都不改；真实的空映射 → 关闭并转移。

- **反向验证**：每项改回后都已恢复，并用 cmp 与备份逐一确认。去掉关闭确认 → 第 3、4、5、11 项失败；严格读取改成把 null/数组当作空 → 第 10、11 项失败；`workQuick` 或补判改回按整个任务判断 → 第 8 项失败；去掉今天/昨天的限制检查 → 第 6 项失败；默认模式放行已登录源账号 → 第 1 项失败。
  - **过程记录**：第一次反向验证脚本有错误（zsh 不拆分变量，备份没有生成），导致各项修改累积、没有恢复。已经按我写入的原文逐项手工恢复，并对照 R51 边界快照 diff 确认四个文件只剩本轮预期的改动，然后用正确的脚本重新做了反向验证。
- 相关测试 r37/r46/r49/r50/r51/r52/infra 共 48 项全部通过；三份类型检查都通过（exit 0）；构建通过（exit 0，63 个服务端 JS，dist 包含新模式、`aliveStrict` 和页面文字）。串行全量 `r52-check.log`（scratchpad）：**386/386 通过，0 失败，exit 0**（R51 的 375 项加上 R52 的 11 项）；跑完后核对，7 个 R52 文件和 dist 整体的 SHA-256 与冻结时一致（dist 前 12 位 dd00e621a3a0）。已冻结，交给 Codex 部署并在 ego 页面验收；业务是否成功以页面最终推荐为准。

## R53 + R54（一次交付）：登录可见性；恢复人工暂停账号的原环境与同一代理；原会话延时 Explore 重采样

依据 `.local-review/r53-login-visibility-review.txt`、`.local-review/r54-restore-and-resample.txt`（含后续写回的真实状态）以及四条审查补充：固定阶段允许列表、持有者的本任务证据、派生续跑和核验也不能输入密码、缩短反向检查。R52 边界：386/386。真实结果：Joe 2d313a05、RK 276c1416 首登都被拒（login_information_rejected / ip_network_review），都没有进入 2FA，也没有明确的 restriction；**原因未确认**。

### R53 登录可见性

- **任务当前阶段**（`jobs.stage` / `stage_at`）：会话步骤（open_home、identity、login、post_login、identity_after_login、totp_resume、`body:<已知 kind>`）和登录钩子（typing_/submitting_credentials、`credentials_<classifyLoginState 的 10 种结果>`、typing_/submitting_totp、totp_cleared_unsubmitted）组成**固定允许列表**；其他任何值都记为固定的 `unknown`，事件正文只拼规范化后的代码，不拼原值（审查补充）。typing 状态只写任务阶段，不写事件。
- **账号行**：`loginView` 由服务端计算。有登录任务时显示"登录已排队/进行中 · 阶段"；只有在 provisioned 状态、有保持、没有任务时才显示"等待人工登录"；登录失败后不再显示等待（状态和原因已经说明情况）。其他任务也显示种类、状态和阶段。保持的含义不变，仍然只在登录成功时清除。
- **"日志"改为只读活动视图** `GET /accounts/:id/activity`：最近 10 个任务（阶段、所属任务、错误代码和消息，不含 payload）、带本账号标记的事件、30 天计数。
- **手动登录的任务归属**：只有当恰好一个未结束的任务把该账号列在当前账号中时，才归到这个任务；如果保持里指定了任务，必须是同一个。0 个或多个任务、只有已结束的任务、只有历史 job → 不归属（不猜）。事件带 `{accountId, jobId, stage}`。

### R54 恢复人工暂停账号（`restorePreview/restoreApply`，R46/R52 默认边界不变）

- **只能恢复** `proxy_lost` / `manual_proxy_transfer` 的账号，并且必须有**本任务**的 `paused_proxy_transferred` 历史；要绑回的就是这条历史里记录的**同一代理**。环境引用、宿主、时区和语言要与历史一致；会话和凭据的 sha256 摘要也要一致（会话缺失或被更换都拒绝）；暂停前状态必须是 warming/ready。账号主题要与任务主题一致；不能在冷却中；今天和昨天都没有限制；不在其他未结束的任务里，也不在本任务里（避免重复恢复）。
- **当前持有者**：从未成功登录；状态是 new/provisioned/ip_network_review/credential_rejected；没有明确的挑战原因（checkpoint/challenge/suspended/邮箱/手机验证）；今天和昨天都没有限制；没有待继续的 2FA；不在冷却中；与本任务**有关联证据**——在当前账号列表中，或者有本任务的 job（真实情况：account_ids=[]，RK 有 provision 任务 5713fbfb）；不在其他未结束的任务里。代理：country、时区和语言与原环境一致，出口已核验，没有过期，绑定一对一。账号、持有者和本任务都没有活动任务；本任务没有待核验候选（否则恢复后会自动开会话核验）。
- **执行顺序**：
  1. 严格确认被恢复账号自己的原环境当前**没有**进程在运行（无法确认或正在运行都拒绝）；
  2. 关闭持有者的窗口，并用严格的 `aliveStrict` 有限次轮询确认进程退出（仍在运行或无法确认都不改数据库）；
  3. 在加锁的事务里复检，然后：代理改回 los；los 状态恢复为暂停前的值，原因记为 `restored_from_manual_pause`，并加管理员保持 `restored_pause:<run>`，其余字段（profile、会话、凭据、主题、计划、计数）都不变；RK **只解除代理绑定**，状态、原因、保持和失败记录都保留；任务账号设为 [los]；写两条历史（只记摘要）和审计 `restore_paused_source`。
- **之后不会自动做任何事**：调度器跳过有管理员保持的账号（`login_hold IS NULL` 才会自动养号），所以没有自动的点赞、关注或收藏。workQuick 看到 los 上一次 quick 已经结束，不会重复；本任务没有待核验候选，所以也不会排核验。

### R54 恢复原会话并重采样 Explore（`explore_resample`）

- **预检和确认**（`/runs/:id/explore-resample[/preview]`），任务启动时也用 `checkExploreResample` 再检查一次：快速模式；任务里唯一的已登录账号通过账号健康检查（`checkFreshExploreAccount`），并且昨天也没有限制；主题与任务一致；保存的原会话存在；代理绑定和出口健康，时区一致；有**本任务、本账号已记录的定向训练证据**（该账号 quick 任务的 topic 报告里 directed=true）。预检会显示最后一次定向训练的时间和距今小时数（只显示，**不设最低时长**，也不涉及 R47 的 2 小时复用规则）、参考主页是否有完整记录（只显示）、今天的计数。确认时如果 enqueue 返回 null → `account_busy`，不写审计。
- **执行**：出口核验 → 只用环境里的会话或保存的会话核验本人（`noPassword`），绝不输入密码或 2FA，无法确认就以 `session_not_restored` 停止 → 跳过参考主页和训练（`resampleFrom`），不生成关键词计划，`interactionsAuthorised=false` → 全新的 `/explore/` 空查询采集 → 图文判定 → 严格的主页、国家和主题核验（同一条管线）。事件会写明这只是一次延时样本，不代表兴趣已经改变。
- **审查补充（派生会话）**：`passwordForbidden(account, options)` 同时管两处——登录恢复和已确认的 2FA 页面续填。只要显式传了 noPassword，**或者**账号带有 `restored_pause` 保持，就一律不能输入密码或验证码。所以重采样任务唯一一次授权的传输断开自动续跑（只会派生 verify/collect，不会训练），以及之后的 verify 任务，也都只能用原会话。R46/R52 首登保持（`admin_reassign`）下的显式首登不受影响。

### 回归

- `tests/r53-login-visibility.test.ts`，7 项：
  1. 固定的阶段允许列表；
  2. canary 不会出现在任务或事件里，typing 不写事件，没有任务时只写阶段；
  3. 手动登录的任务归属——恰好一个才归属，2 个、只有已结束的、只有历史、保持指向别的任务都不归属；
  4. loginView 与账号列表一致；
  5. 活动视图不含 payload 和凭据；
  6. noPassword 不读取凭据，也不计提交次数；默认路径仍然会走到输入密码那一步；
  7. 调度器跳过有保持的账号，去掉保持后照常排养号。
- `tests/r54-restore-resample.test.ts`，9 项，用真实服务重放整条链路：R52 los→joe、joe 被拒、R46 joe→rk、rk 被拒、account_ids=[]。
  1. 真实路径恢复：预检只读；只关闭 rk 的窗口并确认退出；los 的 14 个字段、所有计数和任务都不变；rk 的 7 个字段不变，只是代理解除；38 只属于 los；任务账号为 [los]；历史里没有密文；再次确认会被拒绝；
  2. 没有本任务证据的持有者被拒绝；只要在任务列表中（没有 job）也算有证据；
  3. 5 种窗口情况（rk 仍在运行、无法确认、关闭失败，los 自己的窗口在运行、无法确认）都不做任何修改；
  4. 24 种拒绝在预检和执行时一致，都不关闭、不修改；
  5. 恢复后推进任务和调度器都不会给 los 排任何任务；
  6. 重采样预检和确认：证据任务、距今小时数、参考主页完整性、计数；预检不排任务；必须明确确认；竞争时返回 `account_busy` 且不写审计；payload 正确；
  7. 7 种重采样拒绝在预检、确认和 `checkExploreResample` 里一致；
  8. 重采样任务的会话 `noPassword=true`，普通 quick 仍然是 false；任务启动时如果账号进入冷却就拒绝；会话流程只调用 collect 和 verify，没有关注、点赞、收藏或训练；
  9. 有保持时，各种会话种类都不能输入密码；重采样断开后的自动续跑只会是 verify 或 collect；派生会话的登录恢复会以 `session_not_restored` 停止，不读取凭据，`login_attempts` 保持 0。
- **反向验证**（Python 驱动：每个原文件先保存在内存里，改完立即写回，并逐字节确认恢复；结束后再与 `r54pre` 备份 cmp，全部一致）。13 处修改**全部被测试抓到**：阶段允许列表、手动登录归属、等待标签、密码保护、保持强制 noPassword、调度器跳过保持账号、持有者的本任务证据、持有者关闭确认、恢复账号自身窗口检查、重采样启动时复检、跳过参考主页、跳过训练、会话摘要比对。（驱动第一次运行时环境变量设置错误，测试没有真正运行，也没有计入结果；修正后重跑，结果见上。用户请求中断之前这一轮已经全部完成，没有中断进行中的任务。）
- 相关测试 r37/r46/r49/r50/r51/r52/r53/r54/infra 共 64 项全部通过；三份类型检查都通过（exit 0）；构建通过（exit 0，63 个服务端 JS，页面上有新入口）。串行全量 `r54-check.log`（scratchpad）：**402 项中 401 通过、1 失败，exit 1——全量没有通过**。三份类型检查都通过；冻结文件和 dist 整体（前 12 位 8aec95eaaf51）跑完后仍与冻结时一致。
  - **失败项**：`tests/r41-ui.test.ts`「admin UI: create → detail … → cancel → logout」。单独重跑这一个文件可以**稳定复现**：`locator.click: Timeout 15000ms`，点击任务详情抽屉的关闭按钮 `.ant-drawer-close` 时，被 `.ant-drawer-extra` 里的一个按钮挡住（"subtree intercepts pointer events"）。
  - **判断**：这是 R54 页面改动带来的**真实回归**，不是偶发：任务详情抽屉标题栏右侧又加了"恢复人工暂停账号"和"恢复原会话并重采样 Explore"两个按钮，按钮区溢出后盖住了抽屉的关闭按钮（R50 只加 1 个按钮时，全量 373/375/386 都通过）。
  - **影响**：只影响页面上用鼠标点关闭按钮（✕）。服务端逻辑和所有服务端测试都不受影响。实际使用中仍可以按 Esc 或点遮罩关闭抽屉，但在较窄的窗口下 ✕ 可能点不到。
  - **最小修复（待用户安排；按要求暂不修改冻结版本）**：把抽屉 `extra` 里的操作按钮改成可以换行（`Space wrap` 并限制最大宽度），或者把各项运维操作移到抽屉正文里的一行"运维操作"中。修复后重跑 r41-ui 和全量。
- **13 项反向验证结果**（Python 驱动，每项改完立即逐字节恢复，结束后与 `r54pre` 备份 cmp 全部一致）：阶段允许列表 → R53 第 1、2 项失败；手动登录归属 → R53 第 3 项；等待标签 → R53 第 4 项；密码保护 → R53 第 6 项和 R54 第 9 项；保持强制 noPassword → R54 第 9 项；调度器跳过保持 → R53 第 7 项和 R54 第 5 项；持有者的本任务证据 → R54 第 2 项；持有者关闭确认 → R54 第 1、3 项；恢复账号自身窗口检查 → R54 第 1、3 项；重采样启动复检 → R54 第 8 项；跳过参考主页 → R54 第 8 项；跳过训练 → R54 第 8 项；会话摘要比对 → R54 第 4 项。**13/13 都被测试抓到**。

## R54b：任务详情抽屉标题栏的布局回归（R54 全量 401/402 的失败项）

依据 `.local-review/r54b-drawer-layout-fix.txt`。真实页面复现：1920x862 视口下，抽屉 x820、宽 1100，关闭按钮位于 x844,y460（24x24），在它中心 `elementFromPoint` 取到的是"立即推进"；标题和状态被挤成一字一行，操作按钮横向溢出。Escape 可以关闭抽屉，但不能算修复。R54 的失败结果原样保留（见上节：402 项 401 通过、exit 1）。

- **修复前复现**：单独运行 `tests/r41-ui.test.ts` 稳定失败：点击 `.ant-drawer-close` 被 `.ant-drawer-extra` 里的按钮挡住，15 秒超时。
- **修复**（只改 `web/main.tsx` 的布局，业务条件、接口、训练、采集和筛选都不变）：
  - 抽屉标题栏只保留关闭按钮和标题：状态单独一行，消息在下方自动换行（`minWidth:0`、`wordBreak`）；
  - 原来放在 `extra` 里的全部操作按钮移到正文顶部一个可以换行的工具栏（`data-testid="run-ops"`，`flex-wrap`），因此不可能再盖住或挤压标题栏；
  - 抽屉宽度改为 `min(1100px, 100vw)`（加载中的空抽屉同样处理）；
  - 结果表改为 `scroll={{x:'max-content'}}`，在表格内部横向滚动；"候选与结果/时间线"在宽屏并排（lg 16/8），窄屏上下排列（xs 24）。
- **真实结果（Codex 在冻结的 runtime-r54 上从页面执行，证据见 `.local-review/r54-real-qualified-result.json`；不是本次离线修复的产物）**：10:44:45Z 恢复 los 的原环境和原代理 38；10:45:15Z 确认延时重采样；10:46:01Z 原会话核验本人通过，没有提交密码或 2FA。quick `bfeccb43-c71e-498a-a0d7-881c56c7b5e7` 于 11:01:45Z done：Explore 候选 54，读取帖子页 20，主页核验 4，**合格 1**（@ashleykaylamakeup，来源 explore，国家 US），另外 3 位国家不符被拒；没有追加任何互动。11:01:56Z 任务完成，1/1。这一个样本说明，最后一次定向训练数小时后的空查询 Explore 能出现符合严格标准的美国美妆博主；但只凭这一次，不能确定是等待时间、之前的训练还是 Explore 本身的随机性起了作用。
- **原用例**：`r41-ui` 没有删改，也没有放宽超时，修复后通过。
- **新增** `tests/r54b-drawer-layout.test.ts`（真实 Chrome 和真实 Nest，内存数据库）：在 1920x862、1440x1100、1100x800、820x900、390x844 五种视口下，对 A、B 两个任务分别：
  - 等抽屉滑入稳定后再测量几何：关闭按钮完整在视口内；在它中心 `elementFromPoint` 取到的就是关闭按钮；所有操作按钮（≥8 个）都不和它重叠，并且都在抽屉的水平范围内；标题栏和正文都没有横向溢出；抽屉不比视口宽；状态只占一行（高度 <40px），标题有足够宽度；
  - 用**真实点击**关闭（不用 Escape、不用 force），再重新打开，再切换到 B；最后在窄屏通过换行后的工具栏取消 B，并确认取消生效；整个过程没有页面错误。
- **反向验证**（只运行新测试，每次改完都逐字节恢复，`main.tsx` 与备份 cmp 一致）：
  - 工具栏不换行 → 1920 宽度下操作按钮超出抽屉，失败；
  - 结果表没有自己的滚动 → 390 宽度下正文溢出 147px，失败；
  - 工具栏绝对定位回标题栏 → 点关闭按钮超时，失败；
  - **"抽屉固定 1100px" 没有被抓到**：antd 本身已经把抽屉限制在视口宽度内，所以 `min(1100px, 100vw)` 与原写法效果相同，这一条只是显式写出，不是必需的修复。
- 三份类型检查都通过（exit 0）；构建通过（exit 0，63 个服务端 JS）。与 R54 冻结相比，只有 `web/main.tsx`、新测试和 dist 的网页部分变化，所有服务端文件的哈希都相同。冻结清单在 scratchpad 的 `r54b-freeze.sha`（dist 前 12 位 e9b65a24a745）。串行全量 `r54b-check.log`（scratchpad；Codex 也保存了一份：`.local-review/r54b-full-check-first.log`）：**403 项中 402 通过、0 失败、1 项被取消（cancelled），exit 1——全量没有通过**。被取消的就是原用例 `r41-ui`：运行 185067ms，超过了它自己设定的 180 秒时限。跑完后冻结文件和 dist（前 12 位 e9b65a24a745）都没有变化。当时的汇总只显示 `fail 0`，看不出 exit 1 的原因，因为 `check.mjs` 过滤掉了 cancelled 计数和失败栈（见下文的报告修复）。

### R54b 全量超时的离线诊断（**这次超时的原因未确认**）

- **能确定的事**：超时发生在 `r41-ui` 的测试函数里，Node 达到 180 秒时限后取消了它。日志中**没有** Playwright `TimeoutError`（R54 那次失败就有；`check.mjs` 会保留含 Error 的行），说明设置了 15 秒时限的页面操作都没有超时。所以卡住的应该是一个**没有自身时限**的 await。按代码排查，候选只有：Playwright 1.64 中使用 `kNoTimeout` 的 `page.unroute`、`page.close`（关闭自有 context），以及 `browser.newPage`、`(await res).json()` 和 `store.query`。用 `.catch()` 吞掉的两处等待最多各 15 秒，到不了 180 秒。当时没有阶段日志或 trace，`check.mjs` 又丢弃了栈，因此**无法指出这一次具体卡在哪个 await**。
- **离线复现（隔离副本 `scratchpad/r54b-diag`，只给 r41 加了阶段时间戳、trace 和超时时截图的钩子；逻辑和 180 秒时限都没改）**：
  - 单独运行 1 次：26.4 秒通过，从原第 65 行到第 99 行的每一步和 `page.close` 都完成，cancelled 0；超过 3 秒的阶段只有第 84 行那个故意的 3.5 秒等待（日志 `run1.log`）；
  - 三份同时运行（模拟负载）：37.5–39.2 秒，全部通过，cancelled 0；较慢的阶段只有登录（第 65 行）、创建（第 67 行）和第 84 行（日志 `run2a/b/c.log`）；
  - 截图/trace 目录为空：钩子只在测试卡住、页面还开着时才会产生文件；这几次都正常结束，页面已经关闭。
  - **这些通过只说明没能复现，不能反过来证明那次全量超时已经解决。**
- **其他已知事实**：那次全量运行的时间（约 11:06–11:13）正好与真实服务升级（停旧服务、加密备份、启动 runtime-r54b）以及 Codex 的独立冻结测试在同一台机器上并行。这只是背景，不是已证实的原因。
- **不做猜测性修复**：产品代码、r41 原用例和超时设置都没有改，也没有重跑整套。如果以后要定位，建议把阶段时间戳和"卡住时截图 + trace"的钩子正式加到 r41 用例里（不改逻辑和时限），让下一次复现能直接指出是哪个 await。

### `scripts/check.mjs` 报告修复（只影响报告，不改测试和产品规则）

- 测试汇总改为调用新的 `scripts/check-report.mjs` 中的 `testReport`：除原来保留的行外，还保留 `ℹ cancelled/skipped/todo` 计数，并附上测试报告器的失败详情（错误信息、超时说明、测试自身的栈帧；去掉 `node:` 和 `node_modules` 内部帧，最多 400 行）。
- **针对性验证**：用一个临时探针测试文件（一个通过、一个超过自身时限、一个断言失败），把真实的 `node --test` 输出分别交给旧过滤和新报告。旧过滤**没有** cancelled 计数，也没有"timed out"说明；新报告有 `ℹ cancelled 1`、`'test timed out after 300ms'`、断言消息和测试自身的帧，并且不含 node/node_modules 内部帧。第一版的帧过滤漏掉了 `at X (node:...)` 这种形式，已修正后重新验证。两个脚本都通过了 `node --check`。没有因此重跑全量。

### 交接

- **真实结果**：任务 1/1 完成，合格 @ashleykaylamakeup（US、explore）；runtime-r54b 页面关闭/重开已验收（Codex）。
- **离线全量**：403 项中 402 通过、1 项被取消（r41-ui 超时）、exit 1；原因未确认（见上文）。
- **已部署的冻结版本**：业务源码与 dist 和 `r54b-freeze.sha` 一致（dist 前 12 位 e9b65a24a745）。之后只改了 `scripts/check.mjs`（3a29aee03233）和新增的 `scripts/check-report.mjs`（094da437c66d），这两个只用于本地报告，不在运行时里。

## R55：快速模式自动续采（只训练一次，按既有额度只读续采直到目标）

依据 `.local-review/r55-auto-continue-request.txt`、`r55-review-1.txt`、`r55-review-2.txt`（含第 5、6 点补充），以及真实基线 `r55-ui-task-baseline.json`、`r55-ui-los-activity-baseline.json`、`r55-ui-candidates-baseline.json`。真实 100 人任务 c2930846：1/100；Los 在 LA 2026-10-20 的计数为 profile_reads 25/25、collect_sessions 4/2（旧流程留下，**保持不变**）；38 候选中 7 位待核验、12 位因额度未判断。本轮只改源码、离线测试和文档，没有部署，也没有接触真实数据。

### 规则（`runs.service.ts` 的 workQuick/continueQuick/autoContinueBlock，`quick-resume.ts` 的 checkAutoStep，`handlers.ts` 的 autoPreflight/quickPreflight）

- **首轮只训练一次**：任务的第一个 quick 照旧包含参考主页和训练，并且排队前要求账号当天还有采集会话额度。没有额度时显示"首个定向会话预计 <账号次日 00:00> 再排队（不提前训练）"。任务开始执行时，**会采集的 quick**（除只核验的续跑和补判之外）在打开浏览器前会再检查一次额度；额度已用完时以 `skipped='collect_limit'` 结束，这种任务不算会话（workQuick 和 checkQuickRejudge 都忽略它），所以等额度恢复后才会真正训练一次。
- **首轮正常结束（done）但未达到目标时自动续采**：同一个任务一次只有一个活跃 job，每个调度 tick 只做一步，全部根据数据库判断（重启后结果相同、幂等）。按优先级：①核验待核验的 Explore 候选；②补判只因 AI 判图额度未判断的 Explore 行（每批 24）；③只有在没有可核验、可补判的行时，才做一次**全新的 /explore/ 只读采集**（沿用已有的 collect job：不访问参考主页、不训练、不关注/点赞/收藏）。到达目标时，advance 会把任务标为完成，不再排任何任务；不会有第二个 quick。
- **同一检查用在两处**（checkAutoStep）：调度时排队前，以及 job 开始时**打开浏览器之前**。检查内容：任务没有结束、没有达到目标；账号仍在任务里、已登录且为 warming/ready；主题与任务一致；宿主和代理绑定完整；最新的真实 quick 是 done；没有冷却、今天没有限制；没有其他活跃任务；宿主今天的比特打开次数（按宿主 open_tz 计日）没有用完；核验时主页读取没超过日上限；采集时采集会话没超过日上限、在 09–23 活跃时段内、距该账号**最近一次真实采集**（任何任务中存储了 Explore observations 或有采集事件的 job；只核验的 quick 不算）已满 2 小时。检查不通过时，任务以 `skipped='auto_preflight'` 结束，不打开浏览器，也不会进入 15 秒的失败循环（调度端看到的是同样的原因）。
- **管理员保持**：`restored_pause` 账号必须有 `restored_from_pause` 恢复记录（任何任务中的都可以），并且最新的真实 quick 是在恢复**之后**开始、正常结束的，才会自动续采；没有记录 → 停止；恢复之后还没有这样一次会话 → 等待人工"恢复原会话并重采样"。其他任何 hold 一律停止。真实情况：恢复在纽约 06:44，quick 于纽约 07:55 开始、08:20 正常结束 → 可以续采。
- **不输入密码**：所有自动的 verify/collect/补判任务都显式 `noPassword`；R41 那一次传输断开续跑会保留 `auto`、`round`、`noPassword`，执行前也做同样的检查（只是不再与它所续的那次采集比较 2 小时间隔），并且不算新的一轮；由重采样派生的 quick 续跑也保留 noPassword。另外 R54 的 `restored_pause` 保持本来就禁止输入密码。
- **等待时显示原因和下一次时间**：核验额度用完 → 账号次日 00:00（核验沿用原来的快速模式规则，没有活跃时段，所以显示的时间就是实际能执行的时间）；采集会话用完 → 次日 09:00；不在活跃时段 → 下一个 09:00；宿主打开次数用完 → 宿主 open_tz 的次日 00:00；距上次真实采集不足 2 小时 → 上次结束时间 + 2 小时。UI 显示 UTC（与原有一致）。
- **失败处理**：只看首轮结束之后（或最近一次人工"继续自动续采"之后）结束的**全部** job（不再限于最近几条）。打开浏览器前就跳过的任务是**中性的**：既不清零、也不消耗失败次数；宿主资源类错误（daily_open_quota、host_capacity）是等待，会自动恢复，也不计失败。被取消，或出现不可重试的错误（限制、challenge、429、登录被拒、需要邮箱/手机验证、session_not_restored 等）→ **停止**，需要人工处理后点"继续自动续采"（有审计）。可重试的错误（传输、网络、internal_error 等）等 10 分钟后重试一次；**连续两次真实失败**（错误代码可以不同）就停止，而且先统计失败次数，那一次传输续跑也不能突破这个上限。
- **页面**：模式名称改为"快速定向+自动续采（只训练一次，按额度持续到目标）"，选中时说明首轮训练一次，之后按既有额度只读续采，可能需要多天；存储值仍是 `quick`，旧任务兼容。任务概述会显示当前步骤（核验/补判/第 N 轮采集）、等待原因和下一次时间、已合格/目标；停止时详情页出现"继续自动续采"按钮（Popconfirm 确认）。

### 回归

- `tests/r55-auto-continue.test.ts`，12 项，使用真实的 Store、RunsService、JobsService 和 WebJobHandlers（内存数据库）：
  1. 两轮连续：核验 → 补判 → 第 2 轮采集 → 核验 → 达到目标后完成、不再排任务；并发 tick 和重启后的新服务实例都不会多排；全程只有一个 quick；
  2. 2 小时间隔：首个 quick 的采集要算，只核验的 quick 不算，同一账号在其他任务里的采集也要算；
  3. 真实基线 25/25、4/2：只先做 12 位的补判，然后等待到账号次日 00:00；计数不变；到了次日自动恢复核验，前一天的计数保留；
  4. 采集会话用完 → 次日 09:00；夜间 → 下一个 09:00；宿主 45/45 → Asia/Shanghai 次日；
  5. 打开浏览器前的复核：额度、取消、移出任务、主题变化都不会打开会话；自动任务都显式 noPassword（只有 `auto` 时也是），非自动任务不变；被跳过之后不会循环；
  6. 失败：不可重试 → 停止，人工继续后恢复；可重试 → 一次重试；连续两次 → 停止；取消 → 停止；宿主资源错误 → 等待后自动恢复，两次 host_capacity 不算停止；
  7. 传输续跑保持 noPassword；
  8. 跨轮去重：同一位博主不会重复入库，也不会重复计数；
  9. 管理员保持的两侧：没有恢复记录 → 停止；恢复后还没有会话 → 等待；恢复后已有会话 → 连续两轮都不需要再次确认；其他 hold → 停止；
  10. 传输续跑保留 auto/round/noPassword，并经过同样的执行前复核（额度、取消、移出任务都不打开会话），且不算新的一轮；
  11. 失败计数：混合错误代码（internal_error 后接 transport_closed）在两次时停止，不再放行传输续跑；中间夹着 8 条打开浏览器前的跳过，也不会清零或掩盖失败；
  12. 首个 quick 的额度：在 4/2 时不排队；已经排队的 quick 在开始前被跳过，不打开浏览器、不训练，也不算会话；只核验的 quick 不受限制；次日才排首个 quick（前一天的 4/2 保留）。
- **按新需求更新、没有删除的旧断言**：`r35` 原来断言"未自动重复会话"，现改为"夜间等待只读续采，并且仍然不会有第二个 quick"；`r52` 断言仍然不会有第二个 quick，并且之后只能出现只读采集；`r41-ui` 和 `r54b` 只更新了模式名称文字；`r35`、`r50`、`r51` 的账号 fixture 补成完整有效的配置（主题、宿主、绑定代理），原有的行为断言不变（没有为旧 fixture 放宽检查）。
- **反向验证**（只运行 R55 测试文件，每项都逐字节恢复，`r55pre` 备份 cmp 一致），**11/11 全部抓到**：关闭执行前复核；自动任务不显式 noPassword（补了"只有 auto"的断言后被抓到，第一次没抓到是因为 payload 里本来就带 noPassword）；传输续跑丢失 auto；先放行传输续跑再统计失败；把跳过当作成功；间隔忽略 quick 的采集；首个 quick 忽略采集额度；quick 执行前不检查额度；不检查恢复记录；核验等待改成 09:00；不检查宿主打开次数。
- **相关回归**（r35–r55 中与快速模式、续跑、补判、换号、调度相关的文件，加上 UI 的 r41-ui 和 r54b）：142/142 通过，0 cancelled，exit 0。三份类型检查都通过（exit 0）；构建通过（exit 0，63 个服务端 JS，页面使用新的模式名称）。
- **冻结**：源码 134 个文件（scratchpad `r55-source.sha`，汇总 f6127b145404），dist 128 个文件（`r55-dist.sha`，汇总 29adafc702bc）。**整套全量尚未运行**：避免和用户的独立浏览器测试同时启动，等确认后只运行一次。

## R55a：自动续采的持久停止先于冷却/准备判定；"继续自动续采"由服务端核验账号状态

**真实触发**（runtime-r55，Codex 记录；证据见 `.local-review/r55-live-server.log`、`r55-ui-los-after-complete.json`）：100 人任务 c2930846 在纽约 22:57:44 自动排出 12 位的补判（collect 00dc4955）。SSH 和出口核验都通过，但 22:58:32 原会话的 open_home 文档实际跳转到 `www.instagram.com/accounts/suspended/`（guardian 记录：response_url / HTTP 200 / document / GET）。任务以 suspended 失败，没有进入补判或 AI 调用；任务仍为 1/100，候选不变；sessions 计数 12→13，其他计数不变。账号由真实的 `SessionRunner.restrict` 设为冷却到次日。

**只读分析结论（R55 冻结版）**：冷却期间 `work()` 先用 `coolingMessage` 返回，页面显示"最早 X 到期，调度运行时继续"，**容易误导**。冷却释放后，`autoContinueBlock` 仍然会看到不可重试的 suspended 并停止，所以实际上不会自动继续；自动换号（los 冷却时仍算可用账号）、自动养号（restored_pause 保持）、解除冷却（只允许 rate_limited）也都绕不过去。但"继续自动续采"之前只检查任务消息。

### 修改（只改 `runs.service.ts` 和 `quick-resume.ts`）

- **(a)** 快速模式下，如果最新的真实 quick 已经 done，`work()` 会在账号准备（prepare）和冷却消息**之前**判断自动续采是否持久停止（取消、不可重试的失败、连续两次失败）。冷却中显示："自动续采已停止：补判失败（suspended），不自动重试；账号冷却中（至 X），冷却结束后也不会自动继续；…需人工处理后点'继续自动续采'"。冷却释放、跨日、账号分配都不会让它自行继续。
- **(b)** `resumeAutoContinue` 由服务端根据数据库判断：自动续采必须确实处于持久停止状态（普通的额度等待不算停止，返回 not_stopped，等待结束后会自动继续，**不需要**每轮人工确认）；任务的每个账号都必须已登录、处于 warming/ready、不在冷却中、今天没有限制。否则返回 `resume_refused` 并列出原因，不写审计。
- **一并修正的真实缺陷**：PGlite 返回的时间戳是 Date 对象，`Date.parse(date)` 会经过字符串形式而丢掉毫秒，导致刚确认的"继续"边界可能早于它要越过的那次失败。R55 中的时间比较改用 `msOf`/`new Date(v).getTime()`（失败边界、重试时间、宿主日界、最近真实采集、恢复确认时间）。
- **(c)** 全账号的 suspended 处理政策本轮**没有改**：没有保持的账号，在 suspended 冷却释放后仍按原规则处理。

### 回归（`tests/r55a-stop-persistence.test.ts`，3 项；冷却和限制都通过真实的 `SessionRunner.restrict` 设置）

1. 自动补判过程中遇到 suspended → 账号 cooling / suspended / 之前是 warming，当天标记 restricted。推进任务后显示持久停止和"冷却结束后也不会自动继续"，不含"到期继续"；不排任何任务；库存中的备用账号没有被自动换入；
2. 冷却由调度器释放后、以及跨到下一天后**仍然停止**：没有任何任务，有保持的账号不会被自动养号；历史计数（25/4/12/3/1、restricted suspended）保持不变；
3. "继续自动续采"在冷却中、释放后当天仍受限、状态为 credential_rejected 时都被服务端拒绝（不写审计）；账号恢复正常（次日、warming）后才被接受，接受后按正常顺序续采（主页读取额度已重置 → 先核验）。普通的额度等待不是停止，调用继续会返回 not_stopped，等待结束后自动继续。

- **反向验证**（只运行 R55a 测试，逐字节恢复）4/4 都被抓到：停止判定不再提前于冷却/准备；继续时不检查账号状态；继续改为只看消息；边界时间丢失毫秒。
- **相关回归**（R55 那组文件 + R55a + UI 的 r41-ui、r54b）：145/145 通过，0 cancelled，exit 0。三份类型检查都通过（exit 0）；构建通过（exit 0，63 个服务端 JS）。
- **冻结**：源码 135 个文件（scratchpad `r55a-source.sha`，汇总 a831477d61d7），dist 128 个文件（`r55a-dist.sha`，汇总 79c4f1a40aba）。与 R55 相比只有 `server/services/quick-resume.ts`、`server/services/runs.service.ts` 两个文件变化，另外新增了 `tests/r55a-stop-persistence.test.ts`。整套全量没有运行（避免和独立浏览器测试同时进行）。真实数据和账号都没有碰：没有重试登录，也没有解除冷却。

## R56：显式复用代理 38、本次采购硬上限（1 个账号 / 每任务 1 个 / ¥1.68）、整目录最低价、共用代理会话串行

依据 `.local-review/r56-two-runs-purchase-request.txt`（首段为用户 2026-10-21 的最新范围：**只测美妆 5 个来源这一条请求、目标 50 人；数码不启动；本次只买 1 个最低价在售账号，总数 1、每请求 1、总金额 168 分；代理 shareLimit=1**），以及用户补充：旧版停用的账号可能既没有 proxy_id 也没有历史记录、los 的旧环境仍在运行（PID 2632）、目录共 80 个商品而原来只扫前 41 个、事务内读设置造成的死锁、测试中 handler 泄漏。本轮只改源码和隔离测试；没有真实采购、登录、部署，也没有修改真实数据库。

### 实现

- **显式复用代理**（新的 `ProxyReuseService`，`/proxies/:id/reuse[/preview]`，代理页的"复用"按钮）：只复用一条代理，原地重新启用（不复制出口、不新增代理行），`share_limit` 取 1–4（本轮为 1），并写入 `proxy_history` 审计（不含代理凭据）。前提条件：
  - 所有**曾经使用**过该代理的账号——当前绑定、主账号，或者任何一条历史快照中出现该代理——都已停用、没有活动任务、不在未结束的任务里；
  - 确认时还要问比特浏览器：**每个启用宿主上**配置了该代理主机和端口的环境（只比对主机与端口，不读取代理用户名或密码），都必须**严格确认已关闭**，并且不属于未停用的账号。这样旧版停用、既没有绑定也没有历史的账号（例如 rk）以及孤立环境也会被覆盖；
  - 比特浏览器无法回答或返回格式不合法 → 不做任何修改。
  - 其它代理仍然一号一代理，烧毁保护不变。
- **共用代理时会话严格串行**（只对 share_limit>1 的代理生效，本轮未启用）：
  - job 认领时在每代理的 advisory lock 下检查：同一代理上另一个账号有租约仍有效的浏览器任务时，本任务继续排队。跨宿主、多进程都适用；重启后租约过期的任务会被判为 interrupted。
  - SessionRunner 在打开浏览器前会再检查一次。共用代理上，先严格确认（必要时关闭）其他账号的窗口，再开始会话；会话结束时关闭自己的窗口，然后才释放锁。
  - `proxy_busy` 在 R55 自动续采中是资源等待。
- **绑定**：`accounts.proxy_id` 不再唯一（每代理的数量上限在行锁下检查）。`freeCount` 按可用名额计算；共用代理上的一个账号停用时，代理继续为另一个账号服务，不会被烧毁；`expireDue` 覆盖该代理上的所有账号。
- **本次采购硬上限**（`purchase_batch` 设置，采购页"本次采购上限"，`/procurement/batch`）：总账号数、每个任务的数量、总金额，从设置时开始累计（rejected 以外的订单都计入；uncertain/refunded 也计入，不会自动再买）。没有设置时不下单。
  - 预检阶段给出阻止原因；下单事务内在同一个 510004 锁下**再检查一次**。
  - 设置上限也使用同一个锁，并在同一事务里检查是否有未结束的订单。
  - **一并修正的死锁**：事务内必须通过事务自己的 `sql` 读设置。PGlite 单连接时，事务外的查询会一直等待事务结束，形成死锁。
- **只买缺的那一个**：`acquire` 不再多买备用账号，数量 = min(缺口, 可用名额, 本次剩余)。可用名额 = 代理空闲名额减去其他未结束任务还需要的（它们未绑定代理的账号、为它们交付的账号、它们未结束的订单）。任务**不会分配**其他未结束任务的账号，也不会分配为其他任务购买的账号。上限用完时显示 `purchase_limit`，不追加购买。
- **整目录最低价**：支付方式每次比价只取一次；所有 Instagram 商品都参与比价（上限 200，真实为 80），并发 4，整体时限 45 秒。没比完就报 `catalog_incomplete`，不会从部分商品里选"最低价"。按价格选择，同价按货号排序；单价、单笔、每日、余额、库存的核对和下单前重新报价的检查都不变。
- **停用**：有活动任务时拒绝停用；释放代理绑定时写入 `proxy_released` 历史。账号页新增"关闭窗口"按钮（服务端原有的 close_profile 操作；有任务正在使用时会被拒绝），用于复用代理前关闭旧窗口。

### 回归

- `tests/r56-purchase-reuse.test.ts`，8 项：
  1. 批次 1/1/168：没有批次时不下单；有批次时只允许一单——并发、预先拿到的报价、重启后的新服务实例都不能再下单；订单完成后，同一任务预先拿到的报价被拒绝；另一个任务预先拿到的报价被**总数上限**拒绝；供应商只收到 1 次提交；交付的账号加密入库一次；
  2. 金额上限与每任务上限分别生效；uncertain 订单不会重下，并且阻止设置新的上限；
  3. 复用代理：前提条件；使用历史和比特浏览器配置都会核对（覆盖旧版停用、没有记录的 rk，以及孤立环境）；los 的环境仍在运行（PID 2632 的情况）、无法确认、属于未停用账号 → 都不修改；成功后 share 1，审计中没有代理凭据；
  4. 美妆单条请求：没有批次 → 不买；有批次 → 需要确认购买 1 个（¥1.68）→ 交付 → 分配给该任务并绑定主题；第二条请求既拿不到这个账号也不能再买；重启后结论相同；
  5. 停用：有任务时拒绝；写入释放历史；共用代理上另一个账号继续使用该代理；
  6. 共用代理的两个账号不会同时运行（其他代理照常并发）；前一个结束或租约过期后，下一个才开始；`finally` 中释放所有 handler 并 drain，不留下 heartbeat；
  7. 比特浏览器分页列出环境、只读取主机和端口、格式不合法时报错；
  8. 80 个商品中第 61 个最便宜且有库存 → 选中它（原来的扫描到第 41 个就停了）；支付方式只取 1 次；并发不超过 4；超时则报 `catalog_incomplete`。
- **按新需求更新的旧测试**：`orchestrator` 的完整流程原来购买 2 个（含备用），现在没有批次时不买，批次为 1/1/168 时正好买 1 个；其余断言不变。
- **反向验证**（只运行 R56 测试文件，逐字节恢复，与 `r56pre` 备份 cmp 一致）：下单事务内不检查批次总数 → 第 1 项失败（补充了"另一个任务预先拿到的报价"这个用例后才被抓到）；去掉认领锁 → 第 6 项在 4 秒内失败，没有 cancelled；目录只扫 41 个 → 第 8 项；不做比特浏览器核对 → 第 3 项；共用代理释放时烧毁代理 → 第 5 项。中途一次独立复测拷贝时，工作区正处于反向验证的修改中，那次结果不计入。
- **相关回归**（domain、infra、orchestrator、r23–r56 中与采购、代理、首登、快速模式、续跑、换号相关的文件，以及 UI 的 r41-ui 和 r54b；每个测试的时限为 240 秒）：194/194 通过，0 cancelled，exit 0，用时 303.5 秒。加上"关闭窗口"按钮后，重新运行 r41-ui 和 r54b：2/2 通过。三份类型检查都通过（exit 0）；构建通过（exit 0，64 个服务端 JS）。
- **冻结**：源码 137 个文件（scratchpad `r56-source.sha`，汇总 992784d0a3eb），dist 130 个文件（`r56-dist.sha`，汇总 3a64b60d9682）。整套全量没有运行。

### ego 页面上的操作顺序（只做美妆这一条请求）

1. **账号页**：已停用的 los 行 → "关闭窗口"（它的环境 ba139e2a… 仍在运行）。
2. **代理页**：代理 38 → "复用"，最多服务账号数填 1 → 预检 → 确认。确认时会核对所有使用该代理的比特浏览器环境都已关闭。
3. **采购页**："本次采购上限"填总数 1、每任务 1、总金额 168 → 设置；然后开启真实采购（自动下单可以保持关闭）。
4. **新建美妆任务**：模式选"快速定向+自动续采"，填 5 个美妆参考主页，目标 50，国家 US，授权互动 → 任务需要确认购买 1 个时点"确认采购"。之后新账号自动建环境、首登，再进入定向流程，并按 R55 的规则自动续采。

## R57：同一订单的核对并发导致误报"重复账号"——订单状态单调、核对按订单串行、入库幂等

**证据**（`.local-review/r57-duplicate-diagnosis.json`，Codex 在服务停止后从数据库副本只读整理）：订单 87e90254（数量 1、168 分、美妆任务 5afa13bb），04:59:30 创建，04:59:41 变成 needs_review（"交付包含重复账号"）。被判为重复的账号 e3903948 状态为 new、来源为 purchase、**order_id 就是本单**，04:59:38 入库。商家最新回执：本单支付和发货各 1 个、168 分；最新交付与已加密保存的交付完全一致；余额 1012 分。所以**这不是旧库存，也不是商家重复发货**：第一次核对已经成功入库，后续核对误报。

**原因（代码）**：下单后的核对和调度器的核对同时进行。先完成的一次已经把账号入库并标为 fulfilled；另一次在自己的网络 lookup 之后无条件写入 state=paid，覆盖了 fulfilled，接着在入库事务里看到"自己这单"的账号已存在，抛出 delivery_duplicate。

### 修复（只改 `server/procurement/account-duck.service.ts`）

- **同一进程内，同一订单一次只核对一个**（按订单的锁）。
- **数据库中订单状态单调**（跨进程同样成立）：fulfilled、refunded、rejected 不再改变；paid 不会回到 submitted；只改消息的更新也不碰终态订单。只有商家最新回执为已支付且已发货、并且数据库中订单仍是 paid 时，才会入库。
- **入库幂等**（在订单行锁下）：
  - 订单已是终态 → 直接返回；
  - 已存在的账号**只有**同时满足"order_id 就是本单"和"加密保存的凭据与交付完全一致"，才视为本单已入库：不新建，也不改它的状态、历史或计数；
  - 本单名下已入库的账号必须都在这次交付里（否则 `delivery_mismatch`）；
  - 其他情况——属于别的订单（包括已停用的账号）、凭据不一致——仍为 needs_review，绝不新建或复活账号。
- 已经出现的这笔 needs_review：在订单页点一次"核对"，就会按上述规则确认原入库并变成 fulfilled（消息写明"本单账号此前已入库（凭据一致，1 个），确认原入库，未新建或修改账号"）。之后任务的 waitPurchase 看到 fulfilled，会把这个账号分配给美妆任务。batch 1/1/168 已经用完，不会再买；未结束订单不重下的规则不变；事务内只使用事务自己的连接。

### 回归（`tests/r57-reconcile-race.test.ts`，6 项，真实 Store；用可控的假供应商确定性地重现交错）

1. 同一进程里两次核对同一订单 → 依次执行：只入库一次，状态 fulfilled，第二次没有再做 lookup；
2. **真实的交错**（两个服务实例相当于两个进程，没有共享锁）：B 的 lookup 在途时，A 完成入库并标为 fulfilled；B 继续后不会覆盖 fulfilled，也不会把本单的账号报成重复，不取交付、不入库；
3. 修复真实的 needs_review：本单、凭据一致的账号被确认，订单变为 fulfilled，账号整行不变、历史条数不变、不新建；使用加密保存的交付（不重新取交付）；
4. 不会被确认的情况：账号属于别的订单（且已停用，状态仍是 retired）→ 订单保持 needs_review；同一订单但密码不同 → needs_review；本单名下有交付里没有的账号 → `delivery_mismatch`；
5. 终态不回退：fulfilled、refunded、rejected 都不调用供应商；paid 不会回到 submitted（这一项还抓出一个真实缺陷：之前只看数据库里的 paid 就继续入库，现在要求商家最新回执也是已支付）；另一个进程晚到的"已退款"也不会覆盖 fulfilled；
6. 修复后任务继续：账号被分配给美妆任务，主题为 beauty_skincare，没有新订单，batch 仍然用完。

- **反向验证在工作区的独立副本中进行**（`scratchpad/r57-mutation-copy`；工作区源码哈希前后都是 6a3951e4e2b6，没有被修改），6/6 都被抓到：去掉按订单锁 → 第 1 项（gated 测试在 finally 中释放所有挂起的调用后，5 秒内失败，不再超时）；状态更新不单调 → 第 2、5 项；本单账号也判为重复 → 第 3、6 项；接受别的订单的账号 → 第 4 项；不检查最新回执是否已支付 → 第 5 项；去掉终态提前返回 → 第 1、5 项（其中一项在这个变异下会等到 20 秒超时，正常套件中 cancelled 为 0）。
- **相关回归**（domain、infra、orchestrator、r23、r41-automation、r46、r52、r54、r55、r55a、r56、r57，每个测试时限 240 秒）：91/91 通过，0 cancelled，exit 0。三份类型检查都通过（exit 0）；构建通过（exit 0）。
- **冻结**：源码 138 个文件（scratchpad `r57-source.sha`，汇总 b119f8701357），dist 130 个文件（`r57-dist.sha`，汇总 cc56c7612a17）。与 R56 冻结相比，只有 `server/procurement/account-duck.service.ts`（及其 dist 产物）变化，另外新增了 `tests/r57-reconcile-race.test.ts`。

## R58：页面提示在 React 19 下不显示；账号页代理列回退显示

真实情况（runtime-r57，Codex 记录）：在采购页点"查询余额"，API 返回 1180 分，但页面没有任何提示（等 `.ant-message-notice-content` 45 秒也没有出现）；"保存"成功的提示也一样。账号页上，绑定到代理 38（label 为空）的账号显示"—"。R57 的实测（美妆 50 人任务）正在进行，本轮只改源码和隔离测试。

### 修复

1. **提示**（`web/main.tsx`）：AntD 5 的静态 `message` 和 `Modal.info/success` 依赖 React 19 已经没有的渲染方式。现在在已有的 `<AntApp>` 里放一个 `FeedbackBridge`，取 `App.useApp()` 的 message/modal 实例，所有提示都通过它显示（`run` 的成功/失败、加载失败、余额、批量添加结果、API Key 弹窗；桥接组件挂载之前仍回退到静态方法）。没有新增依赖，也没有改共享的 node_modules，页面布局不变。
2. **代理列**（`server/services/accounts.service.ts`、`web/main.tsx`）：账号列表额外返回 `proxy_exit_ip`、`proxy_ref`（代理 id，不敏感）。显示顺序为 label → 出口 IP → "代理 <id 前 8 位>"；只有真正没有绑定代理的账号才显示"—"。不返回 endpoint_cipher、代理用户名或密码。

### 验证

- `tests/r58-feedback.test.ts`，2 项（真实 Chrome 和真实 Nest，内存数据库，现场构建 web；供应商接口在浏览器内被拦截，不连接真实供应商）：
  1. 查询余额返回 1180 → 页面可见"已查询"和"余额 ¥11.80"；受控的 409 错误 → 可见错误提示；保存 → 可见"已保存"；拦截命中 2 次；没有页面错误；
  2. label 为空、有出口 IP 的代理 → 显示"38.64.83.41 (bound)"；label 为空、没有出口 IP → 显示"代理 xxxxxxxx (bound)"；没有绑定 → 显示"—"；`/accounts` 的响应中没有 endpoint_cipher、代理用户名或密码、账号密码。
- **反向验证**（在副本 `scratchpad/r58-mutation-copy` 中进行；工作区 `web/main.tsx` 的哈希前后都是 b9d8f66ce162）：不渲染 FeedbackBridge（回到静态 message）→ 第 1 项失败，**复现了真实故障**；代理列改回只看 label → 第 2 项失败。
- 相关测试：r53（账号列表/登录视图）、r58、r41-ui、r54b，共 11/11 通过，0 cancelled，exit 0。三份类型检查都通过（exit 0）；构建通过（exit 0）。
- **补充（同一版本 R58，冻结已更新）**：任务详情一直打开时，"AI 用量"只显示首次加载的 request_parsing 1 次，而同源的 `GET /runs/:id/usage` 已经返回 feed_matching 3 次等新用量——用量只加载了一次。修复：用量使用和结果相同的 15 秒刷新（比进度的 8 秒慢）；切换任务或关闭抽屉时，由已有的 `useLoad` 清除定时器并丢弃过期的响应。新增 `tests/r58-usage-refresh.test.ts`（真实 Chrome 和真实 Nest，内存数据库），**修复前先运行、确认失败**（同一个抽屉里新增的 feed_matching 一直不出现），修复后通过：A 打开后新增的 feed_matching 3 次会自动出现；刷新间隔不短于 8 秒；切换到 B 只显示 B 自己的用量，A 新增的用量不会出现，也不再请求 A；关闭后 17 秒内没有任何用量请求。相关 UI 测试（r53、r58-feedback、r58-usage-refresh、r41-ui、r54b）12/12 通过，0 cancelled；三份类型检查都通过；构建通过。
- **冻结（更新后）**：源码 140 个文件（scratchpad `r58-source.sha`，汇总 a93dd177bccb；旧清单保存为 `r58-source.sha.v1`），dist 130 个文件（`r58-dist.sha`，汇总 784efd759f20；旧清单为 `r58-dist.sha.v1`）。与上一版 R58 相比：`web/main.tsx`、新增的 `tests/r58-usage-refresh.test.ts`，以及 dist 中的 web 资源和 `index.html`。更早的 R58 冻结（汇总 fb9e70312d41 / 633c70655f07）已被替换。与 R57 相比，源码只有 `server/services/accounts.service.ts`、`web/main.tsx` 两个文件变化，另外新增了 `tests/r58-feedback.test.ts`；dist 只有 `accounts.service.js(.map)`、web 资源和 `index.html` 变化。等实测任务空闲后再部署；本轮没有碰运行中的服务。

## R59：调度器的自动养号插进快速任务；出口探测失败不等于已确认不匹配；页面"重检出口"恢复原账号到原任务

**真实情况**（Codex 记录；runtime-r57，之后部署了 R58 v2）：美妆 quick 和 14 位的自动补判完成后，05:57:55 调度器自行排了一个**不属于任何任务**的 warmup（4d9bcae7，run_id 为 null），占用了任务唯一的新账号 e3903948（当时空闲，在等 2 小时间隔）。05:58:07 它的出口探测失败（egress_unverified：出口查询失败，代理可能掉线）。账号变为 proxy_lost / egress_unverified，代理 38 被标为 egress_mismatch。随后任务移除了这个账号，进入 acquiring → needs_attention（缺少 US 代理）。在这之前该账号的登录、种子、quick、补判都成功，没有 Instagram 限制。安全诊断（`r59-safe-ai-diagnostics.json`）中唯一失败的 feed_matching 是 schema_issues `too_big`（candidates[0].captionEvidence.text），invalid_schema；**严格校验不放宽**，本轮不处理。

**根因（代码确认）**：`planWarmups` 每 60 秒选择所有已登录、warming/ready、没有保持的账号，没有排除未结束快速任务里的账号；`SessionRunner` 把**所有**出口错误（包括只是探测失败）都当作 egress_mismatch；快速任务的 `prepare()` 会把不再可用的账号移出任务，再去换号或采购。

### 修复

- **调度**：`planWarmups` 不再给"在未结束的快速任务中"的账号排自动养号（`QUICK_RUN_OWNED_NOT`）；长期任务、已结束任务和闲置账号的行为不变。**竞态与重启**：在账号加入快速任务之前就排好、或重启后留下的无任务 warmup，在任务开始、打开浏览器之前被跳过（`skipped='quick_run_owned'`）。
- **探测失败不是已确认的不匹配**：对 egress_unverified，代理状态不变（只在 status_message 中记下"出口探测失败（未能测得出口，非已确认不匹配）"）；账号仍停为 proxy_lost / egress_unverified（不登录、不访问 Instagram、不清计数）；任务事件写明"未确认不匹配；需在账号页「重检出口」"。确认的不匹配（国家、静态 IP、宿主 IP、指纹）处理不变。
- **快速任务保留该账号**：快速任务不会移除、替换或为它采购，而是提示 `egress_recheck`。长期任务仍按原来的换号行为。
- **"重检出口"**（新增 `EgressRecheckService`；账号页按钮；`/accounts/:id/egress-recheck/preview|confirm`）：
  - 只适用于 proxy_lost / egress_unverified 的账号。前提：代理属于它、是 bound 或 egress_mismatch、未过期、**有登记的静态出口 IP**；有宿主和环境；不在冷却、今天无限制、没有活动任务；原任务（列表中的未结束任务，或者有它 job 的最新未结束快速任务）主题一致，账号不在其他任务里，原任务还有空位。
  - 确认时从账号的宿主**经代理实测出口**（比特代理检测，不打开浏览器环境、不访问 Instagram）。只有国家、时区（若返回）和登记的静态出口 IP 全部一致、并且不是宿主自身 IP 时才继续。
  - 在事务内确认**实测对象没有变化**：代理行、endpoint、预期的出口、国家、时区、语言、代理归属、账号的代理、宿主、环境，任何一项在实测期间变了 → `recheck_target_changed`，不做任何修改。
  - 通过后恢复**同一个账号**（回到 warming/ready；环境、代理、会话、全部计数和历史都不变），代理改为 bound 并记下核验时间，账号放回原任务，任务进入 acquiring 继续；写入 account_history 和任务事件。之后仍按原规则继续（2 小时间隔、09–23 时段、各项额度），不换号、不采购。实测失败或无法确认 → 不做任何修改。
- **旧的"恢复"入口不能绕过**：`restore_proxy` 对 egress_unverified 在服务端拒绝（`use_egress_recheck`），页面也隐藏该按钮；其他原因的 proxy_lost 仍按原来的显式操作处理。

### 回归（`tests/r59-warmup-egress.test.ts`，9 项）

1. 快速任务的账号（包括在等 2 小时间隔时）没有自动养号；任务结束后、长期任务的账号照常养号；
2. 竞态和重启：先排好的无任务 warmup 在开始前被跳过，不打开浏览器；有任务的 warmup、任务已结束时照常运行；
3. egress_unverified：代理状态不变、记下失败、账号停下、计数不变；真正的不匹配照常标记；
4. 快速任务保留该账号（显示 attention `egress_recheck`，不换号、不采购）；长期任务照旧换号；
5. 真实事故状态（账号被移出、代理 egress_mismatch、任务 needs_attention）→ 重检通过：同一账号、环境、代理、会话、计数都保留，放回原任务，有审计；随后任务按自己的规则等待 2 小时间隔，不排任务、不采购；
6. 实测失败（国家、出口 IP、宿主 IP、时区、无结果、检测报错）以及各种不符合条件的情况（确认的不匹配、有活动任务、冷却、受限、代理归属、原任务已满）→ 都不修改，也不实测；
7. 旧的 restore_proxy 对 egress_unverified 在服务端被拒绝，其他原因不变；
8. 实测期间改变出口 IP、endpoint、国家、时区、语言、宿主、环境或代理绑定 → 拒绝，不修改（出口 IP 这一项专门由事务内的一致性比较抓到）；
9. 没有登记的静态出口 IP → 拒绝，不做实测。

- **用户的独立反例**（`.local-review/r59-review-snapshot`，修复前两项都 FAIL）：放入隔离副本对当前代码运行，8/8 通过（包括两个 independent review 测试）。
- **反向验证**（均在隔离副本中进行，工作区未修改）9/9 都被抓到：调度器包含快速任务的账号；没有开始前的跳过；探测失败被标为不匹配；快速任务移除账号；重检不比对国家；重检后不放回原任务；旧恢复入口不拦截；没有事务内一致性比较；允许缺少出口 IP。
- **按新需求更新的旧断言**：r53 第 7 项原来断言"去掉保持后，这个账号会照常养号"，但它的账号在一个未结束的快速任务里，按 R59 不应该再自动养号。现在先断言"属于快速任务 → 不养号"，再把账号移出快速任务后验证原来的反向行为。
- **相关回归**（domain、infra、orchestrator、r23、r35、r41-automation、r45、r46、r52、r53、r54、r55、r55a、r56、r57、r59、r58 两项、r41-ui、r54b；每个测试时限 240 秒）：134/134 通过，0 cancelled，exit 0。三份类型检查都通过（exit 0）；构建通过（exit 0）。
- **冻结（R59，独立于 R58）**：源码 142 个文件（scratchpad `r59-source.sha`，汇总 40fb2a8d32b4），dist 132 个文件（`r59-dist.sha`，汇总 cbb71ca1bf0a）。R58 冻结的快照在 scratchpad 的 `r58-boundary/`。
- **ego 上的恢复步骤**（部署 R59 后）：账号页中这个账号的行 →"重检出口"→ 预检 → 确认（会实测出口）。通过后账号回到原美妆任务，任务按原规则继续；不通过则什么都不改。


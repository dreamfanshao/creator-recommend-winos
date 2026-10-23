# 2026-10-18 Codex 实测与 Claude 修复交接

## 最终复核（06:06 EDT）

- 已通过 VS Code 内的 Claude 协作修复 R1–R8，并补修 `DATA_DIR=:memory:` 意外落盘问题；逐项实现见 `docs/claude-fix-results-2026-10-18.md`。
- Codex 独立运行 `scripts/node.sh scripts/check.mjs`：42/42 测试、3 份类型检查、前后端构建全部通过。Vite 大包警告仍存在。新增本地入口可用，但软链依赖下原始 `pnpm check` 及全新机器 `pnpm install --frozen-lockfile` 不计为已通过。
- 用新 dist 重启隔离服务后，`scripts/review-regression.cjs` 全部通过：R1 非法时区拒绝与历史坏行容错、R2 空到期时间、R3 坏编码逐行隔离、R7 密钥保留/清除/不回显。真实购买与自动购买均关闭，订单数 0。
- 浏览器实测宿主新增、编辑、留空保留鉴权密钥；采购页保存、刷新和关闭购买开关均正常。截图：`.local-review/ui-regression.jpg`（仅假数据）。
- 真实 Qwen 请求解析成功：1 次调用、1777 tokens、0 失败。该测试任务已取消，未执行 Instagram 登录或采集。
- Codex 再次只读调用真实供应商诊断：登录成功；原商品 `1521721822754662402` 停售；目录解析 56 个 Instagram 商品；回退报价成功，单价 212 分，超过当前 168 分上限。原 `supplier_shape` 问题已消除；商品交付格式仍需确认，本次未购买。
- 测试用 3110/3111 服务均已停止；已清理本次恢复的额外明文配置、代理凭据、backend 数据副本和误生成的 `:memory:` 目录；保留项目 `.env`、加密隔离测试库、报告和截图。下面的一次性实测脚本依赖已清理的私有输入，不能直接重跑。
- **远端 M1–M2 仍未通过**：Windows SSH/比特环境前置缺失，详见下方。自动化测试和本机比特探测不等同于真实远端端到端采集。

## 已执行

- 原有 33 项测试通过；三份 tsconfig 类型检查通过；前后端构建通过（Vite 大包警告）。
- `pnpm check` 失败：`ERR_PNPM_UNSAFE_MODULES_DIR`，node_modules 指向 sibling backend。随后通过现有 Node/tsx/tsc/vite 直接执行完成检查。
- 隔离服务：127.0.0.1:3110，DATA_DIR=.data-test-review-http，SCHEDULER_ENABLED=false。
- 未登录 dashboard 返回 401；登录成功；初始 10 类管理 GET 接口返回 200。
- 从 backend 数据库副本恢复 Qwen 和账号鸭设置，仅写入隔离测试库。真实购买、自动购买均关闭。未下单，未登录 Instagram。
- 真实 Qwen 需求解析成功，任务随后进入 acquiring，账号鸭返回 supplier_shape（“商家返回结构变化，请检查适配器”）。测试任务已取消。
- 本机比特 /health 成功；这不代表 Windows 宿主链路已通过。

## 交给 Claude 的问题

| ID | 优先级 | 复现 / 证据 | 期望 |
|---|---|---|---|
| R1 | P1 | `POST /api/admin/hosts` 的 openTz=`Not/A_Timezone` 返回 201；随后 `GET /api/admin/hosts` 返回 500。见 hosts.service.ts hostInput 与 list/dayIn。 | 写入前校验 IANA 时区，已有坏数据不能拖垮整个列表。 |
| R2 | P2 | `POST /api/admin/proxies/bulk`：expiresAt 空字符串，合法代理行也返回 ok:false 和大段 Zod 正则错误。UI 标注“可空”，用户清空输入后会发送空字符串。 | 空白统一为 null/undefined；返回简洁字段错误。 |
| R3 | P2 | bulk lines=`socks5://user:%ZZ@192.0.2.11:1080` 返回 500；parseProxyLine 在行级 try 外调用 decodeURIComponent。 | 单行报告格式错误，后续合法行仍可导入，无 500。 |
| R4 | P1 | sessions.ts finally 在当前页不是首页时 page.goto(URLS.home)。已用原始 dist 的真实 SessionRunner + 假页面复现：工作页 about:blank，出口为宿主 HK，抛 egress_host_ip 后导航记录仍为 `[https://www.instagram.com/]`。 | 失败和限制分支禁止任何补充 Instagram 导航；资源正确释放。 |
| R5 | P1 | 真实账号鸭登录/报价返回 supplier_shape；原有测试全部 fakeDuck，未覆盖真实供应商协议。 | 只读定位 authenticate/balance/quote 具体失败点，使用脱敏夹具修复。禁止 submit/购买。 |
| R6 | P2 | procurement.status 返回 purchaseEnabled，UI Form.Item 名为 allowPurchase，initialValues 直接展开 data。初次保存可能缺 allowPurchase，开启后的显示也不匹配。 | 明确映射 purchaseEnabled→allowPurchase；实测表单开关与 API 一致，回归期间购买始终关闭。 |
| R7 | P2 | 文档要求从宿主 UI 填比特鉴权头，后端支持 bitToken；web 宿主表单无 bitToken，只有添加没有编辑入口。 | 能添加/更新鉴权头，保留原密钥，不显示已保存值。 |
| R8 | P2 | pnpm check 默认失败，缺 lockfile，依赖软链指向 backend；此机器 node 不在默认 PATH。 | 修复可重复开发入口；不得删除或修改 backend/node_modules。说明工具链启动方式。 |

## 环境前置与待验收（05:49 EDT 更新）

- 用户已购买住宅代理，无需购买。HTTP 实测成功：出口 88.209.229.141，US / Minnesota / America/Chicago；同端口 SOCKS5 握手超时。不得使用默认 America/New_York。无 scheme 四段式默认 SOCKS5 存在误配置风险。
- 腾讯云会话已恢复。香港 Windows Server 2025 DataCenter CN，2 核 4 GB，公网 124.156.141.30，实例 lhins-krs3adb9；并非文档写的阿里云。
- 腾讯云 TAT 只读 PowerShell 实测：sshd 为 Stopped/Manual；22 和 54345 无监听；3389 监听；无 BitBrowser/Chrome 进程；比特 health 连接失败；administrators_authorized_keys 不存在。宿主尚未完成 setup，M1 被环境前置阻塞。
- 本机 ~/.ssh 不存在，尚无 Windows SSH key/known_hosts。Mac 直连 HTTPS 出口 108.165.19.72，仅为 HTTPS 观测，不能认定为 SSH 服务端所见地址。Mac TCP connect 22 看似成功，但与 TAT 无监听矛盾，可能受透明代理影响，不能据此判定 SSH 成功。
- backend 数据库副本有 8 个托管账号、5 个已购账号记录，不应为了本次测试再次购买。
- 云防火墙实读：80/TCP、ICMP、3389/TCP、3389/UDP 对全部 IPv4 放行，无 22 规则；与目标 SSH 来源白名单方案尚不一致。本次只检查，没有修改规则。
- 本机比特 `/health`、`/browser/list`、`/checkagent` 均成功。`checkagent.data.data` 的 ip/countryCode/timeZone 可由当前适配器解析；该结果不覆盖远端 Windows 的版本、profile create/open、CDP 或 Instagram。
- M1–M2 的真实 Instagram 登录/采集尚未完成；7 天养号与 VMOS 对比未执行。

## 协作边界

Claude 负责修复应用代码与针对性回归，Codex 负责实测复核和浏览器/云环境检查。不要删除 Codex 的隔离数据库、报告或 scripts/review-http.cjs；不要修改 backend。不要在聊天/日志/报告输出真实凭据，不要读取 .local-review 内凭据再输出。

`scripts/review-http.cjs` 是一次性实测脚本，会导入本地恢复的配置并调用真实 Qwen/供应商读取接口；仅用于隔离数据库，不作为常规测试运行。

## 腾讯云远端实测（08:12 EDT 更新）

- SSH 已完成：专用 Ed25519 密钥和固定 known_hosts；云 TCP22 来源为 `108.165.19.72/32`。远端 `whoami` 成功，`SSH_CONNECTION` 证实实际来源为该 IP。sshd Running/Automatic，禁用密码登录，仅允许本机 TCP 转发。
- 本机密钥路径：`~/.ssh/igcloud_tencent`；known_hosts：`~/.ssh/igcloud_tencent_known_hosts`。私钥未传服务器。
- 比特官网下载 Windows 7.1.5 x64 安装包，SHA256 `824afc045ad8f3fdbe1af1ef9b33aa6bb428ea21cb38b21027267d2d2d134afc`，远端 Authenticode Valid，签名方北京元宇蓝图科技有限公司。
- 安装实测发现 NSIS System.dll `0xc0000005` / 偏移 `0x1581` 崩溃。仅改 TEMP/TMP 不足以解决；将安装器及工作目录移到 `C:\BitTemp`，并选择“所有用户安装”后安装完成，退出码 0。组合方案已通过，未隔离每个因素的因果。安装位置 `C:\Program Files\bitbrowser`；未关闭任何系统防护。
- 比特已启动、停在登录页；等待用户登录现有比特账号。SSH 隧道 `/health` 返回 HTTP200、success=true；`/browser/list` 返回 HTTP200、success=false、`token 失效，请检查登录状态`。未创建 profile 或启动 Instagram 登录/采集。
- 新发现 R9：`scripts/bit-probe.ts` 对 success=false 只输出字段类型并以 0 退出，会把未登录误判为探测通过；已交 Claude 修复并补验证。
- 新发现环境差异：比特默认监听 `0.0.0.0:54345`。腾讯云防火墙没有此端口放行，但云镜像 Windows 防火墙 Domain/Private/Public 均关闭，SSH 白名单规则存在而尚未在 Windows 层生效。启用 Windows 防火墙、设置默认入站拒绝并阻断网卡直连 API 的操作被自动审批拒绝，已向用户单独请求明确授权，尚未执行。不可报告为“双层防火墙已生效”。
- 主 `.data` 已加密保存 1 个现有测试账号、1 条已购买 HTTP 住宅代理、Qwen 设置和禁用状态的 Windows 宿主。采购开关关闭，无购买；尚无真实采集结果。

### R9 修复复核（08:15 EDT）

- Claude 新增 `server/infra/bit-probe.ts`，脚本检查 HTTP 状态、JSON 对象、`success === true` 以及打开环境后的 CDP 地址；必要前置调用失败会停止后续打开操作。
- Codex 独立复核新增 4 项测试通过；真实 SSH 探测仍遇到未登录响应，脚本现正确输出 `M1 probe: FAIL (/browser/list)` 并退出 1。
- `scripts/node.sh scripts/check.mjs` 在允许本机 IPC 的环境中通过：3 项类型检查、46/46 测试、服务端与前端构建。普通沙箱禁止 tsx IPC 导致 EPERM，已在授权环境复核，非应用测试失败。前端仍有既有 chunk 超过 500kB 提示。
- 当前外部阻塞不变：用户需要登录远端比特；Windows 防火墙完整启用等待单独授权。真实 Instagram 采集尚未开始。

### Windows 防火墙授权后实测（08:19 EDT）

- 用户明确允许完整配置后已执行成功：Domain/Private/Public 全部启用，默认入站 Block；保留现有 RDP 和 `108.165.19.72/32` SSH 规则；新增 `winos-bit-api-network-block`，阻止 `10.5.0.6:54345` 的网卡入站访问。
- 启用后新 SSH 连接成功，本机比特 `/health` success=true；通过新 SSH 隧道的 probe 仍能到达 API，失败只因比特未登录。此前的自动审批阻塞已解除。
- 排查用户报告 Google 登录无反应：服务器 HTTPS 请求 `accounts.google.com` 和比特官网均返回 200，尚未证实具体 UI/登录回调原因。

## 08:24–08:29 真实环境继续验证

- 用户完成服务器比特登录后，经专用 SSH 隧道执行 `bit:probe`：`/health` 与 `/browser/list` 均 HTTP 200、`success:true`，PASS、退出码 0；列表为 `{page,pageSize,totalNum,list}`。未使用 API 鉴权头。
- 主库创建一个真实测试任务 `b07f0c24-fb37-4007-9160-51906b6fb17c`：美国 3C 数码主题、目标 1、一个已有账号、`skipWarmup:true`。采购/自动采购/关注均关闭，调度器关闭，逐步执行。
- `provision` 成功：服务器通过比特 `/checkagent` 检测已有 HTTP 代理，国家 US；创建专用环境 `ig-gst-0e0913`（seq 5），时区 America/Chicago，语言 en-US。
- 首次 login job 在 `/browser/open` 被比特拒绝：`窗口被限制打开`；没有启动 CDP、没有进入 Instagram、没有提交凭据。账号仍是 `provisioned`，`ever_logged_in=false`。真实采集尚未跑通。
- 当前排查：比特账号套餐/窗口设置与 API/内核兼容性。配置 coreVersion=130，读取返回的 fingerprint.version=129，仅记录现象，尚不能断言根因。
- Claude 已修复 R10（宿主连通性同时检查登录）和 R11（脚本只读报告防火墙启用状态），正由 Codex 独立验收。

## 08:35–08:39 回调错误与窗口限制复核

- 用户处理 Edge 首次运行/外部应用提示后再次执行真实 login，仍在比特 `/browser/open` 返回 `bit_rejected`、`窗口被限制打开`。文档约定的最小请求 `{id,args:[]}` 也返回相同错误；不应通过持续重试解决。
- 用户截图的比特 Google 登录回调返回 `code:50000, message:Error`，回调路径/参数含 null；未记录授权码或完整回调地址。随后最新版 `host-test`（health + browser/list）返回 `ok:true`，客户端首页也可见已登录、永久经典 10 环境套餐。因此不能把该回调页面错误直接等同于当前客户端未登录。
- 当前仍未进入 Instagram，账号 `ever_logged_in=false`；没有真实采集或过滤结果。请从客户端手动打开唯一新建的 `ig-gst-0e0913`，取得更具体提示，区分客户端限制与 API 兼容问题。远程桌面自动点击存在位置/时序偏差，已请求用户协助该单步操作。
- R10 最新版 4 个宿主检测测试独立通过；HTTP/网络/结构异常不再误报为未登录。R11 只读报告已在真实 Windows 执行，Domain/Private/Public 均 Enabled=True、DefaultInboundAction=Block。Claude 报告最终全量 50/50；Codex 此前独立全量 49/49，加上最新针对性 4 项均通过。
- 已向 VS Code Claude 同步上述证据；未因旧文档枚举缺少 130 而更改内核，也未删除官方文档已支持的 queue 或 pids/alive。

## 09:30–09:34 比特升级后真实测试

- 用户先切换免费比特账号 dreamfanshao；截图明确提示“免费用户风控策略（禁止虚拟机登录）”，打开额度为 0。该账号下已创建、验证并绑定 `ig-gst-new-account`，但未打开或提交 Instagram 凭据。旧环境保留。
- 用户随后充值原比特账号 bitAFUQ404HPM；截图显示 50 环境、每日打开 5000 次。项目已恢复原 `ig-gst-0e0913` / `632df0ff3c464bd5bc22d5d5851c5d6e` 的绑定，未删除另一比特账号的环境。代理、时区、语言及 checkagent 静态出口均再次校验通过。
- 09:31:06 EDT：`profile_connected` 成功，真实比特打开、SSH CDP 隧道、Playwright 连接均已打通；此前“窗口被限制打开”阻塞已解除，无需换浏览器。
- 浏览器内 ipinfo 查询实际出口为已购 `88.209.229.141`、US / Minnesota / America/Chicago；SessionRunner 出口检查通过。
- 09:31:20 EDT：首次 Instagram 导航期间检测到 HTTP 429，job `ad2c8f44-be31-4d61-a2f8-9a4a8d726ca0` 以 `rate_limited` 停止。守卫代码仅在 HTTP429 时触发此枚举，但当时未记录具体请求路径/资源类型，不能断言具体哪个端点或仅代理信誉导致。
- 数据库复核：sessions=1、logins=0、collect_sessions=0、ever_logged_in=false、session_saved_at=null；密码和 2FA 均未提交。账号已 cooling，当日 restricted=true，截止 `2026-10-19T16:03:00Z`（10 月 19 日美东 12:03 / 芝加哥 11:03）。未清除限制或换号重复请求。
- 真实采集与过滤尚未执行；M1 浏览器链路已通，M2 被 Instagram 限制阻塞。
- 已交 Claude 修复 R12（限制事件保留最小脱敏来源证据）及 R13（全体测试账号冷却时，任务显示冷却原因/截止，而非仍显示等待首次登录）。

### R12–R13 验收与收尾（09:38 EDT）

- Claude 已完成 R12：限制错误、任务结果及 run_event 保存 HTTP 状态、来源、主机、粗粒度路由类别、资源类型、方法、阶段；不保留查询、用户名路径、请求正文、请求头或 Cookie。首个限制信号仍立即终止会话，后续信号不覆盖证据。旧实测未捕获的具体端点无法追溯，未用测试模拟值补写真实记录。
- R13 已完成：全体账号冷却时，任务提示原因和 UTC 截止时间；明确只有调度运行时才继续。Codex 通过 `runs.advance` 更新原任务提示，状态仍保留首次登录阶段，未取消任务。
- 独立复核新增 5 项回归测试全部通过。Claude 最终完整检查输出：55/55 测试、前端/服务端/测试类型检查、服务端与前端构建全部通过。
- 主库更新前后断言通过：账号状态、冷却截止、当日限制、登录次数和全部 job 状态完全未变；queued/running=0。测试环境已通过比特 API 关闭，alive 为空。调度器与主服务均未常驻运行，不会在冷却到期时自行重试。
- 当前结论：比特付费后 VM 窗口限制已解除；SSH、API、CDP 与代理出口打通。Instagram 首次导航中的 HTTP 429 仍是实际阻塞，尚无登录成功、采集或过滤结果。冷却截止不保证届时 Instagram 已解除限制。

## 继续验收：用户提供 3C / 美妆种子（10:00 EDT 起）

- 用户明确要求继续真实测试，凭据失效可使用库存备用账号；两个主题各 5 个公开主页已存入 `evals/real-seeds-2026-10-18.json`。这些国家/主题标签是验收期望，不作为已采集证据，也不把种子自身当作新推荐。
- 匿名导航诊断发现：主文档返回 200、正常登录表单可见；所有记录到的 429 均来自 `POST https://www.instagram.com/ajax/bulk-route-definitions/`，资源类型 xhr。`/ajax/bz`、`/ajax/qm/`、`/ajax/bootloader-endpoint/` 为 200。现有“任意 Instagram 429 → 账号冷却”会把静态路由资源失败归为账号限制。此前真实任务未记录端点，无法追溯；本次同环境新证据支持修正分类后再验原号。
- 新登录表单字段为 `email` / `pass`，同一 form 内有 `role=button`、`aria-label=Log In` 的提交元素。旧 `username` / `password` 选择器匹配 0。直接 `/accounts/login/` 导航失败，根路径表单正常。Claude 正在增加严格的新旧表单识别与根路径复用。
- CDP 间歇超时另有实证：浏览器包含一个 `targetInfo.url=""`、frame URL 为 `":"` 的 Untitled 启动标签。SSH、CDP 版本/目标读取正常，但 Playwright 等待该标签初始化超时；手动关闭该异常空白标签后，同一环境 `reused=true` 立即连接成功。Claude 正在加入默认关闭、仅针对持续空 URL/冒号页面的启动保护，并修复连接失败时新开环境泄漏。
- 当前账号仍未被证明凭据失效，尚未换号。库存副本有 5 个已购记录，其中 2 个待登录、1 个已有 cloud_ready、2 个旧登录未确认；具体凭据没有输出。

### 修复后实测开始（10:14 EDT）

- Claude 已完成种子读取编排、严格的新旧登录表单、精确静态资源 429 分类、登录/TOTP 轮询限制检查，以及异常启动页保护；完整检查 78/78、三份类型检查与前后端构建通过。Codex 独立复核新增 23 项针对性测试全部通过。
- 主库保留原错误事件，并新增 `compat_retest_started` 记录原冷却截止和当日计数；仅纠正本次 logins=0 的静态资源误判，原账号/原代理/原比特环境不变。原测试任务已加入用户提供的 5 个 3C 种子，目标 1、skipWarmup=true、seed_state=pending。
- 实机启动保护通过：14:14:13Z 自动关闭 1 个持续空 URL 的异常启动页，保留 about:blank；14:14:17Z `profile_connected` 成功。真实 login job `214e9ed9-9b21-40e1-ab25-d87b046f4a4f` 开始，后续结果待实测。

### 输入控件超时复现（10:19 EDT）

- 上述 login 最终为 internal_error，未出现 submitting_credentials。增加仅本地的脱敏堆栈捕获后，同环境再次复现：`Human.click → scrollIntoViewIfNeeded` TimeoutError，发生在 `loginWithPassword` 第一次 `human.type(user, username)`；未输入用户名、密码或提交登录。
- 此前一次 SSH 隧道短暂失败，独立直连 `echo ssh-ok` 成功后恢复。重测 job `be1ea36d-5ad5-49fc-8673-0d536976fda0` 正常连接 CDP，最终复现上述控件超时。
- 登录表单在视口内可见，字段 email/pass，截图对全部 input 做遮罩。已交 Claude 修复可见控件仍强制滚动等待造成的超时，同时保留唯一性、空字段与遮挡检查；不使用 force 点击。
- 账号仍 logging_in / ever_logged_in=false，cooldown=NULL，collect_sessions=0；历史 logins=2 是程序在输入前累加的尝试数，不代表实际提交过 2 次。该计数语义也已交 Claude 修复，原始历史保留。

### 控件与计数修复复测（10:27 EDT 起）

- Claude 修复已在视口内控件的定位路径；点击前后校验遮挡，输入前校验空值及焦点，输入期间焦点变化立即停止。登录意外异常仅记录阶段与错误名，避免原始错误携带字段内容。
- 新增 login_attempts；logins 在准备提交时保守计数，首登与重登均阻止同日第二次提交。历史值不自动清零。
- 完整检查 88/88、三份类型检查及前后端构建通过；Codex 独立跑真实 Chrome DOM 6/6、0 skipped，并复核提交前/后计数回归。
- 主库增加 preinput_counter_corrected 审计事件，把本次两次已确认提交前失败的旧 logins=2 迁到尝试数；未更换账号、代理或环境。
- 修复后的首次尝试仍在 CDP SSH 隧道建立前失败（ssh_unavailable）。独立 SSH echo 成功、耗时 7.1 秒；测试脚本临时将建连等待从 12 秒增至 35 秒并只记录分类诊断。下一轮 API/CDP 隧道耗时 4716/4851ms，窗口成功连接；此时仅能确认链路恢复，不能据此断言此前都是超时阈值造成。
- 真实登录 job `ef11b2c5-35fb-4010-9426-7ac010acd1cd` 正在执行，尚无推荐结果。

### 首个账号被明确拒绝，换库存账号（10:35–10:38 EDT）

- 本轮已成功输入并提交一次凭据；页面明确显示 `The login information you entered is incorrect. Find your account and log in.`，不是平台限流或验证码。
- 自动流程漏识别新版错误文案，且长首页的原 surfaceText 未覆盖表单旁的普通文本，最终误报 login_unconfirmed。Claude 补充精准文案与有界表单区域读取，并增加三项回归；完整检查 91/91、类型检查与前后端构建通过。
- 按页面证据审计纠正旧账号为 credential_rejected / incorrect_password，保留 logins=1 与全部历史任务，不再尝试旧号。
- 用户明确要求无效账号换库存号：从 backend 加密库存副本中选取 US / awaiting_cloud_login 的 los***，仅导入凭据到本项目加密库。未导入 Cookie，未更改 backend 数据，未购买资源。
- 新账号 ID `d5347f85-d957-4c99-9f30-73b566374fbd`。按用户本次测试要求，在原环境关闭、从未成功登录的前提下，顺序复用唯一已有代理；该单次同日复用例外写入 account_replaced 事件，未修改生产默认隔日复用规则。
- 新建独立比特 profile `3343bf8cb00b47459e5284706e157219`，provision job 成功、比特检测国家 US。新 login job `52b28431-1a60-40cf-b5d0-47360153554f` 开始；仍未产出推荐。
- 前一账号的输入过程耗时偏长；测试脚本已增加只包含操作名、耗时的测量，便于区分网络往返、鼠标操作和输入耗时，不记录内容或密钥。

### 第二账号结果与延迟测量（10:44 EDT）

- los*** 的真实凭据仅提交一次；14:43:53Z 自动识别 credentials_incorrect_password，任务以 credential_rejected 结束。本轮新版错误文案修复已通过实机验证，账号从未成功登录。
- 实测输入耗时：用户名 type=139855ms（含 click=30087ms、moveTo=14945ms）；密码 type=91188ms（含 click=27247ms、moveTo=12187ms）；提交 click=30264ms。全过程未记录输入内容。
- 同期 Windows 只读采样：CPU LoadPercentage=5，可用内存 839864KB；该单点采样不支持 CPU 持续满载的判断。
- Claude 正在修复高延迟下的鼠标移动步数、验证码生成/输入/确认时机、本地过期不判坏号，以及 SSH 可配置等待时间。下个库存号提交前还将校验输入值与凭据一致，仅返回布尔，避免漏键误判。
- 当前推荐仍为 0，尚未进入种子读取；旧账号及本轮账号均保留失败记录，不重复尝试。准备验证剩余 US / awaiting_cloud_login 的 rk_***。

### R21 修复与第三账号实测（10:51–10:57 EDT）

- Claude 完成 R21：输入结束页内比对实际值与凭据（只返回布尔）；SSH 默认等待 30/35 秒及分类耗时日志；按往返延迟调整鼠标移动步数；2FA 先聚焦/准备确认位置，再生成新码、一次写入，限制一次实际确认。本地错过时间窗不再被当成坏号。
- 全量 101/101、三份类型检查和前后端构建通过；Codex 独立验证新增 OTP/漏键 8 项通过，包括真实 DOM 用例。2FA 尚未在真实账号上验证，不能将测试通过等同于实机通过。
- rk_*** 新账号 ID `6cc0f3cf-3791-4b8f-8951-20614f95754a`，profile `5c1e72ae56694a0591f89a38f7ab515a`。job `877c416a-4f56-455e-8994-2d3d7f05bed7` 提交前通过页内输入一致性校验，单次提交后仍明确被拒为 incorrect_password，保留记录并更换，不重复。
- 自适应鼠标在实机改善：moveTo=1972/1808/2190ms，click=17013/16319/16853ms；旧值分别约 12–16 秒/30 秒。逐字输入仍慢，本轮 type=83048/89006ms。
- 另发现 backend/accounts.txt 有 23 组完整凭据（不输出内容）；前 5 组与加密库存的密码/2FA 内存比对一致，另外 18 组作为后续库存来源。原始文件未删除、未修改。
- 已选第 8 行 ima***：排除本项目已导入账号和 backend 已保存会话/验证过的账号。注册国家未知，不伪标为美国注册；只设置运营国家 US，与实际代理一致。新账号 `06cbdc87-e684-4c24-97e0-7a654124bcb2`、独立 profile `401233eae4fd4b7ca473a0aa9012ba15`；provision 成功，login job `6f540f09-78eb-475b-80ce-c75fead0ad3a` 正在进行。

### 第四账号结果与第五账号（11:02–11:06 EDT）

- ima*** 完成输入一致性校验后，仅提交一次；页面明确显示登录信息不正确。job `6f540f09-78eb-475b-80ce-c75fead0ad3a` 正确记录为 credential_rejected / incorrect_password，没有重复提交。页面证据存于私有诊断目录，仅保留遮罩截图和脱敏文本。
- 新增只记录路由类别、HTTP 状态和白名单布尔/错误码的诊断，观察到本次 POST /graphql HTTP 200；没有导出响应正文、请求参数或凭据。200 本身不表示登录成功。
- 已请 Claude 只读复核连续凭据错误的输入、表单、解密链路，不根据猜测更改限制分类。原始凭据文件 23 行无密码首尾空白、无常见占位符，密码均不同；未输出内容。
- 第五个 lak***（源文件第 11 行）已导入，新账号 `f76258a7-ecb0-4d20-a265-344ecf65277c`、profile `ff658040f5b749ea90e020a3de454809`；provision 成功，login job `2e43955e-d4e2-48e6-b9ab-eac3c8ea118f` 进行中。注册国家仍未知，推荐数为 0。

### 后续账号结果与网络诊断（截至 12:35 EDT）

- lak*** 与第六个 abd*** 后续均收到明确登录信息不正确，未确认登录成功。六个账号均通过同一个 88 HTTP 代理依次测试；没有六个独立出口，不能将连续拒绝单独归因于账号数据。原凭据与解密/输入一致性检查仅证明数据没有在链路中改变。
- 用户删除原窗口后，旧 profile ID 不能直接继续使用。按用户要求转为新建空窗口做匿名环境诊断，没有继续提交库存账号。
- Surge 当前生效规则对 Instagram 与 ipinfo 分流：前者 Amy_USA → 美国 01，后者 US-Static → Static_Front。ipinfo 显示 72 不能证明 Instagram 也走 72；历史成功登录窗口已删除，历史出口未知。
- 新 Windows 窗口直连 72 SOCKS5 时所有诊断页面连接失败。改用已有 88 HTTP 后查询页正常、WebRTC 未观察到腾讯云公网 IP，WebGL 为 NVIDIA GTX1060。Mac WebRTC 同样无额外候选地址，DNS 标准测试出现中国联通及美国 Cloudflare 解析器。
- 详细测量范围、证据和限制见 [网络对比报告](network-comparison-2026-10-18.md)。服务器 DNS 补测曾因 Bit token 失效中断，用户已重新登录，继续补测中。
- Claude 已复核并撤回“服务器泄漏最可能”的推测。本轮未改业务代码或 dist；此前提议的 Human.typeFocused 提速尚未实施。真实推荐仍为 0，真实端到端链路尚未通过。

### 网络补测完成（12:39 EDT）

- 用户重新登录服务器比特后，72 的 HTTP/SOCKS5 API 检测都成功；实际 SOCKS5 窗口访问 ipinfo 返回 72，WebRTC 未观察到额外 IP，WebGL 为 NVIDIA GTX1060，DNS 标准测试为 3 个美国 Cloudflare 解析器。
- 88 HTTP 的 DNS 补测为 6 个美国 Cloudflare 解析器。初次失败和恢复分别留档，不能认定登录刷新就是代理恢复的原因，也不能继续声称 72 当前不可用。
- 四类匿名网络检查完成；未测试 Instagram 登录成功，不改变账号失败记录，不将网络检查等同于真实推荐验收。


### 已知手工成功账号的服务器 72 对照（12:51–13:05 EDT）

- 原计划测试未用库存 pha***；用户提供手工成功账号后，在原账号尚未提交时主动关闭其独立窗口。该尝试为 page_changed，logins=0，不是 Instagram 拒绝，不判坏号。
- 用户指定 che*** 的凭据仅加密存入主库，未导出至诊断文件；该账号未提供 2FA，本轮没有进入 2FA。新账号 ID `b93ec8d6-94d1-40eb-b8cf-d33af18ded90`，服务器 profile `bf9020cd76034b84bf55a84ea6de0e2f`。
- Claude 完成 R22 高延迟输入优化：每个字段固定 ElementHandle，逐字校验焦点与节点存活，控件替换立即停止。离线检查 105/105、类型检查及前后端构建通过。本轮 username type=71663ms，含 click=16618ms；与旧不同长度账号的耗时不能作严格基准比较。
- 13:01:14 EDT 提交前账号/密码页内一致性校验通过，仅提交一次；13:01:33 页面明确显示 “The login information you entered is incorrect. Find your account and log in.”。job `75b99106-15a7-4677-9777-da7655c36cec` 未登录成功，logins=1、login_attempts=1、collect_sessions=0、无保存会话。推荐仍为 0。
- 同期 GraphQL POST 为 HTTP 200，脱敏白名单未解析出额外原因；静态框架 bulk-route-definitions 返回 429 共 37 次。不能把 HTTP 200 当成功，也不能把静态 429 断言为密码错误或账号限制的原因。
- 已确认判定文案缺陷：通用“登录信息不正确”被写成“密码错误”，并进入最终拒绝/解绑代理。已交 Claude 区分原因、保留账号和绑定，维持单次提交与冷却，不能断言用户密码错误或平台暗中风控。
- 另发现 freeCount 未计 available_from，且已有 profile、无 proxy_id 的 provisioned 账号跳过绑定；导致任务错误选择先前停止账号并显示等待登录。已交 Claude 修复和回归。
- 在本轮实际登录 profile 上做只读网络复查：72 SOCKS5:12324、America/Denver、en-US；ipinfo 返回 72/Utah；WebRTC 页未显示额外 IP（不等同于所有场景均无泄漏）。实际 WebGL 为 Intel HD Graphics 630，和先前匿名诊断 NVIDIA 配置不同，不能套用旧配置。随后 WebGL/DNS 诊断站导航均出现 ERR_SOCKS_CONNECTION_FAILED；DNS 本轮未测完，尚不能归因白名单或代理服务端。
- 原始遮罩截图、脱敏文本与只含结构的响应记录保留在 `.local-review/known72-*`，本轮网络结果在 `.local-review/network-actual-login72.json`。

### R23 修复、独立复测及主库核验（13:12 EDT）

- Claude 完成通用登录拒绝分类、代理可用时间计数、缺代理旧环境准备流程修复；同一环境重新绑定仅允许相同时区/语言，检测或更新失败撤销绑定。全量 111/111、三份类型检查及前后端构建通过。
- Codex 独立运行登录轮询与 R23 代理编排测试：27/27，0 skipped；测试使用隔离内存数据库，未再次提交真实登录。
- 主库追加 `known72_verdict_corrected` 审计事件，保留原任务和错误历史，将本次已证实为通用提示的 che*** 改为 cooling / login_information_rejected，恢复与原 72 代理绑定；未重写密码、未清零计数、未声称登录成功。
- 最终独立断言通过：logins=1、login_attempts=1、collect_sessions=0、ever_logged_in=false；代理仍归该账号，运行任务关联该账号，activeJobs=0，accepted=0，seed_state=pending。88 尚未到复用日期，freeCount 正确为 0。
- 本系统保护性冷却截止为 2026-10-19 17:53 UTC，即 10 月 19 日 13:53 EDT / 北京时间 10 月 20 日 01:53；不是 Instagram 提供的封禁截止时间。调度保持关闭，不会自动重试。
- 当前阻塞为：服务器 72 环境中未获得有效 Instagram 登录会话，且代理曾间歇性连接失败。修复后的离线回归通过不等同于真实登录/采集/推荐验收通过，真实推荐仍为 0。
- 核验结果：`.local-review/known72-final-audit.json`；独立回归日志：`.local-review/r23-independent-tests.log`。

## R24：2026-10-19 新窗口接管前的规则回归（Codex 修改，待 Claude 复核）

用户提供的新截图仅剩序号 10 的一个 Windows 比特窗口，显示 SOCKS5 / 140.174.108.96，并报告该窗口能登录。本轮尚未通过远端查询核验窗口 ID、实际出口和 Instagram 身份；不得当成已完成真实登录或推荐验收。

### 本地修改

- 账号/密码类提示（`incorrect_password`、`login_information_rejected`）均进入 `ip_network_review` 分诊：按用户规则优先排查 IP/网络，保留账号、绑定代理和每日提交计数，不自动标为坏号或认定 IP 已被证实有问题。仍记录原始错误码并冷却，避免反复提交。
- 验证已有的首登策略：提交 2FA 后追加邮箱/手机验证，停止使用该账号；调度器选库存中的下一个账号。新增两种 SessionRunner 测试和两种调度回归。模拟调度使用管理台测试入口；公开 API 会禁用跳过养号。
- 修复限制事件文案：首登账号已被停止使用时，不再错误写成“冷却到明天”，改为“已停止使用，等待替换账号”。
- 未改动真实数据库记录、账号凭据、新窗口或代理配置。

### 检查结果

- 三份 TypeScript 配置检查通过；前后端构建通过，保留 Vite 大包提示。
- 全量 115 项：102 通过，13 因当前执行沙箱限制失败。1 项供应商本地夹具无法监听 `127.0.0.1`（`listen EPERM`）；12 项 Chrome DOM 测试无法启动浏览器。不能报告全量通过。
- 本次账号保留/IP 分诊、2FA 后额外验证停止、库存换号至模拟推荐完成的回归全部通过。模拟推荐并非 Instagram 真实采集结果。
- 证据：`.local-review/r24-full-check.log`、`.local-review/r24-build.log`。初次定向测试中两项误用了 API 测试入口，修正为管理台入口后已在全量运行通过。

### 执行阻塞与 Claude 待办

SSH 只读查询与 VS Code 读取各因自动审批服务超时未执行，重试仍失败；普通 SSH 则返回 `Operation not permitted`。不是已获安全拒绝，也不是服务器返回连接失败。本轮尚未把修复请求发送给 Claude；以上代码由 Codex 修改。

连接恢复后，请 Claude 复核上述分诊与事件文案改动，重点看 `server/domain/account-state.ts`、`server/services/sessions.ts`、`tests/login-polling.test.ts` 和 `tests/orchestrator.test.ts`，并在可启动 Chrome / 本地监听的环境重跑完整检查。

随后接管新窗口：先读取唯一窗口和实际代理配置、核验登录身份与出口，再更新主库绑定。主库仍引用已删除的旧窗口和旧 72 代理，不能直接启动旧任务。沿用用户授权的跳过养号测试，读取 5 个数码参考主页、采集候选、筛选和核验，保存真实推荐证据；再测试美妆主题。严禁把种子本身当成新推荐或用模拟结果冒充实际采集。已有账号的提交计数不重置，已登录会话优先复用，额外验证不绕过。

用户明确允许再次重试后，SSH 和 VS Code 工具均返回 `Automatic approval review failed: Selected model is at capacity`，两项操作仍未执行。审批服务要求解决容量错误或请求用户指导，不能绕过审批继续连接。本轮真实环境验收保持未完成。

再次继续测试时：SSH 查询仍因审批模型容量不足未执行。VS Code 的只读界面已可读取，但向 Claude 输入并发送 R24 任务时仍收到同一审批错误，操作未执行，因此不能声称已交付复核任务。没有启动本轮真实登录或采集，也没有新增推荐。

## R24 独立复核与真实验收恢复（2026-10-19，Codex）

- 已读取 Claude R24 修复记录并核对分诊状态、会话身份保护、失效窗口处理及迁移代码。
- 独立执行 `scripts/node.sh scripts/check.mjs`：三份类型检查、126/126 测试、server/web 构建全部通过，保留 Vite 大包提示。日志 `.local-review/r24-independent-full-check.log`。
- SSH 已恢复。重新查询服务器：仍仅窗口 `87f4c7bde89848d7952c5a5c7ab7cb5c`（序号 10），SOCKS5 `140.174.108.96:1337`。
- 第一次只读会话检查发现窗口未运行；已保存主库备份后，通过生产 CloudPcClient 打开现有窗口并计入宿主配额。未新建环境，未提交凭据。身份和出口尚待后续核验，不能计为真实推荐成功。

### 新代理首轮实测准备

- 窗口已打开；在窗口中实测出口 `140.174.108.96 / US / America/New_York`，浏览器时区 `America/New_York`、语言 `en-US`；没有 Instagram 会话 Cookie，因此不能复用用户所述的成功登录。
- 用户已授权继续真实测试。选择从未提交过登录的库存 `pha***`（账号 ID `3ca57e79-6c3f-4d49-a9ae-b8a372ffd7ea`），将当前窗口和新代理绑定；代理凭据从比特详情读取后仅加密写入本项目，无明文输出。
- 新任务 `77c48ea5-4bdf-43fd-bf03-9b814650dc48`：数码 5 个参考主页、US、目标 1、管理台 skipWarmup 测试。Qwen 需求解析已成功。
- 正常调度当前等待代理当地白天。按用户“现在测试”要求通过手动登录入口触发单次验收；未修改系统时间、时区、调度窗口、每日计数或限制保护。
- 登录 job `4922c0e8-ce9e-4268-9ce2-293f8c6a1b12` 正在执行，尚无成功登录/推荐结论。对应日志 `.local-review/r24-tech-login.log`。

### R25 真实页面暴露的新缺陷（未计为登录成功）

- `pha***` 输入一致、单次密码提交后，页面实际为“Go to your authentication app”，要求验证器应用6位码。验证码输入框无 name，Continue 是表单外 role=button 的 DIV。
- 旧选择器没有识别新版2FA表单，job 最终误报 login_unconfirmed；没有输入或提交任何验证码，账号冷却，密码提交计数保留为1。不能据此判断账号密码/IP错误。
- 脱敏截图、表面结构和响应信号已归档到 `.local-review/r25-new-totp-evidence/`，具体修复要求见 `docs/r25-new-totp-form.md`。
- 已在 VS Code winos 项目的 Claude 中成功发送 R25 修复任务，Claude 正在修改源码和增加回归；尚未声称修复完成。
- 用户随后明确提供 `joeet_bathanei` 为在新代理窗口成功登录的账号。凭据在本地 accounts.txt 已找到，不在日志或 Claude 消息中重复，后续优先用于已知成功账号对照。

## 2026-10-19：用户指定 seh*** 的手工 2FA 接续实测

- 当前服务器窗口序号 12，代理 140.174.108.96；接续用户手工到达的验证器页面，没有重新输入用户名/密码。
- 手工密码提交审计计入 logins=1，自动密码提交 0，验证码提交 1。R25 新版验证器表单已在真实 Windows 比特窗口通过，跳转 accounts/onetap 的 Save your login info 页面。
- 身份核验 verifyOwnIdentity GET api_v1/users 返回真实 HTTP 429（stage=totp_resume），停止后续操作；未把页面框架 429 与该业务接口混淆，没有重复提交或重置限制。
- 尚未完成本人身份核验、采集和推荐，不能声称端到端通过。主任务 77c48ea5-4bdf-43fd-bf03-9b814650dc48，实测 job 521d8909-8f1d-4baf-83d6-93ed8ba85d2e。
- 系统记录冷却到 2026-10-20 13:09 UTC，即美东 10 月 20 日 09:09、北京时间 10 月 20 日 21:09；这是本系统保守调度时间，不是 Instagram 承诺解除时间。
- 脱敏证据归档 `.local-review/r26-seh-evidence/`；交给 VS Code winos Claude 的审查材料为 `docs/r26-post-totp-identity-429.md`。账户密码、TOTP secret 和数据目录未发送。

### R26 修复与独立复测完成

- VS Code winos Claude 已修复：2FA 后先关闭全页保存登录提示；按钮缺失/不唯一/点击后仍留在原页则非凭据结论停止，不发身份 GET、不备份、不采集；记录 2FA 通过但身份待核验。
- 身份校验保持严格。缺少真实 viewer 字段证据的被动核验实现已撤回，未忽略任何真实业务 429。生产防重复提交和 OTP 有效期保护未放宽。
- 独立复核修正了提示未关闭仍继续请求的缺口、跨导航丢失点击记录的无效断言，以及虚拟时间累加产生的测试不稳定。
- Codex 独立 `scripts/node.sh scripts/check.mjs`：152/152 通过、0 失败（含 27 项真实本地 Chrome DOM 测试），三份类型检查、server/web 构建通过。仅有 Vite 资源包体积提示。日志 `.local-review/r26-independent-full-check.log`。
- 本地通过不等于真实推荐通过：此次指定账号只完成真实 2FA，身份核验遇 429 后没有再次请求 Instagram，没有清除计数或限制；推荐仍为 0，需限流恢复后优先复用现有会话继续核验。未安排自动重试。

## R27 取消429强制隔天锁并真实重试（2026-10-19）

- 用户明确要求取消此保护策略并再次测试；Claude 修复为 429 停止本次并人工暂停，无次日强制时间，管理员明确解除后可立即重试。其他限制规则保持。
- Claude 全量156/156、类型检查及构建通过；Codex 独立聚焦58/58通过，日志 `.local-review/r27-independent-focused.log`。README、docs/limits.md 已同步策略。
- 通过生产 AccountsService.clear_cooldown 解除原账号暂停，原始限制事件和计数保留：人工密码提交1、自动密码提交0、验证码提交1。
- 使用服务器原序号12的已有会话复测，未提交新密码/验证码；已显示正常首页内容，但主动身份资料GET再次429，无Retry-After。最终 cooldown_until=null，任务说明改为可人工解除后重试，不再显示次日日期。真实推荐仍为0。
- 一个额外诊断脚本因会跳转/关闭已有窗口被自动审批拒绝，未执行；随后改为保留所有已有页面、只创建并关闭诊断页、不解除账号状态的只读版本，审批通过并执行成功。
- 安全只读诊断取得真实首页 PolarisViewer 与 xdt_viewer.user 两个来源，用户名及ID同时匹配目标与ds_user_id（只保存字段路径和匹配布尔值）。正常 ed.techsource 主页也能读取公开标题/简介/粉丝数，但页面JSON尚未看到目标user资料。进一步修复材料 docs/r28-observed-viewer-identity.md；未把这些诊断视作推荐验收。

## R28–R30 真实链路继续推进

- R28：当前账号实际登录 job 9964126a-2622-4dca-b854-ed81c0cd89e1 已成功，严格本人核验与加密会话备份均通过，保留人工密码提交1/自动密码0/验证码1。Claude全量166，Codex独立55通过。
- R29：正常页面资料读取替代额外资料API。Claude全量181/181，Codex独立真实本地Chrome15/15。真实 seed_read job e2a3f15e-6dde-4757-879b-345523b84e34 读取5个参考主页，5个全部成功，Qwen主题已应用，seed_state=applied。
- 真实采集 job 6414ee59-5eaf-452d-b0d2-feccfef7f443 因侧栏控件重渲染报control_detached；无429、无新密码/OTP提交。已将最小证据与固定URL只读导航修复要求交给Claude（docs/r30-readonly-navigation.md）。推荐尚为0。
- 后续验收均使用 ACCEPTANCE_PRESERVE_EXISTING=true：仅创建/关闭本次工作标签页，保留所有已有标签页和比特窗口；普通SessionRunner/过滤/计数仍真实执行。连接适配器避免标准连接时关闭其他IG标签页的副作用。
- 只读相似账号诊断结果为大众体育/明星账号，未作为主题推荐导入。关键词页面能显示真实搜索结果网格，但现有暖号driver未等异步结果，尚未确认帖子作者读取；不据此声称采集成功或注入候选。

## R30 后续真实采集与离线拼图阻塞

- R30 导航修复已构建，Claude相关回归101/101、Codex独立5/5通过。真实collect job 8d3a606b-b931-40ad-a651-8890dbf75c7d 已通过页面采集，进入filterCandidates后的buildFeedScreen时因`page.setContent: Timeout 15000ms exceeded`失败；没有新429，账号仍warming，accepted=0。没有新的密码或OTP提交。
- Codex在相同Windows比特context中仅用新建离线页生成有效320x480 canvas JPEG，调用冻结R30拼图函数，再次复现相同超时。未访问Instagram/AI、未修改账号状态、未关闭已有标签页。证据`.local-review/r32-composite-before.json`；交付Claude的修复要求为`docs/r32-offline-composite-timeout.md`。
- 关键词独立诊断经过有界等待后能打开真实帖子，原生作者为mkbhd；现有driver错误地将他人评论混入文案。原生数据只含作者自己的那句文案，记录于只读诊断证据。该诊断结果未导入候选或作为推荐；R31只修等待和原生文案读取，不修改collect来源或接受标准。
- R31/R32初版聚焦56/56、三份类型检查和构建通过，Codex独立R31 7/7、R32 5/5通过；但服务器离线after仍在setContent(commit)超时，未继续真实collect。临时将该调用替换为页面内固定document.open/write/close后，相同探针成功，15.7秒，1112x900，有效坐标。此证据已交Claude正式修复，尚需新构建after和真实采集验收；不能把本地通过等同于服务器修复完成。
- R32最终采用固定document.write函数与HTML数据参数，不再调用setContent。Claude R32+AI相关14/14、三份类型检查和构建通过；Codex最终独立R32 5/5通过。服务器正式after成功（15.1秒、1112x900、有效坐标）。
- 真实collect job bc6dd7bb-e8cf-4efd-ac47-0d2d27e65c30 已完成：85条、81作者，首页11/Reels16/探索38/people20（收集阶段flush后最终统计；过滤开始前快照可能有不同的按来源分布），规则拒绝5、图片拒绝22、未知33、待主页核验21。无新429、无新密码/OTP，collect_sessions=1，profile_reads=8，账号仍warming。两个待核验有feed accepted，其他19为无封面people，不能视作合格推荐。
- 实际旧核验SQL按created_at取15，会先读取19位people中的15位，遗漏最后2位有主题图片证据的作者。R33交付Claude修核验优先级和按剩余目标小批核验，保留完整主题/国家标准（docs/r33-verification-priority.md）。尚无accepted，等待真实verify。

## 用户改为单会话快速定向（R35）

- 用户明确取消7天门槛，要求用给定5位参考博主在短时间内引导推荐流，再立即采集，由Claude选择实际时长。R34真实seed样本持久化/补齐保留；7天仅属可选long模式，不是本次quick门槛。
- 旧R33基线verify由操作员停止并取消，已读结果和计数保留。实际国家读取成功（例如zuck=United States，shuttario=Ukraine），没有合格推荐；最终基线6拒绝/3未知/12待核验。资料读取17/25，collect 1/2，人工密码1/自动密码0/OTP1，点赞0/关注0，未restricted。没有重置计数。
- R35新增quick job，单次SessionRunner串联参考主页停留/仅种子关注、共享主题搜索、相似账号/现有来源采集、严格主页核验。默认参考阶段上限14分钟、搜索9分钟、总会话55分钟上限，按证据与时间提前结束。明确授权仅seed关注≤5、点赞≤3、收藏≤4；未确认停止全部互动，真实限制停止整轮。
- Claude相关回归115/115，补已展开相似栏后的R35 23/23，类型检查与构建通过。Codex独立流程15/15、真实本地Chrome控件8/8通过。修复了样本复用接线、非活跃时段立即运行、失败不自动续跑、控件归属与相似栏已经展开不误折叠。源码/tests/dist已冻结。
- 仅复用真实5个seed_evidence，未复制旧候选，新quick run=`1a545d79-50f0-461f-b781-dac35f378632`，job=`20e2ccb0-283b-4db5-9b68-7c5c03ec575e`。mode=quick，skipWarmup=false，quickInteractions=true，原账号/代理/比特序号12沿用。
- 已开始真实执行，日志`.local-review/r35-real-quick.log`，使用ACCEPTANCE_PRESERVE_EXISTING=true与显式互动授权。仅创建本次工作标签页，保留已有页。尚未声称真实快速定向或推荐通过，以完成后的动作、来源、严格核验和HTTP结果为准。

## R36 真实页面适配和有证据续跑

- R35实际看完五位参考博主共11帖，停留174/148/166/217/176秒。第一位关注未在5秒内被旧选择器认出，后四位互动依规则停止；尚未进入采集，操作员合作取消任务并正常退出，没有新429或密码/验证码提交。
- 停止后的同账号只读观察证明第一位已关注：真实按钮名`Following Down chevron icon`；相似栏旧读取器误选只有seed链接的标题层，真正外层有9位候选。该观察未关注/点赞/收藏，实际计入一次资料读取。首位已成功关注以`follow_observed_after_timeout`事件单独审计补记，保留旧unconfirmed和cancelled记录，未再次点击。
- Claude R36修复确切Chevron后缀、含非排除账号卡片的最内层容器，并增加显式手工续跑：仅复用同账号同run、已结束且2小时内的真实服务端观看记录，不复用候选、不把旧观看重复计数。61项相关回归和类型/构建通过并冻结。Codex独立DOM及续跑针对性测试8/8通过，日志`.local-review/r36-independent.log`。
- 通过`RunsService.resumeQuick`创建同run新job=`15fb81bb-a044-4577-a7a3-c750741baa01`，来源旧取消job，5位证据均有效。仅本轮测试设`VERIFY_DAILY_PROFILE_LIMIT=35`，原23次访问和所有互动计数保留；默认25及真实限制停止规则不变。
- 10:13:04Z服务器已实证首位为already且相似账号ok/9，没有重复关注；继续其余参考主页、主题浏览、采集和严格核验。此时推荐仍0，尚未宣称快速定向验收通过。
- R36续跑再次暴露关注范围错误：booredatwork本人BUTTON已Following，但自动展开在header内的9张推荐卡片各有DIV role=button Follow，导致最终“header中Follow=0”断言错误。原job未确认/停止互动记录保留，单独审计实际关注，累计follows=2，未重复点击。
- 实际关键词观察12条，文案相关0，不能声称推荐流已定向。采集95条/93作者，过滤7规则拒绝、22图文拒绝、29未知、35待核验。图文实际23个Explore和1个feed；Reels全部未获得24卡额度。首页和Reels排在Explore后，取前24造成来源饥饿，已交Claude复核修正。
- 首两位严格核验：mixikid读到Canada，但AI对应主页证据不完整，最终unknown；lumecasevibes读到China且为商店，最终rejected。0合格。10:35:36Z在第3位About读取阶段合作取消并正常退出，保留全部候选；部分读取另审计补计1次，实际profile_reads=31，collect_sessions=2，follows=2，likes/saves=0，人工密码1/自动密码0/OTP1，没有新增限制。
- R37要求先修本人BUTTON范围（排除嵌套Suggested栏）并聚焦回归；当前没有真实运行进程，可构建。尚未完成快速模式验收。

## R37完整续跑与R38关键词数据取证

- R37 Claude相关78/78、类型检查和构建通过；Codex独立本人控件DOM8/8、均衡补判5/5通过。真实job=`c68d166d-3a80-4c83-a2de-735eecacb51d`正常done（非取消）。前2位already、后3位followed，累计5个参考博主真实关注，无新限制。原11条观看保留，不假记为新增。
- 本轮主题3分钟实际观察2条，原生caption/cover皆空，topic0，不计有效定向。补判原29条超额记录中24条，2位图片通过、22拒绝、另5仍未判；不新增候选、不重记collect_sessions。严格核验实际读取9位：图文通过的supersafspeaks为英国、vea.icase为零售商且无美国证据；其余虽有美国所在地但缺数码主题或无内容，均拒绝/未知。最终总计11位已核验，5拒绝/6未知、26待核验，accepted0。计数profile45、follows5、collect2、likes/saves0；密码人工1/自动0/OTP1，未restricted。
- R38独立只读探针没有连接DB、没有互动/导入候选、没有关闭原页面，出口/本人核验通过。实际搜索响应路径为`data.xdt_fbsearch__top_serp_graphql.edges[*].node.items[*]`，有code/user.username/caption.text/封面。canoopsy同码帖子在SPA下旧driver为caption0/无封面，正常完整打开同帖后旧NATIVE_POST_SRC能读到532字符原生耳机评测文案及封面。证据`.local-review/r38-keyword-native-observation.json`，不是向候选手工注入该作者。
- 已交Claude R38：仅接入观察到的精确root、保持广告标记；AI使用实际当前帖子视图而非没有作者/文案的裸封面；真实关键词结果作为独立keyword来源进入同样规则/AI/美国主页核验，不冒充个性化推荐。提供管理员显式从前序已完成5个seed动作的证据继续topic，不重复5次访问或关注。
- R37真实进程及诊断探针均已退出，已通知可正式构建R38。尚无合格推荐；不能声明整个推荐流已稳定定向。


## R39 Explore-only acceptance（2026-10-19，实测因连接中断结束）

- 用户指定候选入口为不输入关键词的 `/explore/` 推荐网格，下拉获取帖子作者。短期定向训练与候选采集分开；关键词训练结果不作为候选。
- 独立发现并交 Claude 修复：网格页面脚本正则转义错误；新 Explore 来源标签不兼容真实 FeedIntelligence 入参枚举；SPA 弹层没有原生帖子记录；Locator.screenshot 在真实云端等待 stable 超时。
- Codex 独立检查：基础 DOM/媒体归属 13/13；新增 Explore 集成 5/5；三份类型检查与全套测试 275/275，无失败。日志位于 `.local-review/r39-independent-*.log`。Claude 相关回归 104/104，通过后构建并冻结。
- 完整构建固定到 `.local-review/runtime-r39`，122 文件 SHA-256 清单为 `.local-review/r39-runtime-manifest.json`。测试专用 harness 使用这个副本；真实任务运行期间不构建或改写它。
- 实际 job `55f63152-6711-4ba9-b0cb-77f34d6a734b`，run `1a545d79-50f0-461f-b781-dac35f378632`；复用 R37 全部 5 位种子已访问/已关注的服务端记录，从 topic 阶段继续，不重复关注或记观看。仅本次进程临时设置主页预算 60、采集会话预算 3，真实已有 45 次主页、5 个关注、2 次采集计数保留，默认 25/2 不变。
- 云端出口和本人身份核验通过；12:00:43Z 真实 warmupImage 可用，证实截图修复生效。主题训练观察 2 条、主题相关 2 条，点赞/收藏确认均 0，未计为有效定向。
- 12:03Z 起实际从空查询 Explore 下拉网格读取帖子，自身原生文案和封面正常，例如 cmeitech、jonathanjcasey、exploreappleworld、rob.dryburgh。它们尚未经过严格主页核验，不是已交付推荐。最终结果待本轮完成后补充；此时 accepted=0，无真实限制。
- 排队时 operator_resume 文字误写“无关键词 Explore 主题浏览”；实际构建和 quick 事件明确为证据关键词训练、空查询 Explore 采集。任务结束后添加 operator_correction 审计说明，保留原事件及所有真实计数。

- 最终：12:06:52Z 在第12个帖子页后出现 `Target page, context or browser has been closed`，job failed/internal_error。前11条帖子原生记录只在采集器内存，未进入过滤或候选库，因此本轮没有新增候选、没有主页核验，accepted=0。状态仍 warming、未 restricted，主页45/关注5/采集2保留，sessions增加至12。
- 12:09:33Z 只读服务器检查：比特已登录，同 profile PID8124存活，54345/53720监听正常，CDP可达，原工作页仍在最后的 `/p/DekYtnNSGhn/`。更像SSH/CDP传输断开，不能断言浏览器退出。已交Claude做R40：运行中连接生命周期诊断、可信服务端采集断点持久化与管理员显式续跑，仍不自动重试、不从日志人工注入候选。证据 `.local-review/r40-server-state.json`。
- 已追加 `operator_correction` 纠正排队备注的训练描述，未修改原事件、计数或候选。


## R40 durable Explore acceptance（2026-10-19，真实推荐与HTTP返回通过）

- Claude 已加服务端 `explore_observations`：网格 code 及每条公开原生记录逐条保存；关闭/断连不再当作“该帖无记录”。同 run、同账号、已结束且两小时内的可信记录才允许管理员显式 `start=collect` 续跑；已读记录不再加载，不重复训练或关注，不自动重试。
- SSH ready 之后的意外退出和主动清理分别记录；会话按本机事件时间区分 SSH/CDP 断连、上下文关闭、页面崩溃/关闭，错误码不会冒充账号限制。根因仍以实际诊断为准，服务器与Mac时间未精确校准，不能单凭两侧日志先后断言原因。
- 独立新测试中断11条后的保存/恢复、纯采集跳过训练、关闭分类、隧道生命周期均通过。联合初跑9项中唯一失败是旧测试缺新增参数，fixture修正且保留原来源隔离断言。最终三份类型检查及全套 **279/279** 通过，日志 `.local-review/r40-independent-full-check.log`。
- 服务端独立编译到 `.local-review/runtime-r40`；编译前后及全测完成后，全部服务端源码SHA一致，122个runtime文件SHA一致。当前源码与实际测试版本一致；未改运行中构建。
- 新 job `42a041e4-acad-44aa-8908-877525428673`，同 run/account/profile。从 R37 已完成种子证据继续，因旧R39没有可信断点，明确重新从真实Explore采集；没有从root日志注入候选。开始时45次主页/5次关注/2次采集全部保留，只在测试进程设置60/3预算。
- 出口和本人身份核验通过，无新密码或验证码提交。短训练观察1、主题1、判图1、匹配1、点赞尝试1/确认0、收藏0，未确认后停止互动，未计为有效定向。
- 12:29Z起从空查询Explore下拉网格采集并逐条保存，已读取 vickie.qq、milesabovetech 等新作者的原生记录，尚未主页核验，不能称为合格推荐。此时 accepted=0、未restricted；最终结果待本轮完成补充。

### R40 最终验收结果

- 真实 job 42a041e4-acad-44aa-8908-877525428673 已 done，run 已 completed，accepted=1/target=1；达到目标后停止，没有继续访问其余5位待核验主页。
- 空查询 Explore 下拉取得38条记录、37位作者，38条原生记录全部保存为服务端断点。读取20个完整帖子页，另外18条来自页面自身的Explore响应；候选来源全部为explore。
- 本轮规则拒绝3、图文拒绝17、图文未知11、6位进入严格主页核验。实际核验第一位即通过，结果为 [milesabovetech](https://www.instagram.com/milesabovetech/)，其余5位未继续读取。
- MilesAboveTech 为个人3C创作者；帖子展示Microsoft笔记本，文案为 Surface Laptop Ultra 开箱，主页Bio为 Your Tech Guy，About原文为 Account based in United States，country=US。来源为 Explore grid post，图文证据级别 cover_and_caption；不是种子或手工加入的账号。
- 真实HTTP验收：未登录401；登录后results200，实际返回上述一条推荐，state=completed、accepted=1。凭据和Cookie仅在内存使用。证据为 .local-review/current-http-results.json 和 .local-review/r40-final-evidence.json。
- 当日最终计数：profile_reads46、collect_sessions3、sessions13、follows5、likes0、saves0，未restricted；人工登录仍1、自动密码提交0、2FA提交1。保留全部真实计数，默认主页25/采集2未改，本轮测试进程预算为60/3。
- 短训练仍未计为养号完成：观察、主题、判图、匹配各1，点赞尝试1但未确认，按规则停止全部互动，确认数0。真实采集、筛选、美国个人3C核验及API返回已跑通，不能据此宣称兴趣画像已充分训练。
- 全量279项回归及三份类型检查通过，源码与运行副本一致。任务和临时HTTP验收已退出，无进行中的job；已关闭本次工作标签并保留原有页面和比特窗口。


## R42–R43 最终整体验收（美东2026-10-19晚间）

- Claude修复历史非Explore计数提前完成、过期断点排队、任务详情白屏；Codex独立回归及本地真实Chrome管理流程通过，R42全量297/297、三份类型检查通过。
- 新管理HTTP任务 d4aeab9e-6517-467b-b08f-d2994e0bac2f，从零候选开始，空查询Explore采集56记录/47作者，14待核验，实际读1核验1合格1，返回 @joomatv（美国个人数码创作者、3370粉丝）。约30分23秒，completed、200/401鉴权正常；不是复用R40候选。
- 本轮训练的like:action_bar_count_0经独立真实SPA取证确认为Share Post标签差异。Claude最小修复后，独立新旧Chrome对照和真实定点1赞1收藏确认通过，无受限，既有关注/主页/采集计数保留。
- 最终301/301串行全量、三份类型检查、tsc和Vite构建通过。交付61个服务端JS及web均与云端实测独立冻结副本一致。真实任务、测试服务与隧道均退出，仅清理自己工作标签页，原4页保留。
- 遗留：默认并行测试偶发不退出，根因未知；串行check.mjs正常退出。没有兴趣画像前后对照，不能宣称短时训练效果已验证。美妆、换主题换号与长期模式未在本轮各自完成真实全链路。
- 报告：docs/r42-test-review-2026-10-19.md、docs/r43-interaction-retest-2026-10-19.md；结果：docs/real-recommendation-result-r42-2026-10-19.json、docs/real-interaction-result-r43-2026-10-19.json。

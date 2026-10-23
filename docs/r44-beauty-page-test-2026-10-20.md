# R44 美妆主题真实页面验收

用户要求用 ego lite 在系统页面运行完整流程，来源为 roseandben、makeupbynikkilarose、alexandra_anele、katiejanehughes、christendominique；有问题交由 VS Code 原项目 Claude 修复，再从页面复测。

## 环境和真实操作

- ego-browser skill已读取，CLI由已安装ego lite 0.6.0.16提供。TaskSpace=1，名称“美妆主题完整页面验收-20261020”，page=p1，全程复用，不直接用API创建/推进任务。
- 原5173→3100实际上连接另一个Claude研究会话的ui-data空库；保留原实例。本轮另启127.0.0.1:3101，真实`.data`，使用正常服务与正常Scheduler。采购设置保持关闭。
- 启动前无queued/running jobs；仅有旧测试b07f0c24-fb37-4007-9160-51906b6fb17c未结束。已在系统页面取消，保留历史与计数，防止继续旧登录。
- 在系统账号页从已有账号文件导入2条未用库存，只提取用户名/密码/2FA，不导入Cookie；敏感内容不输出、不交Claude。证据`.local-review/r44-imported-stock.json`。
- 美东10月20日00:31，通过页面创建快速模式、target=1、accountsPerRun=1、quickInteractions=true、完整5个美妆来源；不复用数码来源证据。
- run=`b3f75339-f384-4367-9ad5-0d4b4fe0eeab`，创建证据`.local-review/r44-ui-task-state.json`。截至创建时仍排队，不能称为已返回美妆推荐。
- 目前服务从不可变runtime-r43运行（正常main，不安装测试页适配器），便于Claude修复源码/build时不修改运行版本。只有一个主数据服务，不再打开第二个`.data`。

## Claude只读审查确认的问题

1. `applySeeds`对本任务已有账号无条件重新写topic；需求描述主题与后续种子主题不同，可将已有不兼容主题账号重绑。正常本次先借seh只读参考、账号列表空时不触发；仍是应修复的状态路径。
2. `seedRead`没有逐次配额检查，且在最后才累计读取次数；需要与每日真实读取上限保持一致，不能无限借已有账号读参考。

要求Claude只修相关主题绑定和来源读取配额、补有意义的本地状态/计数回归。不读取凭据文件、不操作真实DB/浏览器、不修改runtime副本。完整实测结果待补。

## 00:38 页面实测进展

- 正常 Scheduler 借用 seh 数码账号只读参考时，在读取前触发 `egress_unverified`。140 代理查询失败不能直接证明代理失效，seh 原主题保留。
- 任务按需求解析为美妆护肤，自动分配新库存 tam***，绑定已有 88 代理，创建比特环境成功；没有将 seh 加入美妆账号列表。
- 默认首登排程等待代理时区 9–23 点。00:37 通过系统账号页“登录”手动触发一次测试；未清空登录次数或冷却、未修改代理/账号状态。任务队列确认 running。88 出口核验通过，账号进入登录中。
- 注意配额日期以各代理所在时区计算：北京时间/系统日期不直接等同于代理本地日期；tam 的 Chicago 此时仍为 10 月 19 日，seh 的纽约已为 10 月 20 日。
- 已通过正确 VS Code 原会话发送两项修复要求，输入框进入 Queue another message 状态，Claude 已开始读相关源码。

## 首登结果与外部阻塞（00:40–00:44）

- 00:40:26 首登任务 `7b655aa7-f94c-4633-8834-95108b4ab337` 返回 `login_information_rejected`，分类 `ip_network_review`。仅一次密码提交，未宣称密码错误或账号失效；账号/代理保留供排查。框架 bulk-route-definitions 429 单独记为 app_shell，不伪称真实账号限流。
- Scheduler 00:40:32 移出待排查账号并尝试补充库存，页面进入“需处理：缺少 1 条 US 静态住宅代理”，没有空闲代理可供新号使用。当前美妆结果 0/1，尚未养号、采集或核验。页面证据 `.local-review/r44-ui-login-result.json`。
- 从服务器读取现有比特 profile 的代理配置，仅在内存中使用凭据，执行未登录的公共 GET；不修改环境，不打开额外窗口，不重试密码。`.local-review/r44-proxy-readonly.json`：140 的两次请求均 curl=97、HTTP=000（SOCKS 握手失败）；88 出口查询 HTTP=200、出口=88.209.229.141、US，Instagram 公共首页 HTTP=200。curl 连通性不代表浏览器登录必然成功，88 登录被拒根因仍未确定。
- 已询问用户是否有可用代理或近期确认能在 88 上登录的库存用户名；无需发送密码。继续等待并验收 Claude 修复。

## 修复验收中的阻断

- 第一轮串行完整检查 313 项：312 通过、1 失败，exit=1。失败为 `tests/seeds-flow.test.ts` 的“参考主页 + 尚无已登录号”编排用例，不能据此称全量通过。
- Claude 尝试用“主题与初始需求相同 + 没有其他工作历史”推断本任务临时绑定；独立审查指出这不足以证明归属：本任务之前已有主题、但仅建环境/登录或旧任务已结束的账号也可能符合。已反馈要求补反例，并以明确持久的本任务从空主题绑定证据判断；无证据的旧号保守移出，不改绑。
- 当前真实服务仍为原冻结 runtime-r43，尚未部署未通过验收的中间版本。

## 明确归属修正与独立迁移检查

- Claude 已删除按历史推断的规则，新增 nullable `accounts.topic_run_id`；只有本任务从空主题绑定时记录本任务 ID。旧记录保持 NULL，不做历史推断。只有明确属于本任务、内容仍等于初始主题且未被其他进行中任务使用时，才允许调整临时主题。无证据的旧号主题冲突时仍移出并重新分配。
- R44 + seeds-flow 相关回归 18/18 通过，包含“旧号无任何历史且主题内容恰好相同，但没有归属证据”的反例。完整检查正在重跑，不能用首次 312/313 结果宣称通过。
- Codex 独立编译到 `.local-review/r44-independent-compile`，以冻结 R43 的内存数据库结构作为起点，执行新编译 schema 两次，验证旧账号主题、计划、环境、状态和动作计数原样保留，topic_run_id 仍为 NULL。迁移检查通过：`.local-review/r44-migration-result.json`。不打开真实 .data。

## DOM 回归的网络夹具缺口

- 第三轮完整串行检查 315 项：314 通过、1 项 `r29-profile-dom` 的“redirected to another profile”在 30 秒超时失败，exit=1。失败记录 `.local-review/r44-full-check-third.log`。不能宣称全量通过。
- Codex 对失败项单独复测 1/1 通过（约 10.55 秒），只能说明孤立复测成功。Claude 后续三次文件级复测也通过；不能以此抹去完整检查失败。
- Codex 检查本机 Playwright 1.64.0 `lib/coreBundle.js` 的 Chromium `_onRequest` 实现，发现 `redirectedFrom` 分支直接 `Fetch.continueRequest`，不会生成 RouteImpl；[官方 page.route 文档](https://playwright.dev/docs/api/class-page#page-route) 也提示 HTTP 重定向只调用首个 URL 的处理器。
- Claude 的请求/路由诊断直接确认：17 个 request，16 个 routed，唯一未命中 mock 的是 `GET https://www.instagram.com/someone_else/ (redirect)`。证据 `.local-review/r44-redirect-diagnostic-evidence.txt`。这确认旧夹具存在真实网络依赖；原全量超时没有完整网络跟踪，因此不把该次超时的每一步耗时编造为已查明。
- 已要求让跳转后页面也完全来自本地夹具，保留最终 URL 与作者身份不一致时 skip、无证据、无 profile API 等断言，不靠增大超时或删除断言通过。

## 跳转夹具修正的独立复测

- `r29-profile-dom` 将 HTTP 302 夹具改为本地 HTML 中 `location.replace`，使后续导航也进入 mock。身份断言不变，增加跳转前后两页面均由夹具服务、最终 URL 为其他作者、无未拦截请求断言。
- Codex 独立运行修正后的跳转用例 1/1 通过，测试共 3.90 秒：`.local-review/r44-profile-redirect-fixed.log`。
- Claude 文件级复测后已启动第四轮完整串行检查（r44-check4.log），尚待最终退出码；仍未替换真实运行版本。

## 用户提供新代理，继续本轮

- 用户明确要求替换为新的 38 段代理。凭据只放在 0600 临时输入文件供系统表单使用，不写入报告或给 Claude。
- Windows 服务器只读验证 SOCKS5 成功：出口 `38.64.83.41`，国家 US，时区 `America/Los_Angeles`，Instagram 公共 GET=200；证据 `.local-review/r44-new-proxy-probe.json`。这仅证明连通和出口，真实账号登录仍待测试。
- 已打开系统代理导入表单，待最终检查/修复版切换后提交；避免导入后旧版 Scheduler 立即启动真实会话，妨碍安全重启。

## 最终检查与修复版继续实测

- 第四轮串行完整检查 **315/315 通过**，三份类型检查通过，exit=0，464.1 秒；tsc / Vite 构建成功。最终日志 `.local-review/r44-full-check-final.log`。
- Codex 核对 61 个服务端 JS 与独立编译逐文件一致，前端与 R43 构建一致，源代码未在检查期间改动。冻结 `.local-review/runtime-r44`，124 个运行文件记录在 r44-runtime-manifest.json。
- 系统队列确认没有 queued/running 任务后，正常停止本轮旧服务，确认数据库锁释放。静止数据备份至 `.local-review/r44-pre-upgrade-data`，再启动正常 R44 main + Scheduler，3101 URL、真实 .data 与采购关闭保持一致。当前主服务 exec session=98410。
- 新代理通过 ego 表单导入，协议 SOCKS5，US、America/Los_Angeles、en-US；页面确认新行 available，临时凭据文件随后删除。导入成功弹框未观察到，未因等待弹框超时而重复提交；以唯一新增代理行确认成功。
- 正常 Scheduler 自动恢复同一美妆任务，分配第二个未使用库存 kol***，创建环境成功（profile c42318153f5b476ea5ade6d9beb89f83），并在代理本地 9–23 点窗口内自动启动首次登录。没有脚本创建/推进任务，没有重复手动登录。

# R45 首登提交前连接中断

R44 的 315 项检查、构建和独立迁移验收已通过，冻结 runtime-r44 已部署到真实 3101 服务。用户提供替换代理后，继续用 ego lite 从系统页面测试同一个美妆任务，不通过脚本创建或推进业务任务。

## 真实证据

- run：`b3f75339-f384-4367-9ad5-0d4b4fe0eeab`；5 个美妆参考主页保持不变。
- 新代理经 Windows 只读探测：SOCKS5、美国、`America/Los_Angeles`，出口为 `38.64.83.41`，Instagram 公共首页 HTTP 200。凭据经系统表单导入后，0600 临时输入文件已删除。
- 正常 Scheduler 自动分配未使用库存 `kol***`，新环境为 `c42318153f5b476ea5ade6d9beb89f83`，首次登录任务 `a3aa9949-14f3-4641-a1c7-2a059f9f37a0`。
- 05:26:53.958Z CDP SSH 隧道 remotePort=56631 就绪，05:26:59.982Z 连接浏览器环境。
- 05:28:02.827Z 该 SSH 进程意外 exit=255，存活 68869ms。3ms 后业务任务失败，错误却为 `page_changed`。
- 页面仍显示 `kol*** · 登录中`，账号操作只有“日志”和“停用”；任务说明仍是“等待首次登录（代理时区 9–23 点执行）”。
- 系统账号动作日志确认：代理本地 10 月 19 日 sessions=1、logins=0，养号、采集、点赞、关注和主页读取均为 0。因此这不是一次 Instagram 密码/2FA 判定，不能判成坏号，也不能假称登录成功。

证据：`.local-review/r44-system-server-upgraded.log`、`.local-review/r45-ui-kol-counters.json`。

## 代码问题交付 Claude

1. `Human.pageCall` 将 target closed 包装成 `page_changed`；`loginWithPassword` 也可能把未包装的连接异常转换为 `login_step_failed`。需要让真实传输/target 关闭到达 SessionRunner 的 ConnectionWatch，保留脱敏时序；普通导航导致的 execution context destroyed 仍单独处理。
2. 密码提交前的失败使账号永久卡在 `logging_in`，没有页面恢复入口。仅在确认未提交、非受限、非 2FA pending 时，恢复可人工重试的状态并明确失败原因。代理、环境、主题和计数保留。已提交或状态不明时不得自动重复提交，不能清空表单或重建环境绕过检查。
3. 核对失败后 6 小时重试等待与泛化“9–23 点”说明，避免界面把实际失败描述为等待时段。

已发到 VS Code 原项目 Claude 会话，要求内存/handler 级回归、串行检查、构建后冻结。当前真实 runtime-r44 不随源码改动而改变。

## 网络核验

- Windows OpenSSH 在指定时段只记录到本机出口的密钥认证，未找到本次断开的服务器端原因；不能据此推断为代理、账号、Surge 或腾讯云封禁。
- 本机 SSH 展开配置中，普通配置与 `-F /dev/null` 的 ControlMaster、ControlPersist、keepalive 参数一致；均无 ProxyCommand / ProxyJump。没有修改全局 SSH 或网络设置。
- 已完成有界 90 秒只读 SSH 稳定性观察，只查询一次比特列表，连接与 API 读取成功，90 秒内未自行退出；原始 stderr 不落盘，仅保留错误类别。这一次稳定观察不能证明原始故障已解决，也不能代替真实登录复测。

证据：`.local-review/r45-ssh-events.json`、后续 `r45-ssh-stability.json`。

## R45 修复验收进行中

Claude 已实现真实关闭错误保留、已卡住首登的严格恢复和明确等待原因。恢复要求历史密码/验证码提交为零、无待续 2FA、无活动任务、最近登录任务失败、当天未受限；恢复不输入密码、不更换环境或代理、不清计数。原失败任务保留。全量回归正在执行，尚未部署，尚无美妆推荐结果。

Claude 一度报告 `release_review` 缺少 `return`，但独立读取冻结 runtime-r44 的编译文件第 81–85 行和当前源码均发现已有返回语句；因此不能认定旧版存在落入登录分支的问题。已反馈纠正文档，并要求通过真实 action 回归验证解除排查不会排登录，额外审计按补充功能描述。

独立编译并与 runtime-r44 对比：服务器共 62 个 JS 模块，差异为 connection-watch、human、login、accounts.service、first-login-recovery（新增）、runs.service、sessions，合计 7 个。检查期间 106 个 server/web/test 文件哈希未变化。尚待全量完成和 dist 构建匹配后部署。

## 部署与真实重试

最终 check3 为 327/326/1，失败是旧断言把真实 target closed 夹具期望成 login_step_failed。仅测试修正后，login-polling 51/51、first-login-recovery 7/7 通过；build 完成。修正后的最终 check4 继续串行执行，不宣称全量通过。产品源码未改动，62 个 JS 与独立编译逐一相同，冻结 runtime-r45 共 126 文件。

在页面确认队列空闲后优雅停止本轮 3101 服务，旧数据备份到受限目录，再启动 runtime-r45 和正常调度器。页面验证 kol*** 自动恢复待首登，旧任务保留、等待原因明确。05:59:29Z 从账号页点击一次“登录”，任务 `1ec694f1-bc33-4eba-85db-bbbe4e2900d2` 已排队；仍沿用同一个账号、代理和环境。

## 本次真实登录结果

05:59:44Z SSH/CDP 隧道就绪，05:59:48Z 复用原比特环境。此次未再观察到隧道意外退出。06:02:38Z Instagram 结果为 `login_information_rejected`，不是连接错误，也没有进入 2FA。页面验证同一账号 sessions=2、logins=1，养号、采集、互动及主页读取为 0；账号转为 `ip_network_review`，保留代理/环境/计数，不重复提交。美妆任务仍 0/1，没有推荐结果。

证据：`.local-review/r45-system-server.log`、`.local-review/r45-ui-kol-retry-result.json`。已询问用户近期手工确认可登录且未绑定数码主题的库存用户名或本地文件路径；同时继续最终全量验收。当前证据无法确认是代理、凭据还是其他环境导致拒绝。

## 最终验收结果

修正后的最终串行 check4 正常结束：**327/327 通过，失败 0，exit=0，用时 483.7 秒**；三份类型检查通过。日志保存为 `.local-review/r45-full-check-final.log`。构建已通过，最终核对冻结 runtime 的 126 文件与 106 个 source/test 文件哈希均未变化。

真实页面验收：R45 首登恢复和等待原因已验证；新代理出口通过，连接保持，但 Instagram 一次密码提交后拒绝登录。账号与代理留在排查状态，调度器不重复提交；任务因此显示没有空闲代理，美妆结果仍 **0/1**。**这不等于端到端业务成功**，养号、Explore 采集和核验均未执行。仍需先核实可用账号/出口组合，不能把登录拒绝的原因写死为密码或 IP。

# R41 整体验收（2026-10-19）

结论：现有全量回归通过，但独立系统检查发现三处产品问题，整体验收未通过。Claude 本轮已明确开发完成并构建；以下检查使用交付构建的独立副本 `.local-review/runtime-r41`，未修改产品源码或真实账号计数。

## 已完成

- 三份类型检查与全量 **289/289** 通过，日志 `.local-review/r41-independent-full-check.log`；本轮新增自动续跑、长期 Explore-only、采购只读选品、导入顺序、互动失败诊断均包含在现有回归中。
- 冻结源码/测试与运行副本 SHA 清单：`.local-review/r41-source-before-check.json`、`.local-review/r41-runtime-manifest.json`。检查期间未重建共享 dist。
- 真实主数据管理 HTTP：未登录 401，登录后 results 200，返回既有的 Explore 推荐 `milesabovetech`，completed、accepted=1。证据 `.local-review/r41-main-http-results.json`。这是 R40 结果在新构建下的兼容检查，**不是 R41 新采集**。
- 隔离数据库、真实本地 Chrome：管理台登录、账号/代理/宿主/采购/任务队列/AI与接口六个菜单、退出通过，无页面 JS 异常。证据 `.local-review/r41-ui-menus.json`。
- 腾讯云只读核查：SSH 可达、比特已登录、现有窗口 PID8124 存活、54345/53720 监听、CDP 正常。证据 `.local-review/r41-server-state.json`。未打开或关闭原窗口，未提交 Instagram 密码或验证码。

## 交给 Claude 修复

### 1. 历史非 Explore 结果会让任务提前完成（P1）

位置：`server/services/runs.service.ts` 的 `refreshAccepted()`、`results()`，以及相关结果统计入口。

- 新核验队列已限制为 Explore，但完成计数仍统计所有来源的 accepted，结果接口也未限制来源。
- 独立隔离复现：创建 target=1、collecting 的 run，仅加一条历史 feed accepted。推进一次后，实际 state=completed、accepted=1；accepted results 返回该 feed 行。
- 预期：旧行原样保留用于历史审计，但不满足 Explore-only 任务目标、不作为本轮合格推荐交付。
- 证据/复现：`.local-review/r41-independent-source-scope.json`、`.local-review/r41-independent-source-scope.cjs`。
- 修复回归：只有旧 feed accepted 时不完成且结果为空；增加一条 Explore accepted 后 completed、accepted=1、交付仅为 Explore。同步核对列表/详情/最终状态/回调所用的 accepted 口径，不删除历史行。

### 2. 自动续跑会引用已经过期的断点（P2）

位置：`autoResumeQuick()`、`autoResumeCollect()` 的证据选择与排队前校验；同样检查 verification-only 分支。

- 独立隔离复现：transport_closed 任务和其 tile 均为三小时前。编排器仍自动排 `startAt=collect`，但正式 `loadExploreObservations()` 对同一来源拒绝为 `reuse_source_stale`。
- 结果是创建一个执行前就已确定无法使用的任务，并消耗唯一自动续跑机会；状态不能宣称恢复成功。
- 预期：排队时核对与执行器相同的同账号/同 run/时效/可用记录约束；没有有效证据时按明确策略交人工处理。不要绕过两小时有效期，也不要清零计数。
- 证据/复现：`.local-review/r41-independent-stale-resume.json`、`.local-review/r41-independent-stale-resume.cjs`。
- 修复回归需覆盖快速/长期、过期任务、任务结束新但观测全过期、过期的采集完成证明，以及新鲜断点正常自动续跑一次。

### 3. 管理台创建任务后白屏（P1）

位置：`web/main.tsx` 的 `RunDetail` / `useLoad` 数据切换。

- 真实本地 Chrome、隔离内存数据库中：登录成功，创建快速任务 POST 成功，返回 mode=quick、quickInteractions=false；随后详情没有出现，整页白屏。
- pageerror：`(d.data ?? []).map is not a function`。
- 初步定位：空 id 时详情内部请求 `/me`，id 改变后 useLoad 暂时保留旧对象；新 run 详情先到达时，usage/results 可能仍是对象。具体修复请以实际网络和页面错误为准。
- 证据/复现：`.local-review/r41-ui-failure.json`、`.local-review/r41-ui-failure.png`、`.local-review/r41-ui-smoke.cjs`。
- 修复回归：首次创建任务、关闭再打开、从任务A切到B、详情/结果/AI用量响应先后顺序变化，均不白屏且不展示其他任务的旧数据；创建、详情、取消、重新打开、退出完整走通。
- 初期测试选择器因 Ant Design 两字按钮插空格、Select 隐藏输入框而失败，已经在测试脚本修正；上述白屏发生在这些测试问题修正后，不是该选择器问题。

## 尚未完成 / 接续条件

- 三处问题尚未交给 VS Code Claude：Mac 处于锁屏，UI 工具无法操作；已请求解锁，没有通过其他方式绕过锁屏。
- 等 Claude 修复交付后，建立新的冻结运行副本，重跑上述独立复现及必要全量回归，不能对旧 R41 副本宣称修复通过。
- R41 新一轮云端采集、真实传输断开后自动续跑、短训练点赞/收藏的真实失败环节、新主题换号、外部 webhook 实际交付，均尚未完成本轮实测。
- 当前账号真实日计数保持：主页46、采集3、关注5、点赞0、收藏0，未受限；默认主页25/采集2未改。本轮未为推进测试增加账号动作或调整预算。R40 的60/3是先前测试进程临时预算，不应假定当前还有默认采集额度。
- 现有 localhost:3100 属于另一会话的隔离 UI 数据，未替换为主数据。所有本轮临时 API / 隔离 UI 测试进程都已退出，原比特窗口和用户页面保留。

定时跟进没有创建：自动审批拒绝了每十分钟可能执行云端账号操作的持续任务，认为超出本次测试授权；本报告中的检查均在本次会话内执行。

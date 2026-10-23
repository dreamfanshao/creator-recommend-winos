# R42 真实训练：action_bar_count_0

2026-10-19 美东晚间，run `d4aeab9e-6517-467b-b08f-d2994e0bac2f`，quick job `c306d8b6-6b8b-42b9-b670-a0efae719b31`。

运行副本为 `.local-review/runtime-r42`。**任务仍在运行时不要修改该副本，不构建、不操作真实账号或已有标签页。** 先只读分析，等本轮结束后再取证和修复。

## 真实记录

参考主页实际4/5位，每位3帖，共12帖；第五位按时间预算跳过。既有日关注5次保留，本轮没有新关注。

02:50:56 UTC 的服务端 quick 事件（本地日志 `.local-review/r42-live-progress.json` / `r42-live.log`）：

- 主题观察4，主题相关4；判图2、匹配1；判图截图缺失0。
- 点赞尝试1，确认0；收藏确认0。
- 失败环节 **`like:action_bar_count_0`**。
- 未确认后停止全部互动，仅继续浏览和采集。没有真实429或账号限制。
- directed=true 按现有代码表示满足有证据的定向浏览条件，**不表示 Instagram 兴趣画像已被验证训练成功**。

## 可以确定 / 尚不能确定

- `WebWarmupDriver.like()` 已通过 `stillCurrent()` 并取得 container，然后 `actionBar()` 返回0；没有走到 `human.click()`。不是“点击后图标没变化”。
- `actionBar` 要求当前容器内存在同时带 Comment、Share、Save/Remove/Unsave 图标的 section/div，并以 hasNot 过滤到最内层。失败可能是容器范围、实际图标label、或最内层过滤差异，**目前还没有真实SPA DOM证据，不能确定是哪一个**。
- 先查源代码和现有测试的覆盖缺口。真实SPA只读探针须等这轮任务结束，由Codex在自建工作页中执行；不要干扰正在运行的采集页。
- 修复保持作者/帖码身份核验、本人帖子操作栏归属、按钮唯一性、5秒确认、未确认停止全部互动；不要直接退化成全页第一个Like/Save，也不要猜测按钮位置点击。

2026-10-20 03:00 UTC，用户将 VS Code 切回项目原 Claude 输入页后，已发送到原会话 e8bee933-a2b3-4893-8c1d-141cab5d224b，要求先只读分析；本轮真实任务仍在运行，禁止改动源码或运行版本。

## 本轮退出后的只读取证

真实 run 于03:01:07 UTC完成，新结果为 @joomatv。所有本轮页面及隧道正常关闭，无主数据库进程。03:03–03:05 UTC 在现有同一云端比特环境另开自己的标签页取证，身份与出口核验通过。未打开数据库，互动0，候选导入0；原4标签页保留。

探针 `.local-review/probe-r42-spa-actionbar.cjs`；数据 `.local-review/r42-spa-actionbar-readonly.json`。

- 同训练路径 `openSurface('keyword_search','tech product reviews')` → 网格点击 → SPA帖子弹层，当前帖 `DeOKKmMhDNT`。
- 只有一个可见dialog，包含当前作者和帖子媒体；Comment/Save公共祖先为容器内article下的SECTION，容器未选错。
- **弹层图标为 Comment / Share Post / Save，没有 Share**。另有隐藏的Share Post，必须仍以本帖操作栏定位，不可全页取第一个。
- 旧代码在弹层 `rawBars=0, innerBars=0, oldActionBar=false`。
- 完整加载同一帖 `/p/DeOKKmMhDNT/` 后图标为 Comment / Share / Save；旧代码 `rawBars=7, innerBars=1, oldActionBar=true`。
- 因此已实证：至少这一相同路径的失败来自 **SPA实际label“Share Post”未被精确支持**。不能把所有未来count0都断言成这个根因。

交Claude：允许只对这项证据做最小产品修复及有意义的真实Chrome DOM回归；保留作者帖码身份、所属操作栏、唯一按钮、5秒确认与未确认停止。冻结runtime-r42保持不动；构建新版本供Codex独立复测。不要修改真实数据或操作账号。

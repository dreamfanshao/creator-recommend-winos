# R43 点赞/收藏适配复测

R42 完整真实链路已经返回新的美国数码个人创作者 @joomatv，详见 [R42整体验收](r42-test-review-2026-10-19.md)。本轮只验证随后补充的 SPA 帖子互动适配，不重跑采集、不把旧结果算成新结果。

## 问题与修复范围

本轮只读取证发现搜索结果帖的 SPA 弹层使用 `svg[aria-label="Share Post"]`，完整帖子页使用 `Share`。旧代码只认后者，因此在弹层里 `action_bar_count_0`，没有执行点击。取证文件 `.local-review/r42-spa-actionbar-readonly.json`；详细记录 [操作栏证据](r42-warmup-actionbar-evidence.md)。

Claude 最小修复仅精确支持这两种实测标签，保留作者/帖码身份、操作栏归属和唯一性、按钮唯一性、5秒确认、未确认停止。产品变更仅 `server/instagram/warmup-driver.ts`，回归变更仅 `tests/r35-seed-dom.test.ts`，冻结副本 runtime-r42 不变。

## 独立验证

- 离线真实 Chrome 的独立夹具已确认旧版本在 Share Post 弹层不点击，而 Share 完整页正常；重复栏、未识别分享标签、错误帖码和作者均拒绝操作。`.local-review/r43-independent-actionbar-old.json`。
- 修复版独立编译通过；相同离线 Chrome 夹具全部通过，Share Post 弹层与 Share 完整页都只点击本帖点赞和收藏，重复栏和未知标签拒绝。`.local-review/r43-independent-actionbar-fixed.json`。正式串行全量301/301、三份类型检查、tsc及Vite构建全部通过。定点实测使用独立编译并冻结的runtime-r43，随后逐文件核对交付dist：61个服务端JS和全部web文件均一致；`.local-review/r43-build-consistency.json`。
- 真实云端互动03:18–03:21 UTC完成并通过：测试只允许当前已登录账号和同一代理环境，最多1次点赞尝试、1次收藏；先正常图文AI判定，不额外关注/采集/读取主页，确认动作立即计入真实计数，不补足配额。已完成的 R42 推荐不变。

限制：即使互动确认成功，也只能证明动作链路可用；没有前后对照实验，不能据此声称 Instagram 兴趣画像改变或承诺短时养号命中率。

本轮首次并行全量停在 `r38-keyword-dom`，只打印260通过/0失败，没有正常退出，不能算通过；Claude按PID结束了本次测试及其子进程，随后该文件独立限时重跑3/3正常退出。第二次并行尝试由Claude主动取消，不算断言失败。随后使用`check.mjs --no-build`串行全量正常通过；测试进程偶尔不退出的根因尚未证实。

## 真实定点复测通过

- 03:18:05–03:21:26 UTC（美东10月19日23:18–23:21），退出码0，success=true。
- 同账号、代理、云端比特环境，正常出口/身份/限制核验，只新建并关闭自己的工作页，保留原4标签页；没有提交密码或2FA。
- 正常证据关键词搜索打开帖子 DYoNgpWpMc2（@ankitgupta.ai），AI读取真实截图与作者原文后判matched，主题为Google AI更新与智能眼镜；观看18秒后，**点赞尝试1/确认1，收藏确认1**。没有不确认或重试。
- 日计数从点赞0/收藏0变为1/1，关注5、主页51、采集4保持，无受限。没有购买或清零计数。
- 这是定点动作验收：只观察1条，directed=false；不能宣称本次完成了定向养号，也没有新增推荐。
- JSON证据 `.local-review/r43-live-interactions.json`。退出后113个源码/测试/脚本及124个冻结构建文件SHA全部不变。

修复冻结副本的主数据管理HTTP复查也通过（03:23 UTC）：任务仍completed、accepted=1，结果为joomatv/source=explore/in_scope=true；未鉴权401、已鉴权200。没有新增任务或候选。`.local-review/r43-http-results.json`。

串行全量最终正常退出：`check.mjs --no-build`三份类型检查通过，301/301测试通过，fail=0，测试耗时458.8秒，退出码0；`.local-review/r43-full-check.log`。先前并行未退出的运行不计为通过；其根因仍未查明。交付构建已核对，与实际实测冻结副本一致；源码/测试/脚本及冻结文件无变化。

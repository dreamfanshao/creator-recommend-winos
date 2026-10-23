# R42 独立复测（R41 复核修复版）

时间为 2026-10-19 美东晚间（UTC 为 2026-10-20）。Claude 已修复 R41 的三处问题，完成297/297全量、类型检查和构建并明确冻结。Codex 将交付构建复制到 `.local-review/runtime-r42`；这个编号表示本轮独立验收副本。

## 已完成的独立复测

- 旧 feed accepted 不再使任务提前完成：collecting、accepted=0、accepted results=[]，历史行保留。`.local-review/r42-independent-source-scope.json`。
- 三小时前的断点不再排队：queued=[]，不会引用执行器拒绝的过期来源。`.local-review/r42-independent-stale-resume.json`。
- 真实本地 Chrome + 隔离内存数据库：登录→创建quick任务→详情→取消→六个管理菜单→退出全部通过，pageErrors=[]。`.local-review/r42-ui-smoke.json`。这些检查没有真实账号动作。
- 重新连接前只读核查：云端比特仍登录，原窗口进程8124及54345/53720监听正常，CDP正常。`.local-review/r42-preflight-server.json`。
- 主数据当日计数：主页46、采集3、关注5、点赞0、收藏0，无受限、无进行中任务。`.local-review/r42-preflight-db.json`。

## 真实云端验收结果

- Codex 独立三份类型检查及完整回归 **297/297通过**：`.local-review/r42-independent-full-check.log`。独立服务端编译的61个JS与冻结副本全部一致：`.local-review/r42-build-consistency.json`。
- 新任务云端实测已完成：run=`d4aeab9e-6517-467b-b08f-d2994e0bac2f`，首个quick job=`c306d8b6-6b8b-42b9-b670-a0efae719b31`。由管理HTTP创建target=1的新任务，沿用现有账号、代理、比特环境，只复用原5个参考主页的主题证据，不复制旧候选，不使用过期的动作/采集断点。初始候选数0；只清理本轮工作标签页。
- 此次测试进程预算上限60主页/4采集，保留此前46/3真实计数；最多再读14主页、完成1次采集，默认配置不变。采购强制关闭，日关注上限5保持，点赞/收藏仍受原配额和未确认停止规则约束。
- 2026-10-19 22:30:44–23:01:07 美东，全流程约30分23秒，job=done、run=completed、accepted=1/target=1。真实返回 **@joomatv（Karim Jooma，3370粉丝）**；来源为本轮空查询 Explore 推荐网格，不是种子或搜索词结果。封面为 iPad+键盘桌面，作者原文为把 iPad 变成 MacBook 的配件内容；主页为个人数码创作者，About 显示“Account based in United States”。
- 56条帖子记录、47位作者；3规则拒绝、10图文拒绝、20证据不足、14待主页核验。实际读1、评估1、合格1即达到target，余13位仍待核验。56条原生帖子记录均已持久化。
- 结果管理HTTP返回200，未鉴权请求401；返回行 source=explore、in_scope=true。结果文件 `docs/real-recommendation-result-r42-2026-10-19.json`，完整本地证据 `.local-review/r42-final-evidence.json`。
- 参考阶段实际访问4/5位、12帖，第5位因阶段时间预算跳过。日关注5次上限保留，本轮新增关注0。主题观察4、相关4、判图2、匹配1；点赞尝试1、确认0，失败于`like:action_bar_count_0`，尚未点击；之后停止全部互动，继续只读采集。收藏0。`directed=true`仅代表存在定向浏览记录，不能证明Instagram兴趣画像已经改变。
- 本轮新增主页读取5（4参考+1核验）、采集1；最终当日51主页/4采集/5关注/0点赞/0收藏，无受限。没有提交密码或2FA、没有采购、没有重置已有计数。任务正常退出，SSH隧道和本轮标签页已关闭，原窗口和页面保留。
- 退出后独立SHA复查：113个源码/测试/前端/脚本文件、124个冻结构建文件均未变化。新增点赞操作栏问题已交原VS Code Claude先只读分析，另见 `docs/r42-warmup-actionbar-evidence.md`。

启动前曾有一次验收脚本错误：把Node fetch的`ok`布尔属性当函数调用。已修正，仅影响验收脚本；该次没有创建任务、没有浏览器/账号动作。

源码/测试/前端/脚本 SHA 清单：`.local-review/r42-source-before-check.json`；冻结运行副本 SHA 清单：`.local-review/r42-runtime-manifest.json`。

后续R43已修复 Share Post 标签适配并完成真实点赞/收藏各1次确认，301/301串行全量和构建通过；具体见 [互动复测](r43-interaction-retest-2026-10-19.md)。R42本身点赞确认0的原始记录保留，没有用后续结果覆盖。

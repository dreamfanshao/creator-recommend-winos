# R30：真实采集卡在侧栏导航 control_detached

R29 已全量181/181通过，Codex独立15/15；真实5个科技参考主页全部读取成功（read=5,seeds=5,skipped={}），Qwen主题已应用。账号严格本人核验成功、已加密备份，当前 warming，测试run skipWarmup=true。

真实采集 job `6414ee59-5eaf-452d-b0d2-feccfef7f443`（run77c...）在第一次切换采集页面时失败：`control_detached`（目标在操作中被移除/超时，未点击），栈 `Human.pressPrepared -> Human.click -> InstagramPage.open -> WebJobHandlers.collect`。停留root。没有真实429，没有提交新密码/验证码，没有消费一次完成的collect_sessions。

脱敏证据只看 `.local-review/r30-navigation-evidence/job-error.json` 与 `surface.json`。别读账号文件/.env/.data/备份，不访问服务器。

## 最小修复

- 只修 `InstagramPage.open(kind)` 的正常只读页面导航：home/explore/reels/people 已有静态、固定的 Instagram URL，优先直接正常页面 goto；不依赖重渲染的侧栏控件。仍在比特同一浏览器/代理内，不是控制面直接抓取API。
- 保留导航前后 guardian、取消/截止时间、已知对话框处理；目标只能是现有URLS的这些固定正常网页。当前页即目标时也按一次正常刷新语义处理，不循环reload。
- 不改 Human 的点击/输入/OTP 时效或严格控件检查，不给登录、关注、点赞等按钮加模糊重试，也不绕过限制。
- 本地Chrome证明：鼠标移到侧栏就重渲染/移除的真实DOM仍可导航，旧链接点击为0；异常href不能把导航带到其他站点/路径；同页刷新一次；目标429或已有restriction照常停止，不能fallback继续。

这次不必再重复三分钟全量：R29全量181刚通过，变更应限只读open。跑新导航用例 + 受影响的登录/控件回归、三份typecheck、server/web构建即可，报告准确数量并冻结。我马上复测真实采集。有其它范围风险先报告，不扩大改动。

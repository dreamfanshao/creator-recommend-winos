# R32：真实采集在离线拼图阶段超时

R30真实collect已停止，进程退出；现在可以在R31聚焦测试通过后构建，并修复本问题。

真实任务8d3a606b-b931-40ad-a651-8890dbf75c7d于2026-10-19 08:33:13Z失败：
`TimeoutError: page.setContent: Timeout 15000ms exceeded.`
栈：`buildFeedScreen (feed-composite.js:41)` → `filterCandidates` → `WebJobHandlers.collect`。
采集页面和GraphQL持续200，没有新429，账号仍warming；5个种子已成功读取。这次已走到封面下载后的离线拼图，不应丢掉整次真实采集。

请检查server/ai/feed-composite.ts。在真实BitBrowser同一context的新标签，setContent waitUntil load可能受扩展/背景资源或图片事件影响；原因需验证，不要直接认定。离线拼图仅允许data图片，不应依赖网络/扩展load。改成有界DOM就绪及实际图片解码/有效尺寸检查，保留清晰错误与页面清理。不能把坏图/空图送AI，不得通过删封面绕过判图；不能吞429/取消/身份错误。可以使局部渲染失败标为feed_unknown保留其他合法结果，但不要吞所有异常。

加真实Chrome离线测试证明：有效data图片可拼并得到有效header/media坐标；存在无关延迟资源/load事件时不挂整轮；损坏/无效图片不当成成功；只关闭自己创建的拼图页。保留过滤标准、额度、账号计数、原页面与窗口。

不读凭据/.env/.data，不请求真实服务器；证据只用上面错误。R31和R32完成后跑相关回归、类型检查、构建，记录结果。不要无理由重复全量测试。

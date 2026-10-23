# R38：关键词原生数据缺口（真实取证，2026-10-19）

`.local-review/r38-keyword-native-observation.json`：服务器现有同一比特profile、同一账号、出口核验与本人核验通过，仅创建并关闭自己的诊断页。没有数据库连接，没有关注/点赞/收藏，没有候选导入。真实R37任务仍在运行。

搜索页正常点开`/p/Dd2iC3iR-i9/`，实际作者canoopsy；driver.current返回caption长度0、封面false；页面有一个帖子弹层；旧NATIVE_POST_SRC在此时返回null。

被动观察到的实际响应：

`POST /api/graphql` → `data.xdt_fbsearch__top_serp_graphql.edges[*].node.items[*]`

这些items本身有`code`、`user.username`、`caption.text`、`image_versions2.candidates`：

- Dd2iC3iR-i9，canoopsy，文案532字节，封面存在。
- DSd731Ok4dh，ayaanreviews7，文案202字节，封面存在。
- Dc-z6IKvXPy，techrohann，文案48字节，封面存在。
- 后续真实作者还包括amandhingrayt、lipovsek_martin、heynoobdaddy、gyan.monkey、smartgadgetsinsider，均有原生文案/封面。

完整正常打开**同一条**`/p/Dd2iC3iR-i9/`后，旧NATIVE_POST_SRC就能读取正确code、同一作者、完整Nothing耳机评测文案和封面。因此问题是搜索SPA原生数据源未接入；不需要猜新详情root、不需要使用评论或整个DOM。

## 要修复

1. 只增加这个实际观察到的精确搜索root/路径，复用nativeWhitelist，code/author必须与当前帖子一致；忽略其他root、错误code、缺作者对象。不递归搜索任意user/caption。
2. 搜索页已有数据应能在点击帖子后的current使用；处理监听异步就绪的有界等待（不额外打详情API）。图文仍是原生作者自己的文案，不借评论/搜索标题作为主题依据。
3. 复核`driver.image`和`VerticalIntelligence.judge`契约：image现只返回无作者/文案的封面或视频，而judge要求从画面读出作者/可见文案，天然难以matched。请用真实当前帖子的可见画面取证改成可满足此契约的方式（严格绑定当前code/作者，不能评论GIF替代主体，不编造拼接成虚假截图、不放宽主题与当前项确认）。
4. 为更快找到符合风格的候选，可以把**实际关键词搜索原生结果**作为独立`keyword_search`来源接入正常采集过滤，明确来源，不能冒充个性化推荐。使用本run有证据的计划关键词；不能把诊断账号或已知博主名字硬编码进候选；正常规则、图文AI、美国主页核验不变。只接受真正从本次正常搜索响应取得的数据，排除种子/本人/已关注/广告。先给最小实现，避免每次重新读5位种子和重复关注。

真实运行版本仍为R37 `dist`。可以并行修改源码、跑内存/本机离线聚焦测试，**不要构建/删除dist**；等我通知真实进程退出后再构建。R37 Node运行编译产物，不从TS源码加载。

验收目标：先证明实际帖子caption/cover可读、主题观察不再因数据缺失为0；按真实视图判断，最多剩余点赞3/收藏4，关注已经累计5，不再新增关注。之后用正常真实来源采集，达到美国数码个人博主目标1即停。不假设关注已使整个流稳定改变。

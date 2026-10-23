# 小书签 与 鲸选AI：竞品识别与画像（截至 2026-10-22）

> 研究方法说明：WebSearch（美区）对中文长尾产品覆盖很差；百度/搜狗/DDG 均触发验证码，企查查/天眼查/启信宝/爱企查结果为 JS 渲染无法读取。因此本笔记的主要一手证据来自：Edge 插件商店公开 API、小书签官网 xsqdata.com 的公开 API 与前端 JS 包（静态文案字符串）、ICP 备案查询站、鲸选 AI 官网 about 页、微博。**前端 JS 包里的文案只能证明"代码里有这个功能/文案"，不能证明该功能已对外上线或好用**，下文凡属此类均标注「[前端代码文案]」。

## Q0. 实体识别（Entity disambiguation）

### Takeaway
「小书签」可高置信度（约 90%）识别为 xsqdata.com 的"小书签——小红书高效种草工具"浏览器插件 + Web 工作台，是真正的达人/博主营销（PR 建联）工具，属于 EasyKOL 国内版的近距离功能竞品。「鲸选AI」唯一能找到的同名产品是北京鲸选优创科技有限公司的 agi618.com——一个 **AI 产品发现/内测福利平台，不是达人营销工具**（置信度约 85% 认为不存在名为"鲸选AI"的知名达人工具）；名字最接近的达人营销产品是成都探鲸科技的「探鲸 Tungea」，可能是用户想指的对象，但无证据证明。

### Cited Findings
**小书签（目标实体）**
- Edge 插件「小书签」，crxId `ffanojbhkdhipbhlpjmfecldfmgmdfnd`，描述"小书签小红书高效种草工具：一款为专业PR打造的工作站。赋能PR重塑小红书博主连接生态。独创博主评价体系，打造博主界的'大众点评'"，开发者显示为「维斯普科技」，publisherWebsiteUri = https://www.xsqdata.com — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)；[Edge 商店页](https://microsoftedge.microsoft.com/addons/detail/ffanojbhkdhipbhlpjmfecldfmgmdfnd)
- 官网 xsqdata.com 页面标题即「小书签」，官网公开接口返回插件三个下载渠道：本地 zip（xsq-plug-3.0.3.zip）、Edge 商店、夸克浏览器扩展中心 — [xsqdata.com](https://www.xsqdata.com/)；[downloadLinks API](https://www.xsqdata.com/api/public/plug/downloadLinks)
- 第三方安全扫描站 socket.dev 收录了该 Edge 插件（较早版本 2.3.4，发布者"维斯普科技"）— [socket.dev](https://socket.dev/edge/package/ffanojbhkdhipbhlpjmfecldfmgmdfnd)（该页对我返回 403，版本号来自搜索摘要）

**与"小书签"同名/近名、但不是目标的实体**
- 泛指浏览器"小书签"（bookmarklet）这一技术名词；以及大量"AI 书签"工具（如 Mark AI 书签硬件等）— [少数派](https://sspai.com/post/95221)；[虎嗅](https://m.huxiu.com/article/4244596.html)
- xiaoshuqian.com：2014 年前后 V2EX 帖子中出现过一个名为"小书签"的书签/发现类网站 — [V2EX](https://fast.v2ex.com/t/98095)；该域名当前注册日期为 2026-07-20（注册商 Dominet (HK) Limited），站点被 Cloudflare 拦截无法查看内容，**与 xsqdata.com 的小书签是否相关未知** — [Verisign RDAP](https://rdap.verisign.com/com/v1/domain/xiaoshuqian.com)
- xiaoshuqian.cn：只含百度推送/统计脚本的空壳站 — https://xiaoshuqian.cn/
- Chrome 商店"小红书pr工具箱"（ngflabmpeahfabdcaiagifaloodaodcd）是另一款小红书 PR 达人导出插件，约 30 用户，与小书签无关 — [chromeboard](https://chromeboard.com/extension/小红书pr工具箱-ngflabmpeahfabdcaiagifaloodaodcd)

**"鲸选AI"相关实体**
- 鲸选 AI（agi618.com）：自述"第三方 AI 产品发现、对比与体验平台，汇集产品资料、用户评价与内测福利"；运营主体「北京鲸选优创科技有限公司」，京ICP备2023029904号-1；页面明确提醒"鲸选型（北京未来鲸选科技有限公司）和'精选AI工具站'均不是本站" — [鲸选 AI 关于页](https://agi618.com/about.html)；ICP 备案审核通过日期 2023-11-02 — [icplishi](https://www.icplishi.com/agi618.com/)
- 鲸选 AI 微博官宣"鲸选 AI网站上线啦…地址：agi618.com"，核心解决"不知道选哪个AI""AI产品内测福利去哪领""如何更懂某个AI产品"（发帖日期显示 9-21，年份未显示，结合站内内容推断为 2026 年）— [微博](https://weibo.com/2/detail/5345598837624413)
- 鲸选型（jingxuanxing.com）：中立企业软件采购/选型推荐平台 — [鲸选型](https://www.jingxuanxing.com/)
- jingxuanai.com / jingxuanai.cn：「精选AI工具站」，AI 工具导航 + affiliate 返佣，收录 92 个工具，与达人营销无关 — [jingxuanai.com](https://jingxuanai.com/)
- jingxuan.ai：域名在 Spaceship 挂牌出售，无产品 — [jingxuan.ai](https://jingxuan.ai/)
- 鲸选商城：小米应用商店中的电商 App（包名 com.jingxuanvip.mall）— [小米应用商店](https://app.mi.com/details?id=com.jingxuanvip.mall)
- 探鲸 Tungea（近名达人营销平台）：成都探鲸科技有限公司，2025 年 9 月启动，从达人通告聚合起步，向"AI 驱动的达人营销服务平台"发展；形态含微信小程序、PC 网页端、浏览器插件（探鲸助手）；功能含达人招募、筛选/匹配反选、需求解析、智能匹配、排序推荐、Agent 能力、作品数据回收、达人评价、达人库与标签；截至 2026 年 9 月自称累计通告超 100 万条、达人报名超 500 万次、平台达人超 68 万（自报数据，发稿 2026-09-19）— [科技行业网](https://www.kejihangye.com/pkj/4014.html)

### Inferences
- "鲸选AI"极可能是用户/上游清单中的误名或混淆：①可能指"探鲸"（同为"鲸"字、同为 AI 达人营销、同样有插件+小程序+Web）；②也可能是把"鲸选 AI（AI 产品选型）"误列为达人工具。建议上游让提出方确认来源。
- 小书签的 Edge 发布者名"维斯普科技"与 ICP 备案主体"安徽省聚光创美科技有限公司"不一致，可能是个人开发者账号名/品牌名与实际运营公司不同，或存在关联公司；无法核实。

### Gaps
- 未能找到任何把"鲸选AI"与达人/KOL/小红书/抖音营销直接关联的公开页面；百度、小红书、公众号站内搜索均无法访问，故不能 100% 排除存在一个小众同名达人工具。
- xiaoshuqian.com（2026-07 重新注册）当前内容未知。

---

## Q1. 小书签：公司、官网、产品形态、上线时间

### Takeaway
小书签由安徽省聚光创美科技有限公司备案运营（Edge 署名"维斯普科技"），官网 xsqdata.com，形态为「浏览器插件（Edge/夸克/本地 zip，MV3）+ Web 工作台（团队协作 SaaS）+ 博主侧微信小程序（接通告）」；域名 2025-09 注册、ICP 2025-10-27 通过，属于 2025 年下半年起步的非常早期产品。

### Cited Findings
- xsqdata.com ICP：备案主体「安徽省聚光创美科技有限公司」，皖ICP备2025101446号-1，审核通过 2025-10-27 — [icplishi](https://www.icplishi.com/xsqdata.com/)；[站长之家 SEO 查询](https://seo.chinaz.com/xsqdata.com)（同样显示该主体，服务器 IP 124.248.67.172 浙江绍兴电信）
- 官网页脚文案"Copyright © 2014-2025 小书签 | 皖ICP备2025101446号"[前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)（"2014"起始年与 2025 年才注册域名矛盾，疑为模板文案）
- xsqdata.com 域名注册于 2025-09-12，注册商阿里云万网 — [Verisign RDAP](https://rdap.verisign.com/com/v1/domain/xsqdata.com)
- Edge 插件当前版本 3.0.2，最后更新时间戳 1790750151（= 2026-09-30 UTC），Manifest V3，分类 Communication，市场 CN — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)；官网本地包已到 3.0.3 — [downloadLinks API](https://www.xsqdata.com/api/public/plug/downloadLinks)
- 未在 Chrome Web Store 找到（官网下载渠道只列 Edge、夸克、本地安装）— [downloadLinks API](https://www.xsqdata.com/api/public/plug/downloadLinks)
- Web 后台基于开源框架 RuoYi-Vue-Plus（前端包内引用 gitee.com/dromara/RuoYi-Vue-Plus）+ Element UI — [app.4112c31a.js](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 博主侧有微信小程序：文案"使用微信扫描下方小程序码，打开小程序查看通告并报名""小程序通告曝光量"，以及小程序会员配置接口 `/xcxMembership/...` [前端代码文案] — [xsqdata 前端 JS](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 官网用户评价区有"算是第一批种子用户了，从刚开始的经常报错到现在的稳定运行"（厂商自选评价，未经独立验证）[前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)

### Inferences
- 时间线推断：2025-09 注册域名 → 2025-10 备案 → 插件 2.3.x → 2026-09 发布 3.0.x（新增抖音支持、团队/积分/会员体系）。即产品上线约 1 年，处于小团队快速迭代期。
- 选择 Edge + 夸克 + 离线 zip 而非 Chrome 商店，与国内用户无法访问 Chrome 商店一致，也说明目标是国内 PR/运营人员。

### Gaps
- 公司成立日期、注册资本、法人、团队背景、融资：企查查/天眼查/启信宝/爱企查页面均为 JS 渲染无法读取，WebSearch 无结果。**完全未知**。
- "维斯普科技"与"聚光创美"的关系未知。
- 没有找到 36氪/新闻稿等发布报道。

---

## Q2. 小书签：覆盖平台与数据维度

### Takeaway
核心是小红书（含 rednote.com），3.0 版本起插件也注入抖音页面；Web 端可导入小红书/抖音链接，并有跳转"抖音星图""小红书蒲公英"的入口；快手/B站/视频号/微博只出现在下拉/表单文案中，未见数据能力。数据维度偏小红书蒲公英风格（CPM/CPE/CPR、粉丝画像、笔记数据）。

### Cited Findings
- 插件 host_permissions：`*.xiaohongshu.com`、`*.rednote.com`、`*.douyin.com`、`*.douyinstatic.com`、`www.xsqdata.com`；content scripts：`xhs-profile.js`（小红书博主主页）、`douyin-profile.js`（抖音主页）、`page-fab.js`（悬浮按钮）；含针对抖音的 declarativeNetRequest 规则 — [Edge 商店 API（manifest 字段）](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)
- 官网 FAQ："只有小红书可以用吗？这仅仅是开始。未来，我们将拓展至抖音、快手等更多平台，并引入数据分析、合作效果预测等更多AI能力"[前端代码文案，写作时间早于 3.0 抖音支持] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- Web 端文案："支持 .xlsx / .xls 格式，小红书和抖音链接；一次最多导入 500 条""系统自动识别小红书/抖音链接并导入收藏夹""正在跳转抖音星图中...""小红书蒲公英""新增蒲公英邀约模板"；平台下拉含"视频号 / B站 / 快手""微博"[前端代码文案] — [xsqdata 前端 JS](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 数据维度文案："结合近30日图文合作笔记价格和曝光量计算 元/千次曝光""元/阅读""元/互动""元/进店""跨域（小红星/小红盟等）视频合作笔记价格和跨域进店uv"；粉丝年龄分布、"粉丝最感兴趣的3种内容类型"、投放金额、CPE、"AI综合指数"[前端代码文案] — [chunk-1391beb0.1da22d36.js](https://www.xsqdata.com/static/js/chunk-1391beb0.1da22d36.js)；[chunk-014c977e.6b4f6446.js](https://www.xsqdata.com/static/js/chunk-014c977e.6b4f6446.js)
- "暂无粉丝画像数据，请通过插件批量加入来同步画像"[前端代码文案] — [xsqdata 前端 JS](https://www.xsqdata.com/static/js/app.4112c31a.js)

### Inferences
- 画像/价格类数据疑似由用户在已登录的蒲公英/小红书页面通过插件"同步"采集（用户侧抓取），而非平台自建全量库——"请通过插件批量加入来同步画像"是强信号。这意味着数据覆盖取决于用户浏览/添加过的博主，不是全网索引。
- CPM/CPE/元/进店 等口径与小红书蒲公英后台指标高度一致，推测来源为蒲公英页面数据。

### Gaps
- 达人库规模（博主数、联系方式数）无公开数字。
- 快手/B站/视频号是否有任何实际数据能力未知。

---

## Q3. 小书签：达人相关功能（搜索/匹配/联系方式/建联/CRM/投放/追踪）与 AI 能力

### Takeaway
功能主线是"在小红书博主主页嵌入联系面板 → 查看众包来的微信/手机/邮箱 → AI 识别简介里的邮箱 → 一键/批量发邮件邀约（AI 写信、AI 回信、AI 总结）→ Web 端团队 CRM（收藏夹、标签、避雷名单、合作评价、项目/寄样/快递跟踪/笔记数据/结算）+ 通告广场（小程序侧博主报名）"。**建联渠道是邮件，不是小红书站内自动私信**；官网用户评价里甚至有"要是可以私信博主就好了"。

### Cited Findings
- Edge 描述的 5 项功能：①博主详情页查看微信、手机号、邮箱；②用户提交小书签没有的博主联系方式，审核通过给奖励；③识别到博主邮箱可一键发送邀约邮件；④目标博主加入指定收藏夹；⑤PR 对合作过的博主评价（回复速度、配合度、内容效果），"往期真实合作价和口碑参考" — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)
- 官网主张："直达博主，AI高效建联——AI智能分析博主信息，在小红书博主主页直接嵌入联系面板，轻松获取博主有效联系方式，实现一键发送邮件，效率提升100%"[前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 官网六大模块 [前端代码文案]：1 项目与任务管理（多品牌/店铺/平台通告拆解、周/月目标、排期履约）；2 达人资源与搜索管理（标签化达人库、历史合作、报价、信用评价、黑名单，"将个人资源转为公司可复用资产"）；3 高效建联（"内置邀约/邮件模板，一键发起合作，自动避免48小时内重复骚扰建联"）；4 内容审核与发文跟踪（上传链接自动抓取曝光/互动、爆文预警、发文日历）；5 线上结算（稿费/样品/运费汇总、对账、电子合同、开票）；6 数据复盘与 AI（"AI智能推荐达人组合、预测KPI、智能定价"）— [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 官网同时把"数据流程跟踪"标注为"(Beta测试中)：PR任务分配、资金托管、博主发文提醒、爆文跟踪提醒" [前端代码文案] — 同上
- AI 相关 UI 文案："AI找博主""上传商品图片或淘宝链接，AI智能分析适合推广的博主""AI 正在分析商品特征...""AI识别商品信息""AI写邮件""AI 生成邮件""AI 回信""AI 总结邮件内容""AI邮件分析""AI综合指数""经过AI分析后形成的达人画像文字表述""智能匹配标签""AI+人工审号" [前端代码文案] — [chunk-7a975765.f002e810.js](https://www.xsqdata.com/static/js/chunk-7a975765.f002e810.js)；[chunk-04ad2e90.e9bca493.js](https://www.xsqdata.com/static/js/chunk-04ad2e90.e9bca493.js)
- 批量能力文案："批量发送邮件"（接口 `/xsq/blogger/batchSendEmail`）、"批量导入联系方式""批量导入避雷名单""批量审核"；还有邮箱收件箱接口 `/xsq/emailMailbox/inbound/`（即站内收发信）[前端代码文案] — [xsqdata 前端 JS](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 达人搜索：接口 `/xsq/blogger/square/search`（博主广场搜索）；官网称"支持按粉丝量级、垂类属性、互动数据、带货能力、地域标签多维度精准筛选"[前端代码文案] — 同上；[chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 风险/避雷：接口 `/xsq/bloggerRiskWarning/batchCheck`，"下载模板，填写「主页链接 + 避雷原因」"；团队成员间可见"谁跟了谁"防撞单（厂商评价文案）[前端代码文案] — 同上
- 寄样物流："填写/修改快递单号系统将实时跟踪状态，本次将消耗5积分" [前端代码文案] — [chunk-014c977e.6b4f6446.js](https://www.xsqdata.com/static/js/chunk-014c977e.6b4f6446.js)
- 通告/报名（双边）："小书签通告：集中报名 | 在线选号 | 交稿审稿 | 合作沉淀 | AI+人工审号"；"博主报名后客服会自动发送此内容"；"开启后该等级会员可使用自动报名功能"；博主自助入驻（提交社媒主页+联系方式，1-3 个工作日审核）[前端代码文案] — [chunk-0cab3784.4c4b0b61.js](https://www.xsqdata.com/static/js/chunk-0cab3784.4c4b0b61.js)；[chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- "群资源市场"：可上架/购买"群资源"（"上架群资源，快速触达目标达人"，有订单、退款、交付接口）[前端代码文案] — [xsqdata 前端 JS](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 用户评价（厂商官网自选展示）："设计很人性化…要是可以私信博主就好了" — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)

### Inferences
- **AI 形态**：看起来是"LLM 功能点"（写信/回信/总结、商品图→博主推荐、画像文字化、综合指数），不是自主执行的 Agent；未见自动化在小红书站内发私信、自动评论、自动加好友的代码文案。
- **联系方式来源**：以 UGC 众包（用户提交、审核、积分奖励、"7 天会员"奖励）+ AI 解析博主简介中的变形邮箱为主——类似"博主联系方式的大众点评/共享库"。
- **相似达人/Lookalike**：未见"相似博主"文案，AI 匹配是基于商品/品牌需求而非以博主找博主。
- 产品重心实际在"建联后的执行与 CRM"（寄样、催稿、结算、笔记数据），对 EasyKOL 的"AI 发现+批量建联"只覆盖了邮件建联这一段。

### Gaps
- "AI找博主"、AI 推荐组合/预测 KPI/智能定价是否真实上线、效果如何，均无第三方实测。
- 使用哪家大模型未知。
- 邮件发送通道（自有域名代发 vs 绑定用户邮箱）、日发送上限未知。

---

## Q4. 小书签：定价

### Takeaway
Freemium + 会员 + 积分：收藏博主/看评价永久免费；查看已收录联系方式、AI 识别邮箱、发邮件需会员；存在月度/季度/年度周期、PR 会员/企业会员/团队版（按席位、团队积分池）及博主会员。**具体价格未公开在静态页面（由后台接口动态下发），本次未能获取任何价目**。

### Cited Findings
- FAQ："基础功能（收藏博主、查看评价）永久免费。高级功能（查看已收录的联系方式、AI识别邮箱、发送邮件）需要购买会员。"[前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 会员/积分体系文案："PR会员""企业会员""普通会员""博主会员""月度""季度""年度""月均 ¥""原价 ¥""免费席位数""席位已超额。请由创建人升级会员套餐""团队版本随创建人会员""开通后创建人会员的月度积分将发放至团队池""每日免费次数""新用户免费额度""暂不支持降级"；积分消耗示例"快递单号跟踪消耗5积分"；"消费时先扣会员积分，再按到期先后扣赠送积分，最后扣购买积分" [前端代码文案] — [chunk-05854369.3be93898.js](https://www.xsqdata.com/static/js/chunk-05854369.3be93898.js)；[chunk-014c977e.6b4f6446.js](https://www.xsqdata.com/static/js/chunk-014c977e.6b4f6446.js)
- 增长机制："邀好友得积分""提交博主信息得积分"，奖励积分 30 天有效；评价文案"上传…博主信息…审核通过后给了我7天会员" [前端代码文案] — [app.4112c31a.js](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 价值锚点（厂商展示评价）："开了个会员一天能查好多博主，比之前找中介问一个博主就要好几块强多了" — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)

### Inferences
- "找中介问一个博主就要好几块"暗示其价格锚定在"单个博主联系方式几元"的灰色市场之下，定位低价、个人 PR 可自费。

### Gaps
- 各档价格、配额（每日可查联系方式数、邮件数）、免费试用时长：**未知**，需注册后在"套餐与权益"页查看。

---

## Q5. 小书签：目标客户、GTM、用户规模

### Takeaway
目标是品牌方/店铺/代运营的小红书 PR、种草执行人员（个人到小团队），GTM 依靠插件商店 + 企业微信客服 + 公众号 + UGC 积分裂变 + 博主侧小程序通告做双边网络；可验证的规模很小：Edge 活跃安装 648、3 条评分（5.0）。

### Cited Findings
- Edge：activeInstallCount 648，averageRating 5.0，ratingCount 3 — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)
- 官网评价署名包含"已接入店铺""个人用户""博主用户"；联系渠道"扫底部二维码，联系小书签官方客户企业微信"，"官方微信公众号" [前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 企业认证流程需上传营业执照、公司全称、信用代码、法定代表人 [前端代码文案] — [xsqdata 前端 JS](https://www.xsqdata.com/static/js/app.4112c31a.js)
- 通告文案含合规提示"通告需让达人真实体验真实分享，严禁虚假种草，代写代发" [前端代码文案] — [chunk-0cab3784.4c4b0b61.js](https://www.xsqdata.com/static/js/chunk-0cab3784.4c4b0b61.js)

### Inferences
- 夸克扩展与本地 zip 安装量不可见，总用户数可能高于 648，但量级仍应是"千级以内"的早期产品。
- 商业模式在向"PR 工具 + 博主通告撮合平台"双边化演进（与探鲸、加选等通告/选号平台重叠）。

### Gaps
- 无付费用户数、ARR、客户名单；官网"我们的客户"区块内容为图片/接口下发，未获取。

---

## Q6. 小书签：合规风险

### Takeaway
主要风险在"个人信息"而非"自动私信"：平台以众包方式收集并向付费用户展示博主手机号/微信/邮箱，可能触及《个人信息保护法》（未经本人同意的处理与提供）以及小红书对站外导流/私下交易的治理；插件在用户登录态下读取小红书/抖音页面数据，存在平台反爬与账号风控风险。

### Cited Findings
- 插件申请 cookies、tabs、scripting、downloads、declarativeNetRequest(+WithHostAccess) 权限，对小红书/抖音全域注入脚本；还残留开发地址 `http://192.168.2.9/*`、`localhost:1024` 等 host 权限 — [Edge 商店 API（manifest）](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)
- Edge 隐私披露的数据使用类别：PersonallyIdentifiableInformation、AuthenticationInformation、PersonalCommunications、UserActivity、WebsiteContent；隐私政策 https://www.xsqdata.com/privacy — 同上
- FAQ："我提交的博主信息会公开吗？在通过我们的审核后，联系方式会公开显示，以帮助其他PR伙伴" [前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 行业背景：品牌在小红书私聊博主被以"违规商业合作私信"禁言/封号，一个账号私信多了容易封号 — [CBNData](https://www.cbndata.com/information/235910)
- 产品层面的缓解：建联走邮件、"自动避免48小时内重复骚扰建联"、博主自助入驻（本人提交联系方式，属于有授权来源）[前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)

### Inferences
- 用邮件绕开小红书站内私信，降低了用户账号风控风险，但把风险转移到"联系方式数据库"本身（第三方提交的手机号/微信属于个人信息，平台再出售查看权）。
- 插件读取 cookies + 页面内容的权限组合，若用于采集蒲公英数据，可能违反小红书用户协议；有被小红书前端改版/风控针对的脆弱性。

### Gaps
- 未找到任何针对小书签的投诉、下架、平台处罚报道。隐私政策全文未抓取（SPA 渲染）。

---

## Q7. 小书签：用户评价与痛点

### Takeaway
未找到任何独立第三方评价（小红书/知乎/公众号/应用商店评论均无可访问结果）；唯一可见的是 Edge 3 条 5 星评分和官网自选评价，后者透露的痛点是"不能私信""早期经常报错"。

### Cited Findings
- Edge 评分 5.0/3 条 — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)
- 官网展示评价（厂商挑选，非独立）：要是可以私信博主就好了；早期经常报错；能识别简介中"花字、特殊字符"的邮箱；邮件模板提升回复率；团队防撞单；寄样/催稿/结款提醒；笔记数据自动抓取省周报时间 — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)
- 搜索引擎对"小书签 xsqdata 评价"未返回任何第三方评价 — [WebSearch 结果中仅 socket.dev](https://socket.dev/edge/package/ffanojbhkdhipbhlpjmfecldfmgmdfnd)

### Inferences
- 低曝光说明其主要靠私域（企微/社群/PR 圈子）传播。

### Gaps
- 无独立用户口碑数据；需在小红书 App 内搜索"小书签 PR""小书签插件"人工补充。

---

## Q8. 小书签：相对"AI 达人发现 + 批量建联"产品（EasyKOL 国内版）的优劣

### Takeaway
小书签是国内"PR 建联工作台"形态里与 EasyKOL 最接近的一款：同样是插件嵌入平台页面 + 联系方式 + 邮件批量建联 + AI 写信。但它的"发现"能力弱（无相似达人、依赖用户浏览与众包数据），"建联"只有邮件，而强项在执行侧 CRM（寄样/结算/笔记数据/避雷/团队防撞单）和博主侧通告网络。

### Cited Findings
- 插件嵌入主页联系面板 + 一键发邮件 + 收藏夹 — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)
- 执行侧模块（项目、寄样快递跟踪、笔记数据、结算、避雷）与 AI 写信/回信/总结、"AI找博主（商品图/淘宝链接）" [前端代码文案] — [chunk-18094efa.e91d739e.js](https://www.xsqdata.com/static/js/chunk-18094efa.e91d739e.js)；[chunk-7a975765.f002e810.js](https://www.xsqdata.com/static/js/chunk-7a975765.f002e810.js)
- 安装量 648 — [Edge 商店 API](https://microsoftedge.microsoft.com/addons/getproductdetailsbycrxid/ffanojbhkdhipbhlpjmfecldfmgmdfnd?hl=zh-CN&gl=CN)

### Inferences
**小书签的优势（EasyKOL 国内版需正视）**
- 博主联系方式"众包 + 积分激励 + 博主自助入驻"的数据飞轮，冷启动成本低；"博主大众点评"（合作价、配合度、避雷）是差异化的信任数据，EasyKOL 若无此类数据难以替代。
- 执行闭环（寄样→快递→催稿→笔记数据→结算）贴合国内小红书种草 PR 的日常，粘性高于纯发现工具。
- 团队协作：共享收藏夹、谁跟了谁防撞单、团队积分池、席位——适合代运营/多品牌团队。
- 双边网络：博主小程序接通告、自动报名，品牌可"发通告等博主来"，降低主动建联成本。
- 价格锚定极低（对标"中介几块钱一个联系方式"）。

**小书签的弱点（EasyKOL 的机会）**
- 发现能力弱：无相似达人/lookalike；AI 匹配仅"商品→博主"；数据依赖用户插件同步，非全网索引，覆盖与新鲜度受限。
- 建联渠道单一：只有邮件（小红书博主大量不留邮箱），无站内私信/微信触达自动化；官网评价明确有"要是可以私信"的需求缺口。
- 平台覆盖：实质只有小红书 + 初步抖音，无快手/B站/视频号数据。
- 规模小、团队/公司不透明、品牌与备案主体不一致、插件残留内网地址，企业客户采购信任度低。
- 合规隐患集中在联系方式数据库（个保法），一旦被平台或监管针对，核心价值受损。

### Gaps
- 未能实测产品（需注册登录），所有体验类判断均基于官方/代码文案。

---

## Q9. 鲸选AI：竞品画像（结论：非达人营销工具）

### Takeaway
"鲸选 AI"（agi618.com，北京鲸选优创科技有限公司）是 AI 产品发现/对比/内测福利社区，2026 年 9 月前后官宣上线，**不具备达人搜索、建联、投放管理等功能，不构成 EasyKOL 国内版的直接竞品**；其唯一与"营销"相关的是为 AI 产品"找种子用户/内测招募"，以及筹备中的"GEO 内容增长"服务。

### Cited Findings
- 平台功能：产品库（按场景找 AI 工具、功能/适用人群/优势与局限）、相似产品对比、体验社区、内测与福利；站内积分"鲸贝"不可充值提现 — [鲸选 AI 关于页](https://agi618.com/about.html)
- 首页模块："内测福利 新产品 找种子用户""新品招募 让更多人发现你的产品 提交你的产品""API 中转 多模型接入服务筹备中""GEO 内容增长 AI 搜索内容服务筹备中""OpenRouter 模型周榜 测试中" — [agi618.com](https://agi618.com/)
- 企业可提交产品并选择公测/内测/半内测/全内测发布方式，运营通过微信跟进 — [提交产品页](https://agi618.com/submit.html)
- 运营主体北京鲸选优创科技有限公司，京ICP备2023029904号-1（备案 2023-11-02），域名 agi618.com 注册于 2023-10-14 — [关于页](https://agi618.com/about.html)；[icplishi](https://www.icplishi.com/agi618.com/)；[Verisign RDAP](https://rdap.verisign.com/com/v1/domain/agi618.com)
- 微博官宣上线（9-21，推断 2026 年）— [微博](https://weibo.com/2/detail/5345598837624413)
- 用户交流群二维码"于 2026 年 9 月 28 日前有效"、群名"鲸选 AI 网站原始股东群" — [关于页](https://agi618.com/about.html)

### Inferences
- 对 EasyKOL 国内版的相关性：仅作为"AI 产品上新曝光渠道"（可在此投放 EasyKOL 国内版内测招募），而非竞品。
- 若上游确实需要一个"鲸"字头的 AI 达人营销竞品，应改为研究「探鲸 Tungea」（成都探鲸科技；小程序+Web+插件；AI 需求解析/智能匹配/Agent；自称平台达人 68 万+）— [科技行业网](https://www.kejihangye.com/pkj/4014.html)。注意该文为软文性质站点，数据为企业自报。

### Gaps
- 鲸选优创公司的成立时间、团队、融资未查到。
- 鲸选 AI 定价、用户规模未公开。
- 未能完全排除另有一个未被搜索引擎收录的"鲸选AI"达人工具（例如只存在于小红书/公众号内）；建议上游确认该名称的出处。
- 探鲸 Tungea 的官网 URL、定价、建联方式本次未深入核实。

# 养号采集（Reels）

These are the user's design decisions from 2026-11-10.

Supported countries: JP, KR, US, GB, DE, FR, BR, SG, ID, and the Arabic region (ARAB). JP and KR came first; the others were added the same day.

**Arabic region** (user decision 2026-11-10: 「阿拉伯语地区就特殊一点不单独找某个国家的博主，各个阿拉伯语国家的博主都关注一些」; the user can only buy UAE IPs):
- An exit IP in any member country makes the target the whole region. The members are SA, AE, KW, QA, BH, OM, YE, JO, LB, PS, SY, IQ and EG.
- Arabic-script text means yes. Persian and Urdu letters mean no; they are Arabic script but not Arabic.
- English text needs a member's flag or city, a member on the profile, or a member in 「关于此账户」.
- **Seed bloggers** (user decisions 2026-11-10: 「这十个国家分别每个赛道关注一个」, then 「每个国家的赛道也减半，随机取四个」):
  - The 10 largest Arabic Instagram countries: EG, IQ, SA, AE, JO, KW, LB, OM, YE and PS.
  - Each country gets 4 of the 9 niches, picked at random once and kept in `state.json` as `regionNiches`, with one blogger each: 40 in all.
  - Each slot is searched as 「<niche word> <country word>」, for example 「مكياج مصر」. Oman uses 「مسقط」, because 「عمان」 is also Amman, Jordan.
  - A candidate fills the slot of the country its profile shows (flag or city) or its 「关于此账户」 shows. It may fill another seed country's free slot for one of that country's niches. Unknown country → skipped.
- **Recommended bloggers** (「关注博主还是那些都要，只是后面的根据关注博主主页找推荐博主只看这四个」): only the followed bloggers of EG, SA, IQ and AE (about 16) get a recommended blogger, from their 「相似账号」. The recommended blogger may be from any Arabic-speaking country.
- **Reels front:** Arabic content from any member country counts.

## Entry points

- **Admin page:** the menu item 「养号采集」, which is also the home page. 「详情」 shows every run and every collected author; the table can be downloaded for one run or for all runs. Pick a browser window, choose 「开始」, then pick the mode and a stop condition (by duration or by count). The same page has 「停止」, 「下载表格」 and 「日志」.
- **API:** these routes use the admin session.

| Method and path | Purpose |
|---|---|
| `GET /api/admin/grow/windows` | List the windows. The list never contains a proxy host, account or password. |
| `POST /api/admin/grow/start` | Start a run. Body: `{email, mode: full\|collect, stopBy: minutes\|count, stopValue, gapMin, gapMax, countryHour, minFollowers, maxFollowers}`. |
| `POST /api/admin/grow/stop` | Stop a run. Body: `{email}`. |
| `GET /api/admin/grow/status?email=` | Run status. |
| `GET /api/admin/grow/history?email=` | Every run of the window, newest first. Each run has its counts and `firstNo`..`lastNo`, the collection numbers it added. |
| `GET /api/admin/grow/collected?email=&run=&q=&page=&size=` | Collected authors, for one run or all, searchable by username or ID, 10–500 per page. |
| `GET /api/admin/grow/export.csv?email=&run=` | The table: 序号, 博主ID, 用户名, 主页链接. Covers all runs, or one run when `run` is given. |

The windows come from the local browser engine. `GROW_ENGINE_URL` defaults to `http://127.0.0.1:50327`. The token is read from `GROW_ENGINE_TOKEN_FILE`.

## Flow

The code is in `server/grow/runner.ts`.

1. **Environment check.**
   - The target country is the country of the window's exit IP, read in a short-lived tab of the same window. Only the supported countries are accepted.
   - The Instagram interface language is logged. A language whose follow / unfollow labels were not seen on a real page is shown as a warning.
   - A timezone or language that does not match the country is shown as a warning. It does not block the run.
   - The window must already be logged in. Login is done by hand.
2. **First run** (`mode=full`, not done before on this window).
   1. Unfollow everyone: at most 30 per hour, 30–90 s apart.
   2. For each of the 9 niches, search with the country's keywords and keep 2 accounts that pass every check:
      - 100k–10M followers;
      - no brand or official account;
      - not private;
      - posted within 30 days;
      - the country is confirmed from the name or bio, otherwise by 「关于此账户」.
   3. Follow the chosen accounts that the following list does not show yet, 1–3 min apart. The pause comes only after a real click.
   4. For each followed account, watch 3 videos fully and save each. When the 12 newest posts hold fewer than 3 unseen videos, older posts are read too, up to 48 posts.
   5. For each followed account, pick 1 recommended account (from 「相似账号」) of the same country that is not a brand, and watch 3 of its videos with saves. If the window has no recommendations, watch 3 more of the followed account's own videos.
3. **Later runs:**
   - First, follow any chosen account that is still not followed. This makes up a follow step that failed earlier.
   - Then, for each followed account, 1 recommended account × 1 video with a save. The fallback is the same: the followed account's own video.
   - When no recommended account is used, the log says why: no 「相似账号」 button, an empty list, or how many candidates failed which check.
4. **Reels.** Two things run at the same time:
   - **Front:** watch the country's content fully, and save one in every 3–5 of those videos (random each time). Every other video is swiped away after 1–2 s.
   - **No save caps** (user decision 2026-11-10). Hourly and daily caps made saving stop late in a run. The warm-up saves every video it watches.
   - **Background:** the page's own feed request pages on, every `gapMin`–`gapMax` s (default 1–2 s, user decision 2026-11-11). The run stops by the chosen condition; the default is by count, 25 000 authors. Every author is recorded with ID and username only; no country is looked up for collection.
   - **Failures:** 3 failed pages in a row pause the background paging for 30 → 60 → 120 → 240 min.
   - **Own reloads are not failures** (applied with the rotation): while the front reloads the page (the periodic refresh every 60–90 min, 「卡在同一条」) and for 20 s after, the paging waits, and a request cut by the reload (`api_network_error`, `api_tokens_missing`) is not counted. Before this, nearly every run got its first 30-min pause at about 1.1 h from its own refresh.

## 轮动采集 (rotation)

The code is in `server/grow/rotation.ts`. User decision 2026-11-12:
- The listed windows queue up in list order. At most 「同时运行窗口数」 run at once (default 4). The windows are opened one by one, 20 s apart.
- Each turn collects for 「每个窗口采集」 minutes (default 120). The time counts from the start of the Reels collection, so a warm-up does not eat it.
- **No paging gap.** **3 failed pages in a row end the turn at once**, and the next window in the queue starts. A failure caused by the page's own reload is not counted.
- **Warm-up (养号):** 「先全部养号，再轮动采集（每号最多 4 小时）」 (`warm:'fresh'`) runs a separate fresh warm-up turn for each window, then starts collection only after all available windows have finished their warm-up turns. Concurrency applies to both stages. The other modes still allow warm-up plus collection on the first/every turn, or collection only.
- **The rotation ends** at 「总时长」 (from the click), at 「总条数」 (new authors over all turns; 0 = no limit), or by 「停止轮动」. Every running window is then stopped.
- **Closed between turns** (user decision 2026-11-12: 「轮动时不采集的窗口应该关掉,轮到他再打开跑」): when a turn ends, its window is closed through the engine, which keeps the login and cookies. It opens again on its next turn. When the rotation starts, queued windows that are open and idle are closed. A window running on its own is never closed.
- **Rest and leaving the queue:** a window waits at least 2 min before its next turn, or 30 min after a failed turn. A restricted window leaves the rotation, and so does a window with 2 failed turns or failed starts in a row. A window that is already running on its own is skipped.
- **Records:** the record is saved on every tick under `<dataDir>/grow/_rotations/<id>.json`. A rotation that was running when the API restarted is closed as 「服务重启中断」, and its numbers stay exportable.
- **Exports:**
  - one rotation's authors: 序号, 窗口, 国家, 博主ID, 用户名, 主页链接;
  - its per-window counts: 窗口, 邮箱, 国家, 轮数, 采集博主数, and a total row;
  - every window's authors (「全部窗口导出」): 窗口, 国家, 窗口内序号, 博主ID, 用户名, 主页链接.
  - A blogger collected by two windows appears once per window.
- **Routes:** `GET /api/admin/grow/rotation`, `POST …/rotation/start`, `POST …/rotation/stop`, `GET …/rotation/export.csv?id=&kind=authors|counts`, `GET …/export-all.csv`.
- **Runs cut by an API restart:** every run writes a `live-run.json` snapshot every 30 s. On the next start it becomes a history row with 「服务重启中断」 and the collection numbers it really added.

## How a video's country is decided

The code is `judgeText` in `server/grow/locale.ts`. The checks run in this order, and each author's result is cached.

1. **Caption and display name.**
   - Own script means yes: kana for JP, Hangul for KR.
   - Another script means no: Hangul, kana, Thai, Cyrillic, Devanagari, Hebrew, and Arabic outside SA.
   - Han characters:
     - **JP and KR:** no only on a profile, because Japanese captions can be kanji-only.
     - **SG:** allowed.
     - **Everywhere else:** no.
   - A Latin-script language the country does not use means no, for example Spanish on a DE window. The language comes from common words; with too few words there is no decision.
   - A place marker of the country means yes: its flag, big cities, the currency (R$, S$, Rp), or Indonesian slang for ID.
   - Another country's flag means no.
   - Anything else is undecided. A shared language alone (English, French, Portuguese, Arabic, Malay/Indonesian) never means yes.
2. **The author's profile name and bio** (PageContent query), with the same rules.
3. **「关于此账户」 country.** The country name is matched in every interface language. This step is capped: at least 20 s between calls, at most `countryHour` calls per hour, and a 30-minute pause after a 429.

If the result is still undecided, the video is treated as not the target country.

For English, French, Portuguese and Arabic content, most authors reach step 3. The front therefore watches fewer target videos per hour than on JP or KR. Background collection is not affected.

## Safety

- **Pop-ups** (`server/grow/dialogs.ts`) are checked after every page load and whenever a click is blocked:
  - **Consent pop-up** (agree text with required marks, such as 「[필수]」 or 「必須」): tick only the required rows, never optional or "agree to all" rows, then press the agree button. The log notes it.
  - **Notification or save-login prompt:** press 「나중에 하기 / Not now」.
  - **Any other pop-up that blocks a click:** the run stops with the pop-up's title, for a person to look at.
  - Every pop-up met is written once to `dialogs.log` in the window's folder.
- **3 accounts in a row** where nothing could be clicked (follow or unfollow) stop the run.
- **Network failures** (`net::ERR_…`, timeouts, failed in-page requests) retry after 30, 60, 90 and 120 s. If the network is still down after that, the run stops. The run no longer skips the blogger.
- **Exit-IP lookup at the start** retries after 30, 60, 90 and 120 s too (real 2026-11-11: 新加坡环境 1 failed at once on a slow proxy).
- **Watching a video:** each read of the video's state waits at most 15 s. A frozen page counts as 「没播放」 and the front moves on.

- Any challenge, checkpoint, suspension or action-blocked signal stops the run at once. The signal can come from the page URL, the page text or the feed payload.
- A 「稍后再试」 notice pauses the run for 10 minutes.
- A 429 from 「关于此账户」 only pauses country lookups. Do not use the project's `RestrictionGuard` here: it ends the session on any 429.
- The window stays minimized. When a run ends, the connection is dropped without `browser.close()`, because closing over CDP could close the user's real window.

## Observed facts (2026-11-10, 日本环境 1, read-only)

- The keyword search page works: 「コスメ」 returned 21 accounts and 「コーデ」 returned 23. It reads `xdt_fbsearch__top_serp_graphql`.
- These endpoints answer 404 and are not used:
  - `/api/v1/web/search/topsearch/`
  - `/api/v1/fbsearch/web/top_serp/`
  - `/api/v1/users/web_profile_info/`
- Profiles are read with `PolarisProfilePostsQuery` (by username: posts and owner id), then PageContent (by id).
- The following list at `/api/v1/friendships/<id>/following/` works.
- Page code must not declare named functions inside `page.evaluate(fn)`. The dev runner (tsx with esbuild `keepNames`) injects `__name`, which is undefined in the page. Use string scripts or arrow expressions only.

## Observed 2026-11-10 (real runs)

- **日本环境 1:**
  - Unfollow (20), follow (18) and save on `/reel/<code>/` all worked.
  - 「相似账号」 gave a usable account for 7 of 18 seeds. Why the other 11 failed was not logged then.
- **韩国环境 3:**
  - A Meta consent pop-up 「Instagram 앱을 사용하려면 다음 항목에 동의해야 합니다」 with [필수] rows covered the page for about 70 minutes, and 0 of 18 follows were clicked.
  - The pop-up's controls were not captured, so the consent handler works by text and is not yet verified on a real pop-up.
- **韩国环境 2** (first run 2026-11-10 19:01 → 11-11 14:29 Beijing):
  - Korean follow (18 of 18) and unfollow (5 of 6) worked.
  - 「相似账号」 gave nothing for all 18 seeds. 13 of them had 「主页头部没读到」, although follows on the same profiles had found the header. The runner now waits up to about 12 s for the header and logs what the page showed.
- **日本环境 1** (11-11 12:57): the Reels feed request returned GraphQL errors 3 times in a row, twice. Korea-2 paged normally at the same time. The error text was not logged then; it is now.
- **Collected authors' country** (日本环境 1, front-checked authors by collection number): 99% Japanese in the first 2500, 92–94% up to 10 000, 65–76% after 12 500. Repeated authors are mostly Japanese and are de-duplicated away, so the new ones are more and more foreign.
- **Profile posts paging:** `PolarisProfilePostsQuery` pages with `after` = `page_info.end_cursor`, 12 posts a page.

## Observed 2026-11-11/12 (5 windows at once on the Mac)

- From about 03:00 Beijing (11-12), all 5 running windows (uk, germany, brazil, singapore, indonesia) had paging timeouts at the same moments, and the front stopped watching videos. One read of a video's state hung for about 5 hours (「看了 17900s」). There was no sleep in the power log; the Mac was swapping (16 GB RAM, swap almost full, load average above 200).
- At 10:18 Beijing all 8 windows closed within a few seconds and every run ended with 「浏览器连接断开」. What closed them is not known.
- Indonesian 「Diikuti」 (following) was seen on a real page and is now in the follow labels.
- 阿联酋环境 1 (ar UI): the header shows 「متابعة」 (follow) as a real `button`, next to 「مراسلة」 and 「حسابات مشابهة」, and the labels match. The button rendered seconds after the header, and the run stopped after 3 「找不到按钮」. Follow, unfollow and the 「相似账号」 step now wait up to about 15 s for the follow / following button (applied 2026-11-12).
- 阿联酋环境 1, 2026-11-12: all 21 follows were logged 「(未确认)」, but the following list held all of them. The ar following button reads 「أتابع」 (plus the chevron icon's label), which was missing from the labels. Added with the rotation.

## Not yet verified on a real account

- The consent pop-up handler on a real pop-up.
- Every de / fr / pt / es / ar / id label (follow, following, unfollow, save, 「相似账号」). They are written from Instagram's usual wording.
- The search keywords and place markers of the eight new countries. Watch the first run of each country.

The first real run should be on a new account and watched.

The live dev server (`tsx watch`) reloads whenever a server file is saved, and a reload ends every running grow run. Do not edit `server/` while a run is active.

## Files per window

The files are under `<dataDir>/grow/<email>/`:

- `state.json`
- `collected.jsonl`: `{no, pk, username}`; numbers are sequential per window.
- `authors.jsonl`
- `runs.jsonl`: one line per finished run. The runs from before 2026-11-10 10:30 UTC were rebuilt from `run.log` and carry `backfilled: true`.
- `run.log`
- `dialogs.log`

## 2026-11-13 轮动扩展

- **历史轮动**：轮动面板列出每一次轮动（含当前/上次），每行可「查看」（各窗口合计、每一轮、日志）并单独导出博主 / 各窗口数量。接口 `GET rotation/detail?id=`。
- **养号：先全部养号，再轮动采集**（`warm:'fresh'`，2026-11-17 更新）：按队列为每个账号运行一轮独立养号；每个账号保留自己的窗口和登录状态，并发数仍由设置控制。养号和新号首次养号同一套逻辑（按赛道每类 2 个本国博主，阿拉伯语地区按国家×赛道），但**不取关**；只选以前没选过的博主，记为第 N 批（`seeds[].round`、`seedRound`）；关注后每人看 3 个视频并收藏，再从每个关注博主主页找 1 个推荐博主看 3 个视频（无合适推荐则回看原博主）。流程完成即结束这一轮，最迟在本轮启动后 4 小时发出停止，当前操作返回后完成清理并换号，不进入 Reels 采集。未完成批次保存在 `state.fresh`，以后再次养号时可接着做。
  - 轮次标为 `phase:'warm'`，结束原因区分 `warm_done` / `warm_timeout`，两者都算完成本次养号轮次。普通失败保留原有重试、退出规则；受限窗口退出。
  - 所有可用账号的养号轮次结束、没有在途养号后，任务从 `phase:'warm'` 切到 `phase:'collect'`，从原队列开头开始只采集。等待养号重试期间也不提前采集。
  - 养号计入历史轮数，但不计采集量；后续采集轮的时长从开始采集算。任务总时长仍从任务启动算，包含养号；总时长到期或手动停止会终止任一阶段。
  - 单窗口「关注新博主 + 采集」和独立「轮动养号」保留原有流程。
- **低产换号**：轮动采集里连续 `lowPages` 页（默认 3）每页新博主都少于 `lowNew` 个（默认 2）→ 结束本轮（`endReason:'low_yield'`），换下一个窗口；0 = 关闭。
- **轮动养号**（`kind:'warm'`）：每轮 = 关注一批新博主 + 看视频 + 刷 Reels `reelsMinutes` 分钟（默认 30，只刷不翻页采集，页面自己加载的作者照常记录）；每个窗口 `warmRounds` 轮；不设总时长，全部窗口轮次完成就结束（`endReason:'rounds'`）。失败的一轮不算轮次，按原规则 30 分钟后重试、连续 2 次失败退出。
- **断网重试**：打开页面 / 读主页 / 查出口 IP 的网络重试改为 30、60、90、120、180、240 秒，共约 12 分钟（原 5 分钟）。窗口启动时的代理检查（引擎「代理不可用,已按设置阻止开号」）不在此列。

## 2026-11-14 定时启动 / 窗口排序

- 轮动开始 → 启动时间：立即开始 / 定时开始（选本地时间，最多 7 天后），表单和轮动面板都显示「X 小时 Y 分钟后开始」。
- 定时存在 `.data/grow/_rotations/scheduled.json`，由后端到点启动（关掉浏览器也会启动）；服务重启后仍保留。到点时服务没在运行、且错过超过 1 小时 → 取消并在面板显示原因。
- 同一时间只能有一个定时；到点时如果已有轮动在跑，这次定时不启动，面板显示原因。轮动面板可「取消定时」。
- 总时长从轮动真正开始时算。
- 参与的窗口可拖动或用 ↑↓ 调整排队顺序。

## 2026-11-15 网络/代理不通时的轮动

- 事故：11-15 06:28–08:09 UTC，Surge 的出口节点 108.165.19.72 大面积超时、握手被拒。同一时间经这个节点访问 Anthropic、easykol、Apple 等网站也一样失败。窗口的代理链（引擎 → Surge 6152 → 住宅代理 → Instagram）因此全部断开。表现为三种报错：开窗时引擎代理检测报"读响应超时 / 连接提前关闭"、翻页 api_timeout / api_network_error、页面 ERR_TUNNEL_CONNECTION_FAILED。轮动每 2 分钟又重开一个窗口，接着又失败。
- 开窗被代理检测拦下（EPROXYDOWN → engine_proxy_down）：在 30 秒、60 秒后各重试一次。
- 轮动中翻页遇到网络失败（timeout / api_timeout / api_network_error）：先分别等 20 秒、1 分钟、2 分钟再翻，第 4 次仍失败才结束本轮，结束原因记为 `network`（"网络/代理不通"）。Instagram 侧的失败仍按"连续 3 次"处理。
- 轮动熔断：10 分钟内有 2 个以上不同窗口因网络原因结束，就暂停开新窗口。暂停时长依次为 5、10、20、30 分钟，有一轮正常采到数后回到 5 分钟。暂停期间的网络失败不算窗口的错，不计入"连续 2 轮出错就退出"；只有单个窗口自己反复失败，才照旧被移出轮动。暂停截止时间保存在 rotation.pausedUntil，面板上显示为"网络/代理不通，HH:mm 前不开新窗口"。
- 出口国家识别：ipinfo 失败后会改用 api.ip.sb，它的 country 字段是英文全名（"Japan"），国家代码在 country_code 里。现在优先读两位国家代码，因此不会再出现"出口国家是 JAPAN / BRAZIL"。

## 2026-11-16 窗口不再弹出来

- 原因：CloakBrowser 启动 Chromium 时会自动加 `--start-maximized`，这种情况下 CDP 的 `Browser.setWindowBounds {windowState:'minimized'}` 不报错，但不起作用，窗口状态始终是 maximized。用不登录任何账号的临时 profile 复现过。2026-11-15 给引擎加的 `minimized` 开窗参数同样无效，已按备份还原。
- 现在的做法：`hideBrowserApp()`（server/grow/engine.ts）。由 CDP 端口用 lsof 找到浏览器进程，再用 macOS 的 `NSRunningApplication.hide` 隐藏这个应用（效果相当于 ⌘H）。每个窗口是独立的 Chromium 进程，所以只隐藏这一个窗口。
- 临时 profile 上实测：焦点回到原来的应用；页面 `visibilityState` 仍是 visible，requestAnimationFrame 保持 60 次/秒，视频继续播放。
- 新开标签页会让应用重新显示，所以 runner 在三个时机都会再隐藏一次：连上窗口后、`ctx.on('page')` 时、查完出口 IP 后。隐藏失败只记日志「隐藏窗口失败」，不影响运行。

## 2026-11-16 未入库查询页 / 菜单精简

- 菜单只保留「养号采集」和「未入库查询」。其余页面（全流程、账号、代理、宿主、采购、任务队列、AI 与接口）只是从菜单里拿掉了，组件代码和后端接口都还在。
- 「未入库查询」（`web/idcheck.ts` + `IdCheck`）全部在浏览器里完成，文件不会上传到服务器：
  1. 上传多份采集导出（CSV 或 xlsx）。按表头找「博主ID」列，以及「用户名」或「主页链接」列。合并去重，同一个 ID 以后传的文件为准。得到的「ID → 用户名」对照表存在浏览器的 IndexedDB 里，刷新页面或第二天再来都还在。
  2. 下载查库 SQL：先下载并执行检查语句（EXPLAIN），确认走了索引；再按份数下载正式 SQL。正式 SQL 每 1000 个 ID 一条语句，用 `unnest` 加 `NOT EXISTS` 走 id 索引逐个查找，`statement_timeout` 20 秒，结果先放进临时表，最后一次取出。2026-11-16 用一条带 5 万多个 ID 的 VALUES 语句查 1934 万行的表，数据库崩了，所以改成现在这种写法。
  3. 上传「不在库里」的 ID 文件（DBeaver 导出的 CSV 或 xlsx，取 id 列，没有表头时取第一列），生成只有一列「主页链接」的 xlsx。对照表里找不到的 ID 可以单独下载。
- 测试：`tests/r121-idcheck.test.ts`。另外用真实文件核对过：7 份导出去重后 216,863 个 ID；「未入库13.5w.xlsx」的 134,732 个 ID 全部对上，生成的链接和手工做的表格完全一致。

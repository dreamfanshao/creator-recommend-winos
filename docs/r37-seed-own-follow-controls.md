# R37：seed 关注状态只认本人 BUTTON（修复方案草案，**尚未应用**）

> 状态：只是方案和补丁文本（已按实测往返延迟的反馈修订：确认阶段用一次 `waitFor` 加一次 `count`，不再轮询）。真实任务（续跑 job 15fb81bb，当前在 topic 阶段）还在运行，**源码、tests 和 dist 都没有改动，也没有构建**。等本轮采集和核验结束、收到通知后，再按本文修改并回归。

## 1. 已确认的问题（R36 实测，只读证据 `.local-review/live-quick-ui.json` 10:13:43Z）

- booredatwork 的 seed header 内共有 55 个按钮。**本人的关注控件只有一个 BUTTON**（"Following"，带 `Down chevron icon` 图标）。header 里还**嵌着点击 Follow 后自动展开的推荐栏**，其中有 9 张卡片，每张都有一个 **DIV role=button "Follow"** 和一个 DIV "Dismiss"，外加 BUTTON "Next"。
- 当前的 `followSeed` 以整个 header 为范围：
  - 最后确认时，`header.getByRole('button',{name:/^Follow$/}).count()===0` 遇到 9 个卡片 Follow，于是把实际已成功的关注判成了 `unconfirmed`。
  - 同样的范围问题还会影响两处：开头的 `already` 判断（卡片里出现 Following 会被误判为本人已关注）；以及推荐栏已经展开时点击前的计数（不是 1，就会返回 `unavailable`）。
  - 等待时用了 `following.first()`，也属于"取第一个"，需要去掉。

## 2. 修复原则

1. **本人控件 = seed header 内、并且不在任何嵌套 "Suggested for you" 区块里的 BUTTON**，再用可访问名称交叉核对。
   - 按证据，本人的 Follow 和 Following 都是 BUTTON，卡片里的 Follow 是 DIV role=button。只限定标签还不够，因为卡片的实现以后可能变成 BUTTON，所以**同时**排除推荐区块内的元素。
   - 推荐区块的判定：位于 header 内、文本（normalize-space）以 "Suggested for you" 开头的祖先元素。这里用于**排除**，宁可多排除，所以不要求它含有有效链接（与 `similarScript` 用于"选取"时的规则不同）。
2. **状态完全由本人控件的数量决定**，不使用 nth、first 或 last：
   - 本人 Following = 1 且本人 Follow = 0 → `already`，不点击；
   - 本人 Follow = 1 且本人 Following = 0 → 点击这一个；
   - 其他组合 → `unavailable`，不点击。
3. **确认也只看本人控件，并且尽量少做跨 SSH 的往返**（实测每次 CDP 往返约 1–2 秒，如果每 250ms 都做 guard 加两次 count，第一轮就可能耗完 5 秒）：
   - 点击后只做**一次** `following.waitFor({state:'visible',timeout:5000})`。等待在浏览器端完成，期间不会反复往返。`following` 由 `ownButtons` 构造，并且 Playwright 的 locator 是严格模式：如果本人范围内有 2 个以上 Following，会直接抛出 strict mode 错误，按 `unconfirmed` 处理。所以不需要 `first()`，唯一性由严格模式保证。
   - 等待成功后，再做**一次** `follow.count()===0`，确认本人的 Follow 已经消失（推荐卡片的 Follow 不在范围内，不受影响）。然后检查一次限制，返回 `followed`。
   - 超时、严格模式报错、或者 Follow 仍然存在 → `unconfirmed`。只点击一次；"未确认就停止全部互动"、90 秒间隔、8 分钟门槛、5 秒规则都不变。
   - 点击前的状态判断需要两次 count（Following 和 Follow），这一步不受时间窗口约束，可以保留。
4. 其他函数不改：`similarAccounts` 按 R36 的规则读取，`onSeedProfile`、`openSeedProfile`、`watchSeedPosts` 保持不变。

## 3. 补丁文本（`server/instagram/seed-actions.ts`，待应用）

```ts
/**
 * The seed's OWN follow controls (R37): BUTTON elements inside the seed's header that are NOT inside a nested
 * "Suggested for you" block (Instagram expands that list inside the header after a follow; its cards carry their own
 * "Follow"/"Dismiss" controls — observed 2026-10-19: 9 DIV role=button "Follow"). The accessible name is checked too.
 * Counts only — never nth()/first().
 */
const IN_SUGGESTED=`ancestor::*[ancestor::header and starts-with(normalize-space(string(.)),"Suggested for you")]`;
function ownButtons(ig:InstagramPage,username:string,name:RegExp){
 const header=seedHeader(ig,username);
 return header.locator(`xpath=.//button[not(${IN_SUGGESTED})]`).and(header.getByRole('button',{name}));
}

/** Follow THIS seed with its own button; state and confirmation are judged on the seed's own controls only. */
export async function followSeed(ig:InstagramPage,username:string):Promise<SeedFollow>{
 await ig.guard(false);
 if(!await onSeedProfile(ig,username))return 'unavailable';
 if(await seedHeader(ig,username).count()!==1)return 'unavailable';
 const following=ownButtons(ig,username,POST.following),follow=ownButtons(ig,username,POST.follow);
 const nFollowing=await following.count(),nFollow=await follow.count();
 if(nFollowing===1&&nFollow===0)return 'already';
 if(nFollow!==1||nFollowing!==0)return 'unavailable';
 await ig.human.click(follow);// exactly one element by construction
 // One browser-side wait (no 250 ms polling across the ~1–2 s/round-trip SSH link). Strict mode: two own "Following"
 // would throw → unconfirmed, so uniqueness needs no first().
 try{await following.waitFor({state:'visible',timeout:5000});}catch{return 'unconfirmed';}
 if(await follow.count()!==0)return 'unconfirmed';// the seed's own Follow must be gone (cards are out of scope)
 await ig.guard(false);
 return 'followed';
}
```

说明：
- `.and(header.getByRole('button',{name}))` 要求同一个元素**同时**满足"是本人 BUTTON"和"可访问名称匹配"。`POST.following` 已在 R36 中允许 `\s*Down chevron icon` 这一个确切后缀。
- `IN_SUGGESTED` 只看位于 header 内的祖先，所以 header 本身（文本以用户名开头）和页面外层不会被误排除。
- 长周期 driver 的 `follow()`（帖子作者旁的 Follow）不在本轮范围内。它仍使用 `box.getByRole(...).first()` 加作者链接邻近校验，这是另一个场景；如果需要，可以作为后续单独一项处理，本轮不扩大范围。

## 4. 新增聚焦 DOM 用例（真实 Chrome，`tests/r35-seed-dom.test.ts`，待加入）

夹具按快照结构搭建：seed header 内有本人的 BUTTON（Follow，或者 Following 加 chevron 图标）、Message（DIV）、Similar accounts（DIV，含 svg 标签），header 内**嵌套**推荐栏：标题 "Suggested for you" / "See all"，9 张卡片，每张有账号链接、DIV role=button "Follow"、DIV "Dismiss"，外加 BUTTON "Next"。

1. **点击后自动展开推荐栏**：本人 BUTTON Follow 被点击，同时在 header 内注入 9 张卡片和 Next → 结果为 `followed`；点击记录只有本人的 follow 按钮；卡片 Follow 一个都没被点。（旧实现在这种情况下返回 `unconfirmed`，即本次实测的现象。）
2. **推荐栏预先已展开**（卡片里有 9 个 DIV Follow），本人为 BUTTON Follow → 只点击本人按钮，结果为 `followed`。（旧实现会返回 `unavailable`。）
3. **卡片里出现 "Following"**（卡片 DIV 或 BUTTON），本人仍是 BUTTON Follow → **不判为 `already`**，点击本人按钮，结果为 `followed`。
4. **本人 BUTTON Following 加 chevron 图标**，推荐栏里有 9 个卡片 Follow → 结果为 `already`，没有任何点击。
5. **卡片里的 Follow 是 BUTTON 标签**（模拟以后实现变化）→ 因为位于推荐区块内，被排除；本人 Follow 仍然唯一，结果为 `followed`。
6. **推荐区块外有两个本人 BUTTON Follow**（歧义）→ `unavailable`，没有点击。
7. **点击后本人按钮一直不变**（仍为 Follow），推荐栏照常展开 → `unconfirmed`，点击记录只有一次，不重复点击。
7b. **点击后本人范围内出现两个 Following**（歧义）→ `waitFor` 触发严格模式错误，结果为 `unconfirmed`，不会取第一个。
7c. **耗时约束**：在页面上每次 CDP 调用人为加 1 秒延迟（通过包装 page 方法，或者用替身计数往返次数），断言点击后的确认阶段只有"一次 waitFor 加一次 count 加一次 guard"，不出现轮询。
8. **点击后本人变为 Following，但推荐栏里另有一个 Following 卡片** → 本人范围内 Following = 1、Follow = 0，结果为 `followed`，不受卡片影响。
9. **回归**：R35 和 R36 已有的关注用例保持通过，包括：带 chevron 的 already/followed、"Follow Back" 报 `unavailable`、别人 header 里的 Following 不算、不在 seed 主页或有弹层时报 `unavailable`。

## 5. 修改时的检查范围（实测结束后）

- 聚焦测试：`tests/r35-seed-dom.test.ts`（新增上面 8 项，加原有 11 项）、`tests/r35-quick.test.ts`、`tests/r36-resume.test.ts`；三份 `--noEmit` 类型检查；server 和 web 构建。
- 不跑全量，不做压力循环；不改动其他阶段（topic、collect、verify）、阈值或计数规则。
- 本次实测的 booredatwork 关注由运维按只读证据计为 1 次真实关注并做审计，代码不会补点击。

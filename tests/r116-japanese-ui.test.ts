// R116 (observed 2026-10-27 on the Japanese interface, account saf***, window 37): the wording the automation reads.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ICON,NEXT_LABEL,POST,SIMILAR_BUTTON,SUGGESTED_TITLE_SRC,svgLabels} from '../server/instagram/selectors';
import {parseHeaderCount,profileFromHeader} from '../server/instagram/profile-reader';

test('R116: post controls — like / unlike, save / remove, comment, share (page and dialog), more options, next',()=>{
 assert.ok(ICON.like.includes('いいね！'));assert.ok(ICON.unlike.includes('「いいね！」を取り消す'));
 assert.ok(ICON.save.includes('保存する'));assert.ok(ICON.unsave.includes('削除する'));
 assert.ok(ICON.comment.includes('コメント'));assert.ok(ICON.share.includes('シェアする')&&ICON.share.includes('投稿をシェア'));
 assert.ok(ICON.more.includes('その他のオプション'));assert.ok(NEXT_LABEL.test('次へ'));
 assert.equal(svgLabels(['Save','保存する']),'svg[aria-label="Save"], svg[aria-label="保存する"]');
 for(const en of ['Like','Unlike','Save','Remove','Comment','Share','Share Post','More options'])assert.ok(Object.values(ICON).some(l=>(l as readonly string[]).includes(en)),en);
});

test('R116: follow states — header "フォロー" / cards "フォローする" / after the follow "フォロー中" with its chevron icon; counts are not controls',()=>{
 for(const l of ['フォロー','フォローする','Follow'])assert.ok(POST.follow.test(l),l);
 for(const l of ['フォロー中','フォロー中 下向きシェブロンアイコン','フォロー中下向きシェブロンアイコン','Following Down chevron icon'])assert.ok(POST.following.test(l),l);
 for(const l of ['フォロー中422人','フォロワー422人','フォローバック'])assert.ok(!POST.following.test(l)&&!POST.follow.test(l),l);
 assert.ok(POST.like.test('いいね！'));assert.ok(!POST.like.test('いいね！35件'));
 assert.ok(SIMILAR_BUTTON.test('同じようなアカウント'));assert.ok(SIMILAR_BUTTON.test('Similar accounts'));
});

test('R116: the expanded similar list is found by its title + "すべて見る" (textContent without spaces)',()=>{
 const t=new RegExp(SUGGESTED_TITLE_SRC,'i');
 assert.ok(t.test('おすすめすべて見るcenggenyi4月光仮面❷フォローする'));assert.ok(t.test('Suggested for youSee all'));
 assert.ok(!t.test('thank_you9114オプション投稿1022件'));assert.ok(!t.test('おすすめの投稿'));
});

test('R116: Japanese header counts ("投稿1022件", "フォロワー115.4万人") and controls kept out of the evidence text',()=>{
 assert.deepEqual(parseHeaderCount('投稿1022件','posts'),{text:'投稿1022件',value:1022});
 assert.deepEqual(parseHeaderCount('フォロワー115.4万人','followers'),{text:'フォロワー115.4万人',value:null});
 assert.deepEqual(parseHeaderCount('フォロー中422人','following'),{text:'フォロー中422人',value:422});
 assert.deepEqual(parseHeaderCount('1,559 posts','posts'),{text:'1,559 posts',value:1559},'English unchanged');
 const r=profileFromHeader('thank_you9114','thank_you9114\n投稿1022件\nフォロワー422人\nフォロー中422人\n毎日ラーメン🐱\nフォロー\nメッセージ');
 assert.equal(r.status,'ok');assert.equal(r.facts?.posts,1022);
 if(r.status==='ok'){const ui=r.evidence.items.find(i=>i.kind==='ui')!.text;assert.ok(!/^フォロー$|^メッセージ$/m.test(ui),ui);}
});

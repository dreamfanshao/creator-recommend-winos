import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyUrl} from '../server/instagram/web-page';
import {restrictionFromPayload,restrictionFromText,restrictionFromUrl} from '../server/instagram/restriction';
import {classifyLoginState} from '../server/instagram/login';
import {FeedInterceptor,findConnection,normalizeMedia,parseExploreGrid,parseHydration,parsePeopleRows,pickCover,timelineMedia,type WebCandidate} from '../server/instagram/collectors';
import {parseAboutText} from '../server/instagram/profile-reader';
import {profileEvidenceFromWebInfo,validateSeedLinks} from '../server/ai/profile-evidence';

const media=(code:string,username:string,extra:any={})=>({pk:code+'_pk',code,media_type:1,user:{username,full_name:username.toUpperCase(),friendship_status:{following:false}},caption:{text:`caption of ${code}`},
 image_versions2:{candidates:[{url:`https://scontent-lax3-1.cdninstagram.com/${code}_1080.jpg`,width:1080},{url:`https://scontent-lax3-1.cdninstagram.com/${code}_320.jpg`,width:320},{url:`https://scontent-lax3-1.cdninstagram.com/${code}_150.jpg`,width:150}]},like_count:10,comment_count:2,...extra});

test('page classifier and restriction signals',()=>{
 assert.equal(classifyUrl('https://www.instagram.com/',{login:false,totp:false}),'home');
 assert.equal(classifyUrl('https://www.instagram.com/accounts/login/',{login:true,totp:false}),'login');
 assert.equal(classifyUrl('https://www.instagram.com/accounts/login/two_factor?next=%2F',{login:false,totp:true}),'totp');
 assert.equal(classifyUrl('https://www.instagram.com/challenge/action/AX/',{login:false,totp:false}),'restricted');
 assert.equal(classifyUrl('https://www.instagram.com/explore/people/',{login:false,totp:false}),'people');
 assert.equal(classifyUrl('https://www.instagram.com/reels/C1abc/',{login:false,totp:false}),'reels');
 assert.equal(restrictionFromUrl('https://www.instagram.com/accounts/suspended/?next=/'),'suspended');
 assert.equal(restrictionFromUrl('https://www.instagram.com/checkpoint/1/'),'checkpoint');
 assert.equal(restrictionFromUrl('https://www.instagram.com/explore/'),null);
 assert.equal(restrictionFromText('Please wait a few minutes before you try again.'),'please_wait');
 assert.equal(restrictionFromText('Action Blocked'),'action_blocked');
 assert.equal(restrictionFromText("Help us confirm it's you"),'challenge');
 assert.equal(restrictionFromText('Enter the code we sent to j***@gmail.com'),'email_verification');
 assert.equal(restrictionFromText('Suggested for you'),null);
 assert.equal(restrictionFromPayload({message:'feedback_required',status:'fail'}),'action_blocked');
 assert.equal(restrictionFromPayload({checkpoint_url:'/challenge/x'}),'checkpoint');
 assert.equal(restrictionFromPayload({status:'ok'}),null);
});

test('login transition classifier: one submission, every verification surface is a rejection',()=>{
 const base={url:'https://www.instagram.com/accounts/login/',text:'',hasTotpInput:false,hasLoginForm:true,loggedIn:false};
 assert.equal(classifyLoginState({...base,text:'Sorry, your password was incorrect. Please double-check your password.'}),'incorrect_password');
 assert.equal(classifyLoginState({...base,url:'https://www.instagram.com/challenge/?next=/'}),'checkpoint');
 assert.equal(classifyLoginState({...base,text:'Enter the code we sent to +1 *** *** **42'}),'phone_verification');
 assert.equal(classifyLoginState({...base,url:'https://www.instagram.com/accounts/login/two_factor?next=%2F',hasTotpInput:true}),'totp');
 assert.equal(classifyLoginState({...base,url:'https://www.instagram.com/',hasLoginForm:false,loggedIn:true}),'logged_in');
 assert.equal(classifyLoginState({...base,url:'https://www.instagram.com/accounts/suspended/'}),'suspended');
 assert.equal(classifyLoginState(base),'pending');
});

test('explore_grid parser (scout port): sectional medias and clips, cursor, cover choice',()=>{
 const payload={status:'ok',more_available:true,max_id:'cursor2',sectional_items:[
  {layout_content:{medias:[{media:media('A1','alice')},{media:media('A2','bob',{product_type:'clips'})}]}},
  {layout_content:{medias:[{clips:{items:[{media:media('A3','carol',{media_type:2})}]}}]}},{layout_content:{}}]};
 const grid=parseExploreGrid(payload)!;
 assert.equal(grid.media.length,3);assert.equal(grid.cursor,'cursor2');assert.equal(grid.more,true);
 const c=normalizeMedia(grid.media[1],'explore')!;
 assert.equal(c.username,'bob');assert.equal(c.mediaType,'reel');assert.equal(c.label,'Suggested Reel');assert.equal(c.caption,'caption of A2');
 assert.equal(pickCover(media('Z','z')),'https://scontent-lax3-1.cdninstagram.com/Z_320.jpg');
 assert.equal(pickCover({image_versions2:{candidates:[{url:'https://evil.example.com/x.jpg',width:640}]}}),null);
 assert.equal(parseExploreGrid({status:'ok'}),null);
 assert.equal(normalizeMedia({user:{username:'Bad Name'}},'explore'),null);
});

test('timeline/clips connections: followed accounts and ads are not recommendations',async()=>{
 const payload={data:{xdt_api__v1__feed__timeline__connection:{edges:[
  {node:{media:media('F1','friend',{user:{username:'friend',friendship_status:{following:true}}})}},
  {node:{media:media('S1','suggested_one')}},{node:{ad:{id:'1'},media:media('AD','brand')}},{node:{explore_story:{media:media('S2','suggested_two')}}}],page_info:{end_cursor:'x',has_next_page:true}}}};
 const conn=findConnection(payload)!;assert.equal(conn.source,'feed');
 assert.equal(timelineMedia(conn.nodes).length,3);
 const got:WebCandidate[]=[];const ic=new FeedInterceptor(c=>got.push(c));
 ic.ingest(payload,null);ic.ingest(payload,null);// duplicates by media id are dropped
 assert.deepEqual(got.map(c=>c.username),['suggested_one','suggested_two']);
 const clips={data:{xdt_api__v1__clips__home__connection_v2:{edges:[{node:{media:media('R1','reeler',{product_type:'clips'})}}]}}};
 ic.ingest(clips,null);assert.equal(got.at(-1)!.source,'reels');
 ic.ingest({message:'Please wait a few minutes',status:'fail'},null);assert.equal(ic.stats.restricted,'please_wait');
 const hydrated=parseHydration([JSON.stringify({require:[[{__bbox:{result:payload}}]]}),'not json']);
 assert.equal(hydrated[0].source,'feed');assert.equal(hydrated[0].media.length,3);
 const paid=normalizeMedia(media('P','promo',{is_paid_partnership:true}),'explore')!;assert.equal(paid.paidPartnership,true);
});

test('people rows: usernames, full name, followed and reserved paths excluded',()=>{
 const rows=parsePeopleRows([{username:'techguy',text:'techguy\nTech Guy\nSuggested for you\nFollow'},{username:'explore',text:'explore'},{username:'already',text:'already\nA\nFollowing'}]);
 assert.deepEqual(rows.map(r=>[r.username,r.fullName,r.source]),[['techguy','Tech Guy','people']]);
});

test('web_profile_info → ProfileEvidence with business address, captions, locations and About this account',()=>{
 const json={status:'ok',data:{user:{id:'123',username:'TechGuy',full_name:'Tech Guy',biography:'Phone reviews from Austin',category_name:'Digital creator',is_private:false,
  edge_followed_by:{count:12000},edge_follow:{count:100},business_address_json:'{"city_name":"Austin","region_name":"TX","country_code":"US"}',
  edge_owner_to_timeline_media:{count:2,edges:[{node:{edge_media_to_caption:{edges:[{node:{text:'iPhone 17 review'}}]},location:{name:'Austin, Texas'}}}]}}}};
 const r=profileEvidenceFromWebInfo('techguy',json,{about:'United States'});
 assert.equal(r.status,'ok');assert.equal(r.facts!.followers,12000);
 const kinds=r.evidence!.items.map(i=>i.kind);
 for(const k of ['name','bio','category','business_address','caption','location','about'])assert.ok(kinds.includes(k as any),k);
 assert.ok(r.evidence!.items.some(i=>i.text==='Account based in United States'));
 assert.equal(profileEvidenceFromWebInfo('techguy',{data:{user:{...json.data.user,is_private:true}}}).reason,'private_profile');
 assert.equal(profileEvidenceFromWebInfo('other',json).reason,'profile_identity_unconfirmed');
 assert.equal(parseAboutText('About this account\nDate joined\nMay 2019\nAccount based in\nUnited States'),'United States');
 assert.equal(parseAboutText('nothing here'),null);
 assert.equal(validateSeedLinks(['https://www.instagram.com/a/','https://www.instagram.com/b/']).valid,true);
 assert.equal(validateSeedLinks(['https://www.instagram.com/a/','https://evil.com/b/']).valid,false);
});

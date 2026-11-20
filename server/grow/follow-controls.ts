import type {Locator,Page} from 'playwright';
import {UI} from './locale';
import {isAlreadyFollowing} from './already-following';

type FollowControl={kind:'already'}|{kind:'follow';button:Locator};

async function profileHeader(page:Page,username:string):Promise<Locator|null>{
 if(!/^[\w.]{1,30}$/.test(username))return null;
 const url=new URL(page.url());
 if(url.protocol!=='https:'||!['www.instagram.com','instagram.com'].includes(url.hostname)||url.pathname.replace(/\/$/,'').toLowerCase()!=='/'+username.toLowerCase())return null;

 const label=new RegExp(`^${username.replace(/\./g,'\\.')}$`,'i');
 const identity=page.getByText(label).filter({visible:true});
 const named=page.locator('header:visible').filter({has:identity});
 if(await named.count()===1)return named;

 const mainHeader=page.locator(':is(main,[role="main"]) header:visible');
 return await mainHeader.count()===1?mainHeader:null;
}

async function buttons(scope:Locator,name:RegExp){
 const roles=scope.getByRole('button',{name}).filter({visible:true});
 if(await roles.count())return roles;
 return scope.locator('button,[role="button"],[tabindex="0"]:not(a[href])').filter({visible:true,hasText:name});
}

/** Read the relationship inside the target profile header. Duplicate already-followed controls still mean skip. */
export async function profileFollowControl(page:Page,username:string):Promise<FollowControl|null>{
 if(await isAlreadyFollowing(page,username))return {kind:'already'};
 const scope=await profileHeader(page,username);
 if(!scope)return null;
 const follow=await buttons(scope,UI.follow);
 return await follow.count()===1?{kind:'follow',button:follow}:null;
}

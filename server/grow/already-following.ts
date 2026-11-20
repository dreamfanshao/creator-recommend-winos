import type {Page} from 'playwright';
import {UI} from './locale';

/** Only a visible relationship button on this account's own profile can establish a skip. */
export async function isAlreadyFollowing(page:Page, username:string):Promise<boolean>{
 if(!/^[a-z0-9._]{1,30}$/i.test(username))return false;
 const url=new URL(page.url());
 if(!['https://www.instagram.com','https://instagram.com'].includes(url.origin)
  ||url.pathname.replace(/\/$/,'').toLowerCase()!=='/'+username.toLowerCase())return false;

 const name=new RegExp('^'+username.replace(/\./g,'\\.')+'$','i');
 const headers=page.locator('header:visible');
 const identified=headers.filter({has:page.getByText(name).filter({visible:true})});
 const scope=await identified.count()===1?identified:page.locator(':is(main,[role="main"]) header:visible');
 if(await scope.count()!==1)return false;
 // Statistics may be links or have a role=button wrapper. Never use their numeric text
 // or accept an action that contains a followers/following link.
 const stats='a[href*="/following" i],a[href*="/followers" i]';
 const buttons=scope.locator('button,[role="button"]')
  .and(page.locator(':not(a[href]):not(a[href] *):not([aria-hidden="true"] *)'))
  .filter({visible:true,hasNot:page.locator(stats)});
 const labels=await buttons.evaluateAll(nodes=>nodes.map(node=>{
  const text=(node as HTMLElement).innerText.trim();
  return text||node.getAttribute('aria-label')?.trim()||'';
 }));
 return labels.some(label=>UI.following.test(label));
}

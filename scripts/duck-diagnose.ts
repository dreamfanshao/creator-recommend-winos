// R5 read-only Account Duck diagnosis. Opens DATA_DIR (use a COPY of a database; never a DB a running service holds),
// logs in with the stored member settings and runs the quote parsers. Prints booleans/counts/tags only.
// Purchasing is impossible here: the client is opened with allowPurchase=false and submit() is never called.
// Usage: DATA_DIR=/path/to/db-copy node node_modules/tsx/dist/cli.mjs --tsconfig tsconfig.server.json scripts/duck-diagnose.ts
import {config} from '../server/config';
import {Database,type DbService} from '../server/core/db';
import {Store} from '../server/services/store';
import {AccountDuckService} from '../server/procurement/account-duck.service';
(async()=>{
 if(!/copy|scratch|tmp|review/i.test(config.dataDir))throw new Error('Refusing to open a non-copy database: set DATA_DIR to a copied directory');
 const db=new Database('embedded',config.dataDir);await db.init();
 try{
  const duck=new AccountDuckService(new Store(db as unknown as DbService));
  const status=await duck.status();
  console.log(JSON.stringify({configured:status.configured,purchaseEnabled:status.purchaseEnabled,autoPurchase:status.autoPurchase}));
  console.log(JSON.stringify(await duck.diagnose(),null,1));
 }finally{await db.close();}
})().catch(e=>{console.error('diagnose failed:',e?.code??'',e?.message??e);process.exitCode=1;});

// R24: the ip_network_review status must be accepted on a database created before it existed (widened CHECK).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {config} from '../server/config';
config.encryptionKey='1'.repeat(64);config.sessionSecret='2'.repeat(64);
import {Database,type DbService} from '../server/core/db';
import {schema} from '../server/core/schema';
import {Store} from '../server/services/store';

const OLD_CHECK="CHECK(status IN ('new','provisioned','logging_in','warming','ready','cooling','credential_rejected','proxy_lost','proxy_expired','retired'))";

test('schema: an existing database with the old status CHECK accepts ip_network_review after start-up; rows are untouched',async()=>{
 const d=new Database('embedded',':memory:');await d.init();const store=new Store(d as unknown as DbService);
 // Recreate the pre-R24 constraint and an existing row, as on the current main database.
 await store.query('ALTER TABLE accounts DROP CONSTRAINT accounts_status_check');
 await store.query(`ALTER TABLE accounts ADD CONSTRAINT accounts_status_check ${OLD_CHECK}`);
 const id=randomUUID();
 await store.query("INSERT INTO accounts(id,username,credentials_cipher,source,status,status_reason) VALUES($1,'old_row','x','manual','cooling','login_information_rejected')",[id]);
 await assert.rejects(store.query("UPDATE accounts SET status='ip_network_review' WHERE id=$1",[id]),'old constraint refuses the new status');
 // Start-up applies the schema again (idempotent).
 await (d as any).embedded.exec(schema);
 const [before]=await store.query('SELECT status,status_reason FROM accounts WHERE id=$1',[id]);
 assert.deepEqual(before,{status:'cooling',status_reason:'login_information_rejected'},'no row is changed by the migration');
 await store.setStatus(id,'ip_network_review','login_information_rejected');
 assert.equal((await store.account(id)).status,'ip_network_review');
 await assert.rejects(store.query("UPDATE accounts SET status='bogus' WHERE id=$1",[id]),'still a closed list');
 const checks=await store.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='accounts'::regclass AND contype='c' AND conname='accounts_status_check'");
 assert.equal(checks.length,1);
 await d.close();
});

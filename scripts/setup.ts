import {randomBytes} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,chmodSync} from 'node:fs';
// Creates a private .env with random keys and admin password. Never overwrites an existing .env.
if(existsSync('.env')){console.log('.env already exists; not overwritten.');process.exit(0);}
const template=readFileSync('.env.example','utf8');
const password=randomBytes(12).toString('base64url');
const env=template.replace('ADMIN_PASSWORD=REPLACE_WITH_RANDOM_PASSWORD',`ADMIN_PASSWORD=${password}`)
 .replace('COOKIE_ENCRYPTION_KEY=REPLACE_WITH_64_HEX_CHARACTERS',`COOKIE_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`)
 .replace('SESSION_SECRET=REPLACE_WITH_64_HEX_CHARACTERS',`SESSION_SECRET=${randomBytes(32).toString('hex')}`);
writeFileSync('.env',env,{mode:0o600});chmodSync('.env',0o600);
console.log(`Created .env (mode 600). Admin password: ${password}`);

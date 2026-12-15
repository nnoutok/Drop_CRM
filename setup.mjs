import { writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const file=fileURLToPath(new URL('./.env',import.meta.url));
const contents=['# Local credentials. Keep this file private.','CRM_USERNAME=admin',
  'CRM_PASSWORD='+randomBytes(24).toString('base64url'),
  'CRM_INGEST_TOKEN='+randomBytes(32).toString('base64url'),
  'CRM_DB_PATH=data/crm.sqlite','NOVA_POSHTA_API_KEY=',''].join('\n');
try{await writeFile(file,contents,{flag:'wx',mode:0o600});console.log('Створено .env. Логін і пароль збережені в цьому файлі.');}
catch(e){if(e.code==='EEXIST')console.log('.env вже існує, залишено без змін.');else throw e;}
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import pg from 'pg'

// Only invoked after native.mjs imports its own disposable synthetic snapshot.
export async function runWeb({project,data,host,port,withClient}) {
  const bcrypt=createRequire(new URL('../../backend/package.json',import.meta.url))('bcryptjs')
  const password=randomBytes(32).toString('hex')
  const hash=await bcrypt.hash('password123',12)
  await withClient('stage',async client=>{
    await client.query('ALTER ROLE twine_runtime PASSWORD '+pg.escapeLiteral(password))
    for(const [index,name] of ['Alice Walker','Bob Vance','Charlie Smith','Diana Prince'].entries()) {
      const username=name.split(' ')[0].toLowerCase()
      await client.query(`INSERT INTO users(id,username,display_name,phone_number,password_hash)
        VALUES ($1,$2,$3,$4,$5)`,[`usr_${username}_00${index+1}`,username,name,'+1234567890'+(index+1),hash])
    }
    await client.query(`INSERT INTO chats(id,type,title,is_e2ee) VALUES ('chat_alice_bob_101','DIRECT','Alice & Bob',0);
      INSERT INTO chat_members(id,chat_id,user_id,role) VALUES
      ('cm_101_1','chat_alice_bob_101','usr_alice_001','MEMBER'),
      ('cm_101_2','chat_alice_bob_101','usr_bob_002','MEMBER')`)
  })
  const env={...process.env}
  for(const k of Object.keys(env)) if(/^(PG|RESTIC_|AZURE_|AWS_|B2_)/.test(k)) delete env[k]
  Object.assign(env,{
    TWINE_LOOPBACK_ONLY:'1',TWINE_DB_ENGINE:'postgres',PGHOST:host,PGPORT:String(port),
    PGDATABASE:'stage',PGUSER:'twine_runtime',PGPASSWORD:password,PGSSLMODE:'verify-full',
    PGSSLROOTCERT:join(data,'server.crt'),REDIS_HOST:'127.0.0.1',REDIS_PORT:'1',
    GATEWAY_CLUSTER_NAMESPACE:'',MEDIA_BACKEND:'local',DB_BACKUP_DIR:'',TWINE_ENCRYPTED_BACKUPS:'0',
  })
  const offset=['chromium','firefox','webkit'].indexOf(project)
  const args=['scripts/run-agent-gate-prod.mjs','--project',project,'--retries','0',
    '--api-port',String(4277+offset),'--port',String(3101+offset)]
  if(env.TWINE_WEB_GREP) args.push('--grep',env.TWINE_WEB_GREP)
  if(env.TWINE_WEB_DIST) args.push('--dist',env.TWINE_WEB_DIST)
  execFileSync(process.execPath,args,{cwd:fileURLToPath(new URL('../../',import.meta.url)),
    env,stdio:'inherit',windowsHide:true})
}

// Local development only. No cloud project, persisted keys or public tunnel.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
const work = mkdtempSync(join(tmpdir(),'twine-sfu-'))
const root = fileURLToPath(new URL('../',import.meta.url))
const key = 'twine'+randomBytes(12).toString('hex')
const secret = randomBytes(36).toString('hex')
const children = new Set()
let stopping = false
function stop(code) {
  if (stopping) return
  stopping=true
  process.exitCode=code
  for (const child of children) child.kill('SIGTERM')
}
function launch(command,args,cwd,extra) {
  const child = spawn(command,args,{cwd,env:{...process.env,...extra},stdio:'inherit',windowsHide:true})
  children.add(child)
  child.once('error',()=>{
    console.error('Could not launch '+command+'. Install the local server and project dependencies first.')
    stop(1)
  })
  child.once('exit',code=>{children.delete(child);stop(code??1)})
}
process.once('SIGINT',()=>stop(0))
process.once('SIGTERM',()=>stop(0))
launch('livekit-server',[],root,{LIVEKIT_CONFIG:`
port: 7880
bind_addresses: ["127.0.0.1"]
rtc:
  node_ip: 127.0.0.1
  use_external_ip: false
  enable_loopback_candidate: true
  tcp_port: 7881
  udp_port: 7882
  ips:
    includes: ["127.0.0.1/32"]
room:
  auto_create: false
  max_participants: 32
keys:
  ${key}: ${secret}
`})
launch(process.execPath,['--import','tsx','src/server.ts'],join(root,'backend'),{
  TWINE_SFU_KEY:key,TWINE_SFU_SECRET:secret,TWINE_LOCAL_SFU:'1',TWINE_LOOPBACK_ONLY:'1',
  PORT:'4000',NODE_ENV:'development',CORS_ORIGIN:'http://127.0.0.1:3000',
  TWINE_DB_ENGINE:'sqlite',DB_PATH:join(work,'local-sfu.db'),UPLOADS_DIR:join(work,'uploads'),
  GATEWAY_CLUSTER_NAMESPACE:'',TWINE_ENCRYPTED_BACKUPS:'0',DB_BACKUP_DIR:'',
  JWT_SECRET:randomBytes(48).toString('hex'),MEDIA_BACKEND:'local',
  REDIS_HOST:'127.0.0.1',REDIS_PORT:'1'
})
launch(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--strictPort'],join(root,'client'),{
  VITE_TWINE_LOCAL_SFU:'1',VITE_PROXY_TARGET:'http://127.0.0.1:4000',
  VITE_WS_URL:'127.0.0.1:3000',VITE_API_BASE_URL:'/api'
})

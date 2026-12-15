// Two real gateway processes and the mobile transport. Native storage uses
// the mobile suite's in-memory implementations on the desktop.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export async function mobileReplay({root,viewer,peer,deviceId,directChat,left,right,until,status}) {
  const mobile=fileURLToPath(new URL('../../mobile/',import.meta.url))
  const outfile=join(root,'mobile.mjs')
  await build({
    platform:'node',format:'esm',bundle:true,outfile,
    stdin:{resolveDir:mobile,contents:`
      export {default as Socket} from './src/services/ws.ts'
      export {default as Cache} from './src/services/offlineStorage.ts'
    `},
    alias:{
      'expo-crypto':'node:crypto',
      'expo-secure-store':join(mobile,'test/mocks/expo-secure-store.ts'),
      '@react-native-async-storage/async-storage':join(mobile,'test/mocks/async-storage.ts'),
    },
  })
  const {Socket,Cache}=await import(pathToFileURL(outfile).href)
  const sender=new Socket('ws://'+left+'/ws')
  const receiver=new Socket('ws://'+right+'/ws')
  const ready=new Set()
  let owner,releaseMessage,releaseReceipt,stored,ack,receipt
  const messages=[]
  for (const socket of [sender,receiver]) {
    socket.on('error',({payload})=>console.error('Mobile gateway error',payload.code))
    socket.on('auth:ack',({payload})=>{
      if (payload.replay_acks) ready.add(socket)
      if (socket===receiver) owner=payload.user.id
    })
  }
  // The PostgreSQL fixture has older group traffic for both accounts. Drain
  // it on the actual mobile sockets before the direct message can advance.
  sender.on('chat:new_message',({payload})=>payload.chat_id!==directChat)
  receiver.on('chat:receipt_update',({payload})=>payload.chat_id!==directChat)
  sender.on('chat:message_ack',frame=>{ack=frame.payload})
  sender.on('chat:receipt_update',({payload})=>{
    if (payload.chat_id!==directChat) return true
    receipt=payload
    return new Promise(resolve=>{releaseReceipt=resolve})
  })
  receiver.on('chat:new_message',async ({payload})=>{
    if (payload.chat_id!==directChat) return true
    messages.push(payload)
    await new Promise(resolve=>{releaseMessage=resolve})
    await Cache.saveMessageLocally(owner,payload.message,true)
    Cache.dropMemoryCache()
    stored=await Cache.persistedDelivery(owner,payload.message)
    return stored
  })
  try {
    sender.connect(viewer,'sender-test',0,true)
    receiver.connect(peer,'recipient-test',deviceId,true)
    await until(()=>ready.size===2,'mobile negotiation')
    assert.ok(sender.send('chat:send_message',{chat_id:directChat,temp_id:'mobile-replay',type:'TEXT',content:'demo'}))
    await until(()=>ack && releaseMessage,'queued mobile frame')
    const id=messages[0].replay_id
    assert.match(id,/^replay_/)
    assert.equal(messages[0].message.id,ack.message_id)
    assert.equal(await status(id),'PENDING')
    assert.equal(receipt,undefined)
    releaseMessage()
    await until(()=>receipt,'mobile receipt')
    assert.equal(stored,true)
    assert.equal(receipt.message_id,ack.message_id)
    assert.equal(receipt.replay_id,id)
    assert.equal(await status(id),'RECEIPT')
    releaseReceipt(true)
    await until(async()=>await status(id)===null,'mobile confirmation cleanup')
    assert.equal(messages.length,1)
    console.log('PASS mobile sockets held both queue phases until acceptance, persisted one delivery and cleared the receipt')
  } finally {
    // Let both WebSocket close handshakes finish before the parent stops
    // the gateway processes. Otherwise teardown itself resets live sockets.
    const closed=[sender,receiver].map(service=>{
      const socket=service.ws
      if (!socket || socket.readyState===WebSocket.CLOSED) return Promise.resolve()
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Mobile socket did not close')),5000)
        socket.addEventListener('close',event=>{
          clearTimeout(timer)
          if (event.wasClean) resolve()
          else reject(Error('Unclean mobile socket shutdown'))
        },{once:true})
      })
    })
    sender.disconnect()
    receiver.disconnect()
    await Promise.all(closed)
  }
}

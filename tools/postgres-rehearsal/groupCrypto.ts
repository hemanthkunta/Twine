import assert from 'node:assert/strict'
import { CryptoService as crypto } from '../../client/src/services/crypto'
import { offlineStorage } from '../../client/src/services/storage'
import { signWrap, verifyWrapSignature } from '../../client/src/services/senderKeySignature'

// The isolated test process has no IndexedDB. Only synthetic identities live here.
const identities = new Map()
offlineStorage.getIdentityKey = async id => identities.get(id)
offlineStorage.saveIdentityKey = async (id,key) => { identities.set(id,key) }

export async function prepare(chatId:string,senderId:string,recipientId:string, signingPair:any) {
    crypto.reset()
    const recipient = await crypto.initIdentityKey(recipientId)
    crypto.reset()
    const sender = await crypto.initIdentityKey(senderId)
    const chain = globalThis.crypto.getRandomValues(new Uint8Array(32))
    const wrappedKey = await crypto.sealSenderKey({
        chatId,senderId,chainKeyHex:crypto.bytesToHex(chain),iteration:0,
    },recipient.publicKeyBase64)
    const signature = await signWrap(signingPair.privKey,chatId,senderId,1,recipientId,wrappedKey)
    const plaintext = 'rehearsal-'+globalThis.crypto.randomUUID()
    const { messageKey } = await crypto.ratchetStep(chain)
    const envelope = await crypto.sealGroupMessage({plaintext,senderId,iteration:0,messageKey})
    crypto.reset()
    await crypto.initIdentityKey(recipientId)
    return {
        upload:{recipientId,wrappedKey,senderDeviceId:1,signature},envelope,
        async verify(row:any, received:string) {
            assert.equal(row.sender_id,senderId)
            assert.equal(await verifyWrapSignature(signingPair.pubKey,chatId,row.sender_id,
                row.sender_device_id,recipientId,row.wrapped_key,row.signature),true)
            const opened = await crypto.openSenderKey(row.wrapped_key,sender.publicKeyBase64)
            assert.equal(opened?.chatId,chatId)
            assert.equal(opened?.senderId,senderId)
            const step = await crypto.ratchetStep(crypto.hexToBytes(opened!.chainKeyHex))
            const parsed = crypto.parseGroupEnvelope(received)
            assert.equal(parsed?.it,opened!.iteration)
            assert.equal(await crypto.openGroupMessage(parsed!,step.messageKey),plaintext)
        },
    }
}

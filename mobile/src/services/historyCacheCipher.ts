import { gcm } from '@noble/ciphers/aes';
import * as SecureStore from 'expo-secure-store';
import { base64ToBytes, bytesToBase64, utf8Decode, utf8Encode } from './crypto';
import { randomBytes } from './cryptoPolyfill';

const slot = 'twine.history.v2';
let initializing: Promise<Uint8Array> | undefined;

function cacheKey() {
  if (!initializing) {
    initializing = (async () => {
      const stored = await SecureStore.getItemAsync(slot);
      if (stored) return base64ToBytes(stored);
      const key = randomBytes(32);
      await SecureStore.setItemAsync(slot, bytesToBase64(key), {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      return key;
    })().catch(error => { initializing = undefined; throw error; });
  }
  return initializing;
}

export async function clearHistoryKey() {
  await initializing?.catch(() => undefined);
  await SecureStore.deleteItemAsync(slot);
  initializing = undefined;
}

export async function protectHistory(key: string, rows: unknown) {
  const iv = randomBytes(12);
  const payload = gcm(await cacheKey(), iv, utf8Encode(key)).encrypt(utf8Encode(JSON.stringify(rows)));
  return JSON.stringify({v:2, iv:bytesToBase64(iv), data:bytesToBase64(payload)});
}

export async function readHistory(key: string, raw: string) {
  const record = JSON.parse(raw);
  if (record.v !== 2) throw Error('Unsupported cache version');
  const clear = gcm(await cacheKey(), base64ToBytes(record.iv), utf8Encode(key))
    .decrypt(base64ToBytes(record.data));
  return JSON.parse(utf8Decode(clear));
}

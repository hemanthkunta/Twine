/**
 * In-memory stand-in for `@react-native-async-storage/async-storage`.
 *
 * The native module needs a device, but its contract is small: string keys,
 * string values, and a handful of bulk operations. The mock keeps that
 * contract, so the offline cache behaves on the test machine exactly as it
 * does on a phone — including the distinction between "no value" and "empty
 * value".
 */

const items = new Map<string, string>();

/** How many times the cache wrote to the "disk". */
let writes = 0;

export async function getItem(key: string): Promise<string | null> {
  return items.has(key) ? (items.get(key) as string) : null;
}

export async function setItem(key: string, value: string): Promise<void> {
  writes += 1;
  items.set(key, value);
}

export async function removeItem(key: string): Promise<void> {
  items.delete(key);
}

export async function multiGet(keys: string[]): Promise<[string, string | null][]> {
  return keys.map((key) => [key, items.has(key) ? (items.get(key) as string) : null]);
}

export async function multiSet(pairs: [string, string][]): Promise<void> {
  for (const [key, value] of pairs) {
    writes += 1;
    items.set(key, value);
  }
}

export async function multiRemove(keys: string[]): Promise<void> {
  for (const key of keys) items.delete(key);
}

export async function getAllKeys(): Promise<string[]> {
  return Array.from(items.keys());
}

export async function clear(): Promise<void> {
  items.clear();
}

export default {
  getItem,
  setItem,
  removeItem,
  multiGet,
  multiSet,
  multiRemove,
  getAllKeys,
  clear,
};

/** Test helper: forget everything the "device" stored. */
export function resetAsyncStorage(): void {
  items.clear();
  writes = 0;
}

/** Test helper: look at what is stored, for assertions. */
export function peekAsyncStorage(key: string): string | null {
  return items.has(key) ? (items.get(key) as string) : null;
}

/** Test helper: how many writes the cache made. */
export function countWrites(): number {
  return writes;
}

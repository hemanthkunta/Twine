/**
 * In-memory stand-in for `expo-secure-store`.
 *
 * The native module needs a device, but its contract is small: string keys,
 * string values, no enumeration. The mock keeps that contract, so the Signal
 * store behaves on the test machine exactly as it does on a phone — including
 * the distinction between "no value" and "empty value".
 */

const items = new Map<string, string>();

export function getItem(key: string): string | null {
  return items.get(key) ?? null;
}

export function setItem(key: string, value: string): void {
  items.set(key, value);
}

export async function getItemAsync(key: string): Promise<string | null> {
  return items.has(key) ? (items.get(key) as string) : null;
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  items.set(key, value);
}

export async function deleteItemAsync(key: string): Promise<void> {
  items.delete(key);
}

export async function isAvailableAsync(): Promise<boolean> {
  return true;
}

export async function getAllKeysAsync(): Promise<string[]> {
  return Array.from(items.keys());
}

/** Test helper: forget everything the "device" stored. */
export function resetSecureStore(): void {
  items.clear();
}

/** Test helper: look at what is stored, for assertions. */
export function peekSecureStore(key: string): string | null {
  return items.has(key) ? (items.get(key) as string) : null;
}

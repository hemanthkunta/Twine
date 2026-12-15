import AsyncStorage from '@react-native-async-storage/async-storage';

export const qualities = { Compact: 0.5, Balanced: 0.8, High: 1 } as const;
export type Quality = keyof typeof qualities;
const key = (user: string) => 'twine:photo-quality:' + user;

export async function readQuality(user: string): Promise<Quality> {
  const stored = await AsyncStorage.getItem(key(user)).catch(() => null);
  return stored === 'Compact' || stored === 'High' ? stored : 'Balanced';
}
export function saveQuality(user: string, quality: Quality) {
  return AsyncStorage.setItem(key(user), quality);
}

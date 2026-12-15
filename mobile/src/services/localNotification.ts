import { requireOptionalNativeModule } from 'expo';
import { PermissionsAndroid, Platform } from 'react-native';
import type { Chat } from '../types';

type LocalAlerts = {
  periodic(user: string): Promise<boolean>;
  startChecks(user: string, base: string, key: string): Promise<boolean>;
  stopChecks(): Promise<void>;
  enabled(user: string): Promise<boolean>;
  enable(user: string, enabled: boolean): Promise<boolean>;
  message(user: string, count: number): Promise<void>;
  clear(): Promise<void>;
  test(): Promise<boolean>;
};

export const androidAlerts = Platform.OS === 'android'
  ? requireOptionalNativeModule<LocalAlerts>('TwineAlerts') : null;

export async function requestAccess() {
  if (Platform.OS !== 'android') return false;
  if (Number(Platform.Version) < 33) return true;
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  return await PermissionsAndroid.check(permission) ||
    await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED;
}

type Latest = Record<string, string | null>;

export function liveAlertCount(chats: Chat[], previous: Latest, current: Latest,
  owner: string, blocked: string[]): number {
  let total = 0;
  let changed = false;
  for (const chat of chats) {
    const message = chat.last_message;
    if (!message || chat.is_muted || !chat.unread_count || blocked.includes(message.sender_id)) continue;
    total += chat.unread_count;
    if (message.sender_id !== owner && current[chat.id] === message.id &&
        previous[chat.id] !== message.id) changed = true;
  }
  return changed ? total : 0;
}

export async function registerAppleAlerts(projectId?: string): Promise<string | null> {
  if (!projectId) return null;
  const notifications = require('expo-notifications') as typeof import('expo-notifications');
  if (!(await notifications.requestPermissionsAsync()).granted) return null;
  return (await notifications.getExpoPushTokenAsync({ projectId })).data;
}

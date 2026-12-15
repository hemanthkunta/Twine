// Metro selects the iOS implementation only for Apple builds.
export async function registerAppleAlerts(_projectId?: string): Promise<string | null> {
  return null;
}

import * as Notifications from "expo-notifications";

/**
 * Whether Android allows notifications, asking only the first time. Expo reads a permission it
 * never asked for as undetermined; once the person has answered, the app does not ask again on its
 * own (Android would show its prompt a second time). They turn notifications on from Settings >
 * General > Notifications, which opens the system setting.
 */
export async function dozoNotificationsAllowedAndroid(): Promise<boolean> {
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted || existing.status !== "undetermined") return existing.granted;
  return (await Notifications.requestPermissionsAsync()).granted;
}

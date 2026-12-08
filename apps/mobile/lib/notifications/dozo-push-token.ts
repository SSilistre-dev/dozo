import Constants from "expo-constants";
import * as Notifications from "expo-notifications";

/** This phone's Expo push token, the name the server keeps its level under; null without one. */
export async function dozoPushToken(): Promise<string | null> {
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) return null;
  try {
    return (await Notifications.getExpoPushTokenAsync({ projectId })).data || null;
  } catch {
    // Expo Go and builds without push cannot mint one.
    return null;
  }
}

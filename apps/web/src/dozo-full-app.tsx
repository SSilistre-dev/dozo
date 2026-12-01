import { BotAvatarActivityProvider } from "@rakazo/ui-web";
import { App } from "./App";
import { webLogoAvatarActivity } from "./lib/bots/logo-avatar-activity";

/** `App` with the avatar activity store, which only the signed-in app's avatars read. */
export default function FullApp() {
  return (
    <BotAvatarActivityProvider source={webLogoAvatarActivity}>
      <App />
    </BotAvatarActivityProvider>
  );
}

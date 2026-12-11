import { installRelayFetch } from "./dozo-relay-fetch";
// Activates the default language before the root layout's I18nProvider renders: with Metro's
// inline requires, nothing else loads the i18n module on a signed-out first launch.
import "./i18n/i18n";

installRelayFetch(globalThis);

// The root layout's first import comes through here, so `fetch` reaches paired computers before
// any of the layout's other modules run.
export { i18n } from "@lingui/core";

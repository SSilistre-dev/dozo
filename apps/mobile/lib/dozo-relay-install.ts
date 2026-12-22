import { installRelayFetch } from "./dozo-relay-fetch";

// The root layout imports this module for its effect before its other modules, so `fetch` reaches
// paired computers before any of them runs.
installRelayFetch(globalThis);

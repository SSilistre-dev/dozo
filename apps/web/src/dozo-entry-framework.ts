// The first stage of the entry (dozo-entry.ts): the framework the rest of the startup code imports,
// evaluated in a task of its own. A dynamic import keeps every export it names.
export { QueryClientProvider } from "@tanstack/react-query";
export { createRoot } from "react-dom/client";
export { BrowserRouter } from "react-router-dom";

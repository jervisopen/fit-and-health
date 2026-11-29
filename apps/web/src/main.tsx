import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Analytics } from "@vercel/analytics/react";
import { registerSW } from "virtual:pwa-register";
import { App } from "./App.tsx";
import { ToastProvider } from "./components/Toast.tsx";
import { reloadForUpdate } from "./components/ErrorBoundary.tsx";
import "./styles.css";
import { initTheme } from "./lib/theme.ts";
import { listenForInstall } from "./lib/install.ts";

registerSW({ immediate: true });
// A screen's file is missing because the app updated in the background: reload into the new version.
window.addEventListener("vite:preloadError", (e) => { if (reloadForUpdate()) e.preventDefault(); });
initTheme();
listenForInstall();

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: true } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <App />
        </ToastProvider>
      </BrowserRouter>
      {/* Vercel Web Analytics: page views only, no cookies. Inactive off Vercel and in dev. */}
      <Analytics />
    </QueryClientProvider>
  </StrictMode>,
);

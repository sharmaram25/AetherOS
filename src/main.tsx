import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { startNetworkMonitor } from './kernel/privacy';
import { settings, useSettings } from './kernel/settings';
import { setDisplayPreference, startDisplay } from './lib/display';
import { startLongPress } from './lib/touch';
import { setUnsavedCheck, startRouter } from './kernel/router';
import { useVfs, vfs } from './kernel/vfs';
import { startOffline } from './kernel/offline';
import './kernel/unsaved'; // reports work that was kept while locking

startNetworkMonitor();
setDisplayPreference(settings().uiScale);
useSettings.subscribe((s) => setDisplayPreference(s.uiScale));
startDisplay();
startLongPress();
setUnsavedCheck(() => { void vfs.flush(); return !!useVfs.getState().saveError; });
startRouter();

// In development files change all the time, so they are never kept.
if (import.meta.env.PROD) window.addEventListener('load', () => void startOffline(), { once: true });

// Dev-only handle for debugging and automated testing. Stripped from production builds.
if (import.meta.env.DEV) {
  void Promise.all([
    import('./kernel/windows'), import('./kernel/vfs'), import('./kernel/session'), import('./kernel/settings'),
    import('./kernel/scheduler'), import('./kernel/notify'), import('./kernel/appdata'), import('./lib/display'),
  ]).then((mods) => {
    (window as unknown as Record<string, unknown>).__aether = Object.assign({}, ...mods);
  });
}

// Ask the browser not to evict our encrypted storage under pressure.
navigator.storage?.persist?.().catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

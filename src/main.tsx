import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { isTauri } from '@/lib/ipc';
import { bootTheme } from '@/hooks/useTheme';
import { applyAppearanceAttributes } from '@/lib/preferences';
import { ErrorBoundary, RootErrorFallback } from '@/components/ErrorBoundary';
import { SplashScreen } from '@/components/SplashScreen';
// Side-effect import: initialises i18next before any component renders, so the
// first paint is already in a language rather than flashing keys.
import '@/lib/i18n';
// Bundle Sonner's base stylesheet into the static CSS asset. In production
// Tauri builds, CSP adds a nonce for index.html's inline <style>, which makes
// WebViews ignore 'unsafe-inline' and block Sonner's runtime <style> injection.
import 'sonner/dist/styles.css';
import './index.css';

// Before anything renders: apply theme + appearance studio attributes synchronously.
bootTheme();
applyAppearanceAttributes();

const windowKind =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('window')
    : null;
const isTrayWindow = windowKind === 'tray';
const isAboutWindow = windowKind === 'about';

if (isTrayWindow) {
  document.documentElement.classList.add('tray-popover-window');
}

const App = lazy(() => import('./App').then((m) => ({ default: m.App })));
const MenuBarPopoverApp = lazy(() =>
  import('./features/menubar-popover/MenuBarPopoverApp').then((m) => ({
    default: m.MenuBarPopoverApp,
  })),
);
const AboutApp = lazy(() =>
  import('./features/about/AboutApp').then((m) => ({ default: m.AboutApp })),
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 2000,
    },
  },
});

// Mark macOS Tauri runtime so the unified topbar reserves traffic-light inset.
if (!isTrayWindow && isTauri() && /Mac/i.test(navigator.userAgent)) {
  document.documentElement.classList.add('tauri-mac');
}

// Windows (WebView2): drop backdrop-filter blur layers; see index.css.
if (!isTrayWindow && isTauri() && /Windows/i.test(navigator.userAgent)) {
  document.documentElement.classList.add('tauri-win');
}

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing from index.html');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ErrorBoundary
      name="root"
      fallback={(props) => <RootErrorFallback {...props} />}
    >
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={null}>
          {isTrayWindow ? (
            <MenuBarPopoverApp />
          ) : isAboutWindow ? (
            <AboutApp />
          ) : (
            <App />
          )}
        </Suspense>
        {/* Outside Suspense: it paints while the lazy App chunk still loads. */}
        {!isTrayWindow && !isAboutWindow && <SplashScreen />}
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);

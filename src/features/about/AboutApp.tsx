import { useEffect, useState, type ComponentType, type SVGProps } from 'react';
import {
  Bug,
  ExternalLink,
  Github,
  Globe,
  RefreshCw,
  Rocket,
} from 'lucide-react';
import { BrandLogo } from '@/components/BrandLogo';
import { useLanguageSync } from '@/hooks/useLanguageSync';
import { getIpc, isTauri } from '@/lib/ipc';
import { useTranslation } from '@/lib/i18n';

const REPO_URL = 'https://github.com/james-6-23/ModelProbe';
const WEBSITE_URL = 'https://modelprobe.live/';

const FALLBACK_VERSION =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0';

/**
 * Opens a URL in the default browser. Outside Tauri (plain browser dev) it
 * falls back to a new tab; inside Tauri `window.open` goes nowhere, so a
 * failure is logged instead of being silently swallowed.
 */
async function openExternal(url: string) {
  if (!isTauri()) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } catch (error) {
    console.error('[about] could not open external link', url, error);
  }
}

interface AboutLinkRowProps {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  label: string;
  onOpen: () => void;
}

function AboutLinkRow({ icon: Icon, label, onOpen }: AboutLinkRowProps) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full items-center gap-2.5 rounded-xl border border-border/60 bg-card/70 px-3 py-2 text-left text-[12.5px] font-medium text-foreground/90 transition-colors hover:border-primary/40 hover:text-primary"
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-background/80 text-muted-foreground transition-colors group-hover:text-primary">
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <ExternalLink
        className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-primary"
        aria-hidden
      />
    </button>
  );
}

/**
 * Standalone entrypoint rendered inside the `about` window
 * (`index.html?window=about`). Replaces the bare native about panel with a
 * branded, linkable panel that matches the app's design language.
 */
export function AboutApp() {
  useLanguageSync();
  const { t } = useTranslation();

  const [version, setVersion] = useState(FALLBACK_VERSION);

  useEffect(() => {
    if (!isTauri()) return;
    void import('@tauri-apps/api/app')
      .then(({ getVersion }) => getVersion())
      .then((v) => {
        if (v) setVersion(v);
      })
      .catch(() => {
        // Keep the bundled version on failure.
      });
  }, []);

  return (
    <div className="flex h-screen w-screen select-none flex-col overflow-hidden bg-background text-foreground">
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-4 text-center">
        <BrandLogo className="h-24 w-24" />

        <h1 className="mt-5 text-[22px] font-semibold tracking-tight text-foreground">
          ModelProbe
        </h1>

        <div className="mt-2.5 flex items-center gap-1.5">
          <span className="rounded-full border border-border/70 bg-foreground/[0.05] px-2.5 py-0.5 font-mono text-[11px] font-medium text-foreground/85">
            v{version}
          </span>
          <span className="rounded-full border border-status-active/30 bg-status-active/10 px-2.5 py-0.5 text-[11px] font-medium text-status-active">
            {t('about.licenseBadge')}
          </span>
        </div>

        <p className="mt-4 max-w-[320px] text-[12px] leading-relaxed text-muted-foreground">
          {t('about.tagline')}
        </p>

        <div className="mt-6 flex w-full max-w-[300px] flex-col gap-2">
          <AboutLinkRow
            icon={Globe}
            label={t('about.website')}
            onOpen={() => void openExternal(WEBSITE_URL)}
          />
          <AboutLinkRow
            icon={Github}
            label={t('about.github')}
            onOpen={() => void openExternal(REPO_URL)}
          />
          <AboutLinkRow
            icon={Rocket}
            label={t('about.releases')}
            onOpen={() => void openExternal(`${REPO_URL}/releases/latest`)}
          />
          <AboutLinkRow
            icon={Bug}
            label={t('about.issues')}
            onOpen={() => void openExternal(`${REPO_URL}/issues`)}
          />
          <button
            type="button"
            onClick={() =>
              void getIpc().appOpenMainWindow({
                screen: 'settings',
                action: 'checkUpdates',
              })
            }
            className="mt-1 inline-flex h-9 w-full items-center justify-center gap-2 rounded-xl bg-primary px-3 text-[12.5px] font-semibold text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            <span>{t('about.checkUpdates')}</span>
          </button>
        </div>
      </main>

      <footer className="shrink-0 border-t border-border/50 bg-foreground/[0.02] px-5 py-3 text-center dark:bg-white/[0.025]">
        <p className="text-[11px] text-muted-foreground">
          {t('about.copyright', { year: new Date().getFullYear() })}
        </p>
        <p className="mt-0.5 text-[10.5px] text-muted-foreground/70">
          {t('about.builtWith')}
        </p>
      </footer>
    </div>
  );
}

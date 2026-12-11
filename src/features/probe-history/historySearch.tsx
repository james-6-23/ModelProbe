import { createContext, Fragment, useContext, useMemo } from 'react';
import type { ProbeErrorCategory } from '@/lib/ipc/types';
import { errorCategoryLabelKey } from '@/features/endpoint-lab/types';

/**
 * History search syntax, shared with the store: whitespace-separated terms
 * must all match; a term may list `|`-separated alternatives.
 */
export function parseSearchTerms(input: string): string[][] {
  return input
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.split('|').filter(Boolean))
    .filter((alts) => alts.length > 0);
}

const ERROR_CATEGORIES: readonly ProbeErrorCategory[] = [
  'authInvalid',
  'wafBlocked',
  'clientRestricted',
  'permissionOrQuota',
  'modelNotFound',
  'wrongPathOrProtocol',
  'paramOrProtocolMismatch',
  'rateLimited',
  'upstreamError',
  'nonJsonHtml',
  'redirectBlocked',
  'networkOrTls',
  'cancelled',
];

/**
 * The store only knows error categories by their wire name, so a localized
 * word such as "频率" is widened to `频率|rateLimited` before it is sent.
 * Only non-ASCII alternatives are widened: an English word already hits the
 * camelCase wire names (or would over-match labels like "Key …").
 */
export function expandSearchForStore(
  input: string,
  t: (key: string) => string,
): string {
  const labels = ERROR_CATEGORIES.map((c) => ({
    category: c,
    label: t(errorCategoryLabelKey(c)).toLowerCase(),
  }));
  return input
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => {
      const alts = term.split('|').filter(Boolean);
      const extra = new Set<string>();
      for (const alt of alts) {
        if (/^[\x00-\x7f]*$/.test(alt)) continue;
        const needle = alt.toLowerCase();
        for (const { category, label } of labels) {
          if (label.includes(needle)) extra.add(category);
        }
      }
      return extra.size > 0 ? [...alts, ...extra].join('|') : term;
    })
    .join(' ');
}

const HistorySearchContext = createContext<string[][]>([]);

export const HistorySearchProvider = HistorySearchContext.Provider;

export function useHistorySearchTerms(): string[][] {
  return useContext(HistorySearchContext);
}

/** True when every term has an alternative found in one of `texts`. */
export function allTermsVisible(
  terms: string[][],
  texts: ReadonlyArray<string | null | undefined>,
): boolean {
  const hay = texts.filter(Boolean).map((s) => s!.toLowerCase());
  return terms.every((alts) =>
    alts.some((alt) => hay.some((h) => h.includes(alt))),
  );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Marks every occurrence of the active search terms inside `text`. */
export function Highlight({ text }: { text: string }) {
  const terms = useHistorySearchTerms();
  const parts = useMemo(() => {
    const needles = [...new Set(terms.flat())]
      .filter((n) => n.length > 0)
      .sort((a, b) => b.length - a.length);
    if (needles.length === 0) return null;
    const re = new RegExp(`(${needles.map(escapeRegExp).join('|')})`, 'gi');
    return text.split(re);
  }, [terms, text]);

  if (!parts || parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="history-hl">
            {part}
          </mark>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}

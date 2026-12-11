import { useEffect, useRef } from 'react';

/**
 * Invisible marker at the end of a history list: when it scrolls into view
 * (within 240px of the scroller's bottom) the next page is requested, so the
 * list grows by itself instead of waiting for a "Load more" click.
 */
export function LoadMoreSentinel({
  onVisible,
  disabled,
}: {
  onVisible: () => void;
  disabled: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onVisibleRef = useRef(onVisible);
  onVisibleRef.current = onVisible;

  useEffect(() => {
    const el = ref.current;
    if (!el || disabled || typeof IntersectionObserver === 'undefined') return;
    const root = el.closest<HTMLElement>('[data-history-scroll]');
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onVisibleRef.current();
      },
      { root, rootMargin: '0px 0px 240px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [disabled]);

  return <div ref={ref} aria-hidden className="h-px w-full" />;
}

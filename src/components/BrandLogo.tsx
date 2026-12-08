import brandLogoUrl from '@/assets/brand-logo.png';
import { cn } from '@/lib/utils';

/**
 * The ModelProbe mark, rendered full-bleed (cropped to the squircle, no Dock
 * padding) by `scripts/render-icons.sh` so it stays sharp at small sizes.
 */
export function BrandLogo({ className }: { className?: string }) {
  return (
    <img
      src={brandLogoUrl}
      alt="ModelProbe"
      draggable={false}
      className={cn(
        'select-none drop-shadow-[0_2px_6px_rgba(2,6,23,0.28)]',
        className,
      )}
    />
  );
}

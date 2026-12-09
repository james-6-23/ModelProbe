import type {
  CSSProperties,
  ComponentType,
  HTMLAttributes,
  ReactNode,
} from 'react';
import { Layers } from 'lucide-react';

/**
 * Minimal runtime shim for the `@lobehub/ui` symbols referenced by
 * `@lobehub/icons` v6 wrapper components (`IconAvatar`, `IconCombine`,
 * `ModelTag`, and default fallbacks). Keeps the app free of `@lobehub/ui`'s
 * heavy React 19 UI dependency tree while allowing full use of `@lobehub/icons`.
 */

export const cssVar = {
  colorTextDescription: 'hsl(var(--muted-foreground))',
  colorFillSecondary: 'hsl(var(--muted))',
} as const;

export function useThemeMode(): { isDarkMode: boolean } {
  const isDarkMode =
    typeof document !== 'undefined' &&
    document.documentElement.classList.contains('dark');
  return { isDarkMode };
}

interface BoxProps extends HTMLAttributes<HTMLDivElement> {
  align?: CSSProperties['alignItems'];
  flex?: CSSProperties['flex'];
  gap?: CSSProperties['gap'];
  horizontal?: boolean;
  justify?: CSSProperties['justifyContent'];
}

export function Flexbox({
  align,
  flex,
  gap,
  horizontal,
  justify,
  style,
  children,
  ...rest
}: BoxProps) {
  return (
    <div
      style={{
        display: 'inline-flex',
        flexDirection: horizontal ? 'row' : 'column',
        alignItems: align,
        justifyContent: justify,
        flex,
        gap,
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

export function Center({ flex, style, children, ...rest }: BoxProps) {
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex,
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

export function Divider({
  orientation = 'horizontal',
  style,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  orientation?: 'horizontal' | 'vertical';
}) {
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block',
        backgroundColor: 'currentColor',
        opacity: 0.2,
        width: orientation === 'vertical' ? 1 : '100%',
        height: orientation === 'vertical' ? '1em' : 1,
        ...style,
      }}
      {...rest}
    />
  );
}

export function Icon({
  icon: IconComp,
  size = 14,
  color,
  style,
  className,
}: {
  icon: ComponentType<{
    size?: number | string;
    color?: string;
    style?: CSSProperties;
    className?: string;
  }>;
  size?: number | string;
  color?: string;
  style?: CSSProperties;
  className?: string;
}) {
  return (
    <IconComp size={size} color={color} style={style} className={className} />
  );
}

export function Tag({
  icon,
  children,
  style,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  icon?: ReactNode;
}) {
  return (
    <span
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        ...style,
      }}
      {...rest}
    >
      {icon}
      {children}
    </span>
  );
}

export const ProviderIcon = Layers;

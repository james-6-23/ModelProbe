import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-[12.5px] font-medium transition-[background-color,border-color,color,box-shadow,transform,filter] duration-150 ease-apple focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 active:scale-[0.978] motion-reduce:active:scale-100',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-[inset_0_1px_0.5px_hsl(0_0%_100%/0.32),0_1px_2px_hsl(0_0%_0%/0.22),0_3px_10px_-2px_hsl(var(--primary)/0.38)] hover:brightness-[1.06] disabled:bg-foreground/[0.08] disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none',
        destructive:
          'bg-destructive text-destructive-foreground shadow-[inset_0_1px_0.5px_hsl(0_0%_100%/0.26),0_2px_8px_-2px_hsl(var(--destructive)/0.38)] hover:brightness-[1.05]',
        outline:
          'border border-black/[0.09] bg-white text-foreground shadow-[inset_0_1px_0_#fff,0_1px_2px_rgba(15,23,42,0.06)] hover:border-black/[0.15] hover:bg-slate-50/95 dark:border-white/[0.085] dark:bg-white/[0.075] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.13),0_1px_2px_rgba(0,0,0,0.28)] dark:hover:border-white/[0.13] dark:hover:bg-white/[0.12]',
        secondary:
          'border border-transparent bg-black/[0.055] text-secondary-foreground hover:bg-black/[0.09] dark:bg-white/[0.09] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] dark:hover:bg-white/[0.135]',
        ghost:
          'text-muted-foreground hover:bg-foreground/[0.055] hover:text-foreground dark:hover:bg-white/[0.065]',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-8 px-3.5',
        sm: 'h-7 rounded-lg px-2.5 text-[12px]',
        xs: 'h-6 rounded-md px-2 text-2xs',
        lg: 'h-9 rounded-xl px-4 text-[13px]',
        icon: 'h-7 w-7 rounded-lg',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export interface ButtonProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };

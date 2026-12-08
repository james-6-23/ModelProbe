import * as React from 'react';
import * as SwitchPrimitives from '@radix-ui/react-switch';
import { cn } from '@/lib/utils';

const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitives.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitives.Root
    className={cn(
      'peer inline-flex h-[20px] w-[35px] shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-all duration-200 ease-apple focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:bg-primary data-[state=checked]:shadow-[inset_0_1px_0.5px_rgba(255,255,255,0.25),0_1px_3px_rgba(0,0,0,0.2)] data-[state=unchecked]:border-black/[0.08] data-[state=unchecked]:bg-black/[0.12] data-[state=unchecked]:shadow-[inset_0_1px_2px_rgba(0,0,0,0.12)] dark:data-[state=unchecked]:border-white/[0.08] dark:data-[state=unchecked]:bg-white/[0.15] dark:data-[state=unchecked]:shadow-[inset_0_1px_2px_rgba(0,0,0,0.28)]',
      className,
    )}
    {...props}
    ref={ref}
  >
    <SwitchPrimitives.Thumb
      className={cn(
        'pointer-events-none block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_2.5px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.95)] ring-0 transition-transform duration-200 ease-apple data-[state=checked]:translate-x-[16px] data-[state=unchecked]:translate-x-[1px] dark:data-[state=unchecked]:bg-white/90',
      )}
    />
  </SwitchPrimitives.Root>
));
Switch.displayName = SwitchPrimitives.Root.displayName;

export { Switch };

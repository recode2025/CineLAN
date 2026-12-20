import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Flat, hardware-key style buttons. No glows, no scale bounce, no pills —
 * modelled after physical switcher panels rather than SaaS CTAs.
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium leading-none transition-colors duration-100 outline-none cursor-pointer select-none disabled:pointer-events-none disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-white',
        secondary:
          'border border-line-strong bg-raised text-secondary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] hover:bg-raised-hover hover:text-white active:bg-[#18181b]',
        outline:
          'border border-line-strong bg-transparent text-zinc-300 hover:bg-white/[0.04] hover:text-white',
        ghost: 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-100',
        destructive: 'bg-destructive text-white hover:bg-tally-pgm',
        pgm: 'border border-transparent bg-tally-pgm text-white hover:bg-[#ec5d61]',
        pvw: 'border border-transparent bg-tally-pvw text-white hover:bg-[#3cb179]',
        amber: 'border border-signal/35 bg-signal/10 text-signal hover:bg-signal/15',
      },
      size: {
        default: 'h-8 px-3 text-[12px]',
        sm: 'h-7 px-2.5 text-[12px]',
        xs: 'h-6 rounded-[4px] px-2 text-[11px]',
        lg: 'h-10 px-4 text-[13px] font-semibold',
        icon: 'h-8 w-8',
        'icon-sm': 'h-7 w-7',
        'icon-xs': 'h-6 w-6 rounded-[4px]',
      },
    },
    defaultVariants: {
      variant: 'outline',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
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
  }
);
Button.displayName = 'Button';

export { Button, buttonVariants };

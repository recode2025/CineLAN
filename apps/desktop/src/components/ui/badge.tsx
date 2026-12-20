import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-px text-[10px] font-medium leading-4 transition-colors',
  {
    variants: {
      variant: {
        default: 'border-line-strong bg-raised text-zinc-300',
        pgm: 'border-transparent bg-tally-pgm text-white',
        'pgm-subtle': 'border-tally-pgm/40 bg-tally-pgm/10 text-[#ff8589]',
        pvw: 'border-transparent bg-tally-pvw text-white',
        'pvw-subtle': 'border-tally-pvw/40 bg-tally-pvw/10 text-[#4cc38a]',
        amber: 'border-signal/35 bg-signal/10 text-signal',
        sky: 'border-line-strong bg-raised text-zinc-300',
        outline: 'border-line-strong bg-transparent text-zinc-400',
        hud: 'border-white/10 bg-black/70 text-zinc-200',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };

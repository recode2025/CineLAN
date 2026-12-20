import * as React from 'react';
import { cn } from '@/lib/utils';

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: React.ReactNode;
  disabled?: boolean;
  title?: string;
}

interface SegmentedProps<T extends string | number> {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
  /** Stretch segments to fill width (grid) instead of hugging content. */
  fill?: boolean;
  className?: string;
  itemClassName?: string;
}

/**
 * Recessed segmented control — one consistent style for every
 * "pick one of N" choice (lens, fps, colour profile, rotation, mode…).
 */
export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  size = 'md',
  fill = true,
  className,
  itemClassName,
}: SegmentedProps<T>) {
  return (
    <div
      role="radiogroup"
      className={cn(
        'gap-0.5 rounded-md border border-line bg-well p-0.5',
        fill ? 'grid' : 'inline-flex',
        className
      )}
      style={fill ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const isDisabled = disabled || opt.disabled;
        return (
          <button
            key={String(opt.value)}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={isDisabled}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={cn(
              'inline-flex items-center justify-center gap-1 whitespace-nowrap rounded-[4px] font-medium leading-none transition-colors duration-100 outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-30',
              size === 'sm' ? 'h-6 px-2 text-[11px]' : 'h-7 px-2.5 text-[12px]',
              active
                ? 'bg-raised-hover text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_1px_2px_rgba(0,0,0,0.5)]'
                : 'text-zinc-500 hover:text-zinc-200',
              itemClassName
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

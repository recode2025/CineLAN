import * as React from 'react';
import { cn } from '@/lib/utils';

/** Inspector section: heading row (title + optional action) and body. */
export const Section: React.FC<{
  title: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}> = ({ title, action, className, children }) => (
  <section className={cn('space-y-3 border-b border-line px-4 py-4 last:border-b-0', className)}>
    <div className="flex min-h-6 items-center justify-between gap-2">
      <h4 className="section-label">{title}</h4>
      {action}
    </div>
    {children}
  </section>
);

/** Label + numeric readout row placed above a slider. */
export const SliderField: React.FC<{
  label: React.ReactNode;
  value: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}> = ({ label, value, action, className, children }) => (
  <div className={cn('space-y-1.5', className)}>
    <div className="flex items-center justify-between gap-2 text-[12px]">
      <span className="text-zinc-400">{label}</span>
      <div className="flex items-center gap-2.5">
        <span className="font-mono text-[12px] tabular text-zinc-100">{value}</span>
        {action}
      </div>
    </div>
    {children}
  </div>
);

/** Small inline switch label, e.g. "AF [switch]". */
export const InlineToggle: React.FC<{ label: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-500">
    <span>{label}</span>
    {children}
  </label>
);

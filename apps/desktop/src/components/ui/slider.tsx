import * as React from 'react';
import * as SliderPrimitive from '@radix-ui/react-slider';
import { cn } from '@/lib/utils';

type SliderTone = 'default' | 'amber' | 'sky' | 'emerald' | 'rose';

/**
 * Tones only tint the filled range subtly; the thumb is always the same
 * solid fader cap so every slider in the app reads as one family.
 */
const RANGE_TONE: Record<SliderTone, string> = {
  default: 'bg-zinc-300',
  amber: 'bg-signal',
  sky: 'bg-zinc-300',
  emerald: 'bg-zinc-300',
  rose: 'bg-zinc-300',
};

interface SliderProps extends React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root> {
  tone?: SliderTone;
}

const Slider = React.forwardRef<React.ComponentRef<typeof SliderPrimitive.Root>, SliderProps>(
  ({ className, tone = 'default', ...props }, ref) => (
    <SliderPrimitive.Root
      ref={ref}
      className={cn(
        'group relative flex h-4 w-full touch-none select-none items-center cursor-pointer data-[disabled]:cursor-not-allowed data-[disabled]:opacity-35',
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-[3px] w-full grow overflow-hidden rounded-full bg-white/[0.09]">
        <SliderPrimitive.Range className={cn('absolute h-full', RANGE_TONE[tone])} />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb className="block h-3 w-3 rounded-full bg-zinc-100 shadow-[0_0_0_3px_rgba(13,13,15,0.9),0_1px_3px_rgba(0,0,0,0.6)] transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
    </SliderPrimitive.Root>
  )
);
Slider.displayName = SliderPrimitive.Root.displayName;

export { Slider };

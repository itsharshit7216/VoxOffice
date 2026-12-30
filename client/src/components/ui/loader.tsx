import * as React from 'react';
import { cn } from '@/lib/utils';

export interface LoaderOneProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: 'sm' | 'md';
  variant?: 'violet' | 'current';
  dotClassName?: string;
}

export function LoaderOne({
  size = 'md',
  variant = 'violet',
  className,
  dotClassName,
  ...props
}: LoaderOneProps) {
  const isSm = size === 'sm';
  const isHidden = props['aria-hidden'] === true || props['aria-hidden'] === 'true';

  return (
    <div
      role={isHidden ? undefined : 'status'}
      aria-label={isHidden ? undefined : 'Loading'}
      className={cn(
        'inline-flex items-center justify-center shrink-0',
        isSm ? 'gap-1' : 'gap-2 pb-2.5',
        className
      )}
      {...props}
    >
      {[0, 0.2, 0.4].map((delay, idx) => (
        <span
          key={idx}
          className={cn(
            'rounded-full',
            variant === 'current'
              ? 'bg-current'
              : 'border border-white/60 bg-gradient-to-b from-violet-400 to-[#7c5dfa] shadow-[0_2px_8px_rgba(124,93,250,0.35)]',
            isSm ? 'h-1.5 w-1.5 loader-one-dot-sm' : 'h-4 w-4 loader-one-dot',
            dotClassName
          )}
          style={{ animationDelay: `${delay}s` }}
        />
      ))}
    </div>
  );
}

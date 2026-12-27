import type * as React from 'react';
import { cn } from '@/lib/utils';

interface PanelLeftProps extends React.SVGProps<SVGSVGElement> {
  animate?: boolean;
  initial?: boolean;
}

export function PanelLeft({ animate = false, className, ...props }: PanelLeftProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('h-4 w-4 transition-transform duration-200', className)}
      {...props}
    >
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path
        d="M9 3v18"
        className={cn(
          'transition-all duration-200 ease-out',
          animate ? '-translate-x-[1.5px] opacity-80' : 'translate-x-0 opacity-100'
        )}
      />
    </svg>
  );
}

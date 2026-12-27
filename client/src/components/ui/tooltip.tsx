import * as React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import { composeRefs, renderWithSlot } from '@/lib/renderSlot';

interface TooltipContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerRef: React.MutableRefObject<HTMLElement | null>;
}

const TooltipContext = React.createContext<TooltipContextValue | null>(null);

export function Tooltip({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  return (
    <TooltipContext.Provider value={{ open, setOpen, triggerRef }}>
      {children}
    </TooltipContext.Provider>
  );
}

export const TooltipTrigger = React.forwardRef<
  HTMLElement,
  React.HTMLAttributes<HTMLElement> & { render?: React.ReactElement }
>(({ render, children, ...props }, ref) => {
  const ctx = React.useContext(TooltipContext);
  return renderWithSlot(
    'span',
    render,
    {
      ...props,
      ref: composeRefs(ref, ctx?.triggerRef),
      onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
        props.onMouseEnter?.(e);
        ctx?.setOpen(true);
      },
      onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
        props.onMouseLeave?.(e);
        ctx?.setOpen(false);
      },
      onFocus: (e: React.FocusEvent<HTMLElement>) => {
        props.onFocus?.(e);
        ctx?.setOpen(true);
      },
      onBlur: (e: React.FocusEvent<HTMLElement>) => {
        props.onBlur?.(e);
        ctx?.setOpen(false);
      },
    },
    children
  );
});
TooltipTrigger.displayName = 'TooltipTrigger';

export function TooltipContent({
  children,
  className,
  hidden,
  side = 'right',
  sideOffset = 8,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  side?: 'right' | 'top' | 'bottom' | 'left';
  align?: 'center' | 'start' | 'end';
  sideOffset?: number;
}) {
  const ctx = React.useContext(TooltipContext);
  const [coords, setCoords] = React.useState<{ top: number; left: number } | null>(null);

  React.useLayoutEffect(() => {
    if (!ctx?.open || hidden || !ctx.triggerRef.current) {
      setCoords(null);
      return;
    }
    const rect = ctx.triggerRef.current.getBoundingClientRect();
    if (side === 'right') {
      setCoords({ top: rect.top + rect.height / 2, left: rect.right + sideOffset });
    } else if (side === 'left') {
      setCoords({ top: rect.top + rect.height / 2, left: rect.left - sideOffset });
    } else if (side === 'bottom') {
      setCoords({ top: rect.bottom + sideOffset, left: rect.left + rect.width / 2 });
    } else {
      setCoords({ top: rect.top - sideOffset, left: rect.left + rect.width / 2 });
    }
  }, [ctx?.open, hidden, side, sideOffset]);

  if (!ctx?.open || hidden || !coords) return null;

  const transformClass =
    side === 'right'
      ? '-translate-y-1/2'
      : side === 'left'
        ? '-translate-x-full -translate-y-1/2'
        : side === 'bottom'
          ? '-translate-x-1/2'
          : '-translate-x-1/2 -translate-y-full';

  return createPortal(
    <div
      role="tooltip"
      style={{ top: coords.top, left: coords.left }}
      className={cn(
        'pointer-events-none fixed z-50 whitespace-nowrap rounded-lg glass-panel px-2.5 py-1 text-xs font-medium text-slate-900',
        transformClass,
        className
      )}
      {...props}
    >
      {children}
    </div>,
    document.body
  );
}

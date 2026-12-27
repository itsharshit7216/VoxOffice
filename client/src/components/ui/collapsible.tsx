import * as React from 'react';
import { cn } from '@/lib/utils';
import { renderWithSlot } from '@/lib/renderSlot';

interface CollapsibleContextValue {
  open: boolean;
  toggle: () => void;
}

const CollapsibleContext = React.createContext<CollapsibleContextValue | null>(null);

export function Collapsible({
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;

  const toggle = React.useCallback(() => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }, [open, controlledOpen, onOpenChange]);

  return (
    <CollapsibleContext.Provider value={{ open, toggle }}>
      <div
        data-open={open ? 'true' : undefined}
        data-state={open ? 'open' : 'closed'}
        className={className}
        {...props}
      >
        {children}
      </div>
    </CollapsibleContext.Provider>
  );
}

export const CollapsibleTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { render?: React.ReactElement }
>(({ render, children, onClick, ...props }, ref) => {
  const ctx = React.useContext(CollapsibleContext);
  return renderWithSlot(
    'button',
    render,
    {
      ref,
      type: 'button',
      'aria-expanded': Boolean(ctx?.open),
      'data-open': ctx?.open ? 'true' : undefined,
      ...props,
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(e);
        ctx?.toggle();
      },
    },
    children
  );
});
CollapsibleTrigger.displayName = 'CollapsibleTrigger';

export function CollapsibleContent({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const ctx = React.useContext(CollapsibleContext);
  const open = Boolean(ctx?.open);

  return (
    <div
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-[220ms] ease-[cubic-bezier(0.215,0.61,0.355,1)]',
        open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none',
        className
      )}
      {...props}
    >
      <div className="overflow-hidden">{children}</div>
    </div>
  );
}

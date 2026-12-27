import * as React from 'react';
import { createPortal } from 'react-dom';
import { Cancel01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Button } from '@/components/ui/button';
import { renderWithSlot } from '@/lib/renderSlot';
import { cn } from '@/lib/utils';

interface DialogContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  titleId: string;
  descriptionId: string;
}

const DialogContext = React.createContext<DialogContextValue | null>(null);

export function Dialog({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  children,
}: {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const titleId = React.useId();
  const descriptionId = React.useId();

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange]
  );

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  return (
    <DialogContext.Provider value={{ open, setOpen, titleId, descriptionId }}>
      {children}
    </DialogContext.Provider>
  );
}

export const DialogTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { render?: React.ReactElement }
>(({ render, children, onClick, ...props }, ref) => {
  const ctx = React.useContext(DialogContext);
  return renderWithSlot(
    'button',
    render,
    {
      ref,
      type: 'button',
      'data-slot': 'dialog-trigger',
      'aria-haspopup': 'dialog',
      'aria-expanded': Boolean(ctx?.open),
      ...props,
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(e);
        ctx?.setOpen(true);
      },
    },
    children
  );
});
DialogTrigger.displayName = 'DialogTrigger';

export function DialogPortal({ children }: { children: React.ReactNode }) {
  const ctx = React.useContext(DialogContext);
  if (!ctx?.open) return null;
  return createPortal(<>{children}</>, document.body);
}

export const DialogClose = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { render?: React.ReactElement }
>(({ render, children, onClick, ...props }, ref) => {
  const ctx = React.useContext(DialogContext);
  return renderWithSlot(
    'button',
    render,
    {
      ref,
      type: 'button',
      'data-slot': 'dialog-close',
      ...props,
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(e);
        ctx?.setOpen(false);
      },
    },
    children
  );
});
DialogClose.displayName = 'DialogClose';

export function DialogOverlay({
  className,
  onClick,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const ctx = React.useContext(DialogContext);
  return (
    <div
      data-slot="dialog-overlay"
      onClick={(e) => {
        onClick?.(e);
        ctx?.setOpen(false);
      }}
      className={cn(
        'fixed inset-0 isolate z-50 bg-slate-950/15 backdrop-blur-sm',
        className
      )}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  from = 'top',
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  showCloseButton?: boolean;
  from?: 'top' | 'bottom' | 'left' | 'right';
}) {
  const ctx = React.useContext(DialogContext);

  return (
    <DialogPortal>
      <DialogOverlay />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={ctx?.titleId}
        aria-describedby={ctx?.descriptionId}
        data-slot="dialog-content"
        data-from={from}
        onClick={(e) => e.stopPropagation()}
        className={cn(
          'fixed left-1/2 top-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl glass-panel p-5 text-sm text-slate-900 outline-none sm:max-w-sm',
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogClose
            render={
              <Button
                variant="ghost"
                className="absolute right-2.5 top-2.5 text-slate-600 hover:bg-white/30 hover:text-slate-950"
                size="icon-sm"
              />
            }
          >
            <HugeiconsIcon icon={Cancel01Icon} strokeWidth={2} className="size-4" />
            <span className="sr-only">Close</span>
          </DialogClose>
        )}
      </div>
    </DialogPortal>
  );
}

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn('flex flex-col gap-2 pr-6', className)}
      {...props}
    />
  );
}

export function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { showCloseButton?: boolean }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        '-mx-5 -mb-5 flex flex-col-reverse gap-2 rounded-b-2xl border-t border-white/30 bg-white/[0.04] px-5 py-3.5 sm:flex-row sm:justify-end',
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogClose render={<Button variant="outline" size="sm" />}>Close</DialogClose>
      )}
    </div>
  );
}

export function DialogTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  const ctx = React.useContext(DialogContext);
  return (
    <h2
      id={ctx?.titleId}
      data-slot="dialog-title"
      className={cn('text-base font-semibold leading-none text-slate-900', className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  const ctx = React.useContext(DialogContext);
  return (
    <p
      id={ctx?.descriptionId}
      data-slot="dialog-description"
      className={cn('text-xs leading-relaxed text-slate-600', className)}
      {...props}
    />
  );
}

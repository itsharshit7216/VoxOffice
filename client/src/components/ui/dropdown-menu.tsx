import * as React from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight01Icon, Tick02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { composeRefs, renderWithSlot } from '@/lib/renderSlot';
import { cn } from '@/lib/utils';

type MenuSide = 'right' | 'bottom' | 'top' | 'left' | 'inline-start' | 'inline-end';
type MenuAlign = 'start' | 'end' | 'center';

interface DropdownContextValue {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  triggerRef: React.MutableRefObject<HTMLElement | null>;
}

const DropdownContext = React.createContext<DropdownContextValue | null>(null);
const SubmenuContext = React.createContext<DropdownContextValue | null>(null);

interface RadioContextValue {
  value?: string;
  onValueChange?: (value: string) => void;
}

const RadioGroupContext = React.createContext<RadioContextValue | null>(null);

function normalizeSide(side: MenuSide): 'right' | 'bottom' | 'top' | 'left' {
  if (side === 'inline-start') return 'left';
  if (side === 'inline-end') return 'right';
  return side;
}

function computePopupCoords(
  trigger: HTMLElement,
  menuEl: HTMLElement | null,
  rawSide: MenuSide,
  align: MenuAlign,
  sideOffset: number,
  alignOffset: number
): { top: number; left: number; triggerWidth: number } {
  const rect = trigger.getBoundingClientRect();
  const menuW = menuEl?.offsetWidth || 224;
  const menuH = menuEl?.offsetHeight || 180;
  const side = normalizeSide(rawSide);

  let top = rect.bottom + sideOffset;
  let left = rect.left;

  if (side === 'right') {
    left = rect.right + sideOffset;
    top =
      align === 'end'
        ? rect.bottom - menuH
        : align === 'center'
          ? rect.top + rect.height / 2 - menuH / 2
          : rect.top;
    top += alignOffset;
  } else if (side === 'left') {
    left = rect.left - menuW - sideOffset;
    top =
      align === 'end'
        ? rect.bottom - menuH
        : align === 'center'
          ? rect.top + rect.height / 2 - menuH / 2
          : rect.top;
    top += alignOffset;
  } else if (side === 'top') {
    top = rect.top - menuH - sideOffset;
    left =
      align === 'end'
        ? rect.right - menuW
        : align === 'center'
          ? rect.left + rect.width / 2 - menuW / 2
          : rect.left;
    left += alignOffset;
  } else {
    top = rect.bottom + sideOffset;
    left =
      align === 'end'
        ? rect.right - menuW
        : align === 'center'
          ? rect.left + rect.width / 2 - menuW / 2
          : rect.left;
    left += alignOffset;
  }

  const maxTop = Math.max(8, window.innerHeight - menuH - 8);
  const maxLeft = Math.max(8, window.innerWidth - menuW - 8);
  return {
    top: Math.min(Math.max(8, top), maxTop),
    left: Math.min(Math.max(8, left), maxLeft),
    triggerWidth: rect.width,
  };
}

export function DropdownMenu({
  open: controlledOpen,
  onOpenChange,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const triggerRef = React.useRef<HTMLElement | null>(null);

  const setOpen: React.Dispatch<React.SetStateAction<boolean>> = React.useCallback(
    (next) => {
      const value = typeof next === 'function' ? next(open) : next;
      if (controlledOpen === undefined) setUncontrolledOpen(value);
      onOpenChange?.(value);
    },
    [open, controlledOpen, onOpenChange]
  );

  return (
    <DropdownContext.Provider value={{ open, setOpen, triggerRef }}>
      {children}
    </DropdownContext.Provider>
  );
}

export function DropdownMenuPortal({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

export const DropdownMenuTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { render?: React.ReactElement }
>(({ render, children, onClick, ...props }, ref) => {
  const ctx = React.useContext(DropdownContext);
  return renderWithSlot(
    'button',
    render,
    {
      type: 'button',
      'data-slot': 'dropdown-menu-trigger',
      'aria-expanded': Boolean(ctx?.open),
      'data-popup-open': ctx?.open ? 'true' : undefined,
      ...props,
      ref: composeRefs(ref, ctx?.triggerRef as React.Ref<HTMLButtonElement> | undefined),
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        onClick?.(e);
        ctx?.setOpen((prev) => !prev);
      },
    },
    children
  );
});
DropdownMenuTrigger.displayName = 'DropdownMenuTrigger';

function MenuPopupSurface({
  ctx,
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  slot,
  className,
  style,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  ctx: DropdownContextValue | null;
  align?: MenuAlign;
  alignOffset?: number;
  side?: MenuSide;
  sideOffset?: number;
  slot: string;
}) {
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = React.useState<{
    top: number;
    left: number;
    triggerWidth: number;
  } | null>(null);

  React.useLayoutEffect(() => {
    if (!ctx?.open || !ctx.triggerRef.current) {
      setPos(null);
      return;
    }

    const updatePosition = () => {
      if (!ctx.triggerRef.current) return;
      setPos(
        computePopupCoords(
          ctx.triggerRef.current,
          contentRef.current,
          side,
          align,
          sideOffset,
          alignOffset
        )
      );
    };

    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [ctx?.open, side, align, sideOffset, alignOffset]);

  React.useEffect(() => {
    if (!ctx?.open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (contentRef.current?.contains(target) || ctx.triggerRef.current?.contains(target)) {
        return;
      }
      ctx.setOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') ctx.setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [ctx?.open]);

  if (!ctx?.open) return null;

  return createPortal(
    <div
      ref={contentRef}
      role="menu"
      data-slot={slot}
      style={
        {
          top: pos?.top ?? -9999,
          left: pos?.left ?? -9999,
          '--radix-dropdown-menu-trigger-width': `${pos?.triggerWidth ?? 224}px`,
          ...style,
        } as React.CSSProperties
      }
      className={cn(
        'fixed z-50 min-w-32 overflow-x-hidden overflow-y-auto rounded-xl glass-panel p-1.5 text-slate-900 outline-none',
        className
      )}
      {...props}
    >
      {children}
    </div>,
    document.body
  );
}

export function DropdownMenuContent({
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  align?: MenuAlign;
  alignOffset?: number;
  side?: MenuSide;
  sideOffset?: number;
}) {
  const ctx = React.useContext(DropdownContext);
  return (
    <MenuPopupSurface
      ctx={ctx}
      slot="dropdown-menu-content"
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      className={className}
      {...props}
    />
  );
}

export function DropdownMenuGroup({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return <div role="group" data-slot="dropdown-menu-group" className={className} {...props} />;
}

export function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { inset?: boolean }) {
  return (
    <div
      data-slot="dropdown-menu-label"
      data-inset={inset ? 'true' : undefined}
      className={cn(
        'px-2 py-1 text-xs font-medium text-slate-600',
        inset && 'pl-7',
        className
      )}
      {...props}
    />
  );
}

export function DropdownMenuItem({
  className,
  inset,
  variant = 'default',
  onClick,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  inset?: boolean;
  variant?: 'default' | 'destructive';
}) {
  const ctx = React.useContext(DropdownContext);
  const subCtx = React.useContext(SubmenuContext);

  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      data-slot="dropdown-menu-item"
      data-inset={inset ? 'true' : undefined}
      data-variant={variant}
      onClick={(e) => {
        if (disabled) return;
        onClick?.(e);
        subCtx?.setOpen(false);
        ctx?.setOpen(false);
      }}
      className={cn(
        'group/dropdown-menu-item relative flex w-full cursor-pointer select-none items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs text-slate-900 outline-none transition-colors hover:bg-white/30 hover:text-slate-950 focus:bg-white/30 focus:text-slate-950 disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
        variant === 'destructive' && 'text-rose-600 hover:bg-rose-500/15 hover:text-rose-700',
        inset && 'pl-7',
        className
      )}
      {...props}
    />
  );
}

export function DropdownMenuSub({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  return (
    <SubmenuContext.Provider value={{ open, setOpen, triggerRef }}>
      {children}
    </SubmenuContext.Provider>
  );
}

export function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  onClick,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { inset?: boolean }) {
  const subCtx = React.useContext(SubmenuContext);
  return (
    <button
      ref={subCtx?.triggerRef as React.Ref<HTMLButtonElement> | undefined}
      type="button"
      role="menuitem"
      aria-expanded={Boolean(subCtx?.open)}
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset ? 'true' : undefined}
      data-popup-open={subCtx?.open ? 'true' : undefined}
      onMouseEnter={() => subCtx?.setOpen(true)}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.(e);
        subCtx?.setOpen((prev) => !prev);
      }}
      className={cn(
        'flex w-full cursor-pointer select-none items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-slate-900 outline-none transition-colors hover:bg-white/30 hover:text-slate-950 focus:bg-white/30 data-[popup-open=true]:bg-white/30 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
        inset && 'pl-7',
        className
      )}
      {...props}
    >
      {children}
      <HugeiconsIcon icon={ArrowRight01Icon} strokeWidth={2} className="ml-auto size-3.5" />
    </button>
  );
}

export function DropdownMenuSubContent({
  align = 'start',
  alignOffset = -3,
  side = 'right',
  sideOffset = 4,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  align?: MenuAlign;
  alignOffset?: number;
  side?: MenuSide;
  sideOffset?: number;
}) {
  const subCtx = React.useContext(SubmenuContext);
  return (
    <MenuPopupSurface
      ctx={subCtx}
      slot="dropdown-menu-sub-content"
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      className={cn('min-w-[96px]', className)}
      {...props}
    />
  );
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  checked = false,
  onCheckedChange,
  inset,
  disabled,
  ...props
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> & {
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  inset?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      disabled={disabled}
      data-slot="dropdown-menu-checkbox-item"
      data-inset={inset ? 'true' : undefined}
      onClick={() => {
        if (!disabled) onCheckedChange?.(!checked);
      }}
      className={cn(
        'relative flex w-full cursor-pointer select-none items-center gap-2 rounded-lg py-1.5 pl-2 pr-8 text-left text-xs text-slate-900 outline-none transition-colors hover:bg-white/30 hover:text-slate-950 focus:bg-white/30 disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
        inset && 'pl-7',
        className
      )}
      {...props}
    >
      {children}
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        {checked && <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="size-3.5" />}
      </span>
    </button>
  );
}

export function DropdownMenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value?: string;
  onValueChange?: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <RadioGroupContext.Provider value={{ value, onValueChange }}>
      <div role="radiogroup" data-slot="dropdown-menu-radio-group">
        {children}
      </div>
    </RadioGroupContext.Provider>
  );
}

export function DropdownMenuRadioItem({
  className,
  children,
  value,
  inset,
  disabled,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  value: string;
  inset?: boolean;
}) {
  const radioCtx = React.useContext(RadioGroupContext);
  const selected = radioCtx?.value === value;
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      disabled={disabled}
      data-slot="dropdown-menu-radio-item"
      data-inset={inset ? 'true' : undefined}
      onClick={() => {
        if (!disabled) radioCtx?.onValueChange?.(value);
      }}
      className={cn(
        'relative flex w-full cursor-pointer select-none items-center gap-2 rounded-lg py-1.5 pl-2 pr-8 text-left text-xs text-slate-900 outline-none transition-colors hover:bg-white/30 hover:text-slate-950 focus:bg-white/30 disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
        inset && 'pl-7',
        className
      )}
      {...props}
    >
      {children}
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        {selected && <HugeiconsIcon icon={Tick02Icon} strokeWidth={2} className="size-3.5" />}
      </span>
    </button>
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      role="separator"
      data-slot="dropdown-menu-separator"
      className={cn('-mx-1 my-1 h-px bg-white/30', className)}
      {...props}
    />
  );
}

export function DropdownMenuShortcut({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        'ml-auto text-[11px] tracking-widest text-slate-500 group-hover/dropdown-menu-item:text-slate-800',
        className
      )}
      {...props}
    />
  );
}

import type { LucideIcon } from 'lucide-react';
import { LoaderOne } from '@/components/ui/loader';
import { cn } from '@/lib/utils';

export function LoadingSpinner({ className }: { className?: string }) {
  // Ignore icon-square h-/w-/size- classes so the 3-dot LoaderOne row is never squashed inside buttons
  const filtered = className
    ?.split(/\s+/)
    .filter((token) => token && !/^(?:h|w|size)-/.test(token))
    .join(' ');
  return <LoaderOne size="sm" variant="current" aria-hidden="true" className={filtered} />;
}

interface LoadingCardProps {
  label: string;
  description?: string;
  className?: string;
}

export function LoadingCard({ label, description, className }: LoadingCardProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'inline-flex flex-col items-center justify-center gap-3 rounded-2xl glass-panel px-7 py-5 text-center text-slate-900',
        className
      )}
    >
      <LoaderOne aria-hidden="true" />
      <div className="min-w-0">
        <div className="text-xs font-semibold text-slate-900">{label}</div>
        {description && <div className="text-[11px] text-slate-600 mt-0.5">{description}</div>}
      </div>
    </div>
  );
}

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  compact?: boolean;
  tone?: 'default' | 'error';
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  compact = false,
  tone = 'default',
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'px-4 py-6 gap-2' : 'px-6 py-10 gap-3',
        className
      )}
    >
      <div
        className={cn(
          'rounded-xl flex items-center justify-center border',
          compact ? 'h-8 w-8' : 'h-10 w-10',
          tone === 'error'
            ? 'border-rose-500/35 bg-rose-500/15 text-rose-700'
            : 'glass-subpanel text-slate-600'
        )}
      >
        <Icon className={compact ? 'h-4 w-4' : 'h-5 w-5'} />
      </div>

      <div className="space-y-1 max-w-xs">
        <div
          className={cn(
            'font-semibold',
            compact ? 'text-xs' : 'text-sm',
            tone === 'error' ? 'text-rose-800' : 'text-slate-900'
          )}
        >
          {title}
        </div>
        {description && (
          <p className={cn('text-slate-600 leading-relaxed', compact ? 'text-[11px]' : 'text-xs')}>
            {description}
          </p>
        )}
      </div>

      {action && <div className={compact ? 'pt-0.5' : 'pt-1'}>{action}</div>}
    </div>
  );
}

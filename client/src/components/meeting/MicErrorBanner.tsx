import { useState } from 'react';
import { RotateCw } from 'lucide-react';

interface MicErrorBannerProps {
  message: string;
  onRetry: () => void;
}

export function MicErrorBanner({ message, onRetry }: MicErrorBannerProps) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="rounded-xl border border-rose-500/35 bg-rose-500/12 backdrop-blur-md p-3 space-y-2">
      <p className="text-xs font-medium text-rose-700 leading-relaxed">{message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-lg glass-btn-secondary px-2.5 py-1 text-[11px] font-medium text-slate-900 transition"
        >
          <RotateCw className="h-3 w-3" />
          <span>Retry microphone</span>
        </button>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(window.location.origin);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg glass-btn-secondary px-2.5 py-1 text-[11px] font-medium text-slate-900 transition"
        >
          {copied ? 'Copied URL!' : `Copy ${window.location.host} for Chrome`}
        </button>
      </div>
    </div>
  );
}

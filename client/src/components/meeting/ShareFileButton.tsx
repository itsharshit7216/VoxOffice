import { useEffect, useRef, useState } from 'react';
import { AppWindow, ChevronDown, EyeOff, RefreshCw } from 'lucide-react';

interface ShareFileButtonProps {
  isSharing: boolean;
  shareTitle: string;
  onShare: () => void;
  onStopShare: () => void;
}

export function ShareFileButton({
  isSharing,
  shareTitle,
  onShare,
  onStopShare,
}: ShareFileButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isSharing) setMenuOpen(false);
  }, [isSharing]);

  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (evt: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(evt.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  if (!isSharing) {
    return (
      <button
        type="button"
        onClick={onShare}
        title={shareTitle}
        className="px-2.5 py-1 rounded-md glass-btn-secondary text-xs font-medium text-slate-900 flex items-center gap-1.5 transition"
      >
        <AppWindow className="h-3.5 w-3.5" />
        Share window
      </button>
    );
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        onClick={() => setMenuOpen((prev) => !prev)}
        title="Sharing to all participants — click for options"
        className="px-2.5 py-1 rounded-md glass-btn-primary text-xs font-medium text-white flex items-center gap-1.5 transition"
      >
        <AppWindow className="h-3.5 w-3.5" />
        <span>Showing to all</span>
        <ChevronDown className="h-3 w-3 opacity-85" />
      </button>

      {menuOpen && (
        <div
          role="menu"
          aria-label="File sharing options"
          className="absolute right-0 top-full mt-1.5 z-50 w-48 rounded-xl glass-menu p-1.5 space-y-0.5 text-xs"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onShare();
              setMenuOpen(false);
            }}
            className="w-full px-2.5 py-1.5 rounded-lg text-left font-medium text-slate-900 hover:bg-white/45 flex items-center gap-2 transition"
          >
            <RefreshCw className="h-3.5 w-3.5 text-slate-700" />
            <span>Re-sync everyone</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onStopShare();
              setMenuOpen(false);
            }}
            className="w-full px-2.5 py-1.5 rounded-lg text-left font-medium text-rose-700 hover:bg-rose-500/15 flex items-center gap-2 transition"
          >
            <EyeOff className="h-3.5 w-3.5 text-rose-600" />
            <span>Stop showing</span>
          </button>
        </div>
      )}
    </div>
  );
}

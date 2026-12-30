import { useEffect, useState } from 'react';
import {
  Calendar01Icon,
  Copy01Icon,
  Link04Icon,
  PlusSignIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/empty-state';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createMeetingRoom, joinMeetingRoom } from '@/services/api';
import type { RoomSnapshot } from '@/types';

interface HomePageProps {
  onEnteredRoom: (session: {
    token: string;
    participantId: string;
    room: RoomSnapshot;
  }) => void;
  onWaitingRoom: (ticket: {
    ticketToken: string;
    roomTitle: string;
    roomCode: string;
    agenda: string;
  }) => void;
  onStartingMeetingChange?: (starting: boolean) => void;
}

interface LaterMeetingLink {
  code: string;
  url: string;
  calendarUrl?: string;
}

function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  const pathMatch = trimmed.match(/\/room\/([A-Za-z0-9_-]+)/i);
  if (pathMatch?.[1]) {
    return pathMatch[1].toUpperCase();
  }

  const queryMatch = trimmed.match(/[?&]code=([A-Za-z0-9_-]+)/i);
  if (queryMatch?.[1]) {
    return queryMatch[1].toUpperCase();
  }

  return trimmed.split(/[/?#]/)[0].toUpperCase();
}

function buildGoogleCalendarUrl(roomCode: string, meetingUrl: string): string {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: 'VoxBoard Meeting',
    location: meetingUrl,
    details: `Join VoxBoard meeting:\n${meetingUrl}\n\nRoom code: ${roomCode}`,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function HomePage({
  onEnteredRoom,
  onWaitingRoom,
  onStartingMeetingChange,
}: HomePageProps) {
  const [joinInput, setJoinInput] = useState('');
  const [passcode, setPasscode] = useState('');
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [laterLink, setLaterLink] = useState<LaterMeetingLink | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'new' | 'join' | null>(null);
  const busy = busyAction !== null;

  useEffect(() => {
    return () => {
      onStartingMeetingChange?.(false);
    };
  }, [onStartingMeetingChange]);

  const handleInstantMeeting = async () => {
    setError(null);
    setBusyAction('new');
    onStartingMeetingChange?.(true);
    try {
      const created = await createMeetingRoom({
        title: 'Untitled Meeting',
        initialWorkspace: 'slides',
      });
      onEnteredRoom(created);
    } catch (err) {
      onStartingMeetingChange?.(false);
      setError(err instanceof Error ? err.message : 'Unable to start meeting');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateForLater = async () => {
    setError(null);
    setBusyAction('new');
    try {
      const created = await createMeetingRoom({
        title: 'Scheduled Meeting',
        initialWorkspace: 'slides',
      });
      const url = `${window.location.origin}/room/${created.room.code}`;
      setLaterLink({ code: created.room.code, url });
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create meeting link');
    } finally {
      setBusyAction(null);
    }
  };

  const handleScheduleCalendar = async () => {
    setError(null);
    setBusyAction('new');
    const calTab = window.open('about:blank', '_blank');
    try {
      const created = await createMeetingRoom({
        title: 'Scheduled Meeting',
        initialWorkspace: 'slides',
      });
      const url = `${window.location.origin}/room/${created.room.code}`;
      const calendarUrl = buildGoogleCalendarUrl(created.room.code, url);
      if (calTab) {
        calTab.opener = null;
        calTab.location.href = calendarUrl;
      } else {
        setLaterLink({ code: created.room.code, url, calendarUrl });
      }
    } catch (err) {
      calTab?.close();
      setError(err instanceof Error ? err.message : 'Unable to schedule meeting');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyLaterLink = () => {
    if (!laterLink) return;
    void navigator.clipboard?.writeText(laterLink.url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = extractRoomCode(joinInput);
    if (!code) return;

    setError(null);
    setBusyAction('join');
    onStartingMeetingChange?.(true);
    try {
      const res = await joinMeetingRoom({
        code,
        passcode: needsPasscode ? passcode.trim() : undefined,
      });
      if (res.status === 'WAITING') {
        onStartingMeetingChange?.(false);
        onWaitingRoom({
          ticketToken: res.ticketToken,
          roomTitle: res.roomMeta.title,
          roomCode: res.roomMeta.code,
          agenda: res.roomMeta.agenda,
        });
      } else {
        onEnteredRoom({
          token: res.token,
          participantId: res.participantId,
          room: res.room,
        });
      }
    } catch (err) {
      onStartingMeetingChange?.(false);
      const msg = err instanceof Error ? err.message : 'Failed to join meeting';
      if (msg.toLowerCase().includes('passcode')) {
        setNeedsPasscode(true);
      }
      setError(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const canJoin = Boolean(extractRoomCode(joinInput)) && !busy;

  return (
    <div className="flex-1 flex items-center justify-center min-w-0 bg-transparent p-6 overflow-y-auto">
      <div className="w-full max-w-2xl flex flex-col items-center gap-3">
        <div className="w-full max-w-xl rounded-2xl glass-panel p-4 space-y-4 relative z-10">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={busy}
                className="shrink-0 inline-flex items-center justify-center gap-2 rounded-lg glass-btn-primary disabled:opacity-55 text-white text-xs font-medium px-4 py-2.5 transition"
              >
                {busyAction === 'new' ? (
                  <>
                    <LoadingSpinner className="h-4 w-4" />
                    <span>Starting...</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-4 w-4" />
                    <span>New meeting</span>
                  </>
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                side="bottom"
                sideOffset={6}
                className="w-64 rounded-xl p-1.5"
              >
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    onClick={() => void handleCreateForLater()}
                    className="rounded-lg px-2.5 py-2 text-[13px] font-medium"
                  >
                    <HugeiconsIcon icon={Link04Icon} strokeWidth={2} className="size-4 text-slate-600" />
                    <span>Create a meeting for later</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => void handleInstantMeeting()}
                    className="rounded-lg px-2.5 py-2 text-[13px] font-medium"
                  >
                    <HugeiconsIcon icon={PlusSignIcon} strokeWidth={2} className="size-4 text-slate-600" />
                    <span>Start an instant meeting</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => void handleScheduleCalendar()}
                    className="rounded-lg px-2.5 py-2 text-[13px] font-medium"
                  >
                    <HugeiconsIcon icon={Calendar01Icon} strokeWidth={2} className="size-4 text-slate-600" />
                    <span>Schedule in Google Calendar</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>

            <form onSubmit={handleJoin} className="flex-1 flex flex-col gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <input
                  type="text"
                  placeholder="Enter a code or link"
                  value={joinInput}
                  onChange={(e) => {
                    setJoinInput(e.target.value);
                    if (needsPasscode) {
                      setNeedsPasscode(false);
                      setPasscode('');
                    }
                    if (error) setError(null);
                  }}
                  className="flex-1 min-w-0 rounded-lg glass-input px-3 py-2.5 text-xs text-slate-900 placeholder:text-slate-500 transition"
                />
                <button
                  type="submit"
                  disabled={!canJoin}
                  className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-lg glass-btn-secondary disabled:opacity-45 text-slate-900 text-xs font-medium px-4 py-2.5 transition"
                >
                  {busyAction === 'join' ? (
                    <>
                      <LoadingSpinner className="h-3.5 w-3.5" />
                      <span>Joining...</span>
                    </>
                  ) : (
                    <>
                      <span>Join</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              </div>

              {needsPasscode && (
                <input
                  type="password"
                  placeholder="Enter room passcode"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 transition"
                />
              )}
            </form>
          </div>

          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
        </div>

        <div className="w-full max-w-[640px] -mt-1 flex justify-center pointer-events-none select-none">
          <img
            src="/home-hero.jpg"
            alt="Collaborative workspace illustration"
            className="w-full h-auto max-h-[380px] object-contain mix-blend-multiply brightness-[1.03] contrast-[1.03] saturate-[0.95] opacity-90"
            style={{
              WebkitMaskImage:
                'radial-gradient(ellipse 78% 76% at 50% 50%, #000 54%, transparent 98%)',
              maskImage:
                'radial-gradient(ellipse 78% 76% at 50% 50%, #000 54%, transparent 98%)',
            }}
          />
        </div>
      </div>

      <Dialog
        open={Boolean(laterLink)}
        onOpenChange={(open) => {
          if (!open) setLaterLink(null);
        }}
      >
        <DialogContent className="sm:max-w-sm" from="top" showCloseButton={true}>
          <DialogHeader>
            <DialogTitle>Your meeting info is!</DialogTitle>
            <DialogDescription>
              Share this meeting link with people you want to connect with. They can use it to join
              your meeting anytime.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup>
            <Field>
              <Label htmlFor="meeting-link-input">Meeting Link</Label>
              <Input
                id="meeting-link-input"
                name="meetingLink"
                readOnly
                value={laterLink?.url ?? ''}
                onFocus={(e) => e.currentTarget.select()}
                className="font-mono text-xs"
              />
            </Field>
          </FieldGroup>

          <DialogFooter>
            {laterLink?.calendarUrl && (
              <a
                href={laterLink.calendarUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center justify-center rounded-md glass-btn-secondary px-3 text-xs font-medium text-slate-900 transition"
              >
                Open Calendar
              </a>
            )}
            <DialogClose render={<Button variant="outline" size="sm" />}>Close</DialogClose>
            <Button type="button" size="sm" onClick={handleCopyLaterLink}>
              <HugeiconsIcon
                icon={copied ? Tick02Icon : Copy01Icon}
                strokeWidth={2}
                className="size-3.5"
              />
              <span>{copied ? 'Copied!' : 'Copy Link'}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

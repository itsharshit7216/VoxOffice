import { useCallback, useEffect, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { RotateCcw, Shield, X } from 'lucide-react';
import { AppSidebar } from '@/components/layout/AppSidebar';
import { MeetingRoom } from '@/components/meeting/MeetingRoom';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { LoadingCard, LoadingSpinner } from '@/components/ui/empty-state';
import { LoaderOne } from '@/components/ui/loader';
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from '@/components/ui/sidebar';
import { ArchitecturePage } from '@/pages/ArchitecturePage';
import { AuthPage } from '@/pages/AuthPage';
import { GuestJoinPage, type GuestJoinResult } from '@/pages/GuestJoinPage';
import { HistoryPage } from '@/pages/HistoryPage';
import { HomePage } from '@/pages/HomePage';
import { PreJoinPage } from '@/pages/PreJoinPage';
import { SystemPage } from '@/pages/SystemPage';
import {
  fetchCurrentUser,
  fetchGuestRoomInfo,
  type GuestRoomInfo,
  joinMeetingRoom,
  mintWsTicket,
  signOutUser,
  validateRoomSession,
} from '@/services/api';
import { saveAudioPreferences } from '@/services/audioPrefs';
import { supabase } from '@/services/supabase';
import type { AuthUser, RoomSnapshot } from '@/types';

interface ActiveRoomSession {
  token: string;
  participantId: string;
  room: RoomSnapshot;
}

interface WaitingState {
  ticketToken: string;
  roomTitle: string;
  roomCode: string;
  agenda: string;
}

interface RecentMeetingInfo {
  code: string;
  title: string;
  leftAt: number;
}

const RECENT_LEFT_MEETING_KEY = 'voxboard_recent_left_meeting';

function getRoomTokenKey(code: string): string {
  return `voxboard_room_${code.toUpperCase()}`;
}

function getGuestFlagKey(code: string): string {
  return `voxboard_guest_${code.toUpperCase()}`;
}

function loadRecentLeftMeeting(): RecentMeetingInfo | null {
  try {
    const raw = sessionStorage.getItem(RECENT_LEFT_MEETING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecentMeetingInfo>;
    if (
      typeof parsed.code === 'string' &&
      parsed.code.trim() &&
      typeof parsed.title === 'string'
    ) {
      return {
        code: parsed.code.trim().toUpperCase(),
        title: parsed.title,
        leftAt: typeof parsed.leftAt === 'number' ? parsed.leftAt : Date.now(),
      };
    }
  } catch {
    // ignore malformed storage value
  }
  return null;
}

function persistRecentLeftMeeting(meeting: RecentMeetingInfo | null): void {
  try {
    if (meeting) {
      sessionStorage.setItem(RECENT_LEFT_MEETING_KEY, JSON.stringify(meeting));
    } else {
      sessionStorage.removeItem(RECENT_LEFT_MEETING_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function RecentMeetingRejoinPopup({
  meeting,
  onRejoin,
  onDismiss,
}: {
  meeting: RecentMeetingInfo;
  onRejoin: () => void;
  onDismiss: () => void;
}) {
  return (
    <aside
      aria-label="Rejoin recent meeting"
      className="no-print fixed top-4 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl glass-panel p-4 space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="h-8 w-8 shrink-0 rounded-lg glass-subpanel flex items-center justify-center text-violet-700">
            <RotateCcw className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-slate-600">You left the meeting</p>
            <p className="text-sm font-semibold text-slate-900 truncate">{meeting.title}</p>
            <p className="text-[11px] font-mono text-slate-600 mt-0.5">{meeting.code}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss rejoin prompt"
          title="Dismiss"
          className="h-7 w-7 shrink-0 rounded-lg glass-btn-secondary flex items-center justify-center text-slate-700 hover:text-slate-950 transition"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onRejoin}
          className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg glass-btn-primary px-3 py-2 text-xs font-medium text-white transition"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Rejoin meeting
        </button>
      </div>
    </aside>
  );
}

function WaitingRoomScreen({
  waiting,
  isGuest = false,
  onAdmitted,
  onCancel,
}: {
  waiting: WaitingState;
  isGuest?: boolean;
  onAdmitted: (session: ActiveRoomSession) => void;
  onCancel: () => void;
}) {
  const [denied, setDenied] = useState<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let cancelled = false;

    void mintWsTicket(waiting.ticketToken, isGuest)
      .then((ticket) => {
        if (cancelled) return;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${window.location.host}/ws?ticket=${encodeURIComponent(ticket)}`);

        ws.onmessage = async (evt) => {
          try {
            const msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
            if (msg.type === 'ADMITTED') {
              const roomToken = String(msg.token);
              const session = await validateRoomSession(waiting.roomCode, roomToken, isGuest);
              onAdmitted({
                token: roomToken,
                participantId: session.participantId,
                room: session.room,
              });
            } else if (msg.type === 'DENIED') {
              setDenied(String(msg.reason || 'Host declined entry.'));
            }
          } catch {
            // ignore
          }
        };
      })
      .catch((err) => {
        if (!cancelled) {
          setDenied(err instanceof Error ? err.message : 'Unable to connect to waiting room.');
        }
      });

    return () => {
      cancelled = true;
      ws?.close();
    };
  }, [waiting, isGuest, onAdmitted]);

  return (
    <div className="flex-1 flex items-center justify-center p-6 bg-transparent">
      <div className="max-w-sm w-full rounded-2xl glass-panel p-6 text-center space-y-4">
        <div className="mx-auto h-10 w-10 rounded-lg glass-subpanel flex items-center justify-center">
          <Shield className="h-5 w-5 text-slate-900" />
        </div>
        <div>
          <h2 className="text-sm font-semibold text-slate-900">{waiting.roomTitle}</h2>
          <p className="text-xs font-mono text-slate-600 mt-0.5">{waiting.roomCode}</p>
        </div>
        <p className="text-xs text-slate-600 inline-flex flex-col items-center justify-center gap-2">
          {!denied && <LoaderOne size="sm" aria-hidden="true" />}
          <span className={denied ? 'text-rose-700 font-medium' : undefined}>
            {denied || 'Waiting for host admission...'}
          </span>
        </p>
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-1.5 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900 transition"
        >
          Back
        </button>
      </div>
    </div>
  );
}

function RoomRouteView({
  userEmail,
  userName,
  activeSession,
  onSessionReady,
  onClearSession,
  onLeftMeeting,
  onUserDisplayNameUpdated,
}: {
  userEmail: string;
  userName: string;
  activeSession: ActiveRoomSession | null;
  onSessionReady: (s: ActiveRoomSession) => void;
  onClearSession: (code: string) => void;
  onLeftMeeting: (meeting: RecentMeetingInfo) => void;
  onUserDisplayNameUpdated: (nextName: string) => void;
}) {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const cleanCode = code.toUpperCase();

  const [waiting, setWaiting] = useState<WaitingState | null>(null);
  const [needsPasscode, setNeedsPasscode] = useState(false);
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submittingPasscode, setSubmittingPasscode] = useState(false);
  const [joinedRoomCode, setJoinedRoomCode] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      if (activeSession && activeSession.room.code.toUpperCase() === cleanCode) {
        setLoading(false);
        return;
      }

      const savedToken = sessionStorage.getItem(getRoomTokenKey(cleanCode));
      const savedIsGuest = sessionStorage.getItem(getGuestFlagKey(cleanCode)) === '1';
      if (savedToken && savedIsGuest) {
        sessionStorage.removeItem(getRoomTokenKey(cleanCode));
        sessionStorage.removeItem(getGuestFlagKey(cleanCode));
      } else if (savedToken) {
        try {
          const valid = await validateRoomSession(cleanCode, savedToken);
          if (!cancelled) {
            onSessionReady({
              token: savedToken,
              participantId: valid.participantId,
              room: valid.room,
            });
            setLoading(false);
            return;
          }
        } catch {
          sessionStorage.removeItem(getRoomTokenKey(cleanCode));
        }
      }

      try {
        const res = await joinMeetingRoom({ code: cleanCode });
        if (cancelled) return;
        if (res.status === 'WAITING') {
          setWaiting({
            ticketToken: res.ticketToken,
            roomTitle: res.roomMeta.title,
            roomCode: res.roomMeta.code,
            agenda: res.roomMeta.agenda,
          });
        } else {
          onSessionReady({
            token: res.token,
            participantId: res.participantId,
            room: res.room,
          });
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Unable to enter room';
        if (msg.toLowerCase().includes('passcode')) {
          setNeedsPasscode(true);
        } else {
          setError(msg);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void init();
    return () => {
      cancelled = true;
    };
  }, [cleanCode, activeSession, onSessionReady]);

  const submitPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmittingPasscode(true);
    try {
      const res = await joinMeetingRoom({ code: cleanCode, passcode });
      if (res.status === 'WAITING') {
        setNeedsPasscode(false);
        setWaiting({
          ticketToken: res.ticketToken,
          roomTitle: res.roomMeta.title,
          roomCode: res.roomMeta.code,
          agenda: res.roomMeta.agenda,
        });
      } else {
        setNeedsPasscode(false);
        onSessionReady({
          token: res.token,
          participantId: res.participantId,
          room: res.room,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid passcode');
    } finally {
      setSubmittingPasscode(false);
    }
  };

  if (loading) {
    return (
      <div
        className="flex-1 flex items-center justify-center p-6"
        role="status"
        aria-label="Loading meeting"
      >
        <LoaderOne aria-hidden="true" />
      </div>
    );
  }

  if (waiting) {
    return (
      <WaitingRoomScreen
        waiting={waiting}
        onAdmitted={(session) => {
          setWaiting(null);
          onSessionReady(session);
        }}
        onCancel={() => navigate('/history')}
      />
    );
  }

  if (needsPasscode) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <form
          onSubmit={submitPasscode}
          className="max-w-xs w-full rounded-2xl glass-panel p-6 space-y-4"
        >
          <h2 className="text-sm font-semibold text-slate-900">Enter passcode for {cleanCode}</h2>
          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
          <input
            type="password"
            required
            placeholder="Passcode"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={submittingPasscode}
            className="w-full py-2 rounded-lg glass-btn-primary disabled:opacity-55 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition"
          >
            {submittingPasscode && <LoadingSpinner className="h-3.5 w-3.5" />}
            <span>{submittingPasscode ? 'Joining...' : 'Join'}</span>
          </button>
        </form>
      </div>
    );
  }

  if (error || !activeSession || activeSession.room.code.toUpperCase() !== cleanCode) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-2xl glass-panel p-6 text-center space-y-4">
          <div className="text-sm font-semibold text-slate-900">Unable to join room</div>
          <p className="text-xs text-slate-600">{error || 'Session unavailable.'}</p>
          <button
            type="button"
            onClick={() => navigate('/history')}
            className="px-4 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium transition"
          >
            Back to history
          </button>
        </div>
      </div>
    );
  }

  if (joinedRoomCode !== cleanCode) {
    return (
      <PreJoinPage
        room={activeSession.room}
        participantId={activeSession.participantId}
        roomToken={activeSession.token}
        userEmail={userEmail}
        userName={userName}
        onRoomUpdated={(updatedRoom) => {
          onSessionReady({
            ...activeSession,
            room: updatedRoom,
          });
        }}
        onDisplayNameUpdated={onUserDisplayNameUpdated}
        onJoinNow={() => setJoinedRoomCode(cleanCode)}
        onCancel={() => {
          setJoinedRoomCode(null);
          onClearSession(cleanCode);
          navigate('/');
        }}
      />
    );
  }

  return (
    <ErrorBoundary
      label="Meeting room"
      onReset={() => {
        setJoinedRoomCode(cleanCode);
      }}
    >
      <MeetingRoom
        token={activeSession.token}
        initialParticipantId={activeSession.participantId}
        initialRoom={activeSession.room}
        onLeaveRoom={() => {
          setJoinedRoomCode(null);
          onLeftMeeting({
            code: activeSession.room.code,
            title: activeSession.room.title,
            leftAt: Date.now(),
          });
          onClearSession(cleanCode);
          navigate('/');
        }}
      />
    </ErrorBoundary>
  );
}

function GuestRoomRouteView() {
  const { code = '' } = useParams();
  const cleanCode = code.toUpperCase();

  const [roomInfo, setRoomInfo] = useState<GuestRoomInfo | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(true);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [session, setSession] = useState<ActiveRoomSession | null>(null);
  const [waiting, setWaiting] = useState<WaitingState | null>(null);
  const [joinedRoomCode, setJoinedRoomCode] = useState<string | null>(null);
  const [leftRoomTitle, setLeftRoomTitle] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadingInfo(true);
    setInfoError(null);

    const bootstrap = async () => {
      const savedToken = sessionStorage.getItem(getRoomTokenKey(cleanCode));
      const savedIsGuest = sessionStorage.getItem(getGuestFlagKey(cleanCode)) === '1';
      if (savedToken && savedIsGuest) {
        try {
          const valid = await validateRoomSession(cleanCode, savedToken, true);
          if (!cancelled) {
            setSession({
              token: savedToken,
              participantId: valid.participantId,
              room: valid.room,
            });
            setLoadingInfo(false);
            return;
          }
        } catch {
          sessionStorage.removeItem(getRoomTokenKey(cleanCode));
          sessionStorage.removeItem(getGuestFlagKey(cleanCode));
        }
      }

      try {
        const info = await fetchGuestRoomInfo(cleanCode);
        if (!cancelled) {
          setRoomInfo(info);
        }
      } catch (err) {
        if (!cancelled) {
          setInfoError(err instanceof Error ? err.message : 'Meeting room not found.');
        }
      } finally {
        if (!cancelled) setLoadingInfo(false);
      }
    };

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [cleanCode]);

  const persistGuestSession = useCallback((next: ActiveRoomSession) => {
    sessionStorage.setItem(getRoomTokenKey(next.room.code), next.token);
    sessionStorage.setItem(getGuestFlagKey(next.room.code), '1');
    setSession(next);
    setLeftRoomTitle(null);
  }, []);

  const clearGuestSession = useCallback((roomCode: string) => {
    sessionStorage.removeItem(getRoomTokenKey(roomCode));
    sessionStorage.removeItem(getGuestFlagKey(roomCode));
    setSession(null);
    setJoinedRoomCode(null);
  }, []);

  const handleGuestJoined = useCallback(
    (result: GuestJoinResult) => {
      if (result.status === 'WAITING') {
        setWaiting({
          ticketToken: result.ticketToken,
          roomTitle: result.roomMeta.title,
          roomCode: result.roomMeta.code,
          agenda: result.roomMeta.agenda,
        });
        return;
      }
      persistGuestSession({
        token: result.token,
        participantId: result.participantId,
        room: result.room,
      });
    },
    [persistGuestSession]
  );

  if (waiting) {
    return (
      <div className="min-h-screen flex flex-col">
        <WaitingRoomScreen
          waiting={waiting}
          isGuest
          onAdmitted={(admitted) => {
            setWaiting(null);
            persistGuestSession(admitted);
          }}
          onCancel={() => setWaiting(null)}
        />
      </div>
    );
  }

  if (session && session.room.code.toUpperCase() === cleanCode) {
    const guestName =
      session.room.participants.find((p) => p.id === session.participantId)?.name || 'Guest';

    if (joinedRoomCode !== cleanCode) {
      return (
        <div className="min-h-screen flex flex-col">
          <PreJoinPage
            room={session.room}
            participantId={session.participantId}
            roomToken={session.token}
            userEmail=""
            userName={guestName}
            isGuest
            onRoomUpdated={(updatedRoom) =>
              setSession((prev) => (prev ? { ...prev, room: updatedRoom } : prev))
            }
            onDisplayNameUpdated={() => {}}
            onJoinNow={() => setJoinedRoomCode(cleanCode)}
            onCancel={() => clearGuestSession(cleanCode)}
          />
        </div>
      );
    }

    return (
      <div className="h-screen flex flex-col min-w-0 min-h-0">
        <ErrorBoundary
          label="Meeting room"
          onReset={() => setJoinedRoomCode(cleanCode)}
        >
          <MeetingRoom
            token={session.token}
            initialParticipantId={session.participantId}
            initialRoom={session.room}
            isGuest
            onLeaveRoom={() => {
              const title = session.room.title;
              clearGuestSession(cleanCode);
              setLeftRoomTitle(title);
            }}
          />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <GuestJoinPage
      code={cleanCode}
      roomInfo={roomInfo}
      loadingInfo={loadingInfo}
      infoError={infoError}
      leftRoomTitle={leftRoomTitle}
      onDismissLeft={() => setLeftRoomTitle(null)}
      onJoined={handleGuestJoined}
    />
  );
}

function AuthenticatedShell({
  user,
  onSignOut,
  onAccountDeleted,
  onUserDisplayNameUpdated,
}: {
  user: AuthUser;
  onSignOut: () => void;
  onAccountDeleted: () => void;
  onUserDisplayNameUpdated: (nextName: string) => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [activeSession, setActiveSession] = useState<ActiveRoomSession | null>(null);
  const [waiting, setWaiting] = useState<WaitingState | null>(null);
  const [recentMeeting, setRecentMeeting] = useState<RecentMeetingInfo | null>(
    () => loadRecentLeftMeeting()
  );
  const [startingMeeting, setStartingMeeting] = useState(false);

  const inRoom = location.pathname.startsWith('/room/');
  const hideNavigation = inRoom || Boolean(waiting) || startingMeeting;
  const [sidebarOpen, setSidebarOpen] = useState(() => !hideNavigation);

  useEffect(() => {
    setSidebarOpen(!hideNavigation);
  }, [hideNavigation]);

  const handleSessionReady = useCallback((session: ActiveRoomSession) => {
    sessionStorage.setItem(getRoomTokenKey(session.room.code), session.token);
    sessionStorage.removeItem(getGuestFlagKey(session.room.code));
    setActiveSession(session);
    setRecentMeeting(null);
    persistRecentLeftMeeting(null);
  }, []);

  const handleEnteredFromLobby = useCallback((session: ActiveRoomSession) => {
    handleSessionReady(session);
    navigate(`/room/${session.room.code}`);
  }, [handleSessionReady, navigate]);

  const handleClearSession = useCallback((code: string) => {
    sessionStorage.removeItem(getRoomTokenKey(code));
    setActiveSession(null);
  }, []);

  const handleLeftMeeting = useCallback((meeting: RecentMeetingInfo) => {
    setRecentMeeting(meeting);
    persistRecentLeftMeeting(meeting);
  }, []);

  const handleRejoinRecentMeeting = () => {
    if (!recentMeeting) return;
    const code = recentMeeting.code;
    setRecentMeeting(null);
    persistRecentLeftMeeting(null);
    navigate(`/room/${code}`);
  };

  const handleDismissRecentMeeting = () => {
    setRecentMeeting(null);
    persistRecentLeftMeeting(null);
  };

  return (
    <SidebarProvider open={sidebarOpen} onOpenChange={setSidebarOpen}>
      {!hideNavigation && (
        <AppSidebar
          user={user}
          onSignOut={onSignOut}
        />
      )}
      <SidebarInset>
        {!hideNavigation && (
          <div className="no-print absolute top-2.5 left-3 z-30 md:hidden">
            <SidebarTrigger className="h-9 w-9 rounded-lg glass-btn-secondary text-slate-800 hover:text-slate-950" />
          </div>
        )}

        {startingMeeting && (
          <div
            className="flex-1 flex items-center justify-center p-6"
            role="status"
            aria-label="Starting meeting"
          >
            <LoaderOne aria-hidden="true" />
          </div>
        )}

        {!inRoom && !startingMeeting && recentMeeting && (
          <RecentMeetingRejoinPopup
            meeting={recentMeeting}
            onRejoin={handleRejoinRecentMeeting}
            onDismiss={handleDismissRecentMeeting}
          />
        )}

        <div
          className={
            startingMeeting
              ? 'hidden'
              : 'flex-1 flex flex-col min-w-0 min-h-0'
          }
        >
          {waiting ? (
            <WaitingRoomScreen
              waiting={waiting}
              onAdmitted={(session) => {
                setWaiting(null);
                handleEnteredFromLobby(session);
              }}
              onCancel={() => setWaiting(null)}
            />
          ) : (
            <Routes>
              <Route
                path="/"
                element={
                  <HomePage
                    onEnteredRoom={handleEnteredFromLobby}
                    onWaitingRoom={(ticket) => setWaiting(ticket)}
                    onStartingMeetingChange={setStartingMeeting}
                  />
                }
              />
              <Route path="/meetings" element={<Navigate to="/history" replace />} />
              <Route path="/files" element={<Navigate to="/history" replace />} />
              <Route path="/presets" element={<Navigate to="/system" replace />} />
              <Route path="/history" element={<HistoryPage />} />
              <Route
                path="/system"
                element={
                  <SystemPage
                    userEmail={user.email}
                    onAccountDeleted={onAccountDeleted}
                    onEnteredRoom={handleEnteredFromLobby}
                  />
                }
              />
              <Route path="/architecture" element={<ArchitecturePage />} />
              <Route path="/settings" element={<Navigate to="/system" replace />} />
              <Route
                path="/room/:code"
                element={
                  <RoomRouteView
                    userEmail={user.email}
                    userName={user.name}
                    activeSession={activeSession}
                    onSessionReady={handleSessionReady}
                    onClearSession={handleClearSession}
                    onLeftMeeting={handleLeftMeeting}
                    onUserDisplayNameUpdated={onUserDisplayNameUpdated}
                  />
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          )}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}

function detectInitialRecoveryMode(): boolean {
  if (typeof window === 'undefined') return false;
  const path = window.location.pathname;
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  if (path === '/reset-password' && (hash.includes('access_token=') || search.includes('code='))) {
    return true;
  }
  return hash.includes('type=recovery') || search.includes('type=recovery');
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [passwordRecovery, setPasswordRecovery] = useState<boolean>(() =>
    detectInitialRecoveryMode()
  );

  useEffect(() => {
    const syncUser = async (isInitial: boolean) => {
      try {
        const u = await fetchCurrentUser();
        if (u) {
          saveAudioPreferences({
            defaultMicDeviceId: u.defaultMicDeviceId ?? '',
            joinMuted: u.joinMuted ?? true,
            pushToTalk: u.pushToTalk ?? true,
          });
          setUser((prev) => {
            if (
              prev &&
              prev.id === u.id &&
              prev.email === u.email &&
              prev.name === u.name &&
              (prev.defaultMicDeviceId ?? '') === (u.defaultMicDeviceId ?? '') &&
              Boolean(prev.joinMuted) === Boolean(u.joinMuted) &&
              Boolean(prev.pushToTalk) === Boolean(u.pushToTalk)
            ) {
              return prev;
            }
            return u;
          });
        } else if (isInitial) {
          setUser(null);
        }
      } catch {
        // Keep current signed-in user during transient background refresh errors.
        if (isInitial) setUser(null);
      } finally {
        if (isInitial) setCheckingAuth(false);
      }
    };

    void syncUser(true);

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecovery(true);
        void syncUser(false);
      } else if (event === 'SIGNED_OUT') {
        setUser(null);
        setPasswordRecovery(false);
      } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        void syncUser(false);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const handleSignOut = () => {
    void signOutUser();
    sessionStorage.clear();
    setPasswordRecovery(false);
    setUser(null);
  };

  const handleAccountDeleted = () => {
    void signOutUser();
    try {
      localStorage.removeItem('voxboard_audio_prefs');
      sessionStorage.clear();
    } catch {
      // ignore storage cleanup errors
    }
    setPasswordRecovery(false);
    setUser(null);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-transparent flex items-center justify-center p-6">
        <LoadingCard
          label="Loading VoxBoard..."
          description="Checking your session"
        />
      </div>
    );
  }

  return (
    <BrowserRouter>
      {!user || passwordRecovery ? (
        <Routes>
          <Route
            path="/room/:code"
            element={<GuestRoomRouteView />}
          />
          <Route
            path="/login"
            element={
              <AuthPage
                initialMode="login"
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
              />
            }
          />
          <Route
            path="/signup"
            element={
              <AuthPage
                initialMode="register"
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
              />
            }
          />
          <Route
            path="/verify-email"
            element={
              <AuthPage
                initialMode="verify-signup"
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
              />
            }
          />
          <Route
            path="/forgot-password"
            element={
              <AuthPage
                initialMode="forgot-password"
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
              />
            }
          />
          <Route
            path="/reset-password"
            element={
              <AuthPage
                initialMode="reset-password"
                hasRecoverySession={passwordRecovery || Boolean(user)}
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
                onRecoveryComplete={(nextUser) => {
                  setPasswordRecovery(false);
                  setUser(nextUser);
                }}
              />
            }
          />
          <Route
            path="/auth/confirm"
            element={
              <AuthPage
                initialMode="confirm-link"
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
              />
            }
          />
          <Route
            path="*"
            element={
              <AuthPage
                initialMode={passwordRecovery ? 'reset-password' : 'login'}
                hasRecoverySession={passwordRecovery || Boolean(user)}
                onAuthenticated={setUser}
                onRecoveryModeChange={setPasswordRecovery}
                onRecoveryComplete={(nextUser) => {
                  setPasswordRecovery(false);
                  setUser(nextUser);
                }}
              />
            }
          />
        </Routes>
      ) : (
        <AuthenticatedShell
          user={user}
          onSignOut={handleSignOut}
          onAccountDeleted={handleAccountDeleted}
          onUserDisplayNameUpdated={(nextName) =>
            setUser((prev) => (prev ? { ...prev, name: nextName } : prev))
          }
        />
      )}
    </BrowserRouter>
  );
}

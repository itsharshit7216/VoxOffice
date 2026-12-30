import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Check, Mail, Search, UserPlus, X } from 'lucide-react';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { type ContactSuggestion, fetchContacts } from '@/services/api';

const RECENT_INVITEES_KEY = 'voxboard_recent_invitees';
const AVATAR_PALETTE = ['#0284c7', '#be185d', '#4f46e5', '#0f766e', '#7c3aed', '#b45309'];

function avatarColorForEmail(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i += 1) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function loadSavedInvitees(): ContactSuggestion[] {
  try {
    const raw = localStorage.getItem(RECENT_INVITEES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is ContactSuggestion => Boolean(item && typeof item.email === 'string'))
      .map((item) => ({
        email: item.email.trim().toLowerCase(),
        name: item.name || item.email.trim().toLowerCase(),
        color: item.color || avatarColorForEmail(item.email),
      }));
  } catch {
    return [];
  }
}

function persistInvitees(entries: ContactSuggestion[]): void {
  try {
    const existing = loadSavedInvitees();
    const merged = new Map<string, ContactSuggestion>();
    for (const item of [...entries, ...existing]) {
      merged.set(item.email.toLowerCase(), item);
    }
    localStorage.setItem(RECENT_INVITEES_KEY, JSON.stringify(Array.from(merged.values()).slice(0, 30)));
  } catch {
    // Ignore storage errors
  }
}

interface AddPeopleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roomCode: string;
  meetingTitle?: string;
  meetingUrl: string;
  hostEmail: string;
}

export function AddPeopleDialog({
  open,
  onOpenChange,
  roomCode,
  meetingTitle,
  meetingUrl,
  hostEmail,
}: AddPeopleDialogProps) {
  const [query, setQuery] = useState('');
  const [contacts, setContacts] = useState<ContactSuggestion[]>(loadSavedInvitees);
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [contactsRefreshKey, setContactsRefreshKey] = useState(0);
  const [selected, setSelected] = useState<ContactSuggestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setContactsError(null);
    setLoadingContacts(true);
    let cancelled = false;
    void fetchContacts()
      .then((serverContacts) => {
        if (cancelled) return;
        const map = new Map<string, ContactSuggestion>();
        for (const c of [...serverContacts, ...loadSavedInvitees()]) {
          const em = c.email.toLowerCase();
          if (em === hostEmail.toLowerCase()) continue;
          if (!map.has(em)) map.set(em, c);
        }
        setContacts(Array.from(map.values()));
      })
      .catch(() => {
        if (!cancelled) {
          setContactsError('Could not load past collaborators.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingContacts(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, hostEmail, contactsRefreshKey]);

  const trimmedQuery = query.trim().toLowerCase();

  const filteredSuggestions = useMemo(() => {
    if (!trimmedQuery) return contacts;
    return contacts.filter(
      (c) => c.email.includes(trimmedQuery) || c.name.toLowerCase().includes(trimmedQuery)
    );
  }, [contacts, trimmedQuery]);

  const draftValid = isValidEmail(trimmedQuery);
  const showCustomAddRow =
    draftValid && !contacts.some((c) => c.email.toLowerCase() === trimmedQuery);

  const selectedSet = useMemo(() => new Set(selected.map((s) => s.email)), [selected]);

  const toggleContact = (person: ContactSuggestion) => {
    setError(null);
    setSelected((prev) =>
      prev.some((p) => p.email === person.email)
        ? prev.filter((p) => p.email !== person.email)
        : [...prev, person]
    );
  };

  const addDraftAsContact = () => {
    setError(null);
    if (!trimmedQuery) return;
    if (!isValidEmail(trimmedQuery)) {
      setError('Enter a valid email address.');
      return;
    }
    const person: ContactSuggestion = {
      email: trimmedQuery,
      name: trimmedQuery,
      color: avatarColorForEmail(trimmedQuery),
    };
    if (!selectedSet.has(person.email)) {
      setSelected((prev) => [...prev, person]);
    }
    if (!contacts.some((c) => c.email === person.email)) {
      setContacts((prev) => [person, ...prev]);
    }
    persistInvitees([person]);
    setQuery('');
  };

  const effectiveRecipients = useMemo(() => {
    const map = new Map<string, ContactSuggestion>();
    for (const s of selected) map.set(s.email, s);
    if (draftValid && !map.has(trimmedQuery)) {
      map.set(trimmedQuery, {
        email: trimmedQuery,
        name: trimmedQuery,
        color: avatarColorForEmail(trimmedQuery),
      });
    }
    return Array.from(map.values());
  }, [selected, draftValid, trimmedQuery]);

  const recipientsCsv = effectiveRecipients.map((r) => r.email).join(',');
  const subject = meetingTitle?.trim()
    ? `Join ${meetingTitle.trim()} on VoxBoard (${roomCode})`
    : `Join VoxBoard Meeting (${roomCode})`;
  const body = `Hi,\n\nJoin my VoxBoard meeting${
    meetingTitle?.trim() ? ` (${meetingTitle.trim()})` : ''
  }:\n${meetingUrl}\n\nRoom code: ${roomCode}\nHost: ${hostEmail}`;
  const mailtoHref = `mailto:${encodeURIComponent(recipientsCsv).replace(/%2C/g, ',')}?subject=${encodeURIComponent(
    subject
  )}&body=${encodeURIComponent(body)}`;
  const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(
    recipientsCsv
  )}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  const handleBeforeSend = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (effectiveRecipients.length === 0) {
      e.preventDefault();
      setError('Select a contact or enter a valid email address.');
      return;
    }
    persistInvitees(effectiveRecipients);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-[440px] gap-0 overflow-hidden rounded-2xl glass-menu p-0 text-slate-900"
      >
        {/* Top Header */}
        <div className="flex items-center justify-between px-5 pt-4 pb-2">
          <DialogTitle className="text-[19px] font-medium text-slate-900">Add people</DialogTitle>
          <DialogClose
            aria-label="Close Add people"
            className="rounded-full p-1.5 text-slate-600 hover:bg-white/25 hover:text-slate-950 transition"
          >
            <X className="h-4 w-4" />
          </DialogClose>
        </div>

        {/* Invite Tab Bar */}
        <div className="border-b border-white/30 flex justify-center">
          <div className="inline-flex items-center gap-2 border-b-2 border-[#7c5dfa] px-5 pb-2.5 pt-1 text-xs font-semibold text-slate-900">
            <Mail className="h-3.5 w-3.5 text-[#7c5dfa]" />
            <span>Invite</span>
          </div>
        </div>

        {/* Selected Chips + Search/Email Input */}
        <div className="border-b border-white/30 px-5 py-3 space-y-2">
          {selected.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {selected.map((person) => (
                <span
                  key={person.email}
                  className="inline-flex items-center gap-1.5 rounded-full glass-subpanel pl-1.5 pr-2 py-0.5 text-xs text-slate-900"
                >
                  <span
                    className="h-4 w-4 rounded-full flex items-center justify-center text-[10px] font-semibold text-white"
                    style={{ backgroundColor: person.color }}
                  >
                    {(person.name[0] || person.email[0]).toUpperCase()}
                  </span>
                  <span className="max-w-[180px] truncate">{person.email}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${person.email}`}
                    onClick={() => toggleContact(person)}
                    className="text-slate-600 hover:text-slate-950"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <input
            id="add-people-input"
            type="text"
            autoFocus
            placeholder="Enter name or email"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addDraftAsContact();
              }
            }}
            className="w-full rounded-lg glass-input px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 transition"
          />
          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
        </div>

        {/* Suggestions List */}
        <div className="max-h-64 overflow-y-auto py-1">
          <div className="px-5 pt-2.5 pb-1.5 flex items-center justify-between text-xs font-medium text-slate-600">
            <span>Suggestions</span>
            {loadingContacts && filteredSuggestions.length > 0 && (
              <span className="text-[11px] text-slate-500">Syncing...</span>
            )}
          </div>

          {contactsError && (
            <div className="mx-5 mb-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-800 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-700" />
                {contactsError}
              </span>
              <button
                type="button"
                onClick={() => setContactsRefreshKey((k) => k + 1)}
                className="font-semibold text-rose-700 hover:text-rose-950 shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {showCustomAddRow && (
            <button
              type="button"
              onClick={addDraftAsContact}
              className="w-full px-5 py-2.5 flex items-center gap-3.5 hover:bg-white/25 transition text-left"
            >
              <div className="h-9 w-9 rounded-full glass-subpanel flex items-center justify-center shrink-0 text-slate-800">
                <UserPlus className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-slate-900 truncate">
                  Add {trimmedQuery}
                </div>
                <div className="text-xs text-slate-600 truncate">Invite external participant</div>
              </div>
              <span className="h-[18px] w-[18px] rounded-[3px] border border-white/50 shrink-0" />
            </button>
          )}

          {loadingContacts && filteredSuggestions.length === 0 && !showCustomAddRow ? (
            <div className="px-5 py-2 space-y-2.5" aria-busy="true" aria-label="Loading contacts">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="flex items-center gap-3.5 py-1">
                  <Skeleton className="h-9 w-9 rounded-full shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3 w-44" />
                  </div>
                </div>
              ))}
            </div>
          ) : filteredSuggestions.length === 0 && !showCustomAddRow ? (
            <EmptyState
              compact
              icon={trimmedQuery ? Search : Mail}
              title={trimmedQuery ? 'No matching contacts' : 'No past collaborators yet'}
              description={
                trimmedQuery
                  ? 'Type a full valid email address and press Enter to invite them.'
                  : 'Enter an email above to invite participants. Past collaborators will appear here.'
              }
            />
          ) : (
            filteredSuggestions.map((person) => {
              const checked = selectedSet.has(person.email);
              const initial = (person.name[0] || person.email[0] || '?').toUpperCase();
              return (
                <button
                  key={person.email}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  onClick={() => toggleContact(person)}
                  className="w-full px-5 py-2.5 flex items-center gap-3.5 hover:bg-white/25 transition text-left"
                >
                  <div
                    className="h-9 w-9 rounded-full flex items-center justify-center text-sm font-medium text-white shrink-0 shadow-sm"
                    style={{ backgroundColor: person.color }}
                  >
                    {initial}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-900 truncate">{person.name}</div>
                    <div className="text-xs text-slate-600 truncate">{person.email}</div>
                  </div>
                  <span
                    className={`h-[18px] w-[18px] rounded-[3px] border flex items-center justify-center shrink-0 transition ${
                      checked
                        ? 'bg-[#7c5dfa] border-[#7c5dfa] text-white'
                        : 'border-white/50 bg-white/10'
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 stroke-[3]" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Actions */}
        <div className="border-t border-white/30 bg-white/[0.04] px-5 py-3 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(meetingUrl);
              setCopiedLink(true);
              window.setTimeout(() => setCopiedLink(false), 1800);
            }}
            className="text-xs font-medium text-slate-700 hover:text-slate-950 transition"
          >
            {copiedLink ? 'Link copied!' : 'Copy link'}
          </button>

          <div className="flex items-center gap-2">
            <a
              href={gmailUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleBeforeSend}
              className="inline-flex h-8 items-center justify-center rounded-md glass-btn-secondary px-3 text-xs font-medium text-slate-900 transition"
            >
              Open Gmail
            </a>
            <a
              href={mailtoHref}
              onClick={handleBeforeSend}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md glass-btn-primary px-3.5 text-xs font-medium text-white transition"
            >
              <Mail className="h-3.5 w-3.5" />
              <span>Send email</span>
            </a>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

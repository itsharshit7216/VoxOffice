import { useEffect, useRef, useState } from 'react';
import { BookmarkCheck, MessageSquare, Send } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import type { RoomRealtimeClient } from '@/services/roomClient';
import type { ChatMessage, Participant } from '@/types';

interface ChatPanelProps {
  client: RoomRealtimeClient;
  messages: ChatMessage[];
  self: Participant;
}

export function ChatPanel({ client, messages, self }: ChatPanelProps) {
  const [text, setText] = useState('');
  const [markDecision, setMarkDecision] = useState(false);
  const [filter, setFilter] = useState<'all' | 'decisions'>('all');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const canMarkDecisions = self.role !== 'VIEWER';
  const isController = self.role === 'HOST' || self.role === 'CO_HOST';

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, filter]);

  const visibleMessages =
    filter === 'decisions' ? messages.filter((m) => m.isDecision) : messages;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    client.sendChat(text.trim(), markDecision && canMarkDecisions);
    setText('');
    setMarkDecision(false);
  };

  return (
    <div className="flex flex-col h-full">
      <div className="p-2.5 border-b border-white/30 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`flex-1 py-1 rounded-lg text-xs font-medium transition ${
            filter === 'all'
              ? 'glass-btn-primary text-white'
              : 'text-slate-700 hover:text-slate-950 hover:bg-white/25'
          }`}
        >
          All ({messages.length})
        </button>
        <button
          type="button"
          onClick={() => setFilter('decisions')}
          className={`flex-1 py-1 rounded-lg text-xs font-medium flex items-center justify-center gap-1 transition ${
            filter === 'decisions'
              ? 'glass-btn-primary text-white'
              : 'text-slate-700 hover:text-slate-950 hover:bg-white/25'
          }`}
        >
          <BookmarkCheck className="h-3 w-3" />
          Decisions ({messages.filter((m) => m.isDecision).length})
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {visibleMessages.length === 0 ? (
          <EmptyState
            compact
            icon={filter === 'decisions' ? BookmarkCheck : MessageSquare}
            title={filter === 'decisions' ? 'No decisions pinned' : 'No messages yet'}
            description={
              filter === 'decisions'
                ? 'Mark a message as a decision or pin an existing chat message.'
                : 'Start the conversation with your team below.'
            }
            action={
              filter === 'decisions' ? (
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className="px-3 py-1 rounded-lg glass-btn-secondary text-[11px] font-medium text-slate-900 transition"
                >
                  Show all messages
                </button>
              ) : undefined
            }
          />
        ) : (
          visibleMessages.map((m) => (
            <div
              key={m.id}
              className={`rounded-xl border p-2.5 text-xs ${
                m.isDecision
                  ? 'border-emerald-500/40 bg-emerald-500/12 backdrop-blur-md'
                  : 'glass-subpanel'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="font-semibold text-slate-900 truncate">{m.senderName}</span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {m.isDecision && (
                    <span className="text-[10px] font-semibold text-emerald-700">DECISION</span>
                  )}
                  {isController && (
                    <button
                      type="button"
                      onClick={() => client.toggleChatDecision(m.id, !m.isDecision)}
                      className="text-[10px] text-slate-600 hover:text-slate-950 font-medium transition"
                    >
                      {m.isDecision ? 'Unpin' : 'Pin'}
                    </button>
                  )}
                </div>
              </div>
              <p className="text-slate-800 whitespace-pre-wrap leading-relaxed">{m.content}</p>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSubmit} className="p-3 border-t border-white/30 space-y-2">
        {canMarkDecisions && (
          <label className="flex items-center gap-2 text-[11px] font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={markDecision}
              onChange={(e) => setMarkDecision(e.target.checked)}
              className="h-3.5 w-3.5 accent-[#7c5dfa] rounded"
            />
            Mark as decision
          </label>
        )}
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Message..."
            className="flex-1 rounded-lg glass-input px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-500 transition"
          />
          <button
            type="submit"
            disabled={!text.trim()}
            className="p-2 rounded-lg glass-btn-primary disabled:opacity-45 text-white transition"
            title="Send"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </form>
    </div>
  );
}

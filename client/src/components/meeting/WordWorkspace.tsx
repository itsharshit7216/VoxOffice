import { useCallback, useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import Link from '@tiptap/extension-link';
import TextAlign from '@tiptap/extension-text-align';
import { TableKit } from '@tiptap/extension-table';
import * as Y from 'yjs';
import { LoadingCard } from '@/components/ui/empty-state';
import { importDocxFile } from '@/services/api';
import { base64ToBytes, type RoomRealtimeClient } from '@/services/roomClient';
import type { Participant, PendingFileChangeMeta, SharedFileEditSettings } from '@/types';
import {
  DocPageBreak,
  DocSubscript,
  DocSuperscript,
  DocTableCellFormatting,
  DocTextStyle,
} from './docFormattingExtensions';
import { PendingChangesBanner } from './PendingChangesBanner';
import { type WordPageOptions, WordRibbon } from './WordRibbon';

interface WordWorkspaceProps {
  client: RoomRealtimeClient;
  roomCode: string;
  token: string;
  authToken?: string;
  selfId: string;
  selfName: string;
  selfColor: string;
  canEdit: boolean;
  canPropose: boolean;
  isController: boolean;
  controllerName?: string;
  commitVersion: number;
  resolvedSignal: number;
  undoCount: number;
  isDocLocked: boolean;
  restrictedReason?: string;
  isSharingFile?: boolean;
  shareSettings: SharedFileEditSettings;
  participants: Participant[];
  pendingChanges: PendingFileChangeMeta[];
  onShareWindow: () => void;
  onStopShareWindow: () => void;
  onUpdateShareSettings: (next: SharedFileEditSettings) => void;
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
  onProposeChange: (summary: string, updateBytes: Uint8Array, baseVersion: number) => void;
  onUndoLastCommit: () => void;
  activeFileTitle?: string;
  onOpenFiles?: () => void;
  canUseTools?: boolean;
  onNotice: (level: 'info' | 'warning' | 'error', message: string) => void;
}

export function WordWorkspace({
  client,
  roomCode,
  token,
  authToken,
  selfId,
  selfName,
  selfColor,
  canEdit,
  canPropose,
  isController,
  controllerName,
  commitVersion,
  resolvedSignal,
  undoCount,
  isDocLocked,
  restrictedReason,
  isSharingFile = false,
  shareSettings,
  participants,
  pendingChanges,
  onShareWindow,
  onStopShareWindow,
  onUpdateShareSettings,
  onReviewChange,
  onProposeChange,
  onUndoLastCommit,
  activeFileTitle,
  onOpenFiles,
  canUseTools = true,
  onNotice,
}: WordWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [docStats, setDocStats] = useState({ words: 0, chars: 0, paragraphs: 0, readMin: 1 });
  const [pageOpts, setPageOpts] = useState<WordPageOptions>({
    width: 'standard',
    margins: 'normal',
    columns: 1,
    theme: 'white',
    border: 'none',
    defaultFont: 'Inter',
    zoom: 100,
    showRuler: false,
    spellCheck: true,
    landscape: false,
  });
  const [draftState, setDraftState] = useState<{
    ydoc: Y.Doc;
    baseVector: Uint8Array;
    baseVersion: number;
  } | null>(null);
  const [draftSummary, setDraftSummary] = useState('');
  const [hasLocalChanges, setHasLocalChanges] = useState(false);
  const [hasRemoteUpdates, setHasRemoteUpdates] = useState(false);
  const hasLocalChangesRef = useRef(false);
  hasLocalChangesRef.current = hasLocalChanges;
  const pendingDestroyTimersRef = useRef<Map<Y.Doc, number>>(new Map());

  const createFreshLocalDraft = useCallback(() => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(client.docYdoc), 'seed');
    const baseVector = Y.encodeStateVector(client.docYdoc);
    setHasLocalChanges(false);
    setHasRemoteUpdates(false);
    setDraftSummary('');
    setDraftState({ ydoc, baseVector, baseVersion: commitVersion });
  }, [client.docYdoc, commitVersion]);

  // Automatically keep non-controllers (when approval is required) in a private local draft
  useEffect(() => {
    if (canPropose) {
      createFreshLocalDraft();
    } else {
      setDraftState(null);
      setHasLocalChanges(false);
      setHasRemoteUpdates(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canPropose, resolvedSignal]);

  useEffect(() => {
    if (!draftState) return;
    const localDoc = draftState.ydoc;
    // Cancel scheduled destroy on React StrictMode double-mount so local edits stay alive.
    const existingTimer = pendingDestroyTimersRef.current.get(localDoc);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      pendingDestroyTimersRef.current.delete(localDoc);
    }
    const onLocalUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === 'seed' || origin === 'remote-sync') return;
      const diff = Y.encodeStateAsUpdate(localDoc, draftState.baseVector);
      setHasLocalChanges(diff.byteLength > 2);
    };
    const onLiveUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === 'db-load') return;
      if (!hasLocalChangesRef.current) {
        // Keep clean local view synced with Controller in real time
        Y.applyUpdate(localDoc, Y.encodeStateAsUpdate(client.docYdoc), 'remote-sync');
      } else {
        setHasRemoteUpdates(true);
      }
    };
    localDoc.on('update', onLocalUpdate);
    client.docYdoc.on('update', onLiveUpdate);
    return () => {
      localDoc.off('update', onLocalUpdate);
      client.docYdoc.off('update', onLiveUpdate);
      const timer = window.setTimeout(() => {
        pendingDestroyTimersRef.current.delete(localDoc);
        localDoc.destroy();
      }, 0);
      pendingDestroyTimersRef.current.set(localDoc, timer);
    };
  }, [draftState, client.docYdoc]);

  const submitDraft = () => {
    if (!draftState) return;
    const diff = Y.encodeStateAsUpdate(draftState.ydoc, draftState.baseVector);
    if (diff.byteLength <= 2) {
      onNotice('warning', 'Make a local change before requesting permission.');
      return;
    }
    onProposeChange(
      draftSummary.trim() || 'Requested document edit',
      diff,
      draftState.baseVersion
    );
    setDraftSummary('');
  };

  const isLocalDraft = Boolean(canPropose && draftState);
  const activeYdoc = isLocalDraft ? draftState!.ydoc : client.docYdoc;
  const effectiveCanEdit = canEdit || isLocalDraft;

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          undoRedo: false,
        }),
        Highlight,
        DocTextStyle,
        DocSubscript,
        DocSuperscript,
        DocPageBreak,
        DocTableCellFormatting,
        Link.configure({
          openOnClick: false,
          autolink: true,
          HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
        }),
        Image.configure({ inline: false, allowBase64: true }),
        TextAlign.configure({
          types: ['heading', 'paragraph'],
          alignments: ['left', 'center', 'right', 'justify'],
        }),
        TableKit.configure({
          table: { resizable: true, cellMinWidth: 24 },
        }),
        Collaboration.configure({
          document: activeYdoc,
          field: 'default',
        }),
        ...(isLocalDraft
          ? []
          : [
              CollaborationCaret.configure({
                provider: client.docProvider,
                user: {
                  name: selfName,
                  color: selfColor,
                },
              }),
            ]),
      ],
      editable: effectiveCanEdit,
      onUpdate: ({ editor: ed }) => {
        if (ed.isDestroyed) return;
        const txt = ed.getText().trim();
        const words = txt ? txt.split(/\s+/).length : 0;
        const chars = ed.getText().length;
        const paragraphs = Math.max(1, ed.getText().split(/\n+/).filter((l) => l.trim()).length);
        setDocStats({ words, chars, paragraphs, readMin: Math.max(1, Math.ceil(words / 200)) });
      },
      onCreate: ({ editor: ed }) => {
        if (ed.isDestroyed) return;
        const txt = ed.getText().trim();
        const words = txt ? txt.split(/\s+/).length : 0;
        const chars = ed.getText().length;
        const paragraphs = Math.max(1, ed.getText().split(/\n+/).filter((l) => l.trim()).length);
        setDocStats({ words, chars, paragraphs, readMin: Math.max(1, Math.ceil(words / 200)) });
      },
    },
    [client, activeYdoc, isLocalDraft]
  );

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.setEditable(effectiveCanEdit);
  }, [editor, effectiveCanEdit]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || isLocalDraft) return;
    if (typeof editor.commands.updateUser !== 'function') return;
    editor.commands.updateUser({ name: selfName, color: selfColor });
  }, [editor, isLocalDraft, selfName, selfColor]);

  const MAX_DOCX_BYTES = 10 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

  const handleImportDocx = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_DOCX_BYTES) {
      onNotice('error', 'Document exceeds the 10 MB file size limit.');
      return;
    }
    setImporting(true);
    try {
      const res = await importDocxFile(roomCode, token, file);
      if (res.docUpdateBase64) {
        // Apply immediately so the uploader sees imported content even if WS lags or hits another instance.
        client.applyRemoteDocUpdate(base64ToBytes(res.docUpdateBase64));
      }
      onNotice(
        'info',
        `Saved "${res.fileTitle || file.name}" (${res.blocksCount} blocks) to Files. You are its Controller.`
      );
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Failed to import .docx');
    } finally {
      setImporting(false);
    }
  };

  const handleInsertImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editor || !canEdit) return;
    if (file.size > MAX_IMAGE_BYTES) {
      onNotice('warning', 'Embedded images must be 2 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = String(reader.result || '');
      if (src) editor.chain().focus().setImage({ src }).run();
    };
    reader.readAsDataURL(file);
  };

  if (!editor) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <LoadingCard
          label="Loading document editor..."
          description="Synchronizing collaborative content"
        />
      </div>
    );
  }

  const widthClass =
    pageOpts.width === 'narrow'
      ? 'max-w-2xl'
      : pageOpts.width === 'wide'
        ? 'max-w-6xl'
        : pageOpts.width === 'full'
          ? 'max-w-none'
          : 'max-w-4xl';
  const marginClass =
    pageOpts.margins === 'compact'
      ? 'px-5 sm:px-7 py-6'
      : pageOpts.margins === 'wide'
        ? 'px-10 sm:px-20 py-14'
        : 'px-6 sm:px-12 py-10';
  const paperBg =
    pageOpts.theme === 'warm'
      ? '#fffdf5'
      : pageOpts.theme === 'slate'
        ? '#f8fafc'
        : undefined;
  const paperBorder =
    pageOpts.border === 'accent'
      ? '2px solid rgba(124, 93, 250, 0.55)'
      : pageOpts.border === 'thin'
        ? '1px solid rgba(15, 23, 42, 0.25)'
        : undefined;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent">
      <input
        ref={imgInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleInsertImage}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept=".docx"
        className="hidden"
        onChange={handleImportDocx}
      />

      <WordRibbon
        editor={editor}
        effectiveCanEdit={effectiveCanEdit}
        canUseTools={canUseTools}
        isDocLocked={isDocLocked}
        isController={isController}
        controllerName={controllerName}
        isSharingFile={isSharingFile}
        undoCount={undoCount}
        importing={importing}
        activeFileTitle={activeFileTitle}
        stats={docStats}
        pendingChangesCount={pendingChanges.length}
        shareSettings={shareSettings}
        participants={participants}
        selfId={selfId}
        pendingChanges={pendingChanges}
        pageOpts={pageOpts}
        onChangePageOpts={(patch) => setPageOpts((prev) => ({ ...prev, ...patch }))}
        onOpenFiles={onOpenFiles}
        onTriggerImportDocx={() => fileInputRef.current?.click()}
        onTriggerInsertImage={() => imgInputRef.current?.click()}
        onUndoLastCommit={onUndoLastCommit}
        onShareWindow={onShareWindow}
        onStopShareWindow={onStopShareWindow}
        onUpdateShareSettings={onUpdateShareSettings}
        onReviewChange={onReviewChange}
        onNotice={onNotice}
      />

      <PendingChangesBanner
        isController={isController}
        canEdit={canEdit}
        canPropose={canPropose}
        isLocalDraft={isLocalDraft}
        hasLocalChanges={hasLocalChanges}
        hasRemoteUpdates={hasRemoteUpdates}
        draftSummary={draftSummary}
        onChangeDraftSummary={setDraftSummary}
        onRequestPermission={submitDraft}
        onDiscardDraft={createFreshLocalDraft}
        onSyncLatest={createFreshLocalDraft}
        pendingChanges={pendingChanges}
        onReviewChange={onReviewChange}
        lockedLabel={
          restrictedReason || (isDocLocked ? 'Word document locked by host.' : 'Read-only access.')
        }
        controllerName={controllerName}
        selfId={selfId}
      />

      {/* Optional Ruler */}
      {pageOpts.showRuler && (
        <div className="no-print border-b border-white/30 bg-white/15 px-6 py-1 flex justify-center">
          <div className={`${widthClass} w-full flex justify-between text-[9px] font-mono text-slate-600 select-none`}>
            {Array.from({ length: pageOpts.landscape ? 11 : 9 }).map((_, i) => (
              <span key={i} className="border-l border-slate-500/40 pl-1">
                {i}″
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Paper Container */}
      <div className="flex-1 overflow-auto px-4 sm:px-8 py-6 bg-transparent">
        <div
          spellCheck={pageOpts.spellCheck}
          style={{
            backgroundColor: paperBg,
            backgroundImage: paperBg ? 'none' : undefined,
            border: paperBorder,
            fontFamily: pageOpts.defaultFont,
            transform: pageOpts.zoom !== 100 ? `scale(${pageOpts.zoom / 100})` : undefined,
            transformOrigin: 'top center',
          }}
          className={`print-area ${widthClass} w-full min-w-0 mx-auto glass-panel rounded-2xl ${marginClass} min-h-[820px] vox-doc-editor ${
            pageOpts.columns === 2
              ? 'vox-doc-columns-2'
              : pageOpts.columns === 3
                ? 'vox-doc-columns-3'
                : ''
          }`}
        >
          <EditorContent editor={editor} />
        </div>
      </div>

      {/* Footer Status Bar */}
      <div className="no-print border-t glass-bar px-4 py-1.5 flex items-center justify-between text-[11px] text-slate-600">
        <span>
          {docStats.words} words · {docStats.chars} characters · {docStats.paragraphs} paragraphs
        </span>
        <span className="font-mono">
          {pageOpts.zoom}% · {pageOpts.landscape ? 'Landscape' : 'Portrait'} · {pageOpts.spellCheck ? 'Spell check on' : 'Spell check off'}
        </span>
      </div>
    </div>
  );
}

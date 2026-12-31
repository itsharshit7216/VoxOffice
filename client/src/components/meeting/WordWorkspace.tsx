import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import TextAlign from '@tiptap/extension-text-align';
import { TableKit } from '@tiptap/extension-table';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  FileUp,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  Printer,
  Quote,
  Redo2,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import * as Y from 'yjs';
import { LoadingCard, LoadingSpinner } from '@/components/ui/empty-state';
import { importDocxFile } from '@/services/api';
import type { RoomRealtimeClient } from '@/services/roomClient';
import type { Participant, PendingFileChangeMeta, SharedFileEditSettings } from '@/types';
import { PendingChangesBanner } from './PendingChangesBanner';
import { ShareFileButton } from './ShareFileButton';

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
  isSharer: boolean;
  isDocLocked: boolean;
  restrictedReason?: string;
  isSharingFile?: boolean;
  shareSettings: SharedFileEditSettings;
  participants: Participant[];
  pendingChanges: PendingFileChangeMeta[];
  onShareWindow: () => void;
  onStopShareWindow: () => void;
  onUpdateShareSettings: (next: SharedFileEditSettings) => void;
  onReviewChange: (changeId: string, decision: 'approve' | 'reject', alwaysAllow?: boolean) => void;
  onProposeChange: (summary: string, updateBytes: Uint8Array) => void;
  onNotice: (level: 'info' | 'warning' | 'error', message: string) => void;
}

function WordDraftEditor({
  draftYdoc,
  onWordCount,
}: {
  draftYdoc: Y.Doc;
  onWordCount: (count: number) => void;
}) {
  const draftEditor = useEditor(
    {
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        Highlight,
        Image.configure({ inline: false, allowBase64: true }),
        TextAlign.configure({ types: ['heading', 'paragraph'] }),
        TableKit.configure({ table: { resizable: true } }),
        Collaboration.configure({ document: draftYdoc, field: 'default' }),
      ],
      editable: true,
      onUpdate: ({ editor: ed }) => {
        const txt = ed.getText().trim();
        onWordCount(txt ? txt.split(/\s+/).length : 0);
      },
      onCreate: ({ editor: ed }) => {
        const txt = ed.getText().trim();
        onWordCount(txt ? txt.split(/\s+/).length : 0);
      },
    },
    [draftYdoc]
  );
  if (!draftEditor) return null;
  return <EditorContent editor={draftEditor} />;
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
  isSharer,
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
  onNotice,
}: WordWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [wordCount, setWordCount] = useState(0);
  const [draftState, setDraftState] = useState<{ ydoc: Y.Doc; baseVector: Uint8Array } | null>(null);
  const [draftSummary, setDraftSummary] = useState('');

  useEffect(() => {
    return () => {
      draftState?.ydoc.destroy();
    };
  }, [draftState]);

  const startDraft = () => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(client.docYdoc));
    const baseVector = Y.encodeStateVector(client.docYdoc);
    setDraftSummary('');
    setDraftState({ ydoc, baseVector });
  };

  const discardDraft = () => {
    setDraftState(null);
    setDraftSummary('');
  };

  const submitDraft = () => {
    if (!draftState) return;
    const diff = Y.encodeStateAsUpdate(draftState.ydoc, draftState.baseVector);
    if (diff.byteLength <= 2) {
      onNotice('warning', 'Make a change in your draft before submitting.');
      return;
    }
    onProposeChange(draftSummary.trim() || 'Proposed document edit', diff);
    setDraftState(null);
    setDraftSummary('');
  };

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          undoRedo: false,
        }),
        Highlight,
        Image.configure({ inline: false, allowBase64: true }),
        TextAlign.configure({
          types: ['heading', 'paragraph'],
        }),
        TableKit.configure({
          table: { resizable: true },
        }),
        Collaboration.configure({
          document: client.docYdoc,
          field: 'default',
        }),
        CollaborationCaret.configure({
          provider: client.docProvider,
          user: {
            name: selfName,
            color: selfColor,
          },
        }),
      ],
      editable: canEdit,
      onUpdate: ({ editor: ed }) => {
        const txt = ed.getText().trim();
        setWordCount(txt ? txt.split(/\s+/).length : 0);
      },
      onCreate: ({ editor: ed }) => {
        const txt = ed.getText().trim();
        setWordCount(txt ? txt.split(/\s+/).length : 0);
      },
    },
    [client]
  );

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(canEdit);
  }, [editor, canEdit]);

  useEffect(() => {
    if (!editor) return;
    editor.commands.updateUser({ name: selfName, color: selfColor });
  }, [editor, selfName, selfColor]);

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
      onNotice('info', `Imported ${file.name} (${res.blocksCount} blocks).`);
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

  const Btn = ({
    active,
    onClick,
    title,
    children,
  }: {
    active?: boolean;
    onClick: () => void;
    title: string;
    children: React.ReactNode;
  }) => (
    <button
      type="button"
      title={title}
      disabled={!canEdit}
      onClick={onClick}
      className={`p-1.5 rounded-md text-xs transition flex items-center gap-1 ${
        active
          ? 'glass-btn-primary text-white'
          : 'text-slate-700 hover:bg-white/30 hover:text-slate-950 disabled:opacity-35 disabled:pointer-events-none'
      }`}
    >
      {children}
    </button>
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent">
      {/* Toolbar */}
      <div className="no-print relative z-30 border-b glass-bar px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-0.5">
          <Btn title="Undo" onClick={() => editor.chain().focus().undo().run()}>
            <Undo2 className="h-3.5 w-3.5" />
          </Btn>
          <Btn title="Redo" onClick={() => editor.chain().focus().redo().run()}>
            <Redo2 className="h-3.5 w-3.5" />
          </Btn>
          <div className="h-4 w-px bg-white/40 mx-1" />

          <Btn
            title="Heading 1"
            active={editor.isActive('heading', { level: 1 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            <Heading1 className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Heading 2"
            active={editor.isActive('heading', { level: 2 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Heading 3"
            active={editor.isActive('heading', { level: 3 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 className="h-3.5 w-3.5" />
          </Btn>

          <div className="h-4 w-px bg-white/40 mx-1" />

          <Btn
            title="Bold"
            active={editor.isActive('bold')}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Italic"
            active={editor.isActive('italic')}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Underline"
            active={editor.isActive('underline')}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
          >
            <UnderlineIcon className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Strike"
            active={editor.isActive('strike')}
            onClick={() => editor.chain().focus().toggleStrike().run()}
          >
            <Strikethrough className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Highlight"
            active={editor.isActive('highlight')}
            onClick={() => editor.chain().focus().toggleHighlight().run()}
          >
            <Highlighter className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Code"
            active={editor.isActive('code')}
            onClick={() => editor.chain().focus().toggleCode().run()}
          >
            <Code className="h-3.5 w-3.5" />
          </Btn>

          <div className="h-4 w-px bg-white/40 mx-1" />

          <Btn
            title="Bullet List"
            active={editor.isActive('bulletList')}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            <List className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Ordered List"
            active={editor.isActive('orderedList')}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Quote"
            active={editor.isActive('blockquote')}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          >
            <Quote className="h-3.5 w-3.5" />
          </Btn>

          <div className="h-4 w-px bg-white/40 mx-1" />

          <Btn
            title="Align Left"
            active={editor.isActive({ textAlign: 'left' })}
            onClick={() => editor.chain().focus().setTextAlign('left').run()}
          >
            <AlignLeft className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Align Center"
            active={editor.isActive({ textAlign: 'center' })}
            onClick={() => editor.chain().focus().setTextAlign('center').run()}
          >
            <AlignCenter className="h-3.5 w-3.5" />
          </Btn>
          <Btn
            title="Align Right"
            active={editor.isActive({ textAlign: 'right' })}
            onClick={() => editor.chain().focus().setTextAlign('right').run()}
          >
            <AlignRight className="h-3.5 w-3.5" />
          </Btn>

          <div className="h-4 w-px bg-white/40 mx-1" />

          <Btn
            title="Insert Table"
            onClick={() =>
              editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
          >
            <TableIcon className="h-3.5 w-3.5" />
          </Btn>
          {editor.isActive('table') && (
            <>
              <Btn title="Add Row" onClick={() => editor.chain().focus().addRowAfter().run()}>
                <span className="text-[11px] px-1">+Row</span>
              </Btn>
              <Btn title="Add Column" onClick={() => editor.chain().focus().addColumnAfter().run()}>
                <span className="text-[11px] px-1">+Col</span>
              </Btn>
              <Btn title="Delete Table" onClick={() => editor.chain().focus().deleteTable().run()}>
                <Trash2 className="h-3.5 w-3.5 text-rose-600" />
              </Btn>
            </>
          )}

          <input
            ref={imgInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleInsertImage}
          />
          <Btn title="Insert Image" onClick={() => imgInputRef.current?.click()}>
            <ImagePlus className="h-3.5 w-3.5" />
          </Btn>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx"
            className="hidden"
            onChange={handleImportDocx}
          />
          {canEdit && (
            <button
              type="button"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1 rounded-md glass-btn-secondary disabled:opacity-55 text-xs font-medium text-slate-900 flex items-center gap-1.5 transition"
            >
              {importing ? (
                <LoadingSpinner className="h-3.5 w-3.5 text-slate-700" />
              ) : (
                <FileUp className="h-3.5 w-3.5 text-slate-600" />
              )}
              {importing ? 'Importing...' : 'Import .docx'}
            </button>
          )}
          <ShareFileButton
            isSharing={isSharingFile}
            shareTitle="Show this Word document on every participant's screen"
            shareSettings={shareSettings}
            participants={participants}
            selfId={selfId}
            pendingChanges={pendingChanges}
            onShare={onShareWindow}
            onStopShare={onStopShareWindow}
            onUpdateSettings={onUpdateShareSettings}
            onReviewChange={onReviewChange}
          />
          <button
            type="button"
            onClick={() => window.print()}
            className="px-2 py-1 rounded-md glass-btn-secondary text-xs text-slate-900 flex items-center gap-1 transition"
            title="Print / Save PDF via Chromium"
          >
            <Printer className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <PendingChangesBanner
        isSharer={isSharer}
        canEdit={canEdit}
        canPropose={canPropose}
        isDrafting={Boolean(draftState)}
        draftSummary={draftSummary}
        onChangeDraftSummary={setDraftSummary}
        onStartDraft={startDraft}
        onSubmitDraft={submitDraft}
        onDiscardDraft={discardDraft}
        pendingChanges={pendingChanges}
        onReviewChange={onReviewChange}
        lockedLabel={
          restrictedReason || (isDocLocked ? 'Word document locked by host.' : 'Read-only access.')
        }
        selfId={selfId}
      />

      {/* Paper Container */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 bg-transparent">
        <div className="print-area max-w-4xl mx-auto glass-panel rounded-2xl px-8 sm:px-14 py-10 min-h-[820px] vox-doc-editor">
          {draftState ? (
            <WordDraftEditor draftYdoc={draftState.ydoc} onWordCount={setWordCount} />
          ) : (
            <EditorContent editor={editor} />
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="no-print border-t glass-bar px-4 py-1.5 flex items-center justify-between text-[11px] text-slate-600">
        <span>{wordCount} words</span>
      </div>
    </div>
  );
}

import { useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Calendar,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ClipboardPaste,
  Code,
  Columns3,
  Crown,
  Eraser,
  FileUp,
  FolderOpen,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link2,
  List,
  ListOrdered,
  MessageSquarePlus,
  Minus,
  Paintbrush,
  Printer,
  Quote,
  Redo2,
  Ruler,
  Scissors,
  Search,
  SeparatorHorizontal,
  SpellCheck,
  Strikethrough,
  Subscript,
  Superscript,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react';
import type { Editor } from '@tiptap/react';
import { LoadingSpinner } from '@/components/ui/empty-state';
import type { Participant, PendingFileChangeMeta, SharedFileEditSettings } from '@/types';
import { ShareFileButton } from './ShareFileButton';

export type WordRibbonTab = 'file' | 'home' | 'insert' | 'layout' | 'design' | 'review' | 'view';

export interface WordPageOptions {
  width: 'narrow' | 'standard' | 'wide' | 'full';
  margins: 'compact' | 'normal' | 'wide';
  columns: 1 | 2 | 3;
  theme: 'white' | 'warm' | 'slate';
  border: 'none' | 'thin' | 'accent';
  defaultFont: string;
  zoom: number;
  showRuler: boolean;
  spellCheck: boolean;
  landscape: boolean;
}

const FONT_FAMILIES = [
  'Inter',
  'Calibri',
  'Arial',
  'Georgia',
  'Times New Roman',
  'Verdana',
  'Consolas',
  'Courier New',
];

const FONT_SIZES = ['8pt', '9pt', '10pt', '11pt', '12pt', '14pt', '16pt', '18pt', '20pt', '24pt', '28pt', '36pt', '48pt'];

const HIGHLIGHT_COLORS = ['#fef08a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#fde68a'];
const SYMBOLS = ['©', '®', '™', '§', '¶', '°', '±', '×', '÷', '≠', '≤', '≥', '→', '←', '↑', '↓', '•', '…', '—', '€', '£', '₹', '¥', 'α', 'β', 'π', 'Σ', 'Ω', '∞', '✓'];

interface WordRibbonProps {
  editor: Editor;
  effectiveCanEdit: boolean;
  canUseTools: boolean;
  isDocLocked: boolean;
  isController: boolean;
  controllerName?: string;
  isSharingFile: boolean;
  undoCount: number;
  importing: boolean;
  activeFileTitle?: string;
  stats: { words: number; chars: number; paragraphs: number; readMin: number };
  pendingChangesCount: number;
  shareSettings: SharedFileEditSettings;
  participants: Participant[];
  selfId: string;
  pendingChanges: PendingFileChangeMeta[];
  pageOpts: WordPageOptions;
  onChangePageOpts: (patch: Partial<WordPageOptions>) => void;
  onOpenFiles?: () => void;
  onTriggerImportDocx: () => void;
  onTriggerInsertImage: () => void;
  onUndoLastCommit: () => void;
  onShareWindow: () => void;
  onStopShareWindow: () => void;
  onUpdateShareSettings: (next: SharedFileEditSettings) => void;
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
  onNotice: (level: 'info' | 'warning' | 'error', message: string) => void;
}

export function WordRibbon({
  editor,
  effectiveCanEdit,
  canUseTools,
  isDocLocked,
  isController,
  controllerName,
  isSharingFile,
  undoCount,
  importing,
  activeFileTitle,
  stats,
  pendingChangesCount,
  shareSettings,
  participants,
  selfId,
  pendingChanges,
  pageOpts,
  onChangePageOpts,
  onOpenFiles,
  onTriggerImportDocx,
  onTriggerInsertImage,
  onUndoLastCommit,
  onShareWindow,
  onStopShareWindow,
  onUpdateShareSettings,
  onReviewChange,
  onNotice,
}: WordRibbonProps) {
  const [tab, setTab] = useState<WordRibbonTab>('home');
  const [collapsed, setCollapsed] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [showSymbols, setShowSymbols] = useState(false);
  const [showTablePicker, setShowTablePicker] = useState(false);
  const [paintedMarks, setPaintedMarks] = useState<{
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    color?: string | null;
    fontSize?: string | null;
    fontFamily?: string | null;
  } | null>(null);

  const inTable = editor.isActive('table');
  const activeStyle = editor.getAttributes('textStyle') as {
    color?: string;
    fontSize?: string;
    fontFamily?: string;
    bgColor?: string;
  };
  const currentFontFamily = activeStyle.fontFamily || pageOpts.defaultFont;
  const currentFontSize = activeStyle.fontSize || '11pt';

  const applyTextStylePatch = (patch: Record<string, string | null>) => {
    const merged = { ...activeStyle, ...patch };
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(merged)) {
      if (v) clean[k] = v;
    }
    if (Object.keys(clean).length === 0) {
      editor.chain().focus().unsetMark('textStyle').run();
    } else {
      editor.chain().focus().setMark('textStyle', clean).run();
    }
  };

  const stepFontSize = (deltaPt: number) => {
    const match = /^(\d+(?:\.\d+)?)/.exec(currentFontSize);
    const cur = match ? parseFloat(match[1]) : 11;
    const next = Math.max(8, Math.min(72, Math.round(cur + deltaPt)));
    applyTextStylePatch({ fontSize: `${next}pt` });
  };

  const adjustIndent = (delta: number) => {
    if (editor.isActive('listItem')) {
      if (delta > 0) editor.chain().focus().sinkListItem('listItem').run();
      else editor.chain().focus().liftListItem('listItem').run();
      return;
    }
    const type = editor.isActive('heading') ? 'heading' : 'paragraph';
    const cur = Number(editor.getAttributes(type).indent || 0);
    const next = Math.max(0, Math.min(6, cur + delta));
    editor.chain().focus().updateAttributes(type, { indent: next }).run();
  };

  const setLineHeight = (lh: string) => {
    const type = editor.isActive('heading') ? 'heading' : 'paragraph';
    editor.chain().focus().updateAttributes(type, { lineHeight: lh }).run();
  };

  const transformCase = (mode: 'upper' | 'lower' | 'title') => {
    const { from, to } = editor.state.selection;
    if (from === to) {
      onNotice('info', 'Select text first to change its case.');
      return;
    }
    const text = editor.state.doc.textBetween(from, to, ' ');
    const next =
      mode === 'upper'
        ? text.toUpperCase()
        : mode === 'lower'
          ? text.toLowerCase()
          : text.replace(/\b\w/g, (c) => c.toUpperCase());
    editor.chain().focus().insertContentAt({ from, to }, next).run();
  };

  const handleClipboard = async (op: 'cut' | 'copy' | 'paste') => {
    const { from, to } = editor.state.selection;
    if (op === 'copy' || op === 'cut') {
      const sel = editor.state.doc.textBetween(from, to, '\n');
      if (!sel) return;
      try {
        await navigator.clipboard.writeText(sel);
        if (op === 'cut' && effectiveCanEdit) editor.chain().focus().deleteSelection().run();
      } catch {
        document.execCommand(op);
      }
      return;
    }
    if (!effectiveCanEdit) return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) editor.chain().focus().insertContent(text).run();
    } catch {
      onNotice('warning', 'Press Ctrl+V to paste from your clipboard.');
    }
  };

  const handleFormatPainter = () => {
    if (!paintedMarks) {
      setPaintedMarks({
        bold: editor.isActive('bold'),
        italic: editor.isActive('italic'),
        underline: editor.isActive('underline'),
        strike: editor.isActive('strike'),
        color: activeStyle.color || null,
        fontSize: activeStyle.fontSize || null,
        fontFamily: activeStyle.fontFamily || null,
      });
      onNotice('info', 'Format copied! Select target text and click Format Painter again to apply.');
      return;
    }
    let chain = editor.chain().focus();
    chain = paintedMarks.bold ? chain.setBold() : chain.unsetBold();
    chain = paintedMarks.italic ? chain.setItalic() : chain.unsetItalic();
    chain = paintedMarks.underline ? chain.setUnderline() : chain.unsetUnderline();
    chain = paintedMarks.strike ? chain.setStrike() : chain.unsetStrike();
    chain.run();
    applyTextStylePatch({
      color: paintedMarks.color ?? null,
      fontSize: paintedMarks.fontSize ?? null,
      fontFamily: paintedMarks.fontFamily ?? null,
    });
    setPaintedMarks(null);
  };

  const handleInsertLink = () => {
    const prev = String(editor.getAttributes('link').href || '');
    const url = window.prompt('Enter link URL (leave blank to remove):', prev || 'https://');
    if (url === null) return;
    if (!url.trim()) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const safeUrl = /^https?:\/\//i.test(url.trim()) || url.trim().startsWith('mailto:')
      ? url.trim()
      : `https://${url.trim()}`;
    editor.chain().focus().extendMarkRange('link').setLink({ href: safeUrl }).run();
  };

  const handleFindNext = () => {
    if (!findQuery.trim()) return;
    const needle = findQuery.toLowerCase();
    const { doc, selection } = editor.state;
    let found: { from: number; to: number } | null = null;
    let first: { from: number; to: number } | null = null;
    doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return true;
      const idx = node.text.toLowerCase().indexOf(needle);
      if (idx === -1) return true;
      const range = { from: pos + idx, to: pos + idx + needle.length };
      if (!first) first = range;
      if (!found && range.from >= selection.to) found = range;
      return true;
    });
    const target = found ?? first;
    if (!target) {
      onNotice('info', `No match found for "${findQuery}".`);
      return;
    }
    editor.chain().focus().setTextSelection(target).run();
  };

  const handleReplace = (all: boolean) => {
    if (!findQuery.trim() || !effectiveCanEdit) return;
    const needle = findQuery.toLowerCase();
    const ranges: Array<{ from: number; to: number }> = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !node.text) return true;
      const lower = node.text.toLowerCase();
      let start = 0;
      while (start < lower.length) {
        const idx = lower.indexOf(needle, start);
        if (idx === -1) break;
        ranges.push({ from: pos + idx, to: pos + idx + needle.length });
        start = idx + needle.length;
      }
      return true;
    });
    if (ranges.length === 0) {
      onNotice('info', `No match found for "${findQuery}".`);
      return;
    }
    if (!all) {
      const sel = editor.state.selection;
      const next = ranges.find((r) => r.from === sel.from && r.to === sel.to) ?? ranges[0];
      editor.chain().focus().insertContentAt(next, replaceQuery).run();
      return;
    }
    const tr = editor.state.tr;
    for (let i = ranges.length - 1; i >= 0; i -= 1) {
      tr.insertText(replaceQuery, ranges[i].from, ranges[i].to);
    }
    editor.view.dispatch(tr);
    onNotice('info', `Replaced ${ranges.length} occurrence${ranges.length > 1 ? 's' : ''}.`);
  };

  const RBtn = ({
    active,
    disabled,
    onClick,
    title,
    children,
  }: {
    active?: boolean;
    disabled?: boolean;
    onClick: () => void;
    title: string;
    children: React.ReactNode;
  }) => (
    <button
      type="button"
      title={title}
      disabled={disabled ?? !effectiveCanEdit}
      onClick={onClick}
      className={`p-1.5 rounded-md text-xs transition inline-flex items-center gap-1 shrink-0 ${
        active
          ? 'glass-btn-primary text-white'
          : 'text-slate-700 hover:bg-white/35 hover:text-slate-950 disabled:opacity-35 disabled:pointer-events-none'
      }`}
    >
      {children}
    </button>
  );

  const Group = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="flex flex-col items-center px-2 border-r border-white/35 last:border-r-0 shrink-0">
      <div className="flex items-center gap-0.5 min-h-[28px]">{children}</div>
      <span className="text-[9px] text-slate-600 leading-none mt-0.5">{label}</span>
    </div>
  );

  const tabs: Array<{ id: WordRibbonTab; label: string }> = [
    { id: 'file', label: 'File' },
    { id: 'home', label: 'Home' },
    { id: 'insert', label: 'Insert' },
    { id: 'layout', label: 'Layout' },
    { id: 'design', label: 'Design' },
    { id: 'review', label: 'Review' },
    { id: 'view', label: 'View' },
  ];

  return (
    <div className="no-print relative z-30 border-b glass-bar shrink-0">
      {/* Ribbon Tab Strip + Persistent File/Share Actions */}
      <div className="px-3 pt-1 flex flex-wrap items-center justify-between gap-2 border-b border-white/25">
        <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                setCollapsed(false);
              }}
              className={`px-2.5 py-1.5 text-[11px] font-medium rounded-t-md border-b-2 transition whitespace-nowrap ${
                tab === t.id && !collapsed
                  ? 'border-[#7c5dfa] bg-white/30 text-slate-950'
                  : 'border-transparent text-slate-700 hover:bg-white/20 hover:text-slate-950'
              }`}
            >
              {t.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            title={collapsed ? 'Expand ribbon' : 'Collapse ribbon'}
            className="p-1 ml-1 rounded text-slate-600 hover:text-slate-900"
          >
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>

        <div className="flex items-center gap-1.5 pb-1">
          {isController && (
            <>
              <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#7c5dfa]/15 border border-violet-400/40 text-[10px] font-semibold text-violet-900">
                <Crown className="h-3 w-3 text-[#7c5dfa]" />
                Controller
              </span>
              <button
                type="button"
                disabled={undoCount === 0}
                onClick={onUndoLastCommit}
                title="Undo latest committed change"
                className="px-2 py-1 rounded-md glass-btn-secondary disabled:opacity-45 text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
              >
                <Undo2 className="h-3 w-3" />
                <span className="hidden sm:inline">Undo{undoCount > 0 ? ` (${undoCount})` : ''}</span>
              </button>
            </>
          )}

          {onOpenFiles && (
            <button
              type="button"
              onClick={onOpenFiles}
              title="Open all saved meeting files"
              className="px-2 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1 max-w-[150px]"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#7c5dfa] shrink-0" />
              <span className="truncate">{activeFileTitle || 'Files'}</span>
            </button>
          )}

          {canUseTools && !isDocLocked && (
            <button
              type="button"
              disabled={importing}
              onClick={onTriggerImportDocx}
              className="px-2 py-1 rounded-md glass-btn-secondary disabled:opacity-55 text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
            >
              {importing ? (
                <LoadingSpinner className="h-3 w-3" />
              ) : (
                <FileUp className="h-3.5 w-3.5 text-slate-600" />
              )}
              <span>{importing ? 'Importing...' : 'Import .docx'}</span>
            </button>
          )}

          <ShareFileButton
            isSharing={isSharingFile}
            shareTitle="Show this Word document on every participant's screen"
            controllerLockedBy={!isController ? controllerName : undefined}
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
            className="px-2 py-1 rounded-md glass-btn-secondary text-xs text-slate-900 inline-flex items-center"
            title="Print / Save PDF"
          >
            <Printer className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Ribbon Content */}
      {!collapsed && (
        <div className="px-2 py-1.5 flex items-center overflow-x-auto no-scrollbar gap-0.5 min-h-[52px]">
          {tab === 'file' && (
            <>
              <Group label="Document">
                <button
                  type="button"
                  onClick={onOpenFiles}
                  className="px-2.5 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#7c5dfa]" /> All Meeting Files
                </button>
                {canUseTools && !isDocLocked && (
                  <button
                    type="button"
                    onClick={onTriggerImportDocx}
                    className="px-2.5 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
                  >
                    <FileUp className="h-3.5 w-3.5" /> Import .docx
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-2.5 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
                >
                  <Printer className="h-3.5 w-3.5" /> Print / Save PDF
                </button>
              </Group>
              <Group label="Stats">
                <span className="px-2 text-[11px] text-slate-700 whitespace-nowrap">
                  <strong>{stats.words}</strong> words · <strong>{stats.chars}</strong> chars ·{' '}
                  <strong>{stats.paragraphs}</strong> paragraphs · ~{stats.readMin} min read
                </span>
              </Group>
            </>
          )}

          {tab === 'home' && (
            <>
              <Group label="Clipboard">
                <RBtn title="Undo (Ctrl+Z)" onClick={() => editor.chain().focus().undo().run()}>
                  <Undo2 className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Redo (Ctrl+Y)" onClick={() => editor.chain().focus().redo().run()}>
                  <Redo2 className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Cut" onClick={() => void handleClipboard('cut')}>
                  <Scissors className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Copy" disabled={false} onClick={() => void handleClipboard('copy')}>
                  <ClipboardCopy className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Paste" onClick={() => void handleClipboard('paste')}>
                  <ClipboardPaste className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Format Painter"
                  active={Boolean(paintedMarks)}
                  onClick={handleFormatPainter}
                >
                  <Paintbrush className="h-3.5 w-3.5" />
                </RBtn>
              </Group>

              <Group label="Font">
                <select
                  aria-label="Font family"
                  disabled={!effectiveCanEdit}
                  value={currentFontFamily}
                  onChange={(e) => applyTextStylePatch({ fontFamily: e.target.value })}
                  className="h-7 rounded glass-input px-1.5 text-[11px] text-slate-900 max-w-[110px]"
                >
                  {FONT_FAMILIES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Font size"
                  disabled={!effectiveCanEdit}
                  value={FONT_SIZES.includes(currentFontSize) ? currentFontSize : '11pt'}
                  onChange={(e) => applyTextStylePatch({ fontSize: e.target.value })}
                  className="h-7 rounded glass-input px-1 text-[11px] text-slate-900 w-[56px]"
                >
                  {FONT_SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s.replace('pt', '')}
                    </option>
                  ))}
                </select>
                <RBtn title="Increase font size" onClick={() => stepFontSize(2)}>
                  <span className="text-[11px] font-semibold">A+</span>
                </RBtn>
                <RBtn title="Decrease font size" onClick={() => stepFontSize(-2)}>
                  <span className="text-[11px] font-semibold">A-</span>
                </RBtn>
                <RBtn
                  title="Bold"
                  active={editor.isActive('bold')}
                  onClick={() => editor.chain().focus().toggleBold().run()}
                >
                  <Bold className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Italic"
                  active={editor.isActive('italic')}
                  onClick={() => editor.chain().focus().toggleItalic().run()}
                >
                  <Italic className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Underline"
                  active={editor.isActive('underline')}
                  onClick={() => editor.chain().focus().toggleUnderline().run()}
                >
                  <UnderlineIcon className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Strikethrough"
                  active={editor.isActive('strike')}
                  onClick={() => editor.chain().focus().toggleStrike().run()}
                >
                  <Strikethrough className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Subscript"
                  active={editor.isActive('subscript')}
                  onClick={() => editor.chain().focus().toggleMark('subscript').run()}
                >
                  <Subscript className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Superscript"
                  active={editor.isActive('superscript')}
                  onClick={() => editor.chain().focus().toggleMark('superscript').run()}
                >
                  <Superscript className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Inline Code"
                  active={editor.isActive('code')}
                  onClick={() => editor.chain().focus().toggleCode().run()}
                >
                  <Code className="h-3.5 w-3.5" />
                </RBtn>
                <input
                  type="color"
                  disabled={!effectiveCanEdit}
                  title="Text color"
                  value={activeStyle.color || '#09090b'}
                  onChange={(e) => applyTextStylePatch({ color: e.target.value })}
                  className="h-6 w-6 rounded border border-white/50 bg-transparent cursor-pointer"
                />
                <div className="flex items-center gap-0.5 ml-0.5">
                  {HIGHLIGHT_COLORS.slice(0, 3).map((hc) => (
                    <button
                      key={hc}
                      type="button"
                      disabled={!effectiveCanEdit}
                      title="Highlight color"
                      onClick={() => applyTextStylePatch({ bgColor: hc })}
                      className="h-4 w-4 rounded border border-slate-400/40"
                      style={{ backgroundColor: hc }}
                    />
                  ))}
                  <RBtn
                    title="Toggle yellow highlight"
                    active={editor.isActive('highlight')}
                    onClick={() => editor.chain().focus().toggleHighlight().run()}
                  >
                    <Highlighter className="h-3.5 w-3.5" />
                  </RBtn>
                </div>
                <RBtn title="UPPERCASE" onClick={() => transformCase('upper')}>
                  <span className="text-[10px] font-semibold">AA</span>
                </RBtn>
                <RBtn title="lowercase" onClick={() => transformCase('lower')}>
                  <span className="text-[10px] font-semibold">aa</span>
                </RBtn>
                <RBtn title="Title Case" onClick={() => transformCase('title')}>
                  <span className="text-[10px] font-semibold">Aa</span>
                </RBtn>
                <RBtn
                  title="Clear formatting"
                  onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}
                >
                  <Eraser className="h-3.5 w-3.5" />
                </RBtn>
              </Group>

              <Group label="Paragraph">
                <RBtn
                  title="Bullet list"
                  active={editor.isActive('bulletList')}
                  onClick={() => editor.chain().focus().toggleBulletList().run()}
                >
                  <List className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Numbered list"
                  active={editor.isActive('orderedList')}
                  onClick={() => editor.chain().focus().toggleOrderedList().run()}
                >
                  <ListOrdered className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Decrease indent" onClick={() => adjustIndent(-1)}>
                  <IndentDecrease className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Increase indent" onClick={() => adjustIndent(1)}>
                  <IndentIncrease className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Align left"
                  active={editor.isActive({ textAlign: 'left' })}
                  onClick={() => editor.chain().focus().setTextAlign('left').run()}
                >
                  <AlignLeft className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Align center"
                  active={editor.isActive({ textAlign: 'center' })}
                  onClick={() => editor.chain().focus().setTextAlign('center').run()}
                >
                  <AlignCenter className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Align right"
                  active={editor.isActive({ textAlign: 'right' })}
                  onClick={() => editor.chain().focus().setTextAlign('right').run()}
                >
                  <AlignRight className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Justify"
                  active={editor.isActive({ textAlign: 'justify' })}
                  onClick={() => editor.chain().focus().setTextAlign('justify').run()}
                >
                  <AlignJustify className="h-3.5 w-3.5" />
                </RBtn>
                <select
                  aria-label="Line spacing"
                  disabled={!effectiveCanEdit}
                  defaultValue="1.5"
                  onChange={(e) => setLineHeight(e.target.value)}
                  className="h-7 rounded glass-input px-1 text-[10px] text-slate-900"
                  title="Line spacing"
                >
                  <option value="1">1.0×</option>
                  <option value="1.15">1.15×</option>
                  <option value="1.5">1.5×</option>
                  <option value="2">2.0×</option>
                </select>
              </Group>

              <Group label="Styles">
                <RBtn
                  title="Normal text"
                  active={editor.isActive('paragraph')}
                  onClick={() => editor.chain().focus().setParagraph().run()}
                >
                  <span className="text-[10px]">Normal</span>
                </RBtn>
                <RBtn
                  title="Heading 1"
                  active={editor.isActive('heading', { level: 1 })}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
                >
                  <Heading1 className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Heading 2"
                  active={editor.isActive('heading', { level: 2 })}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
                >
                  <Heading2 className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Heading 3"
                  active={editor.isActive('heading', { level: 3 })}
                  onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
                >
                  <Heading3 className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Quote"
                  active={editor.isActive('blockquote')}
                  onClick={() => editor.chain().focus().toggleBlockquote().run()}
                >
                  <Quote className="h-3.5 w-3.5" />
                </RBtn>
              </Group>

              <Group label="Editing">
                <RBtn
                  title="Find and Replace"
                  disabled={false}
                  active={showFind}
                  onClick={() => setShowFind((v) => !v)}
                >
                  <Search className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Find</span>
                </RBtn>
              </Group>
            </>
          )}

          {tab === 'insert' && (
            <>
              <Group label="Pages">
                <RBtn
                  title="Insert page break"
                  onClick={() => editor.chain().focus().insertContent({ type: 'pageBreak' }).run()}
                >
                  <SeparatorHorizontal className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Page Break</span>
                </RBtn>
                <RBtn
                  title="Insert horizontal line"
                  onClick={() => editor.chain().focus().setHorizontalRule().run()}
                >
                  <Minus className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Line</span>
                </RBtn>
              </Group>

              <Group label="Tables">
                <div className="relative">
                  <RBtn
                    title="Insert table"
                    active={showTablePicker}
                    onClick={() => setShowTablePicker((v) => !v)}
                  >
                    <TableIcon className="h-3.5 w-3.5" />
                    <span className="text-[10px]">Table</span>
                  </RBtn>
                  {showTablePicker && (
                    <div className="fixed mt-1 z-[120] rounded-xl glass-menu p-2 flex flex-col gap-1 text-[11px] min-w-[140px]">
                      {[
                        [2, 2],
                        [3, 3],
                        [4, 4],
                        [5, 4],
                        [3, 6],
                      ].map(([rows, cols]) => (
                        <button
                          key={`${rows}x${cols}`}
                          type="button"
                          onClick={() => {
                            editor
                              .chain()
                              .focus()
                              .insertTable({ rows, cols, withHeaderRow: true })
                              .run();
                            setShowTablePicker(false);
                          }}
                          className="px-2 py-1 rounded text-left hover:bg-white/50 text-slate-900"
                        >
                          {rows} rows × {cols} cols
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {inTable && (
                  <>
                    <RBtn title="Add row before" onClick={() => editor.chain().focus().addRowBefore().run()}>
                      <span className="text-[10px]">+Row↑</span>
                    </RBtn>
                    <RBtn title="Add row after" onClick={() => editor.chain().focus().addRowAfter().run()}>
                      <span className="text-[10px]">+Row↓</span>
                    </RBtn>
                    <RBtn title="Delete row" onClick={() => editor.chain().focus().deleteRow().run()}>
                      <span className="text-[10px] text-rose-700">-Row</span>
                    </RBtn>
                    <RBtn title="Add column after" onClick={() => editor.chain().focus().addColumnAfter().run()}>
                      <span className="text-[10px]">+Col</span>
                    </RBtn>
                    <RBtn title="Delete column" onClick={() => editor.chain().focus().deleteColumn().run()}>
                      <span className="text-[10px] text-rose-700">-Col</span>
                    </RBtn>
                    <RBtn title="Merge cells" onClick={() => editor.chain().focus().mergeCells().run()}>
                      <span className="text-[10px]">Merge</span>
                    </RBtn>
                    <RBtn title="Split cell" onClick={() => editor.chain().focus().splitCell().run()}>
                      <span className="text-[10px]">Split</span>
                    </RBtn>
                    <RBtn title="Toggle header row" onClick={() => editor.chain().focus().toggleHeaderRow().run()}>
                      <span className="text-[10px]">Header</span>
                    </RBtn>
                    <input
                      type="color"
                      title="Cell shading"
                      onChange={(e) =>
                        editor.chain().focus().setCellAttribute('bgColor', e.target.value).run()
                      }
                      className="h-6 w-6 rounded border border-white/50 bg-transparent cursor-pointer"
                    />
                    <RBtn title="Delete table" onClick={() => editor.chain().focus().deleteTable().run()}>
                      <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                    </RBtn>
                  </>
                )}
              </Group>

              <Group label="Media & Links">
                <RBtn title="Insert image" onClick={onTriggerInsertImage}>
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Image</span>
                </RBtn>
                <RBtn title="Insert / edit hyperlink" active={editor.isActive('link')} onClick={handleInsertLink}>
                  <Link2 className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Link</span>
                </RBtn>
                <RBtn
                  title="Insert code block"
                  active={editor.isActive('codeBlock')}
                  onClick={() => editor.chain().focus().toggleCodeBlock().run()}
                >
                  <Code className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Code</span>
                </RBtn>
              </Group>

              <Group label="Text & Symbols">
                <RBtn
                  title="Insert current date & time"
                  onClick={() =>
                    editor.chain().focus().insertContent(new Date().toLocaleString()).run()
                  }
                >
                  <Calendar className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Date</span>
                </RBtn>
                <RBtn
                  title="Insert symbol"
                  active={showSymbols}
                  onClick={() => setShowSymbols((v) => !v)}
                >
                  <span className="text-xs font-serif">Ω</span>
                  <span className="text-[10px]">Symbol</span>
                </RBtn>
                {showSymbols && (
                  <div className="flex items-center gap-0.5 max-w-[260px] overflow-x-auto no-scrollbar">
                    {SYMBOLS.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => editor.chain().focus().insertContent(sym).run()}
                        className="px-1.5 py-0.5 rounded hover:bg-white/50 text-xs text-slate-900"
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                )}
              </Group>
            </>
          )}

          {tab === 'layout' && (
            <>
              <Group label="Page Width">
                {(['narrow', 'standard', 'wide', 'full'] as const).map((w) => (
                  <RBtn
                    key={w}
                    disabled={false}
                    title={`${w} width`}
                    active={pageOpts.width === w}
                    onClick={() => onChangePageOpts({ width: w })}
                  >
                    <span className="text-[10px] capitalize">{w}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Margins">
                {(['compact', 'normal', 'wide'] as const).map((m) => (
                  <RBtn
                    key={m}
                    disabled={false}
                    title={`${m} margins`}
                    active={pageOpts.margins === m}
                    onClick={() => onChangePageOpts({ margins: m })}
                  >
                    <span className="text-[10px] capitalize">{m}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Columns">
                {([1, 2, 3] as const).map((c) => (
                  <RBtn
                    key={c}
                    disabled={false}
                    title={`${c} column${c > 1 ? 's' : ''}`}
                    active={pageOpts.columns === c}
                    onClick={() => onChangePageOpts({ columns: c })}
                  >
                    <Columns3 className="h-3 w-3" />
                    <span className="text-[10px]">{c}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Orientation">
                <RBtn
                  disabled={false}
                  title="Portrait"
                  active={!pageOpts.landscape}
                  onClick={() => onChangePageOpts({ landscape: false })}
                >
                  <span className="text-[10px]">Portrait</span>
                </RBtn>
                <RBtn
                  disabled={false}
                  title="Landscape"
                  active={pageOpts.landscape}
                  onClick={() => onChangePageOpts({ landscape: true, width: 'wide' })}
                >
                  <span className="text-[10px]">Landscape</span>
                </RBtn>
              </Group>
            </>
          )}

          {tab === 'design' && (
            <>
              <Group label="Paper Theme">
                {(
                  [
                    ['white', 'Classic'],
                    ['warm', 'Warm'],
                    ['slate', 'Soft Slate'],
                  ] as const
                ).map(([t, label]) => (
                  <RBtn
                    key={t}
                    disabled={false}
                    title={label}
                    active={pageOpts.theme === t}
                    onClick={() => onChangePageOpts({ theme: t })}
                  >
                    <span className="text-[10px]">{label}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Page Border">
                {(['none', 'thin', 'accent'] as const).map((b) => (
                  <RBtn
                    key={b}
                    disabled={false}
                    title={`${b} border`}
                    active={pageOpts.border === b}
                    onClick={() => onChangePageOpts({ border: b })}
                  >
                    <span className="text-[10px] capitalize">{b}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Default Font">
                {['Inter', 'Georgia', 'Calibri', 'Consolas'].map((f) => (
                  <RBtn
                    key={f}
                    disabled={false}
                    title={`Use ${f} for document`}
                    active={pageOpts.defaultFont === f}
                    onClick={() => onChangePageOpts({ defaultFont: f })}
                  >
                    <span className="text-[10px]" style={{ fontFamily: f }}>
                      {f}
                    </span>
                  </RBtn>
                ))}
              </Group>
            </>
          )}

          {tab === 'review' && (
            <>
              <Group label="Proofing">
                <RBtn
                  disabled={false}
                  title="Toggle browser spell check"
                  active={pageOpts.spellCheck}
                  onClick={() => onChangePageOpts({ spellCheck: !pageOpts.spellCheck })}
                >
                  <SpellCheck className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Spell Check</span>
                </RBtn>
                <span className="px-2 text-[11px] text-slate-700">
                  {stats.words} words · {stats.chars} chars
                </span>
              </Group>
              <Group label="Comments">
                <RBtn
                  title="Insert inline review note"
                  onClick={() => {
                    const note = window.prompt('Enter review comment:');
                    if (note?.trim()) {
                      editor
                        .chain()
                        .focus()
                        .insertContent(` `)
                        .setHighlight()
                        .insertContent(`[Note: ${note.trim()}]`)
                        .unsetHighlight()
                        .insertContent(` `)
                        .run();
                    }
                  }}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span className="text-[10px]">New Note</span>
                </RBtn>
              </Group>
              <Group label="Approval Status">
                <span className="px-2 text-[11px] text-slate-700">
                  {isController
                    ? `${pendingChangesCount} pending request${pendingChangesCount === 1 ? '' : 's'}`
                    : controllerName
                      ? `Controller: ${controllerName}`
                      : 'Open editing'}
                </span>
              </Group>
            </>
          )}

          {tab === 'view' && (
            <>
              <Group label="Zoom">
                {[75, 90, 100, 125, 150].map((z) => (
                  <RBtn
                    key={z}
                    disabled={false}
                    title={`Zoom ${z}%`}
                    active={pageOpts.zoom === z}
                    onClick={() => onChangePageOpts({ zoom: z })}
                  >
                    <span className="text-[10px]">{z}%</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Show">
                <RBtn
                  disabled={false}
                  title="Toggle ruler"
                  active={pageOpts.showRuler}
                  onClick={() => onChangePageOpts({ showRuler: !pageOpts.showRuler })}
                >
                  <Ruler className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Ruler</span>
                </RBtn>
                <RBtn
                  disabled={false}
                  title="Print preview"
                  onClick={() => window.print()}
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Print Layout</span>
                </RBtn>
              </Group>
            </>
          )}
        </div>
      )}

      {/* Text color quick palette bar isn't needed separately; Find & Replace drawer */}
      {showFind && (
        <div className="border-t border-white/30 px-3 py-1.5 flex flex-wrap items-center gap-2 text-xs bg-white/15">
          <input
            type="text"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            placeholder="Find..."
            className="glass-input rounded px-2 py-1 text-xs text-slate-900 w-40"
          />
          <button
            type="button"
            onClick={handleFindNext}
            className="px-2 py-1 rounded glass-btn-secondary text-[11px] font-medium text-slate-900"
          >
            Find Next
          </button>
          <input
            type="text"
            value={replaceQuery}
            onChange={(e) => setReplaceQuery(e.target.value)}
            placeholder="Replace with..."
            className="glass-input rounded px-2 py-1 text-xs text-slate-900 w-40"
          />
          <button
            type="button"
            disabled={!effectiveCanEdit}
            onClick={() => handleReplace(false)}
            className="px-2 py-1 rounded glass-btn-secondary disabled:opacity-45 text-[11px] font-medium text-slate-900"
          >
            Replace
          </button>
          <button
            type="button"
            disabled={!effectiveCanEdit}
            onClick={() => handleReplace(true)}
            className="px-2 py-1 rounded glass-btn-primary disabled:opacity-45 text-[11px] font-medium text-white"
          >
            Replace All
          </button>
          <button
            type="button"
            onClick={() => setShowFind(false)}
            className="ml-auto p-1 text-slate-600 hover:text-slate-950"
            aria-label="Close find"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

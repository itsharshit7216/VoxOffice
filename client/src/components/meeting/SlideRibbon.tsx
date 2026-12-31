import { useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  Bold,
  Calendar,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  Crown,
  Eye,
  FileUp,
  FolderOpen,
  Grid3X3,
  Hash,
  Heading,
  ImagePlus,
  Italic,
  Layers,
  Minus,
  Play,
  Plus,
  Printer,
  Radio,
  RotateCcw,
  RotateCw,
  Sparkles,
  Square,
  Table as TableIcon,
  Trash2,
  Type,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/empty-state';
import type {
  Participant,
  PendingFileChangeMeta,
  PresenterState,
  SharedFileEditSettings,
  SlideData,
  SlideElement,
} from '@/types';
import { ShareFileButton } from './ShareFileButton';

export type SlideRibbonTab =
  | 'file'
  | 'home'
  | 'insert'
  | 'design'
  | 'transitions'
  | 'slideshow'
  | 'review'
  | 'view';

const SLIDE_FONTS = ['Inter', 'Calibri', 'Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Consolas'];
const SLIDE_THEMES = [
  { label: 'Classic White', bg: '#ffffff', text: '#09090b' },
  { label: 'Soft Slate', bg: '#f1f5f9', text: '#0f172a' },
  { label: 'Warm Cream', bg: '#fffbeb', text: '#1c1917' },
  { label: 'Sky Mist', bg: '#eff6ff', text: '#0f172a' },
  { label: 'Emerald Mint', bg: '#ecfdf5', text: '#064e3b' },
  { label: 'Midnight', bg: '#0f172a', text: '#f8fafc' },
  { label: 'Deep Indigo', bg: '#1e1b4b', text: '#f8fafc' },
];
const SYMBOLS = ['©', '®', '™', '•', '→', '←', '↑', '↓', '✓', '★', '◆', '±', '×', '÷', '≤', '≥', 'π', 'Ω', '∞', '₹', '€', '$'];

interface SlideRibbonProps {
  effectiveCanEdit: boolean;
  canUseTools: boolean;
  isSlidesLocked: boolean;
  isController: boolean;
  controllerName?: string;
  isSharingFile: boolean;
  isPresenterOrHost: boolean;
  presenter: PresenterState;
  presenterName: string;
  followPresenter: boolean;
  lockFreeRoam: boolean;
  undoCount: number;
  importing: boolean;
  activeFileTitle?: string;
  slidesCount: number;
  activeSlideIndex: number;
  activeSlide?: SlideData;
  selectedElement: SlideElement | null;
  laserMode: boolean;
  showGrid: boolean;
  showFilmstrip: boolean;
  showNotes: boolean;
  stageZoomMode: 'fit' | 0.75 | 1 | 1.25;
  shareSettings: SharedFileEditSettings;
  participants: Participant[];
  selfId: string;
  pendingChanges: PendingFileChangeMeta[];
  onToggleFollow: (follow: boolean) => void;
  onToggleLaser: () => void;
  onToggleGrid: () => void;
  onToggleFilmstrip: () => void;
  onToggleNotes: () => void;
  onChangeStageZoom: (z: 'fit' | 0.75 | 1 | 1.25) => void;
  onAddSlideLayout: (layout: 'title' | 'title-content' | 'two-column' | 'section' | 'blank') => void;
  onDuplicateSlide: () => void;
  onDeleteSlide: () => void;
  onMoveSlide: (dir: -1 | 1) => void;
  onAddElement: (kind: SlideElement['type']) => void;
  onAddTableSize: (rows: number, cols: number) => void;
  onModifyTable: (op: 'addRow' | 'delRow' | 'addCol' | 'delCol') => void;
  onUpdateElement: (patch: Partial<SlideElement>) => void;
  onDuplicateElement: () => void;
  onDeleteElement: () => void;
  onReorderElement: (mode: 'front' | 'back' | 'forward' | 'backward') => void;
  onUpdateSlideMeta: (patch: Partial<Pick<SlideData, 'title' | 'background' | 'notes' | 'transition'>>) => void;
  onApplyThemeAll: (bg: string, textColor: string) => void;
  onApplyTransitionAll: (transition: NonNullable<SlideData['transition']>) => void;
  onPreviewTransition: () => void;
  onStartSlideShow: (fromBeginning: boolean) => void;
  onInsertDate: () => void;
  onInsertSlideNumber: (allSlides: boolean) => void;
  onInsertSymbol: (sym: string) => void;
  onTriggerImportPptx: () => void;
  onTriggerInsertImage: () => void;
  onOpenFiles?: () => void;
  onUndoLastCommit: () => void;
  onShareWindow: () => void;
  onStopShareWindow: () => void;
  onUpdateShareSettings: (next: SharedFileEditSettings) => void;
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
}

export function SlideRibbon({
  effectiveCanEdit,
  canUseTools,
  isSlidesLocked,
  isController,
  controllerName,
  isSharingFile,
  isPresenterOrHost,
  presenter,
  presenterName,
  followPresenter,
  lockFreeRoam,
  undoCount,
  importing,
  activeFileTitle,
  slidesCount,
  activeSlideIndex,
  activeSlide,
  selectedElement,
  laserMode,
  showGrid,
  showFilmstrip,
  showNotes,
  stageZoomMode,
  shareSettings,
  participants,
  selfId,
  pendingChanges,
  onToggleFollow,
  onToggleLaser,
  onToggleGrid,
  onToggleFilmstrip,
  onToggleNotes,
  onChangeStageZoom,
  onAddSlideLayout,
  onDuplicateSlide,
  onDeleteSlide,
  onMoveSlide,
  onAddElement,
  onAddTableSize,
  onModifyTable,
  onUpdateElement,
  onDuplicateElement,
  onDeleteElement,
  onReorderElement,
  onUpdateSlideMeta,
  onApplyThemeAll,
  onApplyTransitionAll,
  onPreviewTransition,
  onStartSlideShow,
  onInsertDate,
  onInsertSlideNumber,
  onInsertSymbol,
  onTriggerImportPptx,
  onTriggerInsertImage,
  onOpenFiles,
  onUndoLastCommit,
  onShareWindow,
  onStopShareWindow,
  onUpdateShareSettings,
  onReviewChange,
}: SlideRibbonProps) {
  const [tab, setTab] = useState<SlideRibbonTab>('home');
  const [collapsed, setCollapsed] = useState(false);
  const [showLayouts, setShowLayouts] = useState(false);
  const [showTablePicker, setShowTablePicker] = useState(false);
  const [showSymbols, setShowSymbols] = useState(false);

  const tabs: Array<{ id: SlideRibbonTab; label: string }> = [
    { id: 'file', label: 'File' },
    { id: 'home', label: 'Home' },
    { id: 'insert', label: 'Insert' },
    { id: 'design', label: 'Design' },
    { id: 'transitions', label: 'Transitions' },
    { id: 'slideshow', label: 'Slide Show' },
    { id: 'review', label: 'Review' },
    { id: 'view', label: 'View' },
  ];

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

  const isTextLike =
    selectedElement &&
    selectedElement.type !== 'image' &&
    selectedElement.type !== 'line' &&
    selectedElement.type !== 'table';

  return (
    <div className="no-print relative z-30 border-b glass-bar shrink-0">
      {/* Ribbon Tab Strip + Persistent File/Share Controls */}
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
          <div className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-md glass-subpanel text-[10px] text-slate-800">
            <Radio className="h-2.5 w-2.5 text-emerald-600" />
            <span className="font-medium">{presenterName}</span>
            <span className="text-slate-600">· {presenter.activeSlideIndex + 1}</span>
          </div>

          {!isPresenterOrHost && (
            <button
              type="button"
              disabled={lockFreeRoam}
              onClick={() => onToggleFollow(!followPresenter)}
              className={`px-2 py-1 rounded-md text-[10px] border transition inline-flex items-center gap-1 ${
                followPresenter
                  ? 'glass-btn-secondary text-slate-900'
                  : 'border-amber-500/45 bg-amber-500/18 text-amber-900'
              } disabled:opacity-50`}
            >
              <Eye className="h-3 w-3" />
              {followPresenter ? 'Following' : 'Snap'}
            </button>
          )}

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

          {canUseTools && !isSlidesLocked && (
            <button
              type="button"
              disabled={importing}
              onClick={onTriggerImportPptx}
              className="px-2 py-1 rounded-md glass-btn-secondary disabled:opacity-55 text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
            >
              {importing ? (
                <LoadingSpinner className="h-3 w-3" />
              ) : (
                <FileUp className="h-3.5 w-3.5 text-slate-600" />
              )}
              <span>{importing ? 'Parsing...' : 'Import .pptx'}</span>
            </button>
          )}

          <ShareFileButton
            isSharing={isSharingFile}
            shareTitle="Show this slide on every participant's screen"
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
              <Group label="Presentation">
                <button
                  type="button"
                  onClick={onOpenFiles}
                  className="px-2.5 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-[#7c5dfa]" /> All Meeting Files
                </button>
                {canUseTools && !isSlidesLocked && (
                  <button
                    type="button"
                    onClick={onTriggerImportPptx}
                    className="px-2.5 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
                  >
                    <FileUp className="h-3.5 w-3.5" /> Import .pptx
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-2.5 py-1 rounded-md glass-btn-secondary text-[11px] font-medium text-slate-900 inline-flex items-center gap-1"
                >
                  <Printer className="h-3.5 w-3.5" /> Print / PDF
                </button>
              </Group>
              <Group label="Info">
                <span className="px-2 text-[11px] text-slate-700 whitespace-nowrap">
                  Slide <strong>{activeSlideIndex + 1}</strong> of <strong>{slidesCount}</strong> ·{' '}
                  <strong>{activeSlide?.elements.length ?? 0}</strong> objects
                </span>
              </Group>
            </>
          )}

          {tab === 'home' && (
            <>
              <Group label="Slides">
                <div className="relative">
                  <RBtn
                    title="New slide layout"
                    active={showLayouts}
                    onClick={() => setShowLayouts((v) => !v)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span className="text-[10px]">New Slide</span>
                  </RBtn>
                  {showLayouts && (
                    <div className="fixed mt-1 z-[120] rounded-xl glass-menu p-1.5 flex flex-col gap-0.5 text-[11px] min-w-[150px]">
                      {(
                        [
                          ['title', 'Title Slide'],
                          ['title-content', 'Title + Content'],
                          ['two-column', 'Two Columns'],
                          ['section', 'Section Header'],
                          ['blank', 'Blank Slide'],
                        ] as const
                      ).map(([layout, label]) => (
                        <button
                          key={layout}
                          type="button"
                          onClick={() => {
                            onAddSlideLayout(layout);
                            setShowLayouts(false);
                          }}
                          className="px-2 py-1 rounded text-left hover:bg-white/50 text-slate-900"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <RBtn title="Duplicate slide" disabled={!effectiveCanEdit || !activeSlide} onClick={onDuplicateSlide}>
                  <Copy className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn title="Move slide up" disabled={!effectiveCanEdit || activeSlideIndex <= 0} onClick={() => onMoveSlide(-1)}>
                  <ArrowUp className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Move slide down"
                  disabled={!effectiveCanEdit || activeSlideIndex >= slidesCount - 1}
                  onClick={() => onMoveSlide(1)}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Delete slide"
                  disabled={!effectiveCanEdit || slidesCount <= 1}
                  onClick={onDeleteSlide}
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                </RBtn>
              </Group>

              <Group label="Font">
                <select
                  aria-label="Font family"
                  disabled={!effectiveCanEdit || !isTextLike}
                  value={selectedElement?.fontFamily || 'Inter'}
                  onChange={(e) => onUpdateElement({ fontFamily: e.target.value })}
                  className="h-7 rounded glass-input px-1.5 text-[11px] text-slate-900 max-w-[105px] disabled:opacity-40"
                >
                  {SLIDE_FONTS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
                <RBtn
                  title="Decrease font size"
                  disabled={!effectiveCanEdit || !isTextLike}
                  onClick={() =>
                    onUpdateElement({
                      fontSize: Math.max(9, (selectedElement?.fontSize ?? 18) - 2),
                    })
                  }
                >
                  <span className="text-[11px] font-semibold">A-</span>
                </RBtn>
                <span className="w-6 text-center font-mono text-[11px] text-slate-900">
                  {selectedElement?.fontSize ?? '—'}
                </span>
                <RBtn
                  title="Increase font size"
                  disabled={!effectiveCanEdit || !isTextLike}
                  onClick={() =>
                    onUpdateElement({
                      fontSize: Math.min(96, (selectedElement?.fontSize ?? 18) + 2),
                    })
                  }
                >
                  <span className="text-[11px] font-semibold">A+</span>
                </RBtn>
                <RBtn
                  title="Bold"
                  disabled={!effectiveCanEdit || !isTextLike}
                  active={selectedElement?.fontWeight === 'bold'}
                  onClick={() =>
                    onUpdateElement({
                      fontWeight: selectedElement?.fontWeight === 'bold' ? 'normal' : 'bold',
                    })
                  }
                >
                  <Bold className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Italic"
                  disabled={!effectiveCanEdit || !isTextLike}
                  active={selectedElement?.fontStyle === 'italic'}
                  onClick={() =>
                    onUpdateElement({
                      fontStyle: selectedElement?.fontStyle === 'italic' ? 'normal' : 'italic',
                    })
                  }
                >
                  <Italic className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Underline"
                  disabled={!effectiveCanEdit || !isTextLike}
                  active={selectedElement?.textDecoration === 'underline'}
                  onClick={() =>
                    onUpdateElement({
                      textDecoration:
                        selectedElement?.textDecoration === 'underline' ? 'none' : 'underline',
                    })
                  }
                >
                  <UnderlineIcon className="h-3.5 w-3.5" />
                </RBtn>
                <input
                  type="color"
                  title="Text color"
                  disabled={!effectiveCanEdit || !isTextLike}
                  value={selectedElement?.color || '#09090b'}
                  onChange={(e) => onUpdateElement({ color: e.target.value })}
                  className="h-6 w-6 rounded border border-white/50 bg-transparent cursor-pointer disabled:opacity-40"
                />
              </Group>

              <Group label="Paragraph">
                {(['left', 'center', 'right'] as const).map((al) => (
                  <RBtn
                    key={al}
                    title={`Align ${al}`}
                    disabled={!effectiveCanEdit || !isTextLike}
                    active={(selectedElement?.textAlign ?? 'left') === al}
                    onClick={() => onUpdateElement({ textAlign: al })}
                  >
                    {al === 'left' ? (
                      <AlignLeft className="h-3.5 w-3.5" />
                    ) : al === 'center' ? (
                      <AlignCenter className="h-3.5 w-3.5" />
                    ) : (
                      <AlignRight className="h-3.5 w-3.5" />
                    )}
                  </RBtn>
                ))}
                <select
                  aria-label="Vertical align"
                  disabled={!effectiveCanEdit || !isTextLike}
                  value={selectedElement?.verticalAlign || 'top'}
                  onChange={(e) =>
                    onUpdateElement({
                      verticalAlign: e.target.value as SlideElement['verticalAlign'],
                    })
                  }
                  className="h-7 rounded glass-input px-1 text-[10px] text-slate-900 disabled:opacity-40"
                >
                  <option value="top">Top</option>
                  <option value="middle">Middle</option>
                  <option value="bottom">Bottom</option>
                </select>
                <RBtn
                  title="Toggle bullet prefix on lines"
                  disabled={!effectiveCanEdit || !isTextLike}
                  onClick={() => {
                    const txt = selectedElement?.text || '';
                    const lines = txt.split('\n');
                    const allBulleted = lines.every((l) => !l.trim() || l.trim().startsWith('• '));
                    const next = lines
                      .map((l) =>
                        !l.trim()
                          ? l
                          : allBulleted
                            ? l.replace(/^\s*•\s?/, '')
                            : `• ${l}`
                      )
                      .join('\n');
                    onUpdateElement({ text: next });
                  }}
                >
                  <span className="text-[11px] font-bold">•</span>
                </RBtn>
              </Group>

              <Group label="Shape & Arrange">
                <input
                  type="color"
                  title="Fill color"
                  disabled={!effectiveCanEdit || !selectedElement || selectedElement.type === 'line' || selectedElement.type === 'image'}
                  value={selectedElement?.bgColor || '#f4f4f5'}
                  onChange={(e) => onUpdateElement({ bgColor: e.target.value })}
                  className="h-6 w-6 rounded border border-white/50 bg-transparent cursor-pointer disabled:opacity-40"
                />
                <input
                  type="color"
                  title="Border color"
                  disabled={!effectiveCanEdit || !selectedElement || selectedElement.type === 'image'}
                  value={selectedElement?.borderColor || '#a1a1aa'}
                  onChange={(e) =>
                    onUpdateElement({
                      borderColor: e.target.value,
                      borderWidth: selectedElement?.borderWidth ?? 2,
                    })
                  }
                  className="h-6 w-6 rounded border border-white/50 bg-transparent cursor-pointer disabled:opacity-40"
                />
                <RBtn
                  title="Rotate -15°"
                  disabled={!effectiveCanEdit || !selectedElement}
                  onClick={() =>
                    onUpdateElement({
                      rotation: (((selectedElement?.rotation ?? 0) - 15) + 360) % 360,
                    })
                  }
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Rotate +15°"
                  disabled={!effectiveCanEdit || !selectedElement}
                  onClick={() =>
                    onUpdateElement({
                      rotation: ((selectedElement?.rotation ?? 0) + 15) % 360,
                    })
                  }
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Bring to front"
                  disabled={!effectiveCanEdit || !selectedElement}
                  onClick={() => onReorderElement('front')}
                >
                  <Layers className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Send to back"
                  disabled={!effectiveCanEdit || !selectedElement}
                  onClick={() => onReorderElement('back')}
                >
                  <span className="text-[10px]">Back</span>
                </RBtn>
                <RBtn
                  title="Duplicate element"
                  disabled={!effectiveCanEdit || !selectedElement}
                  onClick={onDuplicateElement}
                >
                  <Copy className="h-3.5 w-3.5" />
                </RBtn>
                <RBtn
                  title="Delete element"
                  disabled={!effectiveCanEdit || !selectedElement}
                  onClick={onDeleteElement}
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                </RBtn>
              </Group>
            </>
          )}

          {tab === 'insert' && (
            <>
              <Group label="Text">
                <RBtn title="Insert heading" onClick={() => onAddElement('heading')}>
                  <Heading className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Heading</span>
                </RBtn>
                <RBtn title="Insert text box" onClick={() => onAddElement('text')}>
                  <Type className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Text Box</span>
                </RBtn>
                <RBtn title="Insert date & time" onClick={onInsertDate}>
                  <Calendar className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Date</span>
                </RBtn>
                <RBtn title="Insert slide number" onClick={() => onInsertSlideNumber(false)}>
                  <Hash className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Slide #</span>
                </RBtn>
              </Group>

              <Group label="Shapes">
                <RBtn title="Rectangle" onClick={() => onAddElement('rect')}>
                  <Square className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Rect</span>
                </RBtn>
                <RBtn title="Rounded callout" onClick={() => onAddElement('callout')}>
                  <span className="text-[10px]">Callout</span>
                </RBtn>
                <RBtn title="Circle" onClick={() => onAddElement('circle')}>
                  <Circle className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Circle</span>
                </RBtn>
                <RBtn title="Line" onClick={() => onAddElement('line')}>
                  <Minus className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Line</span>
                </RBtn>
              </Group>

              <Group label="Media & Tables">
                <RBtn title="Insert image" onClick={onTriggerInsertImage}>
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Image</span>
                </RBtn>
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
                    <div className="fixed mt-1 z-[120] rounded-xl glass-menu p-2 flex flex-col gap-1 text-[11px] min-w-[130px]">
                      {[
                        [2, 2],
                        [3, 3],
                        [4, 3],
                        [4, 4],
                        [5, 4],
                      ].map(([r, c]) => (
                        <button
                          key={`${r}x${c}`}
                          type="button"
                          onClick={() => {
                            onAddTableSize(r, c);
                            setShowTablePicker(false);
                          }}
                          className="px-2 py-1 rounded text-left hover:bg-white/50 text-slate-900"
                        >
                          {r} rows × {c} cols
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {selectedElement?.type === 'table' && (
                  <>
                    <RBtn title="Add table row" onClick={() => onModifyTable('addRow')}>
                      <span className="text-[10px]">+Row</span>
                    </RBtn>
                    <RBtn title="Remove last row" onClick={() => onModifyTable('delRow')}>
                      <span className="text-[10px] text-rose-700">-Row</span>
                    </RBtn>
                    <RBtn title="Add table col" onClick={() => onModifyTable('addCol')}>
                      <span className="text-[10px]">+Col</span>
                    </RBtn>
                    <RBtn title="Remove last col" onClick={() => onModifyTable('delCol')}>
                      <span className="text-[10px] text-rose-700">-Col</span>
                    </RBtn>
                  </>
                )}
              </Group>

              <Group label="Symbols">
                <RBtn
                  title="Insert symbol"
                  active={showSymbols}
                  onClick={() => setShowSymbols((v) => !v)}
                >
                  <span className="text-xs font-serif">Ω</span>
                  <span className="text-[10px]">Symbol</span>
                </RBtn>
                {showSymbols && (
                  <div className="flex items-center gap-0.5 max-w-[230px] overflow-x-auto no-scrollbar">
                    {SYMBOLS.map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => onInsertSymbol(sym)}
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

          {tab === 'design' && (
            <>
              <Group label="Themes">
                {SLIDE_THEMES.map((th) => (
                  <button
                    key={th.label}
                    type="button"
                    disabled={!effectiveCanEdit || !activeSlide}
                    title={th.label}
                    onClick={() => onUpdateSlideMeta({ background: th.bg })}
                    className="h-6 w-7 rounded border border-slate-400/50 shadow-sm hover:scale-105 transition disabled:opacity-40"
                    style={{ backgroundColor: th.bg }}
                  />
                ))}
                <input
                  type="color"
                  disabled={!effectiveCanEdit || !activeSlide}
                  value={activeSlide?.background || '#ffffff'}
                  onChange={(e) => onUpdateSlideMeta({ background: e.target.value })}
                  title="Custom background color"
                  className="h-6 w-6 rounded border border-white/50 bg-transparent cursor-pointer ml-1"
                />
              </Group>
              <Group label="Apply">
                <RBtn
                  title="Apply current slide theme to all slides"
                  disabled={!effectiveCanEdit || !activeSlide}
                  onClick={() => {
                    const bg = activeSlide?.background || '#ffffff';
                    const matched = SLIDE_THEMES.find((t) => t.bg.toLowerCase() === bg.toLowerCase());
                    onApplyThemeAll(bg, matched?.text || '#09090b');
                  }}
                >
                  <span className="text-[10px]">Apply to All Slides</span>
                </RBtn>
                <RBtn
                  title="Add slide numbers to all slides"
                  onClick={() => onInsertSlideNumber(true)}
                >
                  <span className="text-[10px]">Number All Slides</span>
                </RBtn>
              </Group>
            </>
          )}

          {tab === 'transitions' && (
            <>
              <Group label="Slide Transition">
                {(['none', 'fade', 'slide', 'zoom'] as const).map((tr) => (
                  <RBtn
                    key={tr}
                    disabled={!effectiveCanEdit || !activeSlide}
                    title={`${tr} transition`}
                    active={(activeSlide?.transition ?? 'none') === tr}
                    onClick={() => onUpdateSlideMeta({ transition: tr })}
                  >
                    <span className="text-[10px] capitalize">{tr}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Timing">
                <RBtn disabled={false} title="Preview transition" onClick={onPreviewTransition}>
                  <Play className="h-3 w-3" />
                  <span className="text-[10px]">Preview</span>
                </RBtn>
                <RBtn
                  title="Apply transition to all slides"
                  disabled={!effectiveCanEdit || !activeSlide}
                  onClick={() => onApplyTransitionAll(activeSlide?.transition ?? 'none')}
                >
                  <span className="text-[10px]">Apply to All</span>
                </RBtn>
              </Group>
            </>
          )}

          {tab === 'slideshow' && (
            <Group label="Start Slide Show">
              <RBtn
                disabled={false}
                title="Play from Slide 1"
                onClick={() => onStartSlideShow(true)}
              >
                <Play className="h-3.5 w-3.5 text-emerald-700" />
                <span className="text-[10px] font-medium">From Beginning</span>
              </RBtn>
              <RBtn
                disabled={false}
                title="Play from current slide"
                onClick={() => onStartSlideShow(false)}
              >
                <Play className="h-3.5 w-3.5 text-[#7c5dfa]" />
                <span className="text-[10px] font-medium">From Current Slide</span>
              </RBtn>
            </Group>
          )}

          {tab === 'review' && (
            <>
              <Group label="Presentation Tools">
                <RBtn
                  title="Toggle laser pointer"
                  active={laserMode}
                  onClick={onToggleLaser}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Laser</span>
                </RBtn>
                <RBtn
                  disabled={false}
                  title="Toggle speaker notes"
                  active={showNotes}
                  onClick={onToggleNotes}
                >
                  <span className="text-[10px]">Speaker Notes</span>
                </RBtn>
              </Group>
              <Group label="Approval Status">
                <span className="px-2 text-[11px] text-slate-700">
                  {isController
                    ? `${pendingChanges.length} pending request${pendingChanges.length === 1 ? '' : 's'}`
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
                {(['fit', 0.75, 1, 1.25] as const).map((z) => (
                  <RBtn
                    key={String(z)}
                    disabled={false}
                    title={`Zoom ${z === 'fit' ? 'Fit' : `${Math.round(z * 100)}%`}`}
                    active={stageZoomMode === z}
                    onClick={() => onChangeStageZoom(z)}
                  >
                    <span className="text-[10px]">{z === 'fit' ? 'Fit' : `${Math.round(z * 100)}%`}</span>
                  </RBtn>
                ))}
              </Group>
              <Group label="Show">
                <RBtn
                  disabled={false}
                  title="Toggle grid overlay"
                  active={showGrid}
                  onClick={onToggleGrid}
                >
                  <Grid3X3 className="h-3.5 w-3.5" />
                  <span className="text-[10px]">Grid</span>
                </RBtn>
                <RBtn
                  disabled={false}
                  title="Toggle slide filmstrip"
                  active={showFilmstrip}
                  onClick={onToggleFilmstrip}
                >
                  <span className="text-[10px]">Filmstrip</span>
                </RBtn>
                <RBtn
                  disabled={false}
                  title="Toggle speaker notes"
                  active={showNotes}
                  onClick={onToggleNotes}
                >
                  <span className="text-[10px]">Notes</span>
                </RBtn>
              </Group>
            </>
          )}
        </div>
      )}
    </div>
  );
}

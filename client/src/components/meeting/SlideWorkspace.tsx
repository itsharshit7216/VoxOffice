import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Circle,
  Copy,
  Crown,
  Eye,
  FileUp,
  Heading,
  ImagePlus,
  Layers,
  Minus,
  Plus,
  Presentation,
  Printer,
  Radio,
  Sparkles,
  Square,
  Table as TableIcon,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import * as Y from 'yjs';
import { EmptyState, LoadingSpinner } from '@/components/ui/empty-state';
import { importPptxFile } from '@/services/api';
import {
  addSlideElementInYDoc,
  createSlideInYDoc,
  deleteSlideElementInYDoc,
  deleteSlideInYDoc,
  readSlidesFromYDoc,
  updateSlideElementInYDoc,
  updateSlideMetaInYDoc,
  type RoomRealtimeClient,
} from '@/services/roomClient';
import type {
  LaserCursor,
  Participant,
  PendingFileChangeMeta,
  PresenterState,
  SharedFileEditSettings,
  SlideData,
  SlideElement,
} from '@/types';
import { PendingChangesBanner } from './PendingChangesBanner';
import { ShareFileButton } from './ShareFileButton';

interface SlideWorkspaceProps {
  client: RoomRealtimeClient;
  roomCode: string;
  token: string;
  authToken?: string;
  selfId: string;
  canEdit: boolean;
  canPropose: boolean;
  isController: boolean;
  controllerName?: string;
  commitVersion: number;
  resolvedSignal: number;
  undoCount: number;
  isSlidesLocked: boolean;
  restrictedReason?: string;
  isPresenterOrHost: boolean;
  presenter: PresenterState;
  presenterName: string;
  followPresenter: boolean;
  lockFreeRoam: boolean;
  onToggleFollow: (follow: boolean) => void;
  isSharingFile?: boolean;
  shareSettings: SharedFileEditSettings;
  participants: Participant[];
  pendingChanges: PendingFileChangeMeta[];
  onShareWindow: (slideIndex: number) => void;
  onStopShareWindow: () => void;
  onUpdateShareSettings: (next: SharedFileEditSettings) => void;
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
  onProposeChange: (summary: string, updateBytes: Uint8Array, baseVersion: number) => void;
  onUndoLastCommit: () => void;
  laserCursors: LaserCursor[];
  onNotice: (level: 'info' | 'warning' | 'error', message: string) => void;
}

const SLIDE_W = 1280;
const SLIDE_H = 720;

export function SlideWorkspace({
  client,
  roomCode,
  token,
  authToken,
  selfId,
  canEdit,
  canPropose,
  isController,
  controllerName,
  commitVersion,
  resolvedSignal,
  undoCount,
  isSlidesLocked,
  restrictedReason,
  isPresenterOrHost,
  presenter,
  presenterName,
  followPresenter,
  lockFreeRoam,
  onToggleFollow,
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
  laserCursors,
  onNotice,
}: SlideWorkspaceProps) {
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
  const isLocalDraft = Boolean(canPropose && draftState);
  const activeYdoc = draftState?.ydoc ?? client.slidesYdoc;
  const effectiveCanEdit = canEdit || isLocalDraft;

  const [slides, setSlides] = useState<SlideData[]>(() => readSlidesFromYDoc(client.slidesYdoc));
  const [localSlideIndex, setLocalSlideIndex] = useState(presenter.activeSlideIndex);
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [editingElId, setEditingElId] = useState<string | null>(null);
  const [laserMode, setLaserMode] = useState(false);
  const [importing, setImporting] = useState(false);
  const [remoteSelections, setRemoteSelections] = useState<
    Record<string, { name: string; color: string; slideId: string; elementId: string }>
  >({});

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.72);
  const pptxFileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const createFreshLocalDraft = useCallback(() => {
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(client.slidesYdoc), 'seed');
    const baseVector = Y.encodeStateVector(client.slidesYdoc);
    setHasLocalChanges(false);
    setHasRemoteUpdates(false);
    setDraftSummary('');
    setDraftState({ ydoc, baseVector, baseVersion: commitVersion });
    setSelectedElId(null);
    setEditingElId(null);
  }, [client.slidesYdoc, commitVersion]);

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
        Y.applyUpdate(localDoc, Y.encodeStateAsUpdate(client.slidesYdoc), 'remote-sync');
      } else {
        setHasRemoteUpdates(true);
      }
    };
    localDoc.on('update', onLocalUpdate);
    client.slidesYdoc.on('update', onLiveUpdate);
    return () => {
      localDoc.off('update', onLocalUpdate);
      client.slidesYdoc.off('update', onLiveUpdate);
      const timer = window.setTimeout(() => {
        pendingDestroyTimersRef.current.delete(localDoc);
        localDoc.destroy();
      }, 0);
      pendingDestroyTimersRef.current.set(localDoc, timer);
    };
  }, [draftState, client.slidesYdoc]);

  const submitDraft = () => {
    if (!draftState) return;
    const diff = Y.encodeStateAsUpdate(draftState.ydoc, draftState.baseVector);
    if (diff.byteLength <= 2) {
      onNotice('warning', 'Make a local change before requesting permission.');
      return;
    }
    onProposeChange(
      draftSummary.trim() || 'Requested slide edit',
      diff,
      draftState.baseVersion
    );
    setDraftSummary('');
  };

  useEffect(() => {
    const sync = () => {
      setSlides(readSlidesFromYDoc(activeYdoc));
    };
    sync();
    activeYdoc.on('update', sync);
    return () => {
      activeYdoc.off('update', sync);
    };
  }, [activeYdoc]);

  useEffect(() => {
    if (followPresenter || lockFreeRoam) {
      setLocalSlideIndex(presenter.activeSlideIndex);
      setEditingElId(null);
      setSelectedElId(null);
    }
  }, [followPresenter, lockFreeRoam, presenter.activeSlideIndex, presenter.syncVersion]);

  const effectiveSlideIndex = Math.max(
    0,
    Math.min(
      slides.length - 1,
      followPresenter || lockFreeRoam ? presenter.activeSlideIndex : localSlideIndex
    )
  );
  const activeSlide = slides[effectiveSlideIndex] ?? slides[0];

  useEffect(() => {
    const el = stageWrapRef.current;
    if (!el) return;
    const compute = () => {
      const rect = el.getBoundingClientRect();
      const padW = Math.max(300, rect.width - 40);
      const padH = Math.max(220, rect.height - 40);
      const nextScale = Math.min(padW / SLIDE_W, padH / SLIDE_H, 1.05);
      setScale(Math.max(0.28, nextScale));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    client.setSelectedSlideElementAwareness(activeSlide?.id ?? null, selectedElId);
  }, [client, activeSlide?.id, selectedElId]);

  useEffect(() => {
    const onAw = () => {
      const map: Record<string, { name: string; color: string; slideId: string; elementId: string }> =
        {};
      for (const [cid, st] of client.slidesAwareness.getStates().entries()) {
        if (cid === client.slidesYdoc.clientID) continue;
        const user = st.user as { name?: string; color?: string } | undefined;
        const sel = st.selection as { slideId?: string; elementId?: string } | undefined;
        if (user?.name && sel?.slideId && sel?.elementId) {
          map[sel.elementId] = {
            name: user.name,
            color: user.color || '#2563eb',
            slideId: sel.slideId,
            elementId: sel.elementId,
          };
        }
      }
      setRemoteSelections(map);
    };
    client.slidesAwareness.on('change', onAw);
    return () => {
      client.slidesAwareness.off('change', onAw);
    };
  }, [client]);

  const selectedElement = useMemo(
    () => activeSlide?.elements.find((e) => e.id === selectedElId) ?? null,
    [activeSlide, selectedElId]
  );

  // Delete selected element with Delete/Backspace when not editing text
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!effectiveCanEdit || !selectedElId || editingElId || !activeSlide) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElId);
        setSelectedElId(null);
      } else if (e.key === 'Escape') {
        setSelectedElId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [effectiveCanEdit, selectedElId, editingElId, activeSlide, activeYdoc]);

  const selectSlide = (idx: number) => {
    setSelectedElId(null);
    setEditingElId(null);
    if (lockFreeRoam && !isPresenterOrHost) {
      onNotice('warning', 'Free-roam navigation locked by host.');
      return;
    }
    setLocalSlideIndex(idx);
    if (isPresenterOrHost && (followPresenter || presenter.presenterId === selfId)) {
      client.sendPresenterNav('slides', idx);
    } else if (followPresenter && !isPresenterOrHost) {
      onToggleFollow(false);
    }
  };

  const startDragElement = (
    e: React.PointerEvent,
    el: SlideElement,
    mode: 'move' | 'resize'
  ) => {
    if (!effectiveCanEdit || editingElId === el.id || laserMode) return;
    e.stopPropagation();
    setSelectedElId(el.id);

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = el.x;
    const origY = el.y;
    const origW = el.w;
    const origH = el.h;

    const onMove = (mv: PointerEvent) => {
      const dx = Math.round((mv.clientX - startX) / scale);
      const dy = Math.round((mv.clientY - startY) / scale);
      if (mode === 'move') {
        const nx = Math.max(0, Math.min(SLIDE_W - origW, origX + dx));
        const ny = Math.max(0, Math.min(SLIDE_H - origH, origY + dy));
        updateSlideElementInYDoc(activeYdoc, activeSlide.id, el.id, { x: nx, y: ny });
      } else {
        const nw = Math.max(60, Math.min(SLIDE_W - origX, origW + dx));
        const nh = Math.max(32, Math.min(SLIDE_H - origY, origH + dy));
        updateSlideElementInYDoc(activeYdoc, activeSlide.id, el.id, { w: nw, h: nh });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const addElement = (kind: SlideElement['type']) => {
    if (!effectiveCanEdit || !activeSlide) return;
    const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
    const offset = (activeSlide.elements.length % 5) * 24;
    const isLightBg = activeSlide.background.toLowerCase() === '#ffffff';
    const textCol = isLightBg ? '#09090b' : '#fafafa';

    const presets: Record<SlideElement['type'], Omit<SlideElement, 'id'>> = {
      heading: {
        type: 'heading',
        x: 90 + offset,
        y: 80 + offset,
        w: 680,
        h: 72,
        text: 'Heading',
        fontSize: 36,
        fontWeight: 'bold',
        textAlign: 'left',
        color: textCol,
        zIndex: maxZ + 1,
      },
      text: {
        type: 'text',
        x: 110 + offset,
        y: 180 + offset,
        w: 520,
        h: 120,
        text: 'Double-click to edit text',
        fontSize: 20,
        fontWeight: 'normal',
        textAlign: 'left',
        color: isLightBg ? '#27272a' : '#e4e4e7',
        zIndex: maxZ + 1,
      },
      rect: {
        type: 'rect',
        x: 160 + offset,
        y: 180 + offset,
        w: 320,
        h: 160,
        text: '',
        fontSize: 18,
        fontWeight: 'normal',
        textAlign: 'center',
        color: '#09090b',
        bgColor: '#f4f4f5',
        borderColor: '#d4d4d8',
        zIndex: maxZ + 1,
      },
      callout: {
        type: 'callout',
        x: 140 + offset,
        y: 360 + offset,
        w: 640,
        h: 100,
        text: 'Note',
        fontSize: 18,
        fontWeight: 'normal',
        textAlign: 'left',
        color: '#09090b',
        bgColor: '#f4f4f5',
        borderColor: '#71717a',
        zIndex: maxZ + 1,
      },
      circle: {
        type: 'circle',
        x: 320 + offset,
        y: 220 + offset,
        w: 160,
        h: 160,
        text: '',
        fontSize: 18,
        fontWeight: 'bold',
        textAlign: 'center',
        color: '#09090b',
        bgColor: '#f4f4f5',
        borderColor: '#a1a1aa',
        zIndex: maxZ + 1,
      },
      line: {
        type: 'line',
        x: 120,
        y: 340 + offset,
        w: 960,
        h: 16,
        borderColor: isLightBg ? '#27272a' : '#e4e4e7',
        color: isLightBg ? '#27272a' : '#e4e4e7',
        zIndex: maxZ + 1,
      },
      table: {
        type: 'table',
        x: 140 + offset,
        y: 200 + offset,
        w: 640,
        h: 200,
        rows: [
          ['Column 1', 'Column 2', 'Column 3'],
          ['', '', ''],
          ['', '', ''],
        ],
        zIndex: maxZ + 1,
      },
      image: {
        type: 'image',
        x: 240,
        y: 160,
        w: 440,
        h: 280,
        zIndex: maxZ + 1,
      },
    };

    const newId = addSlideElementInYDoc(activeYdoc, activeSlide.id, presets[kind]);
    setSelectedElId(newId);
    setLaserMode(false);
  };

  const MAX_PPTX_BYTES = 10 * 1024 * 1024;
  const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeSlide || !effectiveCanEdit) return;
    if (file.size > MAX_IMAGE_BYTES) {
      onNotice('warning', 'Slide images must be 2 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      const maxZ = activeSlide.elements.reduce((m, el) => Math.max(m, el.zIndex), 0);
      const id = addSlideElementInYDoc(activeYdoc, activeSlide.id, {
        type: 'image',
        x: 240,
        y: 140,
        w: 480,
        h: 320,
        src: dataUrl,
        zIndex: maxZ + 1,
      });
      setSelectedElId(id);
    };
    reader.readAsDataURL(file);
  };

  const handleImportPptx = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_PPTX_BYTES) {
      onNotice('error', 'Presentation exceeds the 10 MB file size limit.');
      return;
    }
    setImporting(true);
    try {
      const res = await importPptxFile(roomCode, token, file);
      setLocalSlideIndex(0);
      if (isPresenterOrHost) {
        client.sendPresenterNav('slides', 0);
      }
      onNotice('info', `Imported ${file.name} (${res.slidesCount} slides).`);
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Failed to import .pptx');
    } finally {
      setImporting(false);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!laserMode || !activeSlide) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round((e.clientX - rect.left) / scale);
    const y = Math.round((e.clientY - rect.top) / scale);
    client.sendLaserPointer(effectiveSlideIndex, x, y, true);
  };

  const visibleLasers = laserCursors.filter(
    (l) => l.active && l.slideIndex === effectiveSlideIndex && Date.now() - l.updatedAt < 4000
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent">
      {/* Toolbar */}
      <div className="no-print relative z-30 border-b glass-bar px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md glass-subpanel text-xs text-slate-900">
            <Radio className="h-3 w-3 text-emerald-600" />
            <span className="font-medium">{presenterName}</span>
            <span className="text-slate-600">· Slide {presenter.activeSlideIndex + 1}</span>
          </div>

          {!isPresenterOrHost && (
            <button
              type="button"
              disabled={lockFreeRoam}
              onClick={() => onToggleFollow(!followPresenter)}
              className={`px-2.5 py-1 rounded-md text-xs border transition flex items-center gap-1.5 ${
                followPresenter
                  ? 'glass-btn-secondary text-slate-900'
                  : 'border-amber-500/45 bg-amber-500/18 text-amber-900 backdrop-blur-md'
              } disabled:opacity-50`}
            >
              <Eye className="h-3.5 w-3.5" />
              {followPresenter ? 'Following' : 'Snap to presenter'}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {effectiveCanEdit && (
            <>
              <button
                type="button"
                onClick={() => setLaserMode((v) => !v)}
                className={`px-2 py-1 rounded-md text-xs flex items-center gap-1 border transition ${
                  laserMode
                    ? 'bg-rose-600 border-rose-400 text-white'
                    : 'glass-btn-secondary text-slate-900'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Laser
              </button>
              <div className="h-4 w-px bg-white/40 mx-1" />
              <button
                type="button"
                onClick={() => addElement('heading')}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Heading"
              >
                <Heading className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => addElement('text')}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Text box"
              >
                <Type className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => addElement('rect')}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Rectangle"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => addElement('circle')}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Circle"
              >
                <Circle className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => addElement('line')}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Line"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => addElement('table')}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Table"
              >
                <TableIcon className="h-3.5 w-3.5" />
              </button>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleImageUpload}
              />
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="p-1.5 rounded-md text-slate-700 hover:bg-white/30 hover:text-slate-950 transition"
                title="Image"
              >
                <ImagePlus className="h-3.5 w-3.5" />
              </button>
              <div className="h-4 w-px bg-white/40 mx-1" />
            </>
          )}

          {isController && (
            <>
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#7c5dfa]/15 border border-violet-400/40 text-[11px] font-semibold text-violet-900">
                <Crown className="h-3 w-3 text-[#7c5dfa]" />
                Controller
              </span>
              <button
                type="button"
                disabled={undoCount === 0}
                onClick={onUndoLastCommit}
                title={
                  undoCount > 0
                    ? `Undo latest committed change (${undoCount} available)`
                    : 'No committed changes to undo'
                }
                className="px-2.5 py-1 rounded-md glass-btn-secondary disabled:opacity-45 text-xs font-medium text-slate-900 flex items-center gap-1 transition"
              >
                <Undo2 className="h-3.5 w-3.5 text-slate-700" />
                <span>Undo{undoCount > 0 ? ` (${undoCount})` : ''}</span>
              </button>
            </>
          )}
          <input
            ref={pptxFileInputRef}
            type="file"
            accept=".pptx"
            className="hidden"
            onChange={handleImportPptx}
          />
          {canEdit && !isLocalDraft && (
            <button
              type="button"
              disabled={importing}
              onClick={() => pptxFileInputRef.current?.click()}
              className="px-2.5 py-1 rounded-md glass-btn-secondary disabled:opacity-55 text-xs font-medium text-slate-900 flex items-center gap-1.5 transition"
            >
              {importing ? (
                <LoadingSpinner className="h-3.5 w-3.5 text-slate-700" />
              ) : (
                <FileUp className="h-3.5 w-3.5 text-slate-600" />
              )}
              {importing ? 'Parsing...' : 'Import .pptx'}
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
            onShare={() => onShareWindow(effectiveSlideIndex)}
            onStopShare={onStopShareWindow}
            onUpdateSettings={onUpdateShareSettings}
            onReviewChange={onReviewChange}
          />
          <button
            type="button"
            onClick={() => window.print()}
            className="px-2 py-1 rounded-md glass-btn-secondary text-xs text-slate-900 transition"
            title="Print / Save PDF"
          >
            <Printer className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Selected Element Properties Bar */}
      {effectiveCanEdit && selectedElement && activeSlide && (
        <div className="no-print border-b glass-bar px-3 py-1 flex flex-wrap items-center gap-2.5 text-xs">
          {selectedElement.type !== 'image' &&
            selectedElement.type !== 'line' &&
            selectedElement.type !== 'table' && (
              <>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
                        fontSize: Math.max(12, (selectedElement.fontSize ?? 18) - 2),
                      })
                    }
                    className="px-1.5 py-0.5 rounded glass-btn-secondary text-slate-900 transition"
                  >
                    A-
                  </button>
                  <span className="w-6 text-center font-mono text-slate-900 font-medium">
                    {selectedElement.fontSize ?? 18}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
                        fontSize: Math.min(72, (selectedElement.fontSize ?? 18) + 2),
                      })
                    }
                    className="px-1.5 py-0.5 rounded glass-btn-secondary text-slate-900 transition"
                  >
                    A+
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
                      fontWeight: selectedElement.fontWeight === 'bold' ? 'normal' : 'bold',
                    })
                  }
                  className={`p-1 rounded transition ${
                    selectedElement.fontWeight === 'bold'
                      ? 'glass-btn-primary text-white'
                      : 'glass-btn-secondary text-slate-900'
                  }`}
                >
                  <Bold className="h-3 w-3" />
                </button>

                <div className="flex items-center gap-0.5 glass-subpanel rounded p-0.5">
                  {(['left', 'center', 'right'] as const).map((al) => (
                    <button
                      key={al}
                      type="button"
                      onClick={() =>
                        updateSlideElementInYDoc(
                          activeYdoc,
                          activeSlide.id,
                          selectedElement.id,
                          { textAlign: al }
                        )
                      }
                      className={`p-1 rounded transition ${
                        (selectedElement.textAlign ?? 'left') === al
                          ? 'glass-btn-primary text-white'
                          : 'text-slate-600 hover:text-slate-950'
                      }`}
                    >
                      {al === 'left' ? (
                        <AlignLeft className="h-3 w-3" />
                      ) : al === 'center' ? (
                        <AlignCenter className="h-3 w-3" />
                      ) : (
                        <AlignRight className="h-3 w-3" />
                      )}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  {['#09090b', '#fafafa', '#2563eb', '#059669', '#dc2626'].map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() =>
                        updateSlideElementInYDoc(
                          activeYdoc,
                          activeSlide.id,
                          selectedElement.id,
                          { color: c }
                        )
                      }
                      className="h-3.5 w-3.5 rounded-full border border-white/60 shadow-sm"
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </>
            )}

          {selectedElement.bgColor !== undefined && (
            <div className="flex items-center gap-1">
              <span className="text-slate-700 font-medium">Fill:</span>
              {['#ffffff', '#f4f4f5', '#18181b', '#eff6ff', '#ecfdf5'].map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() =>
                    updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
                      bgColor: c,
                    })
                  }
                  className="h-3.5 w-3.5 rounded border border-white/60 shadow-sm"
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          )}

          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
                updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
                  zIndex: maxZ + 1,
                });
              }}
              className="px-2 py-0.5 rounded glass-btn-secondary text-slate-900 flex items-center gap-1 transition"
            >
              <Layers className="h-3 w-3" /> Front
            </button>
            <button
              type="button"
              onClick={() => {
                const { id: _ignore, ...rest } = selectedElement;
                const copyId = addSlideElementInYDoc(activeYdoc, activeSlide.id, {
                  ...rest,
                  x: Math.min(SLIDE_W - rest.w, rest.x + 24),
                  y: Math.min(SLIDE_H - rest.h, rest.y + 24),
                  zIndex: rest.zIndex + 1,
                });
                setSelectedElId(copyId);
              }}
              className="px-2 py-0.5 rounded glass-btn-secondary text-slate-900 flex items-center gap-1 transition"
            >
              <Copy className="h-3 w-3" /> Duplicate
            </button>
            <button
              type="button"
              onClick={() => {
                deleteSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id);
                setSelectedElId(null);
              }}
              className="px-2 py-0.5 rounded border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 flex items-center gap-1 transition"
            >
              <Trash2 className="h-3 w-3" /> Delete
            </button>
          </div>
        </div>
      )}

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
          restrictedReason || (isSlidesLocked ? 'Slide deck locked by host.' : 'Read-only access.')
        }
        controllerName={controllerName}
        selfId={selfId}
      />

      {/* Filmstrip + Canvas */}
      <div className="flex-1 flex min-h-0">
        <div className="no-print w-44 border-r glass-bar flex flex-col min-h-0">
          <div className="p-2.5 border-b border-white/30 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">Slides ({slides.length})</span>
            {effectiveCanEdit && (
              <button
                type="button"
                onClick={() => {
                  createSlideInYDoc(activeYdoc);
                  selectSlide(slides.length);
                }}
                className="px-2 py-0.5 rounded glass-btn-primary text-white text-[11px] font-medium flex items-center gap-1 transition"
              >
                <Plus className="h-3 w-3" /> Add
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-2">
            {slides.map((s, idx) => {
              const isSelected = idx === effectiveSlideIndex;
              const isPresenterHere = idx === presenter.activeSlideIndex;
              return (
                <div
                  key={s.id}
                  onClick={() => selectSlide(idx)}
                  className={`group relative rounded-lg border p-1.5 cursor-pointer transition ${
                    isSelected
                      ? 'border-[#7c5dfa]/65 bg-white/30 shadow-sm'
                      : 'glass-subpanel hover:bg-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-mono font-medium text-slate-700">
                      {idx + 1}
                    </span>
                    <div className="flex items-center gap-1">
                      {isPresenterHere && (
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="Live" />
                      )}
                      {effectiveCanEdit && slides.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSlideInYDoc(activeYdoc, s.id);
                            if (effectiveSlideIndex >= slides.length - 1) {
                              selectSlide(Math.max(0, slides.length - 2));
                            }
                          }}
                          className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-slate-600 hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div
                    className="w-full aspect-video rounded overflow-hidden border border-white/40 relative"
                    style={{ backgroundColor: s.background }}
                  >
                    <div
                      className="origin-top-left pointer-events-none"
                      style={{ width: SLIDE_W, height: SLIDE_H, transform: 'scale(0.115)' }}
                    >
                      {s.elements.map((el) => (
                        <div
                          key={el.id}
                          style={{
                            position: 'absolute',
                            left: el.x,
                            top: el.y,
                            width: el.w,
                            height: el.h,
                            backgroundColor: el.bgColor,
                            color: el.color,
                            fontSize: el.fontSize,
                            fontWeight: el.fontWeight,
                            overflow: 'hidden',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {el.type === 'image' && el.src ? (
                            <img src={el.src} alt="" className="w-full h-full object-contain" />
                          ) : (
                            el.text
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div
            ref={stageWrapRef}
            onClick={() => {
              setSelectedElId(null);
              setEditingElId(null);
            }}
            className="flex-1 flex items-center justify-center p-5 overflow-hidden bg-transparent"
          >
            {!activeSlide ? (
              <EmptyState
                icon={Presentation}
                title="No slides yet"
                description={
                  effectiveCanEdit
                    ? 'Create your first slide or import a .pptx deck to start collaborating.'
                    : 'Waiting for the presenter to add slides.'
                }
                action={
                  effectiveCanEdit ? (
                    <button
                      type="button"
                      onClick={() => {
                        createSlideInYDoc(activeYdoc);
                        selectSlide(0);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium transition"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add first slide
                    </button>
                  ) : undefined
                }
              />
            ) : (
              <div
                style={{ width: SLIDE_W * scale, height: SLIDE_H * scale }}
                className="print-area relative rounded-xl overflow-hidden glass-panel shrink-0"
              >
                <div
                  onPointerMove={handleStagePointerMove}
                  onPointerLeave={() => {
                    if (laserMode) client.sendLaserPointer(effectiveSlideIndex, 0, 0, false);
                  }}
                  style={{
                    width: SLIDE_W,
                    height: SLIDE_H,
                    transform: `scale(${scale})`,
                    transformOrigin: 'top left',
                    backgroundColor: activeSlide.background,
                    cursor: laserMode ? 'crosshair' : 'default',
                  }}
                  className="relative select-none"
                >
                  {activeSlide.elements.map((el) => {
                    const isSelected = el.id === selectedElId;
                    const isEditing = el.id === editingElId;
                    const remoteSel =
                      remoteSelections[el.id]?.slideId === activeSlide.id
                        ? remoteSelections[el.id]
                        : null;

                    return (
                      <div
                        key={el.id}
                        onPointerDown={(e) => startDragElement(e, el, 'move')}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (effectiveCanEdit && !laserMode) setSelectedElId(el.id);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          if (effectiveCanEdit && el.type !== 'image' && el.type !== 'line') {
                            setSelectedElId(el.id);
                            setEditingElId(el.id);
                          }
                        }}
                        style={{
                          position: 'absolute',
                          left: el.x,
                          top: el.y,
                          width: el.w,
                          height: el.h,
                          zIndex: el.zIndex,
                          backgroundColor: el.bgColor,
                          border:
                            el.type === 'line'
                              ? 'none'
                              : el.borderColor
                                ? `1.5px solid ${el.borderColor}`
                                : '1px solid transparent',
                          borderRadius:
                            el.type === 'circle'
                              ? '9999px'
                              : el.type === 'rect' || el.type === 'callout'
                                ? '8px'
                                : '4px',
                          outline: isSelected
                            ? '2.5px solid #2563eb'
                            : remoteSel
                              ? `2.5px dashed ${remoteSel.color}`
                              : 'none',
                          outlineOffset: '2px',
                        }}
                      >
                        {remoteSel && (
                          <div
                            style={{ backgroundColor: remoteSel.color }}
                            className="absolute -top-6 left-0 px-2 py-0.5 rounded text-[11px] font-medium text-white whitespace-nowrap"
                          >
                            {remoteSel.name}
                          </div>
                        )}

                        {el.type === 'line' ? (
                          <div
                            style={{
                              width: '100%',
                              height: '3px',
                              marginTop: '6px',
                              backgroundColor: el.borderColor || el.color || '#27272a',
                            }}
                          />
                        ) : el.type === 'image' && el.src ? (
                          <img
                            src={el.src}
                            alt=""
                            draggable={false}
                            className="w-full h-full object-contain"
                          />
                        ) : el.type === 'table' && el.rows ? (
                          <div className="w-full h-full overflow-auto bg-white text-zinc-900 border border-zinc-300">
                            <table className="w-full h-full border-collapse text-sm">
                              <tbody>
                                {el.rows.map((row, rIdx) => (
                                  <tr key={rIdx}>
                                    {row.map((cell, cIdx) => (
                                      <td
                                        key={cIdx}
                                        className={`border border-zinc-300 p-2 ${
                                          rIdx === 0 ? 'bg-zinc-100 font-semibold' : ''
                                        }`}
                                      >
                                        {effectiveCanEdit && isEditing ? (
                                          <input
                                            value={cell}
                                            onClick={(e) => e.stopPropagation()}
                                            onPointerDown={(e) => e.stopPropagation()}
                                            onChange={(ev) => {
                                              const nextRows = el.rows!.map((r, ri) =>
                                                ri === rIdx
                                                  ? r.map((v, ci) =>
                                                      ci === cIdx ? ev.target.value : v
                                                    )
                                                  : r
                                              );
                                              updateSlideElementInYDoc(
                                                activeYdoc,
                                                activeSlide.id,
                                                el.id,
                                                { rows: nextRows }
                                              );
                                            }}
                                            className="w-full bg-transparent outline-none text-zinc-900"
                                          />
                                        ) : (
                                          <span>{cell || '\u00a0'}</span>
                                        )}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : isEditing ? (
                          <textarea
                            autoFocus
                            value={el.text ?? ''}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) =>
                              updateSlideElementInYDoc(activeYdoc, activeSlide.id, el.id, {
                                text: e.target.value,
                              })
                            }
                            onBlur={() => setEditingElId(null)}
                            style={{
                              color: el.color || '#09090b',
                              fontSize: el.fontSize || 20,
                              fontWeight: el.fontWeight || 'normal',
                              textAlign: el.textAlign || 'left',
                            }}
                            className="w-full h-full bg-black/5 p-3 outline-none resize-none leading-snug"
                          />
                        ) : (
                          <div
                            style={{
                              color: el.color || '#09090b',
                              fontSize: el.fontSize || 20,
                              fontWeight: el.fontWeight || 'normal',
                              textAlign: el.textAlign || 'left',
                            }}
                            className={`w-full h-full p-3 whitespace-pre-wrap leading-snug overflow-hidden ${
                              el.type === 'circle' || el.type === 'callout' || el.type === 'rect'
                                ? 'flex items-center'
                                : ''
                            } ${
                              el.textAlign === 'center'
                                ? 'justify-center'
                                : el.textAlign === 'right'
                                  ? 'justify-end'
                                  : 'justify-start'
                            }`}
                          >
                            {el.text}
                          </div>
                        )}

                        {effectiveCanEdit && isSelected && !isEditing && (
                          <div
                            onPointerDown={(e) => startDragElement(e, el, 'resize')}
                            className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 rounded-full bg-blue-600 border-2 border-white cursor-nwse-resize"
                          />
                        )}
                      </div>
                    );
                  })}

                  {visibleLasers.map((l) => (
                    <div
                      key={l.userId}
                      style={{
                        position: 'absolute',
                        left: l.x,
                        top: l.y,
                        transform: 'translate(-50%, -50%)',
                        zIndex: 9999,
                      }}
                      className="pointer-events-none flex items-center gap-1"
                    >
                      <span
                        className="h-3 w-3 rounded-full border-2 border-white"
                        style={{ backgroundColor: l.color }}
                      />
                      <span
                        className="px-1.5 py-0.5 rounded text-[11px] font-medium text-white"
                        style={{ backgroundColor: l.color }}
                      >
                        {l.name}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {activeSlide && (
            <div className="no-print border-t glass-bar px-3 py-1.5 flex items-center gap-2.5">
              <input
                type="text"
                disabled={!effectiveCanEdit}
                value={activeSlide.title}
                onChange={(e) =>
                  updateSlideMetaInYDoc(activeYdoc, activeSlide.id, {
                    title: e.target.value,
                  })
                }
                className="w-48 glass-input rounded px-2.5 py-1 text-xs text-slate-900 disabled:opacity-60"
              />
              <input
                type="text"
                disabled={!effectiveCanEdit}
                value={activeSlide.notes}
                onChange={(e) =>
                  updateSlideMetaInYDoc(activeYdoc, activeSlide.id, {
                    notes: e.target.value,
                  })
                }
                placeholder="Speaker notes..."
                className="flex-1 glass-input rounded px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

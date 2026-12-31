import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Plus,
  Presentation,
  Trash2,
  X,
} from 'lucide-react';
import * as Y from 'yjs';
import { EmptyState } from '@/components/ui/empty-state';
import { importPptxFile } from '@/services/api';
import {
  addSlideElementInYDoc,
  base64ToBytes,
  createSlideInYDoc,
  createSlideWithLayoutInYDoc,
  deleteSlideElementInYDoc,
  deleteSlideInYDoc,
  duplicateSlideInYDoc,
  readSlidesFromYDoc,
  reorderSlideInYDoc,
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
import { SlideRibbon } from './SlideRibbon';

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
  activeFileTitle?: string;
  onOpenFiles?: () => void;
  canUseTools?: boolean;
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
  activeFileTitle,
  onOpenFiles,
  canUseTools = true,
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
  const activeYdoc = isLocalDraft ? draftState!.ydoc : client.slidesYdoc;
  const effectiveCanEdit = canEdit || isLocalDraft;

  const [slides, setSlides] = useState<SlideData[]>(() => readSlidesFromYDoc(client.slidesYdoc));
  const [localSlideIndex, setLocalSlideIndex] = useState(presenter.activeSlideIndex);
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [editingElId, setEditingElId] = useState<string | null>(null);
  const [laserMode, setLaserMode] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [showFilmstrip, setShowFilmstrip] = useState(true);
  const [showNotes, setShowNotes] = useState(true);
  const [stageZoomMode, setStageZoomMode] = useState<'fit' | 0.75 | 1 | 1.25>('fit');
  const [transAnimKey, setTransAnimKey] = useState(0);
  const [slideShowOpen, setSlideShowOpen] = useState(false);
  const [slideShowIdx, setSlideShowIdx] = useState(0);
  const [remoteSelections, setRemoteSelections] = useState<
    Record<string, { name: string; color: string; slideId: string; elementId: string }>
  >({});

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(0.72);
  const [thumbScale, setThumbScale] = useState(0.112);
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
    const el = filmstripRef.current;
    if (!el) return;
    const computeThumb = () => {
      // w-44 container minus p-2 (16px) and card p-1.5 (12px) and border (2px)
      const innerW = Math.max(80, el.getBoundingClientRect().width - 30);
      setThumbScale(innerW / SLIDE_W);
    };
    computeThumb();
    const ro = new ResizeObserver(computeThumb);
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

  const effectiveScale = stageZoomMode === 'fit' ? scale : stageZoomMode;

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
      const dx = Math.round((mv.clientX - startX) / effectiveScale);
      const dy = Math.round((mv.clientY - startY) / effectiveScale);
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
      if (res.slidesUpdateBase64) {
        client.applyRemoteSlidesUpdate(base64ToBytes(res.slidesUpdateBase64));
      }
      setLocalSlideIndex(0);
      if (isPresenterOrHost) {
        client.sendPresenterNav('slides', 0);
      }
      onNotice(
        'info',
        `Saved "${res.fileTitle || file.name}" (${res.slidesCount} slides) to Files. You are its Controller.`
      );
    } catch (err) {
      onNotice('error', err instanceof Error ? err.message : 'Failed to import .pptx');
    } finally {
      setImporting(false);
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!laserMode || !activeSlide) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round((e.clientX - rect.left) / effectiveScale);
    const y = Math.round((e.clientY - rect.top) / effectiveScale);
    client.sendLaserPointer(effectiveSlideIndex, x, y, true);
  };

  // Keyboard controls for fullscreen Slide Show overlay
  useEffect(() => {
    if (!slideShowOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSlideShowOpen(false);
      } else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        setSlideShowIdx((prev) => Math.min(slides.length - 1, prev + 1));
      } else if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
        e.preventDefault();
        setSlideShowIdx((prev) => Math.max(0, prev - 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slideShowOpen, slides.length]);

  const handleAddTableSize = (rows: number, cols: number) => {
    if (!effectiveCanEdit || !activeSlide) return;
    const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
    const data = Array.from({ length: rows }, (_, ri) =>
      Array.from({ length: cols }, (_, ci) => (ri === 0 ? `Header ${ci + 1}` : ''))
    );
    const newId = addSlideElementInYDoc(activeYdoc, activeSlide.id, {
      type: 'table',
      x: 140,
      y: 180,
      w: Math.min(1000, cols * 180),
      h: Math.min(440, rows * 56),
      rows: data,
      zIndex: maxZ + 1,
    });
    setSelectedElId(newId);
  };

  const handleModifyTable = (op: 'addRow' | 'delRow' | 'addCol' | 'delCol') => {
    if (!effectiveCanEdit || !activeSlide || !selectedElement || selectedElement.type !== 'table' || !selectedElement.rows) {
      return;
    }
    const rows = selectedElement.rows.map((r) => [...r]);
    if (rows.length === 0) return;
    const cols = rows[0].length;
    if (op === 'addRow') rows.push(Array(cols).fill(''));
    else if (op === 'delRow' && rows.length > 1) rows.pop();
    else if (op === 'addCol') rows.forEach((r, ri) => r.push(ri === 0 ? `Col ${cols + 1}` : ''));
    else if (op === 'delCol' && cols > 1) rows.forEach((r) => r.pop());
    updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
      rows,
      tableColWidths: undefined,
      tableCellStyles: undefined,
    });
  };

  const handleInsertSlideNumber = (allSlides: boolean) => {
    if (!effectiveCanEdit) return;
    const targets = allSlides ? slides : activeSlide ? [activeSlide] : [];
    for (const s of targets) {
      const idx = slides.findIndex((x) => x.id === s.id);
      const maxZ = s.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
      addSlideElementInYDoc(activeYdoc, s.id, {
        type: 'text',
        x: 1180,
        y: 668,
        w: 76,
        h: 36,
        text: `${idx + 1}`,
        fontSize: 16,
        fontWeight: 'normal',
        textAlign: 'right',
        color: '#64748b',
        zIndex: maxZ + 1,
      });
    }
    onNotice('info', allSlides ? 'Added slide numbers to all slides.' : 'Added slide number.');
  };

  const handleInsertSymbol = (sym: string) => {
    if (!effectiveCanEdit || !activeSlide) return;
    if (
      selectedElement &&
      selectedElement.type !== 'image' &&
      selectedElement.type !== 'line' &&
      selectedElement.type !== 'table'
    ) {
      updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, {
        text: `${selectedElement.text ?? ''}${sym}`,
      });
      return;
    }
    const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
    const id = addSlideElementInYDoc(activeYdoc, activeSlide.id, {
      type: 'text',
      x: 580,
      y: 310,
      w: 120,
      h: 90,
      text: sym,
      fontSize: 48,
      fontWeight: 'normal',
      textAlign: 'center',
      color: '#09090b',
      zIndex: maxZ + 1,
    });
    setSelectedElId(id);
  };

  const handleReorderElement = (mode: 'front' | 'back' | 'forward' | 'backward') => {
    if (!effectiveCanEdit || !activeSlide || !selectedElement) return;
    const zs = activeSlide.elements.map((e) => e.zIndex);
    const maxZ = Math.max(...zs, 1);
    const minZ = Math.min(...zs, 1);
    const nextZ =
      mode === 'front'
        ? maxZ + 1
        : mode === 'back'
          ? Math.max(0, minZ - 1)
          : mode === 'forward'
            ? selectedElement.zIndex + 1
            : Math.max(0, selectedElement.zIndex - 1);
    updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, { zIndex: nextZ });
  };

  const visibleLasers = laserCursors.filter(
    (l) => l.active && l.slideIndex === effectiveSlideIndex && Date.now() - l.updatedAt < 4000
  );

  const activeTransitionClass =
    activeSlide?.transition === 'fade'
      ? 'vox-slide-trans-fade'
      : activeSlide?.transition === 'slide'
        ? 'vox-slide-trans-slide'
        : activeSlide?.transition === 'zoom'
          ? 'vox-slide-trans-zoom'
          : '';

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-transparent">
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleImageUpload}
      />
      <input
        ref={pptxFileInputRef}
        type="file"
        accept=".pptx"
        className="hidden"
        onChange={handleImportPptx}
      />

      <SlideRibbon
        effectiveCanEdit={effectiveCanEdit}
        canUseTools={canUseTools}
        isSlidesLocked={isSlidesLocked}
        isController={isController}
        controllerName={controllerName}
        isSharingFile={isSharingFile}
        isPresenterOrHost={isPresenterOrHost}
        presenter={presenter}
        presenterName={presenterName}
        followPresenter={followPresenter}
        lockFreeRoam={lockFreeRoam}
        undoCount={undoCount}
        importing={importing}
        activeFileTitle={activeFileTitle}
        slidesCount={slides.length}
        activeSlideIndex={effectiveSlideIndex}
        activeSlide={activeSlide}
        selectedElement={selectedElement}
        laserMode={laserMode}
        showGrid={showGrid}
        showFilmstrip={showFilmstrip}
        showNotes={showNotes}
        stageZoomMode={stageZoomMode}
        shareSettings={shareSettings}
        participants={participants}
        selfId={selfId}
        pendingChanges={pendingChanges}
        onToggleFollow={onToggleFollow}
        onToggleLaser={() => setLaserMode((v) => !v)}
        onToggleGrid={() => setShowGrid((v) => !v)}
        onToggleFilmstrip={() => setShowFilmstrip((v) => !v)}
        onToggleNotes={() => setShowNotes((v) => !v)}
        onChangeStageZoom={setStageZoomMode}
        onAddSlideLayout={(layout) => {
          createSlideWithLayoutInYDoc(activeYdoc, layout);
          selectSlide(slides.length);
        }}
        onDuplicateSlide={() => {
          if (!activeSlide) return;
          const dupId = duplicateSlideInYDoc(activeYdoc, activeSlide.id);
          if (dupId) selectSlide(effectiveSlideIndex + 1);
        }}
        onDeleteSlide={() => {
          if (!activeSlide || slides.length <= 1) return;
          deleteSlideInYDoc(activeYdoc, activeSlide.id);
          selectSlide(Math.max(0, effectiveSlideIndex - 1));
        }}
        onMoveSlide={(dir) => {
          const target = effectiveSlideIndex + dir;
          if (target < 0 || target >= slides.length) return;
          reorderSlideInYDoc(activeYdoc, effectiveSlideIndex, target);
          selectSlide(target);
        }}
        onAddElement={addElement}
        onAddTableSize={handleAddTableSize}
        onModifyTable={handleModifyTable}
        onUpdateElement={(patch) => {
          if (!activeSlide || !selectedElement) return;
          updateSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id, patch);
        }}
        onDuplicateElement={() => {
          if (!activeSlide || !selectedElement) return;
          const { id: _ignore, ...rest } = selectedElement;
          const copyId = addSlideElementInYDoc(activeYdoc, activeSlide.id, {
            ...rest,
            x: Math.min(SLIDE_W - rest.w, rest.x + 24),
            y: Math.min(SLIDE_H - rest.h, rest.y + 24),
            zIndex: rest.zIndex + 1,
          });
          setSelectedElId(copyId);
        }}
        onDeleteElement={() => {
          if (!activeSlide || !selectedElement) return;
          deleteSlideElementInYDoc(activeYdoc, activeSlide.id, selectedElement.id);
          setSelectedElId(null);
        }}
        onReorderElement={handleReorderElement}
        onUpdateSlideMeta={(patch) => {
          if (!activeSlide) return;
          updateSlideMetaInYDoc(activeYdoc, activeSlide.id, patch);
          if (patch.transition) setTransAnimKey((k) => k + 1);
        }}
        onApplyThemeAll={(bg, textColor) => {
          for (const s of slides) {
            updateSlideMetaInYDoc(activeYdoc, s.id, { background: bg });
            for (const el of s.elements) {
              if (!el.bgColor && el.type !== 'image' && el.type !== 'table' && el.type !== 'line') {
                updateSlideElementInYDoc(activeYdoc, s.id, el.id, { color: textColor });
              }
            }
          }
          onNotice('info', 'Applied theme to all slides.');
        }}
        onApplyTransitionAll={(transition) => {
          for (const s of slides) {
            updateSlideMetaInYDoc(activeYdoc, s.id, { transition });
          }
          onNotice('info', `Applied "${transition}" transition to all slides.`);
        }}
        onPreviewTransition={() => setTransAnimKey((k) => k + 1)}
        onStartSlideShow={(fromBeginning) => {
          if (slides.length === 0) return;
          setSlideShowIdx(fromBeginning ? 0 : effectiveSlideIndex);
          setSlideShowOpen(true);
        }}
        onInsertDate={() => {
          if (!activeSlide) return;
          const maxZ = activeSlide.elements.reduce((m, e) => Math.max(m, e.zIndex), 0);
          const id = addSlideElementInYDoc(activeYdoc, activeSlide.id, {
            type: 'text',
            x: 960,
            y: 668,
            w: 220,
            h: 36,
            text: new Date().toLocaleDateString(),
            fontSize: 16,
            fontWeight: 'normal',
            textAlign: 'right',
            color: '#64748b',
            zIndex: maxZ + 1,
          });
          setSelectedElId(id);
        }}
        onInsertSlideNumber={handleInsertSlideNumber}
        onInsertSymbol={handleInsertSymbol}
        onTriggerImportPptx={() => pptxFileInputRef.current?.click()}
        onTriggerInsertImage={() => imageInputRef.current?.click()}
        onOpenFiles={onOpenFiles}
        onUndoLastCommit={onUndoLastCommit}
        onShareWindow={() => onShareWindow(effectiveSlideIndex)}
        onStopShareWindow={onStopShareWindow}
        onUpdateShareSettings={onUpdateShareSettings}
        onReviewChange={onReviewChange}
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
          restrictedReason || (isSlidesLocked ? 'Slide deck locked by host.' : 'Read-only access.')
        }
        controllerName={controllerName}
        selfId={selfId}
      />

      {/* Filmstrip + Canvas */}
      <div className="flex-1 flex min-h-0">
        {showFilmstrip && (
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

          <div ref={filmstripRef} className="flex-1 overflow-y-auto p-2 space-y-2">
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
                      style={{
                        width: SLIDE_W,
                        height: SLIDE_H,
                        transform: `scale(${thumbScale})`,
                      }}
                    >
                      {s.elements.map((el) => {
                        const pad = el.padding
                          ? `${el.padding[0]}px ${el.padding[1]}px ${el.padding[2]}px ${el.padding[3]}px`
                          : el.type === 'rect' || el.type === 'callout' || el.type === 'circle'
                            ? '6px 8px'
                            : '4px 6px';
                        return (
                          <div
                            key={el.id}
                            style={{
                              position: 'absolute',
                              left: el.x,
                              top: el.y,
                              width: el.w,
                              height: el.h,
                              zIndex: el.zIndex,
                              backgroundColor: el.type === 'line' ? undefined : el.bgColor,
                              border:
                                el.type === 'line'
                                  ? 'none'
                                  : el.borderColor
                                    ? `${el.borderWidth ?? 1.5}px solid ${el.borderColor}`
                                    : undefined,
                              borderRadius:
                                el.type === 'circle'
                                  ? '9999px'
                                  : el.borderRadius !== undefined
                                    ? `${el.borderRadius}px`
                                    : el.type === 'callout'
                                      ? '10px'
                                      : '0px',
                              transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
                              color: el.color,
                              fontSize: el.fontSize,
                              fontWeight: el.fontWeight,
                              fontStyle: el.fontStyle,
                              fontFamily: el.fontFamily,
                              textAlign: el.textAlign,
                              lineHeight: el.lineHeight ?? 1.2,
                              overflow: 'hidden',
                              whiteSpace: 'pre-wrap',
                              overflowWrap: 'break-word',
                              boxSizing: 'border-box',
                            }}
                          >
                            {el.type === 'line' ? (
                              <div
                                style={{
                                  width: '100%',
                                  height: `${Math.max(2, el.borderWidth ?? 2)}px`,
                                  backgroundColor: el.borderColor || el.color || '#27272a',
                                }}
                              />
                            ) : el.type === 'image' && el.src ? (
                              <img src={el.src} alt="" className="w-full h-full object-contain" />
                            ) : el.type === 'table' && el.rows ? (
                              <table
                                style={{
                                  width: '100%',
                                  height: '100%',
                                  tableLayout: 'fixed',
                                  borderCollapse: 'collapse',
                                }}
                              >
                                {el.tableColWidths && (
                                  <colgroup>
                                    {el.tableColWidths.map((pct, ci) => (
                                      <col key={ci} style={{ width: `${pct}%` }} />
                                    ))}
                                  </colgroup>
                                )}
                                <tbody>
                                  {el.rows.map((row, ri) => (
                                    <tr key={ri}>
                                      {row.map((cell, ci) => {
                                        const st = el.tableCellStyles?.[ri]?.[ci];
                                        return (
                                          <td
                                            key={ci}
                                            style={{
                                              border: '1px solid #d4d4d8',
                                              backgroundColor: st?.bgColor,
                                              color: st?.color || '#09090b',
                                              fontSize: st?.fontSize ?? 12,
                                              fontWeight: st?.bold ? 'bold' : 'normal',
                                              overflow: 'hidden',
                                              padding: '2px 4px',
                                            }}
                                          >
                                            {cell}
                                          </td>
                                        );
                                      })}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            ) : (
                              <div style={{ padding: pad, width: '100%', height: '100%' }}>
                                {el.text}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        )}

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div
            ref={stageWrapRef}
            onClick={() => {
              setSelectedElId(null);
              setEditingElId(null);
            }}
            className="flex-1 flex items-center justify-center p-5 overflow-auto bg-transparent"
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
                key={`${activeSlide.id}-${transAnimKey}`}
                style={{ width: SLIDE_W * effectiveScale, height: SLIDE_H * effectiveScale }}
                className={`print-area relative rounded-xl overflow-hidden glass-panel shrink-0 ${activeTransitionClass}`}
              >
                <div
                  onPointerMove={handleStagePointerMove}
                  onPointerLeave={() => {
                    if (laserMode) client.sendLaserPointer(effectiveSlideIndex, 0, 0, false);
                  }}
                  style={{
                    width: SLIDE_W,
                    height: SLIDE_H,
                    transform: `scale(${effectiveScale})`,
                    transformOrigin: 'top left',
                    backgroundColor: activeSlide.background,
                    backgroundImage: showGrid
                      ? 'linear-gradient(to right, rgba(124,93,250,0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(124,93,250,0.12) 1px, transparent 1px)'
                      : undefined,
                    backgroundSize: showGrid ? '40px 40px' : undefined,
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
                          boxSizing: 'border-box',
                          backgroundColor: el.type === 'line' ? undefined : el.bgColor,
                          border:
                            el.type === 'line'
                              ? 'none'
                              : el.borderColor
                                ? `${el.borderWidth ?? 1.5}px solid ${el.borderColor}`
                                : '1px solid transparent',
                          borderRadius:
                            el.type === 'circle'
                              ? '9999px'
                              : el.borderRadius !== undefined
                                ? `${el.borderRadius}px`
                                : el.type === 'callout'
                                  ? '10px'
                                  : el.type === 'rect'
                                    ? '6px'
                                    : '2px',
                          transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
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
                            className="w-full h-full flex items-center"
                          >
                            <div
                              style={{
                                width: '100%',
                                height: `${Math.max(2, el.borderWidth ?? 2)}px`,
                                backgroundColor: el.borderColor || el.color || '#27272a',
                              }}
                            />
                          </div>
                        ) : el.type === 'image' && el.src ? (
                          <img
                            src={el.src}
                            alt=""
                            draggable={false}
                            className="w-full h-full object-contain"
                          />
                        ) : el.type === 'table' && el.rows ? (
                          <div className="w-full h-full overflow-hidden bg-white text-zinc-900 border border-zinc-300">
                            <table
                              className="w-full h-full border-collapse"
                              style={{ tableLayout: 'fixed' }}
                            >
                              {el.tableColWidths && el.tableColWidths.length > 0 && (
                                <colgroup>
                                  {el.tableColWidths.map((pct, ci) => (
                                    <col key={ci} style={{ width: `${pct}%` }} />
                                  ))}
                                </colgroup>
                              )}
                              <tbody>
                                {el.rows.map((row, rIdx) => (
                                  <tr key={rIdx}>
                                    {row.map((cell, cIdx) => {
                                      const hasStyles = Array.isArray(el.tableCellStyles);
                                      const st = el.tableCellStyles?.[rIdx]?.[cIdx];
                                      return (
                                        <td
                                          key={cIdx}
                                          style={{
                                            backgroundColor:
                                              st?.bgColor ??
                                              (!hasStyles && rIdx === 0 ? '#f4f4f5' : undefined),
                                            color: st?.color ?? '#09090b',
                                            fontWeight:
                                              st?.bold !== undefined
                                                ? st.bold
                                                  ? 'bold'
                                                  : 'normal'
                                                : !hasStyles && rIdx === 0
                                                  ? '600'
                                                  : 'normal',
                                            fontStyle: st?.italic ? 'italic' : 'normal',
                                            textAlign: st?.align ?? 'left',
                                            verticalAlign: st?.vAlign ?? 'middle',
                                            fontSize: st?.fontSize
                                              ? `${st.fontSize}px`
                                              : el.rows![0].length >= 6
                                                ? '11px'
                                                : '13px',
                                            overflowWrap: 'break-word',
                                            lineHeight: 1.3,
                                          }}
                                          className="border border-zinc-300 px-1.5 py-1 overflow-hidden"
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
                                              className="w-full bg-transparent outline-none"
                                              style={{ color: 'inherit', textAlign: 'inherit' }}
                                            />
                                          ) : (
                                            <span className="whitespace-pre-wrap">
                                              {cell || '\u00a0'}
                                            </span>
                                          )}
                                        </td>
                                      );
                                    })}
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
                              fontStyle: el.fontStyle || 'normal',
                              textDecoration: el.textDecoration || 'none',
                              fontFamily: el.fontFamily,
                              textAlign: el.textAlign || 'left',
                              lineHeight: el.lineHeight ?? 1.25,
                              padding: el.padding
                                ? `${el.padding[0]}px ${el.padding[1]}px ${el.padding[2]}px ${el.padding[3]}px`
                                : '8px 10px',
                            }}
                            className="w-full h-full bg-black/5 outline-none resize-none box-border"
                          />
                        ) : (
                          <div
                            style={{
                              color: el.color || '#09090b',
                              fontSize: el.fontSize || 20,
                              fontWeight: el.fontWeight || 'normal',
                              fontStyle: el.fontStyle || 'normal',
                              textDecoration: el.textDecoration || 'none',
                              fontFamily: el.fontFamily,
                              textAlign: el.textAlign || 'left',
                              lineHeight: el.lineHeight ?? 1.25,
                              padding: el.padding
                                ? `${el.padding[0]}px ${el.padding[1]}px ${el.padding[2]}px ${el.padding[3]}px`
                                : '8px 10px',
                            }}
                            className={`w-full h-full whitespace-pre-wrap overflow-hidden box-border flex flex-col ${
                              (el.verticalAlign ??
                                (el.type === 'circle' || el.type === 'callout' || el.type === 'rect'
                                  ? 'middle'
                                  : 'top')) === 'middle'
                                ? 'justify-center'
                                : el.verticalAlign === 'bottom'
                                  ? 'justify-end'
                                  : 'justify-start'
                            }`}
                            >
                            <div style={{ overflowWrap: 'break-word', width: '100%' }}>
                              {el.text}
                            </div>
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

          {activeSlide && showNotes && (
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

      {/* Fullscreen Slide Show Overlay */}
      {slideShowOpen && slides[slideShowIdx] && (() => {
        const ssSlide = slides[slideShowIdx];
        const ssScale = Math.min(
          (typeof window !== 'undefined' ? window.innerWidth - 48 : 1200) / SLIDE_W,
          (typeof window !== 'undefined' ? window.innerHeight - 96 : 675) / SLIDE_H
        );
        const ssAnim =
          ssSlide.transition === 'fade'
            ? 'vox-slide-trans-fade'
            : ssSlide.transition === 'slide'
              ? 'vox-slide-trans-slide'
              : ssSlide.transition === 'zoom'
                ? 'vox-slide-trans-zoom'
                : '';
        return (
          <div
            role="dialog"
            aria-label="Slide Show"
            className="fixed inset-0 z-[200] bg-slate-950/95 flex flex-col items-center justify-center p-4"
            onClick={() => {
              if (slideShowIdx < slides.length - 1) setSlideShowIdx((i) => i + 1);
            }}
          >
            <div
              key={ssSlide.id}
              style={{
                width: SLIDE_W * ssScale,
                height: SLIDE_H * ssScale,
              }}
              className={`relative rounded-lg overflow-hidden shadow-2xl ${ssAnim}`}
            >
              <div
                style={{
                  width: SLIDE_W,
                  height: SLIDE_H,
                  transform: `scale(${ssScale})`,
                  transformOrigin: 'top left',
                  backgroundColor: ssSlide.background,
                }}
                className="relative"
              >
                {ssSlide.elements.map((el) => (
                  <div
                    key={el.id}
                    style={{
                      position: 'absolute',
                      left: el.x,
                      top: el.y,
                      width: el.w,
                      height: el.h,
                      zIndex: el.zIndex,
                      boxSizing: 'border-box',
                      backgroundColor: el.type === 'line' ? undefined : el.bgColor,
                      border:
                        el.type === 'line'
                          ? 'none'
                          : el.borderColor
                            ? `${el.borderWidth ?? 1.5}px solid ${el.borderColor}`
                            : undefined,
                      borderRadius:
                        el.type === 'circle'
                          ? '9999px'
                          : el.borderRadius !== undefined
                            ? `${el.borderRadius}px`
                            : el.type === 'callout'
                              ? '10px'
                              : '0px',
                      transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
                      color: el.color || '#09090b',
                      fontSize: el.fontSize || 20,
                      fontWeight: el.fontWeight || 'normal',
                      fontStyle: el.fontStyle || 'normal',
                      textDecoration: el.textDecoration || 'none',
                      fontFamily: el.fontFamily,
                      textAlign: el.textAlign || 'left',
                      lineHeight: el.lineHeight ?? 1.25,
                      padding: el.padding
                        ? `${el.padding[0]}px ${el.padding[1]}px ${el.padding[2]}px ${el.padding[3]}px`
                        : el.type === 'image' || el.type === 'line' || el.type === 'table'
                          ? 0
                          : '8px 10px',
                      overflow: 'hidden',
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'break-word',
                    }}
                  >
                    {el.type === 'line' ? (
                      <div
                        style={{
                          width: '100%',
                          height: `${Math.max(2, el.borderWidth ?? 2)}px`,
                          backgroundColor: el.borderColor || el.color || '#27272a',
                        }}
                      />
                    ) : el.type === 'image' && el.src ? (
                      <img src={el.src} alt="" className="w-full h-full object-contain" />
                    ) : el.type === 'table' && el.rows ? (
                      <table className="w-full h-full border-collapse" style={{ tableLayout: 'fixed' }}>
                        {el.tableColWidths && (
                          <colgroup>
                            {el.tableColWidths.map((pct, ci) => (
                              <col key={ci} style={{ width: `${pct}%` }} />
                            ))}
                          </colgroup>
                        )}
                        <tbody>
                          {el.rows.map((row, ri) => (
                            <tr key={ri}>
                              {row.map((cell, ci) => {
                                const st = el.tableCellStyles?.[ri]?.[ci];
                                return (
                                  <td
                                    key={ci}
                                    style={{
                                      border: '1px solid #d4d4d8',
                                      backgroundColor: st?.bgColor,
                                      color: st?.color ?? '#09090b',
                                      fontWeight: st?.bold ? 'bold' : 'normal',
                                      textAlign: st?.align ?? 'left',
                                      verticalAlign: st?.vAlign ?? 'middle',
                                      fontSize: st?.fontSize ? `${st.fontSize}px` : '13px',
                                      padding: '4px 6px',
                                    }}
                                  >
                                    {cell}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      el.text
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div
              className="mt-4 flex items-center gap-3 px-4 py-1.5 rounded-full bg-white/15 backdrop-blur-md text-white text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                disabled={slideShowIdx <= 0}
                onClick={() => setSlideShowIdx((i) => Math.max(0, i - 1))}
                className="p-1 rounded hover:bg-white/20 disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="font-mono">
                {slideShowIdx + 1} / {slides.length}
              </span>
              <button
                type="button"
                disabled={slideShowIdx >= slides.length - 1}
                onClick={() => setSlideShowIdx((i) => Math.min(slides.length - 1, i + 1))}
                className="p-1 rounded hover:bg-white/20 disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setSlideShowOpen(false)}
                className="ml-2 px-2.5 py-0.5 rounded-full bg-rose-500/80 hover:bg-rose-500 inline-flex items-center gap-1"
              >
                <X className="h-3.5 w-3.5" /> Exit
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}

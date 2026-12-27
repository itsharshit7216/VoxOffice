import crypto from 'node:crypto';
import * as Y from 'yjs';
import type { SlideData, SlideElement } from '../types/index.js';

export function applyElementProps(item: Y.Map<unknown>, el: SlideElement): void {
  item.set('id', el.id);
  item.set('type', el.type);
  item.set('x', el.x);
  item.set('y', el.y);
  item.set('w', el.w);
  item.set('h', el.h);
  item.set('zIndex', el.zIndex);
  if (el.text !== undefined) item.set('text', el.text);
  if (el.rows !== undefined) item.set('rowsJson', JSON.stringify(el.rows));
  if (el.fontSize !== undefined) item.set('fontSize', el.fontSize);
  if (el.fontWeight !== undefined) item.set('fontWeight', el.fontWeight);
  if (el.textAlign !== undefined) item.set('textAlign', el.textAlign);
  if (el.color !== undefined) item.set('color', el.color);
  if (el.bgColor !== undefined) item.set('bgColor', el.bgColor);
  if (el.borderColor !== undefined) item.set('borderColor', el.borderColor);
  if (el.src !== undefined) item.set('src', el.src);
}

export function writeSlidesToYDoc(ydoc: Y.Doc, slides: SlideData[]): void {
  const slideOrder = ydoc.getArray<string>('slideOrder');
  const slidesMap = ydoc.getMap<Y.Map<unknown>>('slidesMap');

  ydoc.transact(() => {
    if (slideOrder.length > 0) {
      slideOrder.delete(0, slideOrder.length);
    }
    for (const key of Array.from(slidesMap.keys())) {
      slidesMap.delete(key);
    }

    for (const slide of slides) {
      const sMap = new Y.Map<unknown>();
      sMap.set('id', slide.id);
      sMap.set('title', slide.title);
      sMap.set('background', slide.background);
      sMap.set('notes', slide.notes);

      const elOrder = new Y.Array<string>();
      const elMap = new Y.Map<Y.Map<unknown>>();

      for (const el of slide.elements) {
        elOrder.push([el.id]);
        const item = new Y.Map<unknown>();
        applyElementProps(item, el);
        elMap.set(el.id, item);
      }

      sMap.set('elementOrder', elOrder);
      sMap.set('elementsMap', elMap);
      slidesMap.set(slide.id, sMap);
      slideOrder.push([slide.id]);
    }
  }, 'server-seed');
}

export function readSlidesFromYDoc(ydoc: Y.Doc): SlideData[] {
  const slideOrder = ydoc.getArray<string>('slideOrder');
  const slidesMap = ydoc.getMap<Y.Map<unknown>>('slidesMap');
  const result: SlideData[] = [];

  for (const slideId of slideOrder.toArray()) {
    const sMap = slidesMap.get(slideId);
    if (!sMap) continue;
    const elOrder = sMap.get('elementOrder') as Y.Array<string> | undefined;
    const elMap = sMap.get('elementsMap') as Y.Map<Y.Map<unknown>> | undefined;
    const elements: SlideElement[] = [];

    if (elOrder && elMap) {
      for (const elId of elOrder.toArray()) {
        const item = elMap.get(elId);
        if (!item) continue;
        let rows: string[][] | undefined;
        const rowsJson = item.get('rowsJson');
        if (typeof rowsJson === 'string') {
          try {
            rows = JSON.parse(rowsJson) as string[][];
          } catch {
            rows = undefined;
          }
        }
        elements.push({
          id: String(item.get('id') ?? elId),
          type: (item.get('type') as SlideElement['type']) ?? 'text',
          x: Number(item.get('x') ?? 80),
          y: Number(item.get('y') ?? 80),
          w: Number(item.get('w') ?? 320),
          h: Number(item.get('h') ?? 100),
          zIndex: Number(item.get('zIndex') ?? 1),
          text: item.get('text') !== undefined ? String(item.get('text')) : undefined,
          rows,
          fontSize: item.get('fontSize') !== undefined ? Number(item.get('fontSize')) : undefined,
          fontWeight: (item.get('fontWeight') as 'normal' | 'bold' | undefined) ?? undefined,
          textAlign: (item.get('textAlign') as 'left' | 'center' | 'right' | undefined) ?? undefined,
          color: item.get('color') !== undefined ? String(item.get('color')) : undefined,
          bgColor: item.get('bgColor') !== undefined ? String(item.get('bgColor')) : undefined,
          borderColor:
            item.get('borderColor') !== undefined ? String(item.get('borderColor')) : undefined,
          src: item.get('src') !== undefined ? String(item.get('src')) : undefined,
        });
      }
    }

    elements.sort((a, b) => a.zIndex - b.zIndex);

    result.push({
      id: String(sMap.get('id') ?? slideId),
      title: String(sMap.get('title') ?? 'Slide'),
      background: String(sMap.get('background') ?? '#ffffff'),
      notes: String(sMap.get('notes') ?? ''),
      elements,
    });
  }

  return result;
}

export function seedBlankWorkspace(docYdoc: Y.Doc, slidesYdoc: Y.Doc, roomTitle: string): void {
  const fragment = docYdoc.getXmlFragment('default');
  docYdoc.transact(() => {
    while (fragment.length > 0) {
      fragment.delete(0, 1);
    }
    const h1 = new Y.XmlElement('heading');
    h1.setAttribute('level', '1' as unknown as string);
    const titleText = new Y.XmlText();
    titleText.insert(0, roomTitle);
    h1.insert(0, [titleText]);

    const p = new Y.XmlElement('paragraph');
    const bodyText = new Y.XmlText();
    p.insert(0, [bodyText]);

    fragment.insert(0, [h1, p]);
  }, 'server-seed');

  const uid = () => crypto.randomUUID().slice(0, 8);
  writeSlidesToYDoc(slidesYdoc, [
    {
      id: `slide-${uid()}`,
      title: 'Slide 1',
      background: '#ffffff',
      notes: '',
      elements: [
        {
          id: `el-${uid()}`,
          type: 'heading',
          x: 96,
          y: 230,
          w: 1088,
          h: 110,
          text: roomTitle,
          fontSize: 48,
          fontWeight: 'bold',
          textAlign: 'center',
          color: '#09090b',
          zIndex: 1,
        },
        {
          id: `el-${uid()}`,
          type: 'text',
          x: 196,
          y: 360,
          w: 888,
          h: 64,
          text: 'Upload a .pptx deck or start editing slides directly.',
          fontSize: 20,
          fontWeight: 'normal',
          textAlign: 'center',
          color: '#71717a',
          zIndex: 2,
        },
      ],
    },
  ]);
}

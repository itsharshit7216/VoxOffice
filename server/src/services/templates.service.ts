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
  if (el.tableColWidths !== undefined) {
    item.set('tableColWidthsJson', JSON.stringify(el.tableColWidths));
  }
  if (el.tableCellStyles !== undefined) {
    item.set('tableCellStylesJson', JSON.stringify(el.tableCellStyles));
  }
  if (el.fontSize !== undefined) item.set('fontSize', el.fontSize);
  if (el.fontWeight !== undefined) item.set('fontWeight', el.fontWeight);
  if (el.fontStyle !== undefined) item.set('fontStyle', el.fontStyle);
  if (el.textDecoration !== undefined) item.set('textDecoration', el.textDecoration);
  if (el.fontFamily !== undefined) item.set('fontFamily', el.fontFamily);
  if (el.textAlign !== undefined) item.set('textAlign', el.textAlign);
  if (el.verticalAlign !== undefined) item.set('verticalAlign', el.verticalAlign);
  if (el.lineHeight !== undefined) item.set('lineHeight', el.lineHeight);
  if (el.padding !== undefined) item.set('paddingJson', JSON.stringify(el.padding));
  if (el.color !== undefined) item.set('color', el.color);
  if (el.bgColor !== undefined) item.set('bgColor', el.bgColor);
  if (el.borderColor !== undefined) item.set('borderColor', el.borderColor);
  if (el.borderWidth !== undefined) item.set('borderWidth', el.borderWidth);
  if (el.borderRadius !== undefined) item.set('borderRadius', el.borderRadius);
  if (el.rotation !== undefined) item.set('rotation', el.rotation);
  if (el.src !== undefined) item.set('src', el.src);
}

export function writeSlidesToYDoc(
  ydoc: Y.Doc,
  slides: SlideData[],
  origin = 'server-seed'
): void {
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
      if (slide.transition) sMap.set('transition', slide.transition);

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
  }, origin);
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
        let tableColWidths: number[] | undefined;
        const colWidthsJson = item.get('tableColWidthsJson');
        if (typeof colWidthsJson === 'string') {
          try {
            tableColWidths = JSON.parse(colWidthsJson) as number[];
          } catch {
            tableColWidths = undefined;
          }
        }
        let tableCellStyles: SlideElement['tableCellStyles'];
        const cellStylesJson = item.get('tableCellStylesJson');
        if (typeof cellStylesJson === 'string') {
          try {
            tableCellStyles = JSON.parse(cellStylesJson) as SlideElement['tableCellStyles'];
          } catch {
            tableCellStyles = undefined;
          }
        }
        let padding: SlideElement['padding'];
        const paddingJson = item.get('paddingJson');
        if (typeof paddingJson === 'string') {
          try {
            const parsedPad = JSON.parse(paddingJson) as unknown;
            if (Array.isArray(parsedPad) && parsedPad.length === 4) {
              padding = parsedPad.map((v) => Number(v) || 0) as [number, number, number, number];
            }
          } catch {
            padding = undefined;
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
          tableColWidths,
          tableCellStyles,
          fontSize: item.get('fontSize') !== undefined ? Number(item.get('fontSize')) : undefined,
          fontWeight: (item.get('fontWeight') as 'normal' | 'bold' | undefined) ?? undefined,
          fontStyle: (item.get('fontStyle') as 'normal' | 'italic' | undefined) ?? undefined,
          textDecoration:
            (item.get('textDecoration') as 'none' | 'underline' | undefined) ?? undefined,
          fontFamily:
            item.get('fontFamily') !== undefined ? String(item.get('fontFamily')) : undefined,
          textAlign: (item.get('textAlign') as 'left' | 'center' | 'right' | undefined) ?? undefined,
          verticalAlign:
            (item.get('verticalAlign') as 'top' | 'middle' | 'bottom' | undefined) ?? undefined,
          lineHeight:
            item.get('lineHeight') !== undefined ? Number(item.get('lineHeight')) : undefined,
          padding,
          color: item.get('color') !== undefined ? String(item.get('color')) : undefined,
          bgColor: item.get('bgColor') !== undefined ? String(item.get('bgColor')) : undefined,
          borderColor:
            item.get('borderColor') !== undefined ? String(item.get('borderColor')) : undefined,
          borderWidth:
            item.get('borderWidth') !== undefined ? Number(item.get('borderWidth')) : undefined,
          borderRadius:
            item.get('borderRadius') !== undefined ? Number(item.get('borderRadius')) : undefined,
          rotation: item.get('rotation') !== undefined ? Number(item.get('rotation')) : undefined,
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
      transition: (sMap.get('transition') as SlideData['transition']) ?? 'none',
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

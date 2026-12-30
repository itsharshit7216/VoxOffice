import crypto from 'node:crypto';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import PptxGenJSModule from 'pptxgenjs';
import * as Y from 'yjs';
import type { SlideData, SlideElement } from '../types/index.js';
import { readSlidesFromYDoc, writeSlidesToYDoc } from './templates.service.js';

type PptxConstructor = typeof PptxGenJSModule.default;
const PptxGenJS =
  (PptxGenJSModule as unknown as { default?: PptxConstructor }).default ??
  (PptxGenJSModule as unknown as PptxConstructor);

function cleanHex(color: string | undefined, fallback: string): string {
  if (!color) return fallback;
  const hex = color.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(hex)) return hex.toUpperCase();
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return hex
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase();
  }
  return fallback;
}

function mapAlign(align?: string): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  if (align === 'center') return AlignmentType.CENTER;
  if (align === 'right') return AlignmentType.RIGHT;
  if (align === 'justify') return AlignmentType.JUSTIFIED;
  return AlignmentType.LEFT;
}

function parseDataUrlImage(dataUrl: string): { buffer: Buffer; type: 'png' | 'jpg' | 'gif' } | null {
  const m = /^data:image\/(png|jpeg|jpg|gif);base64,(.+)$/i.exec(dataUrl);
  if (!m) return null;
  const rawType = m[1].toLowerCase();
  const type = rawType === 'jpeg' ? 'jpg' : (rawType as 'png' | 'jpg' | 'gif');
  return { buffer: Buffer.from(m[2], 'base64'), type };
}

function xmlTextToRuns(xmlText: Y.XmlText): TextRun[] {
  const delta = xmlText.toDelta() as Array<{
    insert: unknown;
    attributes?: Record<string, unknown>;
  }>;
  const runs: TextRun[] = [];
  for (const op of delta) {
    if (typeof op.insert !== 'string' || !op.insert) continue;
    const attrs = op.attributes ?? {};
    runs.push(
      new TextRun({
        text: op.insert,
        bold: Boolean(attrs.bold),
        italics: Boolean(attrs.italic),
        underline: attrs.underline ? {} : undefined,
        strike: Boolean(attrs.strike),
        highlight: attrs.highlight ? 'yellow' : undefined,
        font: attrs.code ? 'Consolas' : 'Calibri',
      })
    );
  }
  return runs;
}

function collectParagraphRuns(el: Y.XmlElement): TextRun[] {
  const runs: TextRun[] = [];
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      runs.push(...xmlTextToRuns(child));
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName === 'hardBreak') {
        runs.push(new TextRun({ break: 1 }));
      } else {
        runs.push(...collectParagraphRuns(child));
      }
    }
  }
  return runs;
}

function nodeToDocxChildren(node: Y.XmlElement | Y.XmlText | Y.XmlHook): Array<Paragraph | Table> {
  if (!(node instanceof Y.XmlElement) && !(node instanceof Y.XmlText)) {
    return [];
  }
  if (node instanceof Y.XmlText) {
    const runs = xmlTextToRuns(node);
    return runs.length ? [new Paragraph({ children: runs })] : [];
  }

  const name = node.nodeName;
  const attrs = node.getAttributes();

  if (name === 'image') {
    const src = String(attrs.src ?? '');
    const img = parseDataUrlImage(src);
    if (img) {
      return [
        new Paragraph({
          spacing: { before: 120, after: 120 },
          children: [
            new ImageRun({
              data: img.buffer,
              type: img.type,
              transformation: { width: 460, height: 280 },
            }),
          ],
        }),
      ];
    }
    return [];
  }

  if (name === 'heading') {
    const levelNum = Number(attrs.level ?? 1);
    const heading =
      levelNum === 1
        ? HeadingLevel.HEADING_1
        : levelNum === 2
          ? HeadingLevel.HEADING_2
          : HeadingLevel.HEADING_3;
    return [
      new Paragraph({
        heading,
        alignment: mapAlign(attrs.textAlign as string | undefined),
        spacing: { before: 240, after: 120 },
        children: collectParagraphRuns(node),
      }),
    ];
  }

  if (name === 'paragraph') {
    return [
      new Paragraph({
        alignment: mapAlign(attrs.textAlign as string | undefined),
        spacing: { after: 140 },
        children: collectParagraphRuns(node),
      }),
    ];
  }

  if (name === 'blockquote') {
    const out: Paragraph[] = [];
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) {
        out.push(
          new Paragraph({
            indent: { left: 480 },
            border: {
              left: { style: BorderStyle.SINGLE, size: 12, color: '52525B', space: 12 },
            },
            spacing: { before: 120, after: 120 },
            children: collectParagraphRuns(child),
          })
        );
      }
    }
    return out;
  }

  if (name === 'bulletList' || name === 'orderedList') {
    const out: Paragraph[] = [];
    let idx = 1;
    for (const li of node.toArray()) {
      if (!(li instanceof Y.XmlElement)) continue;
      for (const inner of li.toArray()) {
        if (inner instanceof Y.XmlElement) {
          const prefix = name === 'orderedList' ? `${idx}. ` : '• ';
          out.push(
            new Paragraph({
              indent: { left: 420 },
              spacing: { after: 80 },
              children: [new TextRun({ text: prefix, bold: true }), ...collectParagraphRuns(inner)],
            })
          );
        }
      }
      idx += 1;
    }
    return out;
  }

  if (name === 'codeBlock') {
    return [
      new Paragraph({
        shading: { type: ShadingType.CLEAR, fill: 'F4F4F5', color: 'auto' },
        spacing: { before: 120, after: 120 },
        children: [
          new TextRun({
            text: node.toString().replace(/<[^>]+>/g, ''),
            font: 'Consolas',
            size: 20,
          }),
        ],
      }),
    ];
  }

  if (name === 'horizontalRule') {
    return [
      new Paragraph({
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D4D4D8', space: 4 } },
        spacing: { before: 120, after: 120 },
      }),
    ];
  }

  if (name === 'table') {
    const tableRows: TableRow[] = [];
    for (const tr of node.toArray()) {
      if (!(tr instanceof Y.XmlElement) || tr.nodeName !== 'tableRow') continue;
      const cells: TableCell[] = [];
      for (const cell of tr.toArray()) {
        if (!(cell instanceof Y.XmlElement)) continue;
        const isHeader = cell.nodeName === 'tableHeader';
        const cellParagraphs: Paragraph[] = [];
        for (const inner of cell.toArray()) {
          if (inner instanceof Y.XmlElement) {
            cellParagraphs.push(
              new Paragraph({
                spacing: { before: 40, after: 40 },
                children: collectParagraphRuns(inner),
              })
            );
          }
        }
        cells.push(
          new TableCell({
            shading: isHeader
              ? { type: ShadingType.CLEAR, fill: 'F4F4F5', color: 'auto' }
              : undefined,
            children: cellParagraphs.length ? cellParagraphs : [new Paragraph('')],
          })
        );
      }
      if (cells.length) tableRows.push(new TableRow({ children: cells }));
    }
    if (tableRows.length) {
      return [
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: tableRows,
        }),
        new Paragraph({ text: '' }),
      ];
    }
  }

  return [];
}

export async function exportDocxBuffer(title: string, ydoc: Y.Doc): Promise<Buffer> {
  const fragment = ydoc.getXmlFragment('default');
  const children: Array<Paragraph | Table> = [];

  for (const child of fragment.toArray()) {
    children.push(...nodeToDocxChildren(child));
  }

  if (children.length === 0) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: title }));
  }

  const doc = new Document({
    title,
    creator: 'VoxBoard Workspace',
    sections: [{ children }],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTagsToText(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function appendHtmlInlineToXmlText(xmlText: Y.XmlText, innerHtml: string): void {
  const tokenRegex = /(<\/?(?:strong|b|em|i|u|s|del|code|br\s*\/?)>)/gi;
  const parts = innerHtml.split(tokenRegex);
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;

  for (const part of parts) {
    if (!part) continue;
    const lower = part.toLowerCase();
    if (lower === '<strong>' || lower === '<b>') bold = true;
    else if (lower === '</strong>' || lower === '</b>') bold = false;
    else if (lower === '<em>' || lower === '<i>') italic = true;
    else if (lower === '</em>' || lower === '</i>') italic = false;
    else if (lower === '<u>') underline = true;
    else if (lower === '</u>') underline = false;
    else if (lower === '<s>' || lower === '<del>') strike = true;
    else if (lower === '</s>' || lower === '</del>') strike = false;
    else if (lower.startsWith('<br')) xmlText.insert(xmlText.length, '\n');
    else {
      const cleaned = decodeHtmlEntities(part.replace(/<[^>]+>/g, ''));
      if (!cleaned) continue;
      const attrs: Record<string, Record<string, never>> = {};
      if (bold) attrs.bold = {};
      if (italic) attrs.italic = {};
      if (underline) attrs.underline = {};
      if (strike) attrs.strike = {};
      xmlText.insert(xmlText.length, cleaned, Object.keys(attrs).length ? attrs : undefined);
    }
  }
}

const MAX_ZIP_ENTRIES = 300;
const MAX_ZIP_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

export function assertValidZipBuffer(buffer: Buffer): void {
  if (!buffer || buffer.byteLength < 4) {
    throw new Error('Uploaded file is empty or corrupted.');
  }
  const b0 = buffer[0];
  const b1 = buffer[1];
  const b2 = buffer[2];
  const b3 = buffer[3];
  const isLocalHeader = b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04;
  const isEmptyZip = b0 === 0x50 && b1 === 0x4b && b2 === 0x05 && b3 === 0x06;
  const isSpannedZip = b0 === 0x50 && b1 === 0x4b && b2 === 0x07 && b3 === 0x08;
  if (!isLocalHeader && !isEmptyZip && !isSpannedZip) {
    throw new Error('Uploaded file is not a valid Office Open XML (.docx/.pptx) archive.');
  }
}

async function safeLoadZip(buffer: Buffer): Promise<JSZip> {
  assertValidZipBuffer(buffer);
  const zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  const names = Object.keys(zip.files);
  if (names.length > MAX_ZIP_ENTRIES) {
    throw new Error('Archive exceeds maximum allowed file count.');
  }

  let declaredTotal = 0;
  for (const name of names) {
    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) {
      throw new Error('Archive contains unsafe file paths.');
    }
    const entry = zip.files[name] as JSZip.JSZipObject & {
      _data?: { uncompressedSize?: number; bitFlag?: number };
    };
    const meta = entry._data;
    if (meta && typeof meta.bitFlag === 'number' && (meta.bitFlag & 0x1) !== 0) {
      throw new Error('Encrypted Office archives are not allowed.');
    }
    if (meta && typeof meta.uncompressedSize === 'number' && meta.uncompressedSize > 0) {
      if (meta.uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
        throw new Error('Archive contains a file that exceeds the uncompressed size limit.');
      }
      declaredTotal += meta.uncompressedSize;
      if (declaredTotal > MAX_ZIP_TOTAL_BYTES) {
        throw new Error('Archive exceeds the maximum uncompressed size limit.');
      }
    }
  }
  return zip;
}

async function safeReadZipText(file: JSZip.JSZipObject, budget: { remaining: number }): Promise<string> {
  const bytes = await file.async('uint8array');
  if (bytes.byteLength > MAX_ZIP_ENTRY_BYTES || bytes.byteLength > budget.remaining) {
    throw new Error('Archive exceeds the maximum uncompressed size limit.');
  }
  budget.remaining -= bytes.byteLength;
  return new TextDecoder('utf-8').decode(bytes);
}

async function safeReadZipBase64(file: JSZip.JSZipObject, budget: { remaining: number }): Promise<string | null> {
  const bytes = await file.async('uint8array');
  if (bytes.byteLength > MAX_ZIP_ENTRY_BYTES || bytes.byteLength > budget.remaining) {
    return null;
  }
  budget.remaining -= bytes.byteLength;
  return Buffer.from(bytes).toString('base64');
}

function isSafeRasterDataUrl(src: string): boolean {
  return src.length <= 2 * 1024 * 1024 && ALLOWED_IMAGE_DATA_URL_RE.test(src.trim());
}

export async function importDocxToYDoc(buffer: Buffer, ydoc: Y.Doc): Promise<{ blocksCount: number }> {
  // Validate archive integrity & zip-bomb bounds before invoking mammoth
  await safeLoadZip(buffer);
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const mime = (image.contentType || '').toLowerCase();
        if (!['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'].includes(mime)) {
          return { src: '' };
        }
        const b64 = await image.read('base64');
        if (b64.length > 2 * 1024 * 1024) {
          return { src: '' };
        }
        return { src: `data:${mime};base64,${b64}` };
      }),
    }
  );

  const fragment = ydoc.getXmlFragment('default');
  const blockRegex = /<(h[1-6]|p|ul|ol|blockquote|table)[^>]*>([\s\S]*?)<\/\1>/gi;
  const imgRegex = /<img[^>]+src="([^"]+)"[^>]*>/gi;
  const nodes: Y.XmlElement[] = [];

  let match: RegExpExecArray | null;
  while ((match = blockRegex.exec(html)) !== null) {
    const tag = match[1].toLowerCase();
    const inner = match[2];

    if (tag.startsWith('h')) {
      const level = Math.min(3, Math.max(1, Number(tag.slice(1)) || 1));
      const el = new Y.XmlElement('heading');
      el.setAttribute('level', level as unknown as string);
      const txt = new Y.XmlText();
      appendHtmlInlineToXmlText(txt, inner);
      el.insert(0, [txt]);
      nodes.push(el);
    } else if (tag === 'p') {
      // Extract any embedded images inside the paragraph
      let imgMatch: RegExpExecArray | null;
      imgRegex.lastIndex = 0;
      let hadImage = false;
      while ((imgMatch = imgRegex.exec(inner)) !== null) {
        if (!isSafeRasterDataUrl(imgMatch[1])) continue;
        hadImage = true;
        const imgEl = new Y.XmlElement('image');
        imgEl.setAttribute('src', imgMatch[1].trim());
        nodes.push(imgEl);
      }
      const textOnly = inner.replace(imgRegex, '').trim();
      if (textOnly || !hadImage) {
        const el = new Y.XmlElement('paragraph');
        const txt = new Y.XmlText();
        appendHtmlInlineToXmlText(txt, textOnly);
        el.insert(0, [txt]);
        nodes.push(el);
      }
    } else if (tag === 'blockquote') {
      const bq = new Y.XmlElement('blockquote');
      const p = new Y.XmlElement('paragraph');
      const txt = new Y.XmlText();
      appendHtmlInlineToXmlText(txt, inner);
      p.insert(0, [txt]);
      bq.insert(0, [p]);
      nodes.push(bq);
    } else if (tag === 'ul' || tag === 'ol') {
      const listEl = new Y.XmlElement(tag === 'ol' ? 'orderedList' : 'bulletList');
      const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
      let liMatch: RegExpExecArray | null;
      while ((liMatch = liRegex.exec(inner)) !== null) {
        const li = new Y.XmlElement('listItem');
        const p = new Y.XmlElement('paragraph');
        const txt = new Y.XmlText();
        appendHtmlInlineToXmlText(txt, liMatch[1]);
        p.insert(0, [txt]);
        li.insert(0, [p]);
        listEl.insert(listEl.length, [li]);
      }
      if (listEl.length > 0) nodes.push(listEl);
    } else if (tag === 'table') {
      const tableEl = new Y.XmlElement('table');
      const trRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let trMatch: RegExpExecArray | null;
      let rowIndex = 0;
      while ((trMatch = trRegex.exec(inner)) !== null) {
        const trEl = new Y.XmlElement('tableRow');
        const cellRegex = /<(th|td)[^>]*>([\s\S]*?)<\/\1>/gi;
        let cellMatch: RegExpExecArray | null;
        while ((cellMatch = cellRegex.exec(trMatch[1])) !== null) {
          const isHeader = cellMatch[1].toLowerCase() === 'th' || rowIndex === 0;
          const cellEl = new Y.XmlElement(isHeader ? 'tableHeader' : 'tableCell');
          const p = new Y.XmlElement('paragraph');
          const txt = new Y.XmlText();
          appendHtmlInlineToXmlText(txt, cellMatch[2]);
          p.insert(0, [txt]);
          cellEl.insert(0, [p]);
          trEl.insert(trEl.length, [cellEl]);
        }
        if (trEl.length > 0) tableEl.insert(tableEl.length, [trEl]);
        rowIndex += 1;
      }
      if (tableEl.length > 0) nodes.push(tableEl);
    }
  }

  if (nodes.length === 0) {
    const p = new Y.XmlElement('paragraph');
    const txt = new Y.XmlText();
    const fallback = stripTagsToText(html);
    if (fallback) txt.insert(0, fallback);
    p.insert(0, [txt]);
    nodes.push(p);
  }

  ydoc.transact(() => {
    while (fragment.length > 0) {
      fragment.delete(0, 1);
    }
    fragment.insert(0, nodes);
  }, 'docx-import');

  return { blocksCount: nodes.length };
}

export async function exportPptxBuffer(title: string, ydoc: Y.Doc): Promise<Buffer> {
  const slides = readSlidesFromYDoc(ydoc);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = title;
  pptx.author = 'VoxBoard Workspace';

  const toInchesX = (px: number) => Number(((px / 1280) * 13.333).toFixed(3));
  const toInchesY = (px: number) => Number(((px / 720) * 7.5).toFixed(3));

  for (const s of slides) {
    const slide = pptx.addSlide();
    const bgHex = cleanHex(s.background, 'FFFFFF');
    slide.background = { color: bgHex };

    if (s.notes) {
      slide.addNotes(s.notes);
    }

    for (const el of s.elements) {
      const x = toInchesX(el.x);
      const y = toInchesY(el.y);
      const w = Math.max(0.25, toInchesX(el.w));
      const h = Math.max(0.2, toInchesY(el.h));
      const fontSize = Math.max(9, Math.round((el.fontSize ?? 20) * 0.75));
      const color = cleanHex(el.color, bgHex === 'FFFFFF' ? '09090B' : 'F4F4F5');

      if (el.type === 'image' && el.src) {
        try {
          slide.addImage({ data: el.src, x, y, w, h });
        } catch {
          // ignore malformed data URLs
        }
        continue;
      }

      if (el.type === 'table' && el.rows && el.rows.length > 0) {
        const rows = el.rows.map((row, rIdx) =>
          row.map((cell) => ({
            text: cell,
            options: {
              bold: rIdx === 0,
              fill: { color: rIdx === 0 ? 'F4F4F5' : 'FFFFFF' },
              color: '09090B',
              fontSize: 12,
            },
          }))
        );
        slide.addTable(rows, {
          x,
          y,
          w,
          border: { pt: 1, color: 'D4D4D8' },
        });
        continue;
      }

      if (el.type === 'line') {
        slide.addShape(pptx.ShapeType.line, {
          x,
          y,
          w,
          h: 0,
          line: { color: cleanHex(el.borderColor || el.color, '3F3F46'), width: 2 },
        });
        continue;
      }

      if (el.type === 'rect' || el.type === 'circle' || el.type === 'callout') {
        const shape =
          el.type === 'circle'
            ? pptx.ShapeType.ellipse
            : el.type === 'callout'
              ? pptx.ShapeType.roundRect
              : pptx.ShapeType.rect;
        slide.addShape(shape, {
          x,
          y,
          w,
          h,
          fill: { color: cleanHex(el.bgColor, 'F4F4F5') },
          line: { color: cleanHex(el.borderColor, 'D4D4D8'), width: 1.25 },
        });
        if (el.text) {
          slide.addText(el.text, {
            x: x + 0.12,
            y: y + 0.1,
            w: Math.max(0.2, w - 0.24),
            h: Math.max(0.2, h - 0.2),
            fontSize,
            bold: el.fontWeight === 'bold',
            color,
            align: el.textAlign ?? 'left',
            valign: 'middle',
          });
        }
        continue;
      }

      slide.addText(el.text ?? '', {
        x,
        y,
        w,
        h,
        fontSize,
        bold: el.fontWeight === 'bold' || el.type === 'heading',
        color,
        align: el.textAlign ?? 'left',
        valign: 'top',
      });
    }
  }

  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as Uint8Array);
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function mimeFromExt(filePath: string): string | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  // Explicitly reject active content formats such as .svg
  return null;
}

function resolveRelPath(baseDir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `${baseDir}/${target}`.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function extractColorFromFill(node: Record<string, unknown> | undefined): string | undefined {
  if (!node) return undefined;
  const srgb = node['a:srgbClr'] as Record<string, unknown> | undefined;
  if (srgb?.['@_val']) return `#${String(srgb['@_val'])}`;
  const scheme = node['a:schemeClr'] as Record<string, unknown> | undefined;
  const val = String(scheme?.['@_val'] ?? '');
  if (val === 'tx1' || val === 'dk1') return '#09090b';
  if (val === 'bg1' || val === 'lt1') return '#ffffff';
  if (val === 'accent1') return '#2563eb';
  if (val === 'accent2') return '#4f46e5';
  return undefined;
}

function extractTextFromParagraphNode(pNode: Record<string, unknown>): {
  text: string;
  fontSize?: number;
  bold?: boolean;
  color?: string;
  align?: 'left' | 'center' | 'right';
} {
  const pPr = pNode['a:pPr'] as Record<string, unknown> | undefined;
  const algn = String(pPr?.['@_algn'] ?? '');
  const align: 'left' | 'center' | 'right' | undefined =
    algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'l' ? 'left' : undefined;

  const runs = asArray(pNode['a:r'] as Record<string, unknown> | Record<string, unknown>[]);
  let full = '';
  let fontSize: number | undefined;
  let bold = false;
  let color: string | undefined;

  for (const r of runs) {
    const t = r['a:t'];
    if (typeof t === 'string' || typeof t === 'number') {
      full += String(t);
    } else if (t && typeof t === 'object' && '#text' in (t as Record<string, unknown>)) {
      full += String((t as Record<string, unknown>)['#text'] ?? '');
    }
    const rPr = r['a:rPr'] as Record<string, unknown> | undefined;
    if (rPr) {
      if (rPr['@_sz'] && !fontSize) {
        const pt = Math.round(Number(rPr['@_sz']) / 100);
        if (pt > 0) fontSize = Math.min(68, Math.max(12, Math.round(pt * 1.25)));
      }
      if (rPr['@_b'] === '1' || rPr['@_b'] === 1 || rPr['@_b'] === true) bold = true;
      const solidFill = rPr['a:solidFill'] as Record<string, unknown> | undefined;
      const c = extractColorFromFill(solidFill);
      if (c && !color) color = c;
    }
  }

  return { text: full, fontSize, bold, color, align };
}

export async function importPptxToYDoc(buffer: Buffer, ydoc: Y.Doc): Promise<{ slidesCount: number }> {
  const zip = await safeLoadZip(buffer);
  const budget = { remaining: MAX_ZIP_TOTAL_BYTES };
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    processEntities: false,
  });

  let slideCx = 12192000;
  let slideCy = 6858000;
  let orderedSlidePaths: string[] = [];

  const presFile = zip.file('ppt/presentation.xml');
  const presRelsFile = zip.file('ppt/_rels/presentation.xml.rels');

  if (presFile) {
    const presXml = parser.parse(await safeReadZipText(presFile, budget)) as Record<string, unknown>;
    const pres = presXml['p:presentation'] as Record<string, unknown> | undefined;
    const sldSz = pres?.['p:sldSz'] as Record<string, unknown> | undefined;
    if (sldSz?.['@_cx']) slideCx = Number(sldSz['@_cx']) || slideCx;
    if (sldSz?.['@_cy']) slideCy = Number(sldSz['@_cy']) || slideCy;

    if (presRelsFile) {
      const relsXml = parser.parse(await safeReadZipText(presRelsFile, budget)) as Record<string, unknown>;
      const relRoot = relsXml['Relationships'] as Record<string, unknown> | undefined;
      const relMap = new Map<string, string>();
      for (const r of asArray(
        relRoot?.['Relationship'] as Record<string, unknown> | Record<string, unknown>[]
      )) {
        relMap.set(String(r['@_Id'] ?? ''), String(r['@_Target'] ?? ''));
      }
      const sldIdLst = pres?.['p:sldIdLst'] as Record<string, unknown> | undefined;
      for (const sldId of asArray(
        sldIdLst?.['p:sldId'] as Record<string, unknown> | Record<string, unknown>[]
      )) {
        const rId = String(sldId['@_r:id'] ?? '');
        const target = relMap.get(rId);
        if (target) {
          orderedSlidePaths.push(resolveRelPath('ppt', target));
        }
      }
    }
  }

  if (orderedSlidePaths.length === 0) {
    orderedSlidePaths = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
        return na - nb;
      });
  }

  const importedSlides: SlideData[] = [];

  for (let i = 0; i < orderedSlidePaths.length; i += 1) {
    const slidePath = orderedSlidePaths[i];
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    // Load slide relationships for embedded images & notes
    const slideFileName = slidePath.split('/').pop()!;
    const slideRelPath = `ppt/slides/_rels/${slideFileName}.rels`;
    const slideRels = new Map<string, string>();
    const relsFile = zip.file(slideRelPath);
    if (relsFile) {
      const parsedRels = parser.parse(await safeReadZipText(relsFile, budget)) as Record<string, unknown>;
      const relRoot = parsedRels['Relationships'] as Record<string, unknown> | undefined;
      for (const r of asArray(
        relRoot?.['Relationship'] as Record<string, unknown> | Record<string, unknown>[]
      )) {
        slideRels.set(String(r['@_Id'] ?? ''), String(r['@_Target'] ?? ''));
      }
    }

    const parsed = parser.parse(await safeReadZipText(slideFile, budget)) as Record<string, unknown>;
    const pSld = parsed['p:sld'] as Record<string, unknown> | undefined;
    const cSld = pSld?.['p:cSld'] as Record<string, unknown> | undefined;

    let bg = '#ffffff';
    const bgNode = cSld?.['p:bg'] as Record<string, unknown> | undefined;
    const bgPr = bgNode?.['p:bgPr'] as Record<string, unknown> | undefined;
    const bgColor = extractColorFromFill(bgPr?.['a:solidFill'] as Record<string, unknown> | undefined);
    if (bgColor) bg = bgColor;

    const spTree = cSld?.['p:spTree'] as Record<string, unknown> | undefined;
    const elements: SlideElement[] = [];
    let detectedTitle = `Slide ${i + 1}`;
    let zCounter = 1;

    const processTree = async (tree: Record<string, unknown> | undefined, offX = 0, offY = 0) => {
      if (!tree) return;

      // 1. Shapes & Text Boxes (p:sp)
      for (const sp of asArray(tree['p:sp'] as Record<string, unknown> | Record<string, unknown>[])) {
        const spPr = sp['p:spPr'] as Record<string, unknown> | undefined;
        const xfrm = spPr?.['a:xfrm'] as Record<string, unknown> | undefined;
        const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
        const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;

        const x = offX + Math.round(((Number(off?.['@_x'] ?? 0) || 0) / slideCx) * 1280);
        const y = offY + Math.round(((Number(off?.['@_y'] ?? 0) || 0) / slideCy) * 720);
        const w = Math.max(60, Math.round(((Number(ext?.['@_cx'] ?? 0) || 4000000) / slideCx) * 1280));
        const h = Math.max(32, Math.round(((Number(ext?.['@_cy'] ?? 0) || 900000) / slideCy) * 720));

        const shapeFill = extractColorFromFill(
          spPr?.['a:solidFill'] as Record<string, unknown> | undefined
        );
        const prstGeom = spPr?.['a:prstGeom'] as Record<string, unknown> | undefined;
        const prst = String(prstGeom?.['@_prst'] ?? '');

        const txBody = sp['p:txBody'] as Record<string, unknown> | undefined;
        const paras = asArray(txBody?.['a:p'] as Record<string, unknown> | Record<string, unknown>[]);
        const lines: string[] = [];
        let firstFontSize: number | undefined;
        let isBold = false;
        let textColor: string | undefined;
        let textAlign: 'left' | 'center' | 'right' | undefined;

        for (const p of paras) {
          const info = extractTextFromParagraphNode(p);
          if (info.text.trim()) lines.push(info.text);
          if (info.fontSize && !firstFontSize) firstFontSize = info.fontSize;
          if (info.bold) isBold = true;
          if (info.color && !textColor) textColor = info.color;
          if (info.align && !textAlign) textAlign = info.align;
        }

        const combinedText = lines.join('\n').trim();
        if (!combinedText && !shapeFill) continue;

        const nvSpPr = sp['p:nvSpPr'] as Record<string, unknown> | undefined;
        const nvPr = nvSpPr?.['p:nvPr'] as Record<string, unknown> | undefined;
        const ph = nvPr?.['p:ph'] as Record<string, unknown> | undefined;
        const phType = String(ph?.['@_type'] ?? '');
        const isTitle = phType === 'title' || phType === 'ctrTitle';

        if (isTitle && combinedText) {
          detectedTitle = combinedText.split('\n')[0].slice(0, 48);
        }

        const elType: SlideElement['type'] =
          prst === 'ellipse'
            ? 'circle'
            : prst === 'line'
              ? 'line'
              : shapeFill
                ? 'rect'
                : isTitle
                  ? 'heading'
                  : 'text';

        elements.push({
          id: `el-${crypto.randomUUID().slice(0, 8)}`,
          type: elType,
          x: Math.max(0, Math.min(1220, x)),
          y: Math.max(0, Math.min(680, y)),
          w: Math.min(1280 - Math.max(0, x), w),
          h: Math.min(720 - Math.max(0, y), h),
          text: combinedText,
          fontSize: firstFontSize ?? (isTitle ? 38 : 18),
          fontWeight: isBold || isTitle ? 'bold' : 'normal',
          textAlign: textAlign ?? 'left',
          color: textColor ?? (bg.toLowerCase() === '#ffffff' ? '#09090b' : '#f4f4f5'),
          bgColor: shapeFill,
          borderColor: shapeFill ? '#d4d4d8' : undefined,
          zIndex: zCounter++,
        });
      }

      // 2. Embedded Pictures (p:pic -> ppt/media/*)
      for (const pic of asArray(tree['p:pic'] as Record<string, unknown> | Record<string, unknown>[])) {
        const spPr = pic['p:spPr'] as Record<string, unknown> | undefined;
        const xfrm = spPr?.['a:xfrm'] as Record<string, unknown> | undefined;
        const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
        const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;

        const blipFill = pic['p:blipFill'] as Record<string, unknown> | undefined;
        const blip = blipFill?.['a:blip'] as Record<string, unknown> | undefined;
        const rId = String(blip?.['@_r:embed'] ?? '');
        const target = slideRels.get(rId);
        if (!target) continue;

        const mediaPath = resolveRelPath('ppt/slides', target);
        const mediaFile = zip.file(mediaPath);
        if (!mediaFile) continue;

        const mime = mimeFromExt(mediaPath);
        if (!mime) continue;
        const b64 = await safeReadZipBase64(mediaFile, budget);
        if (!b64 || b64.length > 2 * 1024 * 1024) continue;

        const x = offX + Math.round(((Number(off?.['@_x'] ?? 0) || 0) / slideCx) * 1280);
        const y = offY + Math.round(((Number(off?.['@_y'] ?? 0) || 0) / slideCy) * 720);
        const w = Math.max(80, Math.round(((Number(ext?.['@_cx'] ?? 0) || 4000000) / slideCx) * 1280));
        const h = Math.max(60, Math.round(((Number(ext?.['@_cy'] ?? 0) || 3000000) / slideCy) * 720));

        elements.push({
          id: `el-${crypto.randomUUID().slice(0, 8)}`,
          type: 'image',
          x: Math.max(0, Math.min(1200, x)),
          y: Math.max(0, Math.min(660, y)),
          w: Math.min(1280 - Math.max(0, x), w),
          h: Math.min(720 - Math.max(0, y), h),
          src: `data:${mime};base64,${b64}`,
          zIndex: zCounter++,
        });
      }

      // 3. Tables (p:graphicFrame -> a:tbl)
      for (const gf of asArray(
        tree['p:graphicFrame'] as Record<string, unknown> | Record<string, unknown>[]
      )) {
        const xfrm = gf['p:xfrm'] as Record<string, unknown> | undefined;
        const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
        const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;
        const graphic = gf['a:graphic'] as Record<string, unknown> | undefined;
        const gData = graphic?.['a:graphicData'] as Record<string, unknown> | undefined;
        const tbl = gData?.['a:tbl'] as Record<string, unknown> | undefined;
        if (!tbl) continue;

        const rows: string[][] = [];
        for (const tr of asArray(tbl['a:tr'] as Record<string, unknown> | Record<string, unknown>[])) {
          const cells: string[] = [];
          for (const tc of asArray(tr['a:tc'] as Record<string, unknown> | Record<string, unknown>[])) {
            const txBody = tc['a:txBody'] as Record<string, unknown> | undefined;
            const textLines: string[] = [];
            for (const p of asArray(txBody?.['a:p'] as Record<string, unknown> | Record<string, unknown>[])) {
              const info = extractTextFromParagraphNode(p);
              if (info.text.trim()) textLines.push(info.text.trim());
            }
            cells.push(textLines.join(' '));
          }
          if (cells.length) rows.push(cells);
        }
        if (rows.length === 0) continue;

        const x = offX + Math.round(((Number(off?.['@_x'] ?? 0) || 0) / slideCx) * 1280);
        const y = offY + Math.round(((Number(off?.['@_y'] ?? 0) || 0) / slideCy) * 720);
        const w = Math.max(240, Math.round(((Number(ext?.['@_cx'] ?? 0) || 8000000) / slideCx) * 1280));
        const h = Math.max(120, Math.round(((Number(ext?.['@_cy'] ?? 0) || 3000000) / slideCy) * 720));

        elements.push({
          id: `el-${crypto.randomUUID().slice(0, 8)}`,
          type: 'table',
          x: Math.max(0, Math.min(1040, x)),
          y: Math.max(0, Math.min(600, y)),
          w: Math.min(1280 - Math.max(0, x), w),
          h: Math.min(720 - Math.max(0, y), h),
          rows,
          zIndex: zCounter++,
        });
      }

      // 4. Group Shapes (p:grpSp)
      for (const grp of asArray(
        tree['p:grpSp'] as Record<string, unknown> | Record<string, unknown>[]
      )) {
        await processTree(grp, offX, offY);
      }
    };

    await processTree(spTree);

    // Check matching notesSlide via rels
    let notes = '';
    for (const target of slideRels.values()) {
      if (target.includes('notesSlide')) {
        const notesPath = resolveRelPath('ppt/slides', target);
        const notesFile = zip.file(notesPath);
        if (notesFile) {
          const nXml = parser.parse(await safeReadZipText(notesFile, budget)) as Record<string, unknown>;
          const notesRoot = nXml['p:notes'] as Record<string, unknown> | undefined;
          const nCsld = notesRoot?.['p:cSld'] as Record<string, unknown> | undefined;
          const nTree = nCsld?.['p:spTree'] as Record<string, unknown> | undefined;
          const noteLines: string[] = [];
          for (const nSp of asArray(
            nTree?.['p:sp'] as Record<string, unknown> | Record<string, unknown>[]
          )) {
            const nTx = nSp['p:txBody'] as Record<string, unknown> | undefined;
            for (const p of asArray(nTx?.['a:p'] as Record<string, unknown> | Record<string, unknown>[])) {
              const info = extractTextFromParagraphNode(p);
              if (info.text.trim()) noteLines.push(info.text);
            }
          }
          notes = noteLines.join('\n').trim();
        }
      }
    }

    importedSlides.push({
      id: `slide-${crypto.randomUUID().slice(0, 8)}`,
      title: detectedTitle,
      background: bg,
      notes,
      elements,
    });
  }

  if (importedSlides.length === 0) {
    throw new Error('No slides found in the uploaded .pptx archive.');
  }

  writeSlidesToYDoc(ydoc, importedSlides);
  return { slidesCount: importedSlides.length };
}

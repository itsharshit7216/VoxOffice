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
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => {
      const code = parseInt(n, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/g, ' ');
}

interface ParsedHtmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<ParsedHtmlNode | string>;
}

const HTML_VOID_TAGS = new Set(['br', 'img', 'hr', 'meta', 'link', 'input']);
const INLINE_TAGS = new Set([
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'strike',
  'code',
  'mark',
  'span',
  'a',
  'sup',
  'sub',
  'small',
  'br',
  'img',
]);

function parseHtmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    attrs[m[1].toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

function parseHtmlTree(html: string): Array<ParsedHtmlNode | string> {
  const root: ParsedHtmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: ParsedHtmlNode[] = [root];
  const tokenRe = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g;
  let lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(html)) !== null) {
    if (m.index > lastIndex) {
      stack[stack.length - 1].children.push(html.slice(lastIndex, m.index));
    }
    lastIndex = tokenRe.lastIndex;

    const full = m[0];
    if (full.startsWith('<!--')) continue;
    const tag = m[1].toLowerCase();
    const rawAttrs = m[2] || '';
    const isClose = full.startsWith('</');

    if (isClose) {
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const node: ParsedHtmlNode = {
      tag,
      attrs: parseHtmlAttributes(rawAttrs),
      children: [],
    };
    stack[stack.length - 1].children.push(node);

    const selfClosing = rawAttrs.trim().endsWith('/') || HTML_VOID_TAGS.has(tag);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (lastIndex < html.length) {
    stack[stack.length - 1].children.push(html.slice(lastIndex));
  }

  return root.children;
}

interface InlineMarks {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  highlight?: boolean;
}

const ALL_INLINE_MARK_KEYS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'code',
  'highlight',
] as const;

function inlineMarksToYAttrs(
  marks: InlineMarks,
  previousMarks?: InlineMarks
): Record<string, Record<string, never> | null> | undefined {
  const attrs: Record<string, Record<string, never> | null> = {};
  for (const key of ALL_INLINE_MARK_KEYS) {
    if (marks[key]) {
      attrs[key] = {};
    } else if (previousMarks?.[key]) {
      // Explicit null prevents Y.XmlText from inheriting the previous run's marks.
      attrs[key] = null;
    }
  }
  return Object.keys(attrs).length > 0 ? attrs : undefined;
}

function buildInlineYChildren(
  nodes: Array<ParsedHtmlNode | string>,
  marks: InlineMarks = {}
): {
  inlineChildren: Array<Y.XmlText | Y.XmlElement>;
  extractedImages: Y.XmlElement[];
  hasVisibleContent: boolean;
} {
  const inlineChildren: Array<Y.XmlText | Y.XmlElement> = [];
  const extractedImages: Y.XmlElement[] = [];
  let hasVisibleContent = false;
  let currentTextRuns: Array<{ text: string; marks: InlineMarks }> = [];

  const flushTextRuns = () => {
    if (currentTextRuns.length === 0) return;
    const txt = new Y.XmlText();
    let offset = 0;
    let prevMarks: InlineMarks | undefined;
    for (const run of currentTextRuns) {
      txt.insert(offset, run.text, inlineMarksToYAttrs(run.marks, prevMarks));
      offset += run.text.length;
      prevMarks = run.marks;
    }
    inlineChildren.push(txt);
    currentTextRuns = [];
  };

  const walk = (item: ParsedHtmlNode | string, activeMarks: InlineMarks) => {
    if (typeof item === 'string') {
      const cleaned = decodeHtmlEntities(item).replace(/\r\n?/g, '\n');
      if (!cleaned) return;
      if (cleaned.trim()) hasVisibleContent = true;
      currentTextRuns.push({ text: cleaned, marks: activeMarks });
      return;
    }

    if (item.tag === 'br') {
      flushTextRuns();
      inlineChildren.push(new Y.XmlElement('hardBreak'));
      return;
    }

    if (item.tag === 'img') {
      const src = (item.attrs.src || '').trim();
      if (isSafeRasterDataUrl(src)) {
        const imgEl = new Y.XmlElement('image');
        imgEl.setAttribute('src', src);
        extractedImages.push(imgEl);
        hasVisibleContent = true;
      }
      return;
    }

    const nextMarks: InlineMarks = { ...activeMarks };
    if (item.tag === 'strong' || item.tag === 'b') nextMarks.bold = true;
    else if (item.tag === 'em' || item.tag === 'i') nextMarks.italic = true;
    else if (item.tag === 'u') nextMarks.underline = true;
    else if (item.tag === 's' || item.tag === 'del' || item.tag === 'strike') nextMarks.strike = true;
    else if (item.tag === 'code') nextMarks.code = true;
    else if (item.tag === 'mark') nextMarks.highlight = true;

    for (const child of item.children) {
      walk(child, nextMarks);
    }
  };

  for (const n of nodes) walk(n, marks);
  flushTextRuns();

  return { inlineChildren, extractedImages, hasVisibleContent };
}

function makeParagraphFromInlineNodes(
  nodes: Array<ParsedHtmlNode | string>
): { blocks: Y.XmlElement[]; hasVisibleContent: boolean } {
  const { inlineChildren, extractedImages, hasVisibleContent } = buildInlineYChildren(nodes);
  const blocks: Y.XmlElement[] = [...extractedImages];
  if (inlineChildren.length > 0 && hasVisibleContent) {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, inlineChildren);
    blocks.push(p);
  } else if (blocks.length === 0) {
    const p = new Y.XmlElement('paragraph');
    blocks.push(p);
  }
  return { blocks, hasVisibleContent };
}

function collectTableRows(node: ParsedHtmlNode): ParsedHtmlNode[] {
  const rows: ParsedHtmlNode[] = [];
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (child.tag === 'tr') rows.push(child);
    else if (child.tag === 'thead' || child.tag === 'tbody' || child.tag === 'tfoot') {
      rows.push(...collectTableRows(child));
    }
  }
  return rows;
}

function htmlChildrenToBlocks(
  nodes: Array<ParsedHtmlNode | string>,
  options?: { allowNestedTables?: boolean }
): Y.XmlElement[] {
  const blocks: Y.XmlElement[] = [];
  let inlineBuffer: Array<ParsedHtmlNode | string> = [];

  const flushInlineBuffer = () => {
    if (inlineBuffer.length === 0) return;
    const { hasVisibleContent, blocks: inlineBlocks } = makeParagraphFromInlineNodes(inlineBuffer);
    if (hasVisibleContent) {
      blocks.push(...inlineBlocks);
    }
    inlineBuffer = [];
  };

  for (const item of nodes) {
    if (typeof item === 'string' || INLINE_TAGS.has(item.tag)) {
      if (typeof item !== 'string' && item.tag === 'img') {
        flushInlineBuffer();
        const src = (item.attrs.src || '').trim();
        if (isSafeRasterDataUrl(src)) {
          const imgEl = new Y.XmlElement('image');
          imgEl.setAttribute('src', src);
          blocks.push(imgEl);
        }
      } else {
        inlineBuffer.push(item);
      }
      continue;
    }

    flushInlineBuffer();
    const tag = item.tag;

    if (/^h[1-6]$/.test(tag)) {
      const level = Math.min(3, Math.max(1, Number(tag.slice(1)) || 1));
      const { inlineChildren, extractedImages, hasVisibleContent } = buildInlineYChildren(item.children);
      blocks.push(...extractedImages);
      if (hasVisibleContent) {
        const el = new Y.XmlElement('heading');
        el.setAttribute('level', level as unknown as string);
        if (inlineChildren.length > 0) el.insert(0, inlineChildren);
        blocks.push(el);
      }
      continue;
    }

    if (tag === 'p') {
      const { blocks: pBlocks, hasVisibleContent } = makeParagraphFromInlineNodes(item.children);
      if (hasVisibleContent) {
        blocks.push(...pBlocks);
      }
      continue;
    }

    if (tag === 'hr') {
      blocks.push(new Y.XmlElement('horizontalRule'));
      continue;
    }

    if (tag === 'pre') {
      const text = decodeHtmlEntities(extractPlainText(item.children));
      const codeEl = new Y.XmlElement('codeBlock');
      if (text) {
        const txt = new Y.XmlText();
        txt.insert(0, text);
        codeEl.insert(0, [txt]);
      }
      blocks.push(codeEl);
      continue;
    }

    if (tag === 'blockquote') {
      const innerBlocks = htmlChildrenToBlocks(item.children, options).filter(
        (b) => b.nodeName !== 'image'
      );
      const bq = new Y.XmlElement('blockquote');
      bq.insert(0, innerBlocks.length > 0 ? innerBlocks : [new Y.XmlElement('paragraph')]);
      blocks.push(bq);
      continue;
    }

    if (tag === 'ul' || tag === 'ol') {
      const listItems: Y.XmlElement[] = [];
      for (const child of item.children) {
        if (typeof child === 'string' || child.tag !== 'li') continue;
        const innerBlocks = htmlChildrenToBlocks(child.children, options);
        const liContent = innerBlocks.filter((b) =>
          ['paragraph', 'bulletList', 'orderedList', 'blockquote', 'codeBlock', 'heading'].includes(
            b.nodeName
          )
        );
        const li = new Y.XmlElement('listItem');
        if (liContent.length === 0) {
          li.insert(0, [new Y.XmlElement('paragraph')]);
        } else if (
          liContent[0].nodeName !== 'paragraph' &&
          liContent[0].nodeName !== 'heading'
        ) {
          // TipTap listItem content schema requires starting with a paragraph
          li.insert(0, [new Y.XmlElement('paragraph'), ...liContent]);
        } else {
          li.insert(0, liContent);
        }
        listItems.push(li);
      }
      if (listItems.length > 0) {
        const listEl = new Y.XmlElement(tag === 'ol' ? 'orderedList' : 'bulletList');
        listEl.insert(0, listItems);
        blocks.push(listEl);
      }
      continue;
    }

    if (tag === 'table') {
      if (options?.allowNestedTables === false) {
        // Flatten nested tables cleanly into cell paragraphs so TipTap renders reliably
        for (const tr of collectTableRows(item)) {
          for (const cell of tr.children) {
            if (typeof cell === 'string' || (cell.tag !== 'td' && cell.tag !== 'th')) continue;
            blocks.push(...htmlChildrenToBlocks(cell.children, { allowNestedTables: false }));
          }
        }
        continue;
      }

      const rowNodes = collectTableRows(item);
      const yRows: Y.XmlElement[] = [];
      let rowIndex = 0;
      for (const tr of rowNodes) {
        const yCells: Y.XmlElement[] = [];
        for (const cell of tr.children) {
          if (typeof cell === 'string' || (cell.tag !== 'td' && cell.tag !== 'th')) continue;
          const isHeader = cell.tag === 'th' || rowIndex === 0;
          const cellBlocks = htmlChildrenToBlocks(cell.children, {
            allowNestedTables: false,
          });
          const cellEl = new Y.XmlElement(isHeader ? 'tableHeader' : 'tableCell');
          cellEl.insert(
            0,
            cellBlocks.length > 0 ? cellBlocks : [new Y.XmlElement('paragraph')]
          );
          yCells.push(cellEl);
        }
        if (yCells.length > 0) {
          const trEl = new Y.XmlElement('tableRow');
          trEl.insert(0, yCells);
          yRows.push(trEl);
        }
        rowIndex += 1;
      }
      if (yRows.length > 0) {
        const tableEl = new Y.XmlElement('table');
        tableEl.insert(0, yRows);
        blocks.push(tableEl);
      }
      continue;
    }

    // Generic container (div, section, article, main, etc.)
    blocks.push(...htmlChildrenToBlocks(item.children, options));
  }

  flushInlineBuffer();
  return blocks;
}

function extractPlainText(nodes: Array<ParsedHtmlNode | string>): string {
  const parts: string[] = [];
  for (const n of nodes) {
    if (typeof n === 'string') parts.push(n);
    else if (n.tag === 'br') parts.push('\n');
    else parts.push(extractPlainText(n.children));
  }
  return parts.join('');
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

export async function importDocxToYDoc(
  buffer: Buffer,
  ydoc: Y.Doc
): Promise<{ blocksCount: number; updateBytes: Uint8Array }> {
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

  const tree = parseHtmlTree(html);
  const nodes = htmlChildrenToBlocks(tree, { allowNestedTables: true });

  if (nodes.length === 0) {
    const { value: rawText } = await mammoth.extractRawText({ buffer });
    const lines = rawText
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    for (const line of lines) {
      const p = new Y.XmlElement('paragraph');
      const txt = new Y.XmlText();
      txt.insert(0, line);
      p.insert(0, [txt]);
      nodes.push(p);
    }
  }

  if (nodes.length === 0) {
    throw new Error('No readable text or images found in this .docx file.');
  }

  const fragment = ydoc.getXmlFragment('default');
  ydoc.transact(() => {
    if (fragment.length > 0) {
      fragment.delete(0, fragment.length);
    }
    fragment.insert(0, nodes);
  }, 'docx-import');

  // Return a self-contained state update so clients/instances missing prior clocks
  // (e.g. cold serverless instances, unpersisted Edge Function seeds, or reconnects)
  // never buffer the imported document in Yjs pendingStructs.
  const updateBytes = Y.encodeStateAsUpdate(ydoc);

  return { blocksCount: nodes.length, updateBytes };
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

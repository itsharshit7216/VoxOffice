import crypto from 'node:crypto';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  PageBreak,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import PptxGenJSModule from 'pptxgenjs';
import * as Y from 'yjs';
import type { SlideData, SlideElement, SlideTableCellStyle } from '../types/index.js';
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

function readRasterDimensions(
  buf: Buffer,
  type: 'png' | 'jpg' | 'gif'
): { width: number; height: number } | null {
  if (type === 'png' && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  if (type === 'gif' && buf.length >= 10 && buf[0] === 0x47 && buf[1] === 0x49) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { width, height };
  }
  if (type === 'jpg' && buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        if (width > 0 && height > 0) return { width, height };
        break;
      }
      const segLen = buf.readUInt16BE(i + 2);
      if (segLen < 2) break;
      i += 2 + segLen;
    }
  }
  return null;
}

function fitImageToBox(
  naturalW: number,
  naturalH: number,
  maxW = 520,
  maxH = 420
): { width: number; height: number } {
  if (naturalW <= 0 || naturalH <= 0) return { width: 460, height: 280 };
  const scale = Math.min(maxW / naturalW, maxH / naturalH, Math.max(1, 240 / Math.max(naturalW, naturalH)));
  return {
    width: Math.max(24, Math.round(naturalW * scale)),
    height: Math.max(24, Math.round(naturalH * scale)),
  };
}

function readRawXmlElementText(node: Y.XmlElement): string {
  let out = '';
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText) {
      out += child.toString();
    } else if (child instanceof Y.XmlElement) {
      if (child.nodeName === 'hardBreak') out += '\n';
      else out += readRawXmlElementText(child);
    }
  }
  return out;
}

function normalizeHex6(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^#/, '');
  if (!cleaned || cleaned.toLowerCase() === 'auto' || cleaned.toLowerCase() === 'none') {
    return undefined;
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) return `#${cleaned.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned
      .split('')
      .map((c) => c + c)
      .join('')
      .toLowerCase()}`;
  }
  return undefined;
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
    const textStyle =
      attrs.textStyle && typeof attrs.textStyle === 'object'
        ? (attrs.textStyle as Record<string, unknown>)
        : {};
    const styleColor = normalizeHex6(textStyle.color);
    const fontSizeMatch =
      typeof textStyle.fontSize === 'string'
        ? /^(\d+(?:\.\d+)?)pt$/i.exec(textStyle.fontSize.trim())
        : null;
    const fontSizeHalfPts = fontSizeMatch
      ? Math.max(12, Math.min(144, Math.round(Number(fontSizeMatch[1]) * 2)))
      : undefined;
    const fontFamily =
      typeof textStyle.fontFamily === 'string' && textStyle.fontFamily.trim()
        ? textStyle.fontFamily.split(',')[0].replace(/['"]/g, '').trim()
        : undefined;
    runs.push(
      new TextRun({
        text: op.insert,
        bold: Boolean(attrs.bold),
        italics: Boolean(attrs.italic),
        underline: attrs.underline ? {} : undefined,
        strike: Boolean(attrs.strike),
        subScript: Boolean(attrs.subscript),
        superScript: Boolean(attrs.superscript),
        highlight: attrs.highlight ? 'yellow' : undefined,
        color: styleColor ? styleColor.slice(1).toUpperCase() : undefined,
        size: fontSizeHalfPts,
        font: attrs.code ? 'Consolas' : fontFamily || 'Calibri',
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
      const dims = readRasterDimensions(img.buffer, img.type);
      const transformation = dims ? fitImageToBox(dims.width, dims.height) : { width: 460, height: 280 };
      return [
        new Paragraph({
          spacing: { before: 120, after: 120 },
          children: [
            new ImageRun({
              data: img.buffer,
              type: img.type,
              transformation,
            }),
          ],
        }),
      ];
    }
    return [];
  }

  if (name === 'pageBreak') {
    return [new Paragraph({ children: [new PageBreak()] })];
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
    const rawCode = readRawXmlElementText(node);
    const lines = rawCode.split('\n');
    const codeRuns: TextRun[] = [];
    lines.forEach((line, idx) => {
      if (idx > 0) codeRuns.push(new TextRun({ break: 1 }));
      codeRuns.push(
        new TextRun({
          text: line,
          font: 'Consolas',
          size: 20,
        })
      );
    });
    return [
      new Paragraph({
        shading: { type: ShadingType.CLEAR, fill: 'F4F4F5', color: 'auto' },
        spacing: { before: 120, after: 120 },
        children: codeRuns,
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
    const isBorderless = Boolean(attrs.borderless);
    const tableRows: TableRow[] = [];
    let columnWidthsTwips: number[] | undefined;
    for (const tr of node.toArray()) {
      if (!(tr instanceof Y.XmlElement) || tr.nodeName !== 'tableRow') continue;
      const cells: TableCell[] = [];
      const rowWidths: number[] = [];
      for (const cell of tr.toArray()) {
        if (!(cell instanceof Y.XmlElement)) continue;
        const cellAttrs = cell.getAttributes();
        const isHeader = cell.nodeName === 'tableHeader';
        const cellParagraphs: Paragraph[] = [];
        for (const inner of cell.toArray()) {
          if (inner instanceof Y.XmlElement) {
            const pAttrs = inner.getAttributes();
            cellParagraphs.push(
              new Paragraph({
                alignment: mapAlign(pAttrs.textAlign as string | undefined),
                spacing: { before: 40, after: 40 },
                children: collectParagraphRuns(inner),
              })
            );
          }
        }
        const explicitBg = normalizeHex6(cellAttrs.bgColor);
        const colSpan = Number(cellAttrs.colspan ?? 1);
        const rowSpan = Number(cellAttrs.rowspan ?? 1);
        const rawVAlign = String(cellAttrs.verticalAlign ?? '').toLowerCase();
        const verticalAlign =
          rawVAlign === 'middle' || rawVAlign === 'center'
            ? VerticalAlign.CENTER
            : rawVAlign === 'bottom'
              ? VerticalAlign.BOTTOM
              : rawVAlign === 'top'
                ? VerticalAlign.TOP
                : undefined;
        if (Array.isArray(cellAttrs.colwidth)) {
          for (const px of cellAttrs.colwidth) {
            if (typeof px === 'number' && px > 0) rowWidths.push(Math.round(px * 15));
          }
        }
        const noBorder = { style: BorderStyle.NONE, size: 0, color: 'auto' };
        cells.push(
          new TableCell({
            columnSpan: Number.isFinite(colSpan) && colSpan > 1 ? Math.round(colSpan) : undefined,
            rowSpan: Number.isFinite(rowSpan) && rowSpan > 1 ? Math.round(rowSpan) : undefined,
            verticalAlign,
            borders:
              isBorderless || cellAttrs.borderColor === 'transparent'
                ? {
                    top: noBorder,
                    bottom: noBorder,
                    left: noBorder,
                    right: noBorder,
                  }
                : undefined,
            shading: explicitBg
              ? { type: ShadingType.CLEAR, fill: explicitBg.slice(1).toUpperCase(), color: 'auto' }
              : isHeader
                ? { type: ShadingType.CLEAR, fill: 'F4F4F5', color: 'auto' }
                : undefined,
            children: cellParagraphs.length ? cellParagraphs : [new Paragraph('')],
          })
        );
      }
      if (!columnWidthsTwips && rowWidths.length === cells.length && rowWidths.length > 0) {
        columnWidthsTwips = rowWidths;
      }
      if (cells.length) tableRows.push(new TableRow({ children: cells }));
    }
    if (tableRows.length) {
      const noneBorder = { style: BorderStyle.NONE, size: 0, color: 'auto' };
      return [
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          columnWidths: columnWidthsTwips,
          borders: isBorderless
            ? {
                top: noneBorder,
                bottom: noneBorder,
                left: noneBorder,
                right: noneBorder,
                insideHorizontal: noneBorder,
                insideVertical: noneBorder,
              }
            : undefined,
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

interface TextStyleAttrs {
  color?: string;
  fontSize?: string;
  fontFamily?: string;
}

interface InlineMarks {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  subscript?: boolean;
  superscript?: boolean;
  code?: boolean;
  highlight?: boolean;
  textStyle?: TextStyleAttrs;
}

const ALL_INLINE_MARK_KEYS = [
  'bold',
  'italic',
  'underline',
  'strike',
  'subscript',
  'superscript',
  'code',
  'highlight',
  'textStyle',
] as const;

type DocxAlign = 'left' | 'center' | 'right' | 'justify';

interface DocxRunStyleMeta {
  normText: string;
  rawText: string;
  color?: string;
  fontSize?: string;
  fontFamily?: string;
}

interface DocxParaMeta {
  normText: string;
  align?: DocxAlign;
  runs: DocxRunStyleMeta[];
}

interface DocxCellMeta {
  colspan: number;
  isVMergeCont?: boolean;
  widthTwips?: number;
  widthPct?: number;
  bgColor?: string;
  verticalAlign?: 'top' | 'middle' | 'bottom';
  borderlessCell?: boolean;
  allBold: boolean;
  align?: DocxAlign;
  paras: DocxParaMeta[];
}

interface DocxRowMeta {
  tblHeader: boolean;
  cells: DocxCellMeta[];
}

interface DocxTableMeta {
  gridColsTwips: number[];
  borderless: boolean;
  tblLookFirstRow: boolean;
  rows: DocxRowMeta[];
}

interface DocxFormattingMeta {
  bodyParas: DocxParaMeta[];
  tables: DocxTableMeta[];
  paraCursor: number;
  tableCursor: number;
}

function normalizeMatchText(s: string): string {
  return decodeHtmlEntities(s).replace(/\s+/g, ' ').trim().toLowerCase();
}

function mapWordAlign(raw: unknown): DocxAlign | undefined {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'center') return 'center';
  if (val === 'right' || val === 'end') return 'right';
  if (val === 'both' || val === 'distribute' || val === 'justify') return 'justify';
  if (val === 'left' || val === 'start') return 'left';
  return undefined;
}

function cleanFontFamily(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[^a-zA-Z0-9 _'-]/g, '').trim();
  return cleaned ? cleaned.slice(0, 60) : undefined;
}

type OrderedXmlNode = Record<string, unknown>;

function oxTag(node: OrderedXmlNode): string | null {
  for (const k of Object.keys(node)) {
    if (k !== ':@' && k !== '#text') return k;
  }
  return null;
}

function oxChildren(node: OrderedXmlNode): OrderedXmlNode[] {
  const tag = oxTag(node);
  if (!tag) return [];
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedXmlNode[]) : [];
}

function oxAttrs(node: OrderedXmlNode): Record<string, unknown> {
  return (node[':@'] as Record<string, unknown> | undefined) ?? {};
}

function oxFindChild(node: OrderedXmlNode, tag: string): OrderedXmlNode | undefined {
  for (const c of oxChildren(node)) {
    if (oxTag(c) === tag) return c;
  }
  return undefined;
}

function oxFindChildren(node: OrderedXmlNode, tag: string): OrderedXmlNode[] {
  return oxChildren(node).filter((c) => oxTag(c) === tag);
}

function oxText(node: OrderedXmlNode): string {
  let out = '';
  if ('#text' in node && (typeof node['#text'] === 'string' || typeof node['#text'] === 'number')) {
    out += String(node['#text']);
  }
  for (const c of oxChildren(node)) {
    const tag = oxTag(c);
    if (tag === 'w:t' || tag === 'w:delText') {
      out += oxText(c);
    } else if (tag === 'w:br' || tag === 'w:cr') {
      out += '\n';
    } else if (tag === 'w:tab') {
      out += ' ';
    } else {
      out += oxText(c);
    }
  }
  return out;
}

function parseBoolWordAttr(el: OrderedXmlNode | undefined): boolean | undefined {
  if (!el) return undefined;
  const val = String(oxAttrs(el)['@_w:val'] ?? '1').toLowerCase();
  return val !== '0' && val !== 'false' && val !== 'off';
}

function isAllBordersNone(bordersEl: OrderedXmlNode | undefined): boolean {
  if (!bordersEl) return false;
  const sides = oxChildren(bordersEl).filter((c) => {
    const t = oxTag(c);
    return (
      t === 'w:top' ||
      t === 'w:left' ||
      t === 'w:start' ||
      t === 'w:bottom' ||
      t === 'w:right' ||
      t === 'w:end' ||
      t === 'w:insideH' ||
      t === 'w:insideV'
    );
  });
  if (sides.length < 4) return false;
  return sides.every((s) => {
    const v = String(oxAttrs(s)['@_w:val'] ?? '').toLowerCase();
    return v === 'none' || v === 'nil';
  });
}

function readStyleRPr(rPr: OrderedXmlNode | undefined): {
  color?: string;
  fontSizePt?: number;
  fontFamily?: string;
  bold?: boolean;
} {
  if (!rPr) return {};
  const colorEl = oxFindChild(rPr, 'w:color');
  const color = normalizeHex6(oxAttrs(colorEl ?? {})['@_w:val']);
  const szEl = oxFindChild(rPr, 'w:sz');
  const szRaw = Number(oxAttrs(szEl ?? {})['@_w:val']);
  const fontSizePt = Number.isFinite(szRaw) && szRaw > 0 ? szRaw / 2 : undefined;
  const rFontsEl = oxFindChild(rPr, 'w:rFonts');
  const rFontsAttrs = oxAttrs(rFontsEl ?? {});
  const fontFamily = cleanFontFamily(
    rFontsAttrs['@_w:ascii'] || rFontsAttrs['@_w:hAnsi'] || rFontsAttrs['@_w:cs']
  );
  const bold = parseBoolWordAttr(oxFindChild(rPr, 'w:b'));
  return { color, fontSizePt, fontFamily, bold };
}

async function extractDocxFormattingMeta(
  zip: JSZip,
  budget: { remaining: number }
): Promise<DocxFormattingMeta | null> {
  const docFile = zip.file('word/document.xml');
  if (!docFile) return null;

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: true,
    processEntities: false,
  });

  // 1. Parse paragraph styles (basedOn chains) for inherited alignment
  const styleAlignMap = new Map<string, DocxAlign>();
  const styleBasedOn = new Map<string, string>();
  const styleBoldMap = new Map<string, boolean>();

  const stylesFile = zip.file('word/styles.xml');
  if (stylesFile) {
    try {
      const stylesParsed = parser.parse(await safeReadZipText(stylesFile, budget)) as OrderedXmlNode[];
      const stylesRoot = stylesParsed.find((n) => oxTag(n) === 'w:styles');
      if (stylesRoot) {
        for (const st of oxFindChildren(stylesRoot, 'w:style')) {
          const stAttrs = oxAttrs(st);
          const id = String(stAttrs['@_w:styleId'] ?? '');
          if (!id) continue;
          const basedOnEl = oxFindChild(st, 'w:basedOn');
          const parentId = String(oxAttrs(basedOnEl ?? {})['@_w:val'] ?? '');
          if (parentId) styleBasedOn.set(id, parentId);
          const pPr = oxFindChild(st, 'w:pPr');
          const jc = pPr ? oxFindChild(pPr, 'w:jc') : undefined;
          const align = mapWordAlign(oxAttrs(jc ?? {})['@_w:val']);
          if (align) styleAlignMap.set(id, align);
          const rPr = oxFindChild(st, 'w:rPr');
          const b = parseBoolWordAttr(rPr ? oxFindChild(rPr, 'w:b') : undefined);
          if (b !== undefined) styleBoldMap.set(id, b);
        }
      }
    } catch {
      // styles.xml is optional; continue with document.xml defaults
    }
  }

  const resolveStyleAlign = (styleId: string | undefined): DocxAlign | undefined => {
    let cur = styleId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur) && seen.size < 12) {
      seen.add(cur);
      const found = styleAlignMap.get(cur);
      if (found) return found;
      cur = styleBasedOn.get(cur);
    }
    return undefined;
  };

  const resolveStyleBold = (styleId: string | undefined): boolean | undefined => {
    let cur = styleId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur) && seen.size < 12) {
      seen.add(cur);
      const found = styleBoldMap.get(cur);
      if (found !== undefined) return found;
      cur = styleBasedOn.get(cur);
    }
    return undefined;
  };

  const docParsed = parser.parse(await safeReadZipText(docFile, budget)) as OrderedXmlNode[];
  const docRoot = docParsed.find((n) => oxTag(n) === 'w:document');
  const body = docRoot ? oxFindChild(docRoot, 'w:body') : undefined;
  if (!body) return null;

  const parseParagraphNode = (pNode: OrderedXmlNode): { meta: DocxParaMeta; allBold: boolean } => {
    const pPr = oxFindChild(pNode, 'w:pPr');
    const jc = pPr ? oxFindChild(pPr, 'w:jc') : undefined;
    const pStyleEl = pPr ? oxFindChild(pPr, 'w:pStyle') : undefined;
    const pStyleId = pStyleEl ? String(oxAttrs(pStyleEl)['@_w:val'] ?? '') : undefined;
    const align = mapWordAlign(oxAttrs(jc ?? {})['@_w:val']) ?? resolveStyleAlign(pStyleId);
    const defaultBold = resolveStyleBold(pStyleId) === true;

    const runs: DocxRunStyleMeta[] = [];
    let fullText = '';
    let hasVisibleText = false;
    let allBold = true;

    const walkRuns = (container: OrderedXmlNode) => {
      for (const child of oxChildren(container)) {
        const tag = oxTag(child);
        if (tag === 'w:r') {
          const text = oxText(child);
          if (!text) continue;
          fullText += text;
          const rStyle = readStyleRPr(oxFindChild(child, 'w:rPr'));
          if (text.trim()) {
            hasVisibleText = true;
            const runBold = rStyle.bold !== undefined ? rStyle.bold : defaultBold;
            if (!runBold) allBold = false;
          }
          // Only attach textStyle when the run itself sets explicit color, fontSize, or fontFamily
          const fontSize =
            rStyle.fontSizePt !== undefined && rStyle.fontSizePt >= 6 && rStyle.fontSizePt <= 72
              ? `${rStyle.fontSizePt}pt`
              : undefined;
          runs.push({
            rawText: text,
            normText: normalizeMatchText(text),
            color: rStyle.color,
            fontSize,
            fontFamily: rStyle.fontFamily,
          });
        } else if (tag === 'w:hyperlink' || tag === 'w:ins' || tag === 'w:smartTag' || tag === 'w:sdtContent') {
          walkRuns(child);
        } else if (tag === 'w:sdt') {
          const content = oxFindChild(child, 'w:sdtContent');
          if (content) walkRuns(content);
        }
      }
    };

    walkRuns(pNode);

    return {
      meta: { normText: normalizeMatchText(fullText), align, runs },
      allBold: hasVisibleText && allBold,
    };
  };

  const parseTableNode = (tblNode: OrderedXmlNode): DocxTableMeta => {
    const tblPr = oxFindChild(tblNode, 'w:tblPr');
    const tblBorders = tblPr ? oxFindChild(tblPr, 'w:tblBorders') : undefined;
    const borderless = isAllBordersNone(tblBorders);
    const tblLook = tblPr ? oxFindChild(tblPr, 'w:tblLook') : undefined;
    const lookAttrs = oxAttrs(tblLook ?? {});
    const lookFirstRow =
      lookAttrs['@_w:firstRow'] === '1' ||
      lookAttrs['@_w:firstRow'] === 'true' ||
      (typeof lookAttrs['@_w:val'] === 'string' &&
        (parseInt(lookAttrs['@_w:val'], 16) & 0x0020) !== 0);

    const tblGrid = oxFindChild(tblNode, 'w:tblGrid');
    const gridColsTwips = tblGrid
      ? oxFindChildren(tblGrid, 'w:gridCol')
          .map((gc) => Number(oxAttrs(gc)['@_w:w']))
          .filter((n) => Number.isFinite(n) && n > 0)
      : [];

    const rows: DocxRowMeta[] = [];
    for (const tr of oxFindChildren(tblNode, 'w:tr')) {
      const trPr = oxFindChild(tr, 'w:trPr');
      const tblHeaderEl = trPr ? oxFindChild(trPr, 'w:tblHeader') : undefined;
      const tblHeader = parseBoolWordAttr(tblHeaderEl) === true;
      const cells: DocxCellMeta[] = [];

      for (const tc of oxFindChildren(tr, 'w:tc')) {
        const tcPr = oxFindChild(tc, 'w:tcPr');
        const vMergeEl = tcPr ? oxFindChild(tcPr, 'w:vMerge') : undefined;
        const vMergeVal = String(oxAttrs(vMergeEl ?? {})['@_w:val'] ?? '').toLowerCase();
        const isVMergeCont = Boolean(vMergeEl && vMergeVal !== 'restart');
        const gridSpanEl = tcPr ? oxFindChild(tcPr, 'w:gridSpan') : undefined;
        const colspan = Math.max(1, Number(oxAttrs(gridSpanEl ?? {})['@_w:val']) || 1);
        const tcWEl = tcPr ? oxFindChild(tcPr, 'w:tcW') : undefined;
        const tcWType = String(oxAttrs(tcWEl ?? {})['@_w:type'] ?? '').toLowerCase();
        const tcWVal = Number(oxAttrs(tcWEl ?? {})['@_w:w']);
        const widthTwips =
          tcWType === 'dxa' && Number.isFinite(tcWVal) && tcWVal > 0 ? tcWVal : undefined;
        const widthPct =
          tcWType === 'pct' && Number.isFinite(tcWVal) && tcWVal > 0
            ? tcWVal / 5000
            : undefined;
        const shdEl = tcPr ? oxFindChild(tcPr, 'w:shd') : undefined;
        const bgColor = normalizeHex6(oxAttrs(shdEl ?? {})['@_w:fill']);
        const vAlignEl = tcPr ? oxFindChild(tcPr, 'w:vAlign') : undefined;
        const vAlignRaw = String(oxAttrs(vAlignEl ?? {})['@_w:val'] ?? '').toLowerCase();
        const verticalAlign: DocxCellMeta['verticalAlign'] =
          vAlignRaw === 'center'
            ? 'middle'
            : vAlignRaw === 'bottom'
              ? 'bottom'
              : vAlignRaw === 'top'
                ? 'top'
                : undefined;
        const tcBorders = tcPr ? oxFindChild(tcPr, 'w:tcBorders') : undefined;
        const borderlessCell = isAllBordersNone(tcBorders);

        const paras: DocxParaMeta[] = [];
        let cellHasText = false;
        let cellAllBold = true;
        let cellAlign: DocxAlign | undefined;

        for (const pChild of oxFindChildren(tc, 'w:p')) {
          const parsedP = parseParagraphNode(pChild);
          paras.push(parsedP.meta);
          if (parsedP.meta.normText) {
            cellHasText = true;
            if (!parsedP.allBold) cellAllBold = false;
            if (!cellAlign && parsedP.meta.align) cellAlign = parsedP.meta.align;
          }
        }

        cells.push({
          colspan,
          isVMergeCont: isVMergeCont || undefined,
          widthTwips,
          widthPct,
          bgColor,
          verticalAlign,
          borderlessCell: borderlessCell || undefined,
          allBold: cellHasText && cellAllBold,
          align: cellAlign,
          paras,
        });
      }

      if (cells.length > 0) rows.push({ tblHeader, cells });
    }

    return {
      gridColsTwips,
      borderless,
      tblLookFirstRow: Boolean(lookFirstRow),
      rows,
    };
  };

  const bodyParas: DocxParaMeta[] = [];
  const tables: DocxTableMeta[] = [];

  const walkBody = (container: OrderedXmlNode) => {
    for (const child of oxChildren(container)) {
      const tag = oxTag(child);
      if (tag === 'w:p') {
        const parsedP = parseParagraphNode(child);
        bodyParas.push(parsedP.meta);
      } else if (tag === 'w:tbl') {
        tables.push(parseTableNode(child));
      } else if (tag === 'w:sdt') {
        const content = oxFindChild(child, 'w:sdtContent');
        if (content) walkBody(content);
      }
    }
  };

  walkBody(body);

  return { bodyParas, tables, paraCursor: 0, tableCursor: 0 };
}

function matchParaMeta(
  list: DocxParaMeta[],
  cursorRef: { idx: number },
  textNorm: string
): DocxParaMeta | null {
  if (!textNorm || list.length === 0) return null;
  const maxLook = Math.min(list.length, cursorRef.idx + 10);
  for (let i = cursorRef.idx; i < maxLook; i += 1) {
    const candidate = list[i];
    if (candidate.normText === textNorm) {
      cursorRef.idx = i + 1;
      return candidate;
    }
  }
  for (let i = cursorRef.idx; i < maxLook; i += 1) {
    const candidate = list[i];
    if (
      candidate.normText &&
      textNorm.length >= 4 &&
      (candidate.normText.startsWith(textNorm) || textNorm.startsWith(candidate.normText))
    ) {
      cursorRef.idx = i + 1;
      return candidate;
    }
  }
  return null;
}

function computeFittedColWidthsPx(tableMeta: DocxTableMeta | null, maxCols: number): number[] | null {
  const TARGET_TABLE_WIDTH_PX = 760;
  const MIN_COL_WIDTH_PX = 28;
  if (!tableMeta || maxCols <= 0) return null;

  let rawWidths: number[] = [];
  if (tableMeta.gridColsTwips.length === maxCols) {
    rawWidths = tableMeta.gridColsTwips;
  } else if (tableMeta.rows[0]) {
    const fromCells: number[] = [];
    for (const c of tableMeta.rows[0].cells) {
      const each = c.widthTwips
        ? c.widthTwips / c.colspan
        : c.widthPct
          ? (c.widthPct * 10000) / c.colspan
          : 0;
      for (let s = 0; s < c.colspan; s += 1) fromCells.push(each);
    }
    if (fromCells.length === maxCols && fromCells.every((w) => w > 0)) {
      rawWidths = fromCells;
    }
  }

  if (rawWidths.length !== maxCols) return null;
  const total = rawWidths.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return null;

  const effectiveMin = Math.min(MIN_COL_WIDTH_PX, Math.floor(TARGET_TABLE_WIDTH_PX / maxCols));
  const scaled = rawWidths.map((w) =>
    Math.max(effectiveMin, Math.round((w / total) * TARGET_TABLE_WIDTH_PX))
  );
  let sum = scaled.reduce((a, b) => a + b, 0);
  while (sum > TARGET_TABLE_WIDTH_PX) {
    let maxIdx = 0;
    for (let i = 1; i < scaled.length; i += 1) {
      if (scaled[i] > scaled[maxIdx]) maxIdx = i;
    }
    if (scaled[maxIdx] <= effectiveMin) break;
    scaled[maxIdx] -= 1;
    sum -= 1;
  }
  return scaled;
}

function sameTextStyle(a?: TextStyleAttrs, b?: TextStyleAttrs): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.color === b.color && a.fontSize === b.fontSize && a.fontFamily === b.fontFamily;
}

function inlineMarksToYAttrs(
  marks: InlineMarks,
  previousMarks?: InlineMarks
): Record<string, Record<string, unknown> | null> | undefined {
  const attrs: Record<string, Record<string, unknown> | null> = {};
  for (const key of ALL_INLINE_MARK_KEYS) {
    if (key === 'textStyle') {
      const ts = marks.textStyle;
      if (ts && (ts.color || ts.fontSize || ts.fontFamily)) {
        const clean: Record<string, string> = {};
        if (ts.color) clean.color = ts.color;
        if (ts.fontSize) clean.fontSize = ts.fontSize;
        if (ts.fontFamily) clean.fontFamily = ts.fontFamily;
        attrs.textStyle = clean;
      } else if (previousMarks?.textStyle) {
        attrs.textStyle = null;
      }
      continue;
    }
    if (marks[key]) {
      attrs[key] = {};
    } else if (previousMarks?.[key]) {
      // Explicit null prevents Y.XmlText from inheriting the previous run's marks.
      attrs[key] = null;
    }
  }
  return Object.keys(attrs).length > 0 ? attrs : undefined;
}

function buildRunStyleOverlay(paraMeta: DocxParaMeta | null): Array<{
  start: number;
  end: number;
  style: TextStyleAttrs;
}> {
  if (!paraMeta) return [];
  const ranges: Array<{ start: number; end: number; style: TextStyleAttrs }> = [];
  let pos = 0;
  for (const r of paraMeta.runs) {
    const len = r.rawText.length;
    if (len > 0 && (r.color || r.fontSize || r.fontFamily)) {
      const style: TextStyleAttrs = {};
      if (r.color) style.color = r.color;
      if (r.fontSize) style.fontSize = r.fontSize;
      if (r.fontFamily) style.fontFamily = r.fontFamily;
      ranges.push({ start: pos, end: pos + len, style });
    }
    pos += len;
  }
  return ranges;
}

function applyRunStylesToText(
  text: string,
  baseOffset: number,
  baseMarks: InlineMarks,
  styleRanges: Array<{ start: number; end: number; style: TextStyleAttrs }>
): Array<{ text: string; marks: InlineMarks }> {
  if (styleRanges.length === 0 || !text) {
    return [{ text, marks: baseMarks }];
  }
  const segStart = baseOffset;
  const segEnd = baseOffset + text.length;
  const cuts = new Set<number>([segStart, segEnd]);
  for (const r of styleRanges) {
    if (r.end > segStart && r.start < segEnd) {
      cuts.add(Math.max(segStart, r.start));
      cuts.add(Math.min(segEnd, r.end));
    }
  }
  const points = Array.from(cuts).sort((a, b) => a - b);
  const out: Array<{ text: string; marks: InlineMarks }> = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const s = points[i];
    const e = points[i + 1];
    if (e <= s) continue;
    const hit = styleRanges.find((r) => r.start <= s && r.end >= e);
    const mergedMarks: InlineMarks = hit
      ? { ...baseMarks, textStyle: { ...baseMarks.textStyle, ...hit.style } }
      : baseMarks;
    const prev = out[out.length - 1];
    const slice = text.slice(s - segStart, e - segStart);
    if (prev && sameTextStyle(prev.marks.textStyle, mergedMarks.textStyle)) {
      prev.text += slice;
    } else {
      out.push({ text: slice, marks: mergedMarks });
    }
  }
  return out;
}

function buildInlineYChildren(
  nodes: Array<ParsedHtmlNode | string>,
  marks: InlineMarks = {},
  paraMeta: DocxParaMeta | null = null
): {
  inlineChildren: Array<Y.XmlText | Y.XmlElement>;
  extractedImages: Y.XmlElement[];
  hasVisibleContent: boolean;
} {
  const inlineChildren: Array<Y.XmlText | Y.XmlElement> = [];
  const extractedImages: Y.XmlElement[] = [];
  let hasVisibleContent = false;
  let currentTextRuns: Array<{ text: string; marks: InlineMarks }> = [];
  const plainFromHtml = decodeHtmlEntities(extractPlainText(nodes));
  const styleRanges =
    paraMeta && normalizeMatchText(plainFromHtml) === paraMeta.normText
      ? buildRunStyleOverlay(paraMeta)
      : [];
  let textOffset = 0;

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
      currentTextRuns.push(
        ...applyRunStylesToText(cleaned, textOffset, activeMarks, styleRanges)
      );
      textOffset += cleaned.length;
      return;
    }

    if (item.tag === 'br') {
      flushTextRuns();
      inlineChildren.push(new Y.XmlElement('hardBreak'));
      textOffset += 1;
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
    else if (item.tag === 'sub') nextMarks.subscript = true;
    else if (item.tag === 'sup') nextMarks.superscript = true;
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
  nodes: Array<ParsedHtmlNode | string>,
  paraMeta: DocxParaMeta | null = null
): { blocks: Y.XmlElement[]; hasVisibleContent: boolean } {
  const { inlineChildren, extractedImages, hasVisibleContent } = buildInlineYChildren(
    nodes,
    {},
    paraMeta
  );
  const blocks: Y.XmlElement[] = [...extractedImages];
  if (inlineChildren.length > 0 && hasVisibleContent) {
    const p = new Y.XmlElement('paragraph');
    if (paraMeta?.align && paraMeta.align !== 'left') {
      p.setAttribute('textAlign', paraMeta.align);
    }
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
  options?: {
    allowNestedTables?: boolean;
    meta?: DocxFormattingMeta | null;
    paraList?: DocxParaMeta[];
    paraCursor?: { idx: number };
  }
): Y.XmlElement[] {
  const blocks: Y.XmlElement[] = [];
  let inlineBuffer: Array<ParsedHtmlNode | string> = [];
  const meta = options?.meta ?? null;
  const activeParaList = options?.paraList ?? meta?.bodyParas ?? [];
  const activeParaCursor =
    options?.paraCursor ??
    (meta
      ? {
          get idx() {
            return meta.paraCursor;
          },
          set idx(v: number) {
            meta.paraCursor = v;
          },
        }
      : { idx: 0 });

  const explicitAlignSet = new WeakSet<Y.XmlElement>();
  const makeParagraphFromInlineNodesTracked = (
    inlineNodes: Array<ParsedHtmlNode | string>,
    paraMeta: DocxParaMeta | null = null
  ) => {
    const res = makeParagraphFromInlineNodes(inlineNodes, paraMeta);
    if (paraMeta?.align && paraMeta.align !== 'left') {
      for (const b of res.blocks) {
        if (b.nodeName === 'paragraph') explicitAlignSet.add(b);
      }
    }
    return res;
  };

  const flushInlineBuffer = () => {
    if (inlineBuffer.length === 0) return;
    const norm = normalizeMatchText(extractPlainText(inlineBuffer));
    const pMeta = matchParaMeta(activeParaList, activeParaCursor, norm);
    const { hasVisibleContent, blocks: inlineBlocks } = makeParagraphFromInlineNodesTracked(
      inlineBuffer,
      pMeta
    );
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
      const norm = normalizeMatchText(extractPlainText(item.children));
      const pMeta = matchParaMeta(activeParaList, activeParaCursor, norm);
      const { inlineChildren, extractedImages, hasVisibleContent } = buildInlineYChildren(
        item.children,
        {},
        pMeta
      );
      blocks.push(...extractedImages);
      if (hasVisibleContent) {
        const el = new Y.XmlElement('heading');
        el.setAttribute('level', level as unknown as string);
        if (pMeta?.align && pMeta.align !== 'left') {
          el.setAttribute('textAlign', pMeta.align);
          explicitAlignSet.add(el);
        }
        if (inlineChildren.length > 0) el.insert(0, inlineChildren);
        blocks.push(el);
      }
      continue;
    }

    if (tag === 'p') {
      const norm = normalizeMatchText(extractPlainText(item.children));
      const pMeta = matchParaMeta(activeParaList, activeParaCursor, norm);
      const { blocks: pBlocks, hasVisibleContent } = makeParagraphFromInlineNodesTracked(
        item.children,
        pMeta
      );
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
      const htmlCellsByRow = rowNodes.map((tr) =>
        tr.children.filter(
          (c): c is ParsedHtmlNode => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th')
        )
      );
      const maxCols = htmlCellsByRow.reduce(
        (m, r) =>
          Math.max(
            m,
            r.reduce((sum, c) => sum + Math.max(1, Number(c.attrs.colspan) || 1), 0)
          ),
        0
      );

      let tableMeta: DocxTableMeta | null = null;
      if (meta && meta.tableCursor < meta.tables.length) {
        const candidate = meta.tables[meta.tableCursor];
        if (
          Math.abs(candidate.rows.length - rowNodes.length) <= 1 ||
          candidate.rows.length === rowNodes.length
        ) {
          tableMeta = candidate;
          meta.tableCursor += 1;
        }
      }

      // Smart header row detection:
      // Word/Google Docs sometimes tag EVERY row with w:tblHeader, causing mammoth to emit <th>
      // on body rows (making the entire table gray, bold, and centered).
      const rowAllTh = htmlCellsByRow.map(
        (cells) => cells.length > 0 && cells.every((c) => c.tag === 'th')
      );
      const totalAllThRows = rowAllTh.filter(Boolean).length;
      const metaAllTblHeader =
        Boolean(tableMeta && tableMeta.rows.length > 1) &&
        tableMeta!.rows.every((r) => r.tblHeader);
      const headerRowFlags: boolean[] = rowNodes.map((_, ri) => {
        if (rowNodes.length > 1 && (totalAllThRows === rowNodes.length || metaAllTblHeader)) {
          return ri === 0;
        }
        if (totalAllThRows > 0) {
          // Only keep leading contiguous <th> rows as headers
          return rowAllTh.slice(0, ri + 1).every(Boolean);
        }
        if (ri === 0 && tableMeta?.rows[0]) {
          if (tableMeta.rows[0].tblHeader) return true;
          const hasShading = tableMeta.rows[0].cells.some(
            (c) => Boolean(c.bgColor) && c.bgColor !== '#ffffff'
          );
          const allCellsBold =
            tableMeta.rows[0].cells.length > 0 &&
            tableMeta.rows[0].cells.every((c) => c.allBold);
          return hasShading || (tableMeta.tblLookFirstRow && allCellsBold && !tableMeta.borderless);
        }
        return false;
      });

      const colWidthsPx = computeFittedColWidthsPx(tableMeta, maxCols);
      const yRows: Y.XmlElement[] = [];

      for (let rowIndex = 0; rowIndex < htmlCellsByRow.length; rowIndex += 1) {
        const htmlCells = htmlCellsByRow[rowIndex];
        const rowMeta = tableMeta && tableMeta.rows.length === rowNodes.length
          ? tableMeta.rows[rowIndex]
          : null;
        // Skip w:vMerge continuation cells because mammoth omits them from HTML <tr>
        const alignedRowCellsMeta = rowMeta
          ? rowMeta.cells.filter((c) => !c.isVMergeCont)
          : [];
        const yCells: Y.XmlElement[] = [];
        let colIdx = 0;

        for (let ci = 0; ci < htmlCells.length; ci += 1) {
          const cell = htmlCells[ci];
          const cellMeta =
            alignedRowCellsMeta.length === htmlCells.length
              ? alignedRowCellsMeta[ci]
              : (rowMeta?.cells[ci] ?? null);
          const colspan = Math.max(1, Number(cell.attrs.colspan) || cellMeta?.colspan || 1);
          const rowspan = Math.max(1, Number(cell.attrs.rowspan) || 1);
          const isHeader = headerRowFlags[rowIndex];

          const cellBlocks = htmlChildrenToBlocks(cell.children, {
            allowNestedTables: false,
            paraList: cellMeta?.paras ?? [],
            paraCursor: { idx: 0 },
          });
          // Apply cell-level alignment to cell paragraphs only when paragraph didn't specify one
          if (cellMeta?.align && cellMeta.align !== 'left') {
            for (const cb of cellBlocks) {
              if (
                (cb.nodeName === 'paragraph' || cb.nodeName === 'heading') &&
                !explicitAlignSet.has(cb)
              ) {
                cb.setAttribute('textAlign', cellMeta.align);
              }
            }
          }

          const cellEl = new Y.XmlElement(isHeader ? 'tableHeader' : 'tableCell');
          if (colspan > 1) cellEl.setAttribute('colspan', colspan as unknown as string);
          if (rowspan > 1) cellEl.setAttribute('rowspan', rowspan as unknown as string);
          if (colWidthsPx && colIdx + colspan <= colWidthsPx.length) {
            cellEl.setAttribute(
              'colwidth',
              colWidthsPx.slice(colIdx, colIdx + colspan) as unknown as string
            );
          }
          if (cellMeta?.bgColor) {
            cellEl.setAttribute('bgColor', cellMeta.bgColor);
          }
          if (cellMeta?.verticalAlign && cellMeta.verticalAlign !== 'top') {
            cellEl.setAttribute('verticalAlign', cellMeta.verticalAlign);
          }
          if (cellMeta?.borderlessCell) {
            cellEl.setAttribute('borderColor', 'transparent');
          }

          cellEl.insert(
            0,
            cellBlocks.length > 0 ? cellBlocks : [new Y.XmlElement('paragraph')]
          );
          yCells.push(cellEl);
          colIdx += colspan;
        }
        if (yCells.length > 0) {
          const trEl = new Y.XmlElement('tableRow');
          trEl.insert(0, yCells);
          yRows.push(trEl);
        }
      }
      if (yRows.length > 0) {
        const tableEl = new Y.XmlElement('table');
        if (tableMeta?.borderless) {
          tableEl.setAttribute('borderless', true as unknown as string);
        }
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
  const zip = await safeLoadZip(buffer);
  const budget = { remaining: MAX_ZIP_TOTAL_BYTES };
  const formattingMeta = await extractDocxFormattingMeta(zip, budget).catch(() => null);
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: ['u => u', 'strike => s', 'highlight => mark'],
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
  const nodes = htmlChildrenToBlocks(tree, { allowNestedTables: true, meta: formattingMeta });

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
        const hasStyles = Array.isArray(el.tableCellStyles);
        const rows = el.rows.map((row, rIdx) =>
          row.map((cell, cIdx) => {
            const st = el.tableCellStyles?.[rIdx]?.[cIdx];
            const fillHex = st?.bgColor
              ? cleanHex(st.bgColor, 'FFFFFF')
              : !hasStyles && rIdx === 0
                ? 'F4F4F5'
                : 'FFFFFF';
            return {
              text: cell,
              options: {
                bold: st?.bold ?? (!hasStyles && rIdx === 0),
                italic: st?.italic ?? false,
                fill: { color: fillHex },
                color: cleanHex(st?.color, '09090B'),
                fontSize: st?.fontSize ? Math.max(8, Math.round(st.fontSize * 0.75)) : 12,
                align: st?.align ?? 'left',
                valign: st?.vAlign ?? 'middle',
              },
            };
          })
        );
        const colW =
          el.tableColWidths && el.tableColWidths.length === el.rows[0].length
            ? el.tableColWidths.map((pct) => Number(((pct / 100) * w).toFixed(3)))
            : undefined;
        slide.addTable(rows, {
          x,
          y,
          w,
          colW,
          border: { pt: 1, color: 'D4D4D8' },
        });
        continue;
      }

      if (el.type === 'line') {
        const isVertical = el.h > el.w && el.h >= 8;
        slide.addShape(pptx.ShapeType.line, {
          x,
          y,
          w: isVertical ? 0 : w,
          h: isVertical ? h : 0,
          rotate: el.rotation,
          line: {
            color: cleanHex(el.borderColor || el.color, '3F3F46'),
            width: el.borderWidth ?? 2,
          },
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
          rotate: el.rotation,
          fill: el.bgColor ? { color: cleanHex(el.bgColor, 'F4F4F5') } : undefined,
          line: el.borderColor
            ? { color: cleanHex(el.borderColor, 'D4D4D8'), width: el.borderWidth ?? 1.25 }
            : { type: 'none' },
        });
        if (el.text) {
          slide.addText(el.text, {
            x: x + 0.08,
            y: y + 0.06,
            w: Math.max(0.2, w - 0.16),
            h: Math.max(0.2, h - 0.12),
            fontSize,
            fontFace: el.fontFamily,
            bold: el.fontWeight === 'bold',
            italic: el.fontStyle === 'italic',
            underline: el.textDecoration === 'underline' ? { style: 'sng' } : undefined,
            color,
            align: el.textAlign ?? 'left',
            valign: el.verticalAlign ?? 'middle',
            rotate: el.rotation,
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
        fontFace: el.fontFamily,
        bold: el.fontWeight === 'bold' || el.type === 'heading',
        italic: el.fontStyle === 'italic',
        underline: el.textDecoration === 'underline' ? { style: 'sng' } : undefined,
        color,
        align: el.textAlign ?? 'left',
        valign: el.verticalAlign ?? 'top',
        rotate: el.rotation,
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

const SLIDE_CANVAS_W = 1280;
const SLIDE_CANVAS_H = 720;
const EMU_PER_PT = 12700;

interface PptxTheme {
  colors: Record<string, string>;
  majorFont?: string;
  minorFont?: string;
}

interface SlideTransform {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

interface PlaceholderLayout {
  x?: number;
  y?: number;
  cx?: number;
  cy?: number;
  align?: 'left' | 'center' | 'right';
  vAlign?: 'top' | 'middle' | 'bottom';
  fontSizePt?: number;
  bold?: boolean;
  color?: string;
}

const DEFAULT_THEME_COLORS: Record<string, string> = {
  dk1: '#000000',
  lt1: '#ffffff',
  dk2: '#1f2937',
  lt2: '#f3f4f6',
  tx1: '#09090b',
  bg1: '#ffffff',
  tx2: '#374151',
  bg2: '#f3f4f6',
  accent1: '#2563eb',
  accent2: '#4f46e5',
  accent3: '#10b981',
  accent4: '#f59e0b',
  accent5: '#ef4444',
  accent6: '#8b5cf6',
  hlink: '#2563eb',
  folHlink: '#6d28d9',
};

const PRESET_COLORS: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  gray: '#808080',
  grey: '#808080',
  lightgray: '#d3d3d3',
  darkgray: '#595959',
  silver: '#c0c0c0',
  navy: '#000080',
  orange: '#ffa500',
  purple: '#800080',
  teal: '#008080',
};

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) => clampByte(v).toString(16).padStart(2, '0'))
    .join('')}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function isDarkHex(hex: string): boolean {
  const norm = normalizeHex6(hex);
  if (!norm) return false;
  const [r, g, b] = hexToRgb(norm);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 120;
}

function applyColorTransforms(baseHex: string, colorNode: Record<string, unknown>): string | undefined {
  const alphaNode = colorNode['a:alpha'] as Record<string, unknown> | undefined;
  if (alphaNode?.['@_val'] !== undefined && Number(alphaNode['@_val']) < 5000) {
    return undefined;
  }

  let [r, g, b] = hexToRgb(baseHex);

  const lumMod = colorNode['a:lumMod'] as Record<string, unknown> | undefined;
  const lumOff = colorNode['a:lumOff'] as Record<string, unknown> | undefined;
  if (lumMod?.['@_val'] !== undefined || lumOff?.['@_val'] !== undefined) {
    // Convert to HSL to match OOXML luminance modulation accurately
    let rn = r / 255;
    let gn = g / 255;
    let bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    let s = 0;
    let l = (max + min) / 2;
    if (d !== 0) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h /= 6;
    }
    if (lumMod?.['@_val'] !== undefined) {
      l *= Number(lumMod['@_val']) / 100000;
    }
    if (lumOff?.['@_val'] !== undefined) {
      l += Number(lumOff['@_val']) / 100000;
    }
    l = Math.max(0, Math.min(1, l));
    const hue2rgb = (p: number, q: number, t: number) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    if (s === 0) {
      rn = gn = bn = l;
    } else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      rn = hue2rgb(p, q, h + 1 / 3);
      gn = hue2rgb(p, q, h);
      bn = hue2rgb(p, q, h - 1 / 3);
    }
    r = rn * 255;
    g = gn * 255;
    b = bn * 255;
  }

  const tint = colorNode['a:tint'] as Record<string, unknown> | undefined;
  if (tint?.['@_val'] !== undefined) {
    const f = Math.max(0, Math.min(1, Number(tint['@_val']) / 100000));
    r = r * f + 255 * (1 - f);
    g = g * f + 255 * (1 - f);
    b = b * f + 255 * (1 - f);
  }

  const shade = colorNode['a:shade'] as Record<string, unknown> | undefined;
  if (shade?.['@_val'] !== undefined) {
    const f = Math.max(0, Math.min(1, Number(shade['@_val']) / 100000));
    r *= f;
    g *= f;
    b *= f;
  }

  return rgbToHex(r, g, b);
}

function extractColorFromFill(
  node: Record<string, unknown> | undefined,
  theme?: PptxTheme
): string | undefined {
  if (!node) return undefined;
  const srgb = node['a:srgbClr'] as Record<string, unknown> | undefined;
  if (srgb?.['@_val']) {
    const base = normalizeHex6(String(srgb['@_val']));
    if (base) return applyColorTransforms(base, srgb);
  }
  const scheme = node['a:schemeClr'] as Record<string, unknown> | undefined;
  if (scheme?.['@_val']) {
    const key = String(scheme['@_val']);
    const base = theme?.colors[key] ?? DEFAULT_THEME_COLORS[key];
    if (base) return applyColorTransforms(base, scheme);
  }
  const prst = node['a:prstClr'] as Record<string, unknown> | undefined;
  if (prst?.['@_val']) {
    const base = PRESET_COLORS[String(prst['@_val']).toLowerCase()];
    if (base) return applyColorTransforms(base, prst);
  }
  return undefined;
}

function extractFillColor(
  container: Record<string, unknown> | undefined,
  theme?: PptxTheme
): { color?: string; explicitNoFill: boolean } {
  if (!container) return { explicitNoFill: false };
  if ('a:noFill' in container) return { explicitNoFill: true };
  const solid = extractColorFromFill(
    container['a:solidFill'] as Record<string, unknown> | undefined,
    theme
  );
  if (solid) return { color: solid, explicitNoFill: false };
  const gradFill = container['a:gradFill'] as Record<string, unknown> | undefined;
  const gsLst = gradFill?.['a:gsLst'] as Record<string, unknown> | undefined;
  const stops = asArray(gsLst?.['a:gs'] as Record<string, unknown> | Record<string, unknown>[]);
  if (stops.length > 0) {
    const first = extractColorFromFill(stops[0], theme);
    if (first) return { color: first, explicitNoFill: false };
  }
  return { explicitNoFill: false };
}

function resolvePptxFontFamily(raw: unknown, theme: PptxTheme): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const val = raw.trim();
  if (val.startsWith('+mj')) return cleanFontFamily(theme.majorFont);
  if (val.startsWith('+mn')) return cleanFontFamily(theme.minorFont);
  return cleanFontFamily(val);
}

function readRelsMap(
  parser: XMLParser,
  xmlText: string
): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  const parsed = parser.parse(xmlText) as Record<string, unknown>;
  const root = parsed['Relationships'] as Record<string, unknown> | undefined;
  for (const r of asArray(
    root?.['Relationship'] as Record<string, unknown> | Record<string, unknown>[]
  )) {
    const id = String(r['@_Id'] ?? '');
    if (!id) continue;
    map.set(id, {
      target: String(r['@_Target'] ?? ''),
      type: String(r['@_Type'] ?? ''),
    });
  }
  return map;
}

async function parsePptxTheme(
  zip: JSZip,
  parser: XMLParser,
  budget: { remaining: number },
  themePath = 'ppt/theme/theme1.xml'
): Promise<PptxTheme> {
  const theme: PptxTheme = { colors: { ...DEFAULT_THEME_COLORS } };
  const themeFile = zip.file(themePath);
  if (!themeFile) return theme;
  try {
    const xml = parser.parse(await safeReadZipText(themeFile, budget)) as Record<string, unknown>;
    const root = xml['a:theme'] as Record<string, unknown> | undefined;
    const elems = root?.['a:themeElements'] as Record<string, unknown> | undefined;
    const clrScheme = elems?.['a:clrScheme'] as Record<string, unknown> | undefined;
    if (clrScheme) {
      for (const slot of [
        'dk1',
        'lt1',
        'dk2',
        'lt2',
        'accent1',
        'accent2',
        'accent3',
        'accent4',
        'accent5',
        'accent6',
        'hlink',
        'folHlink',
      ]) {
        const slotNode = clrScheme[`a:${slot}`] as Record<string, unknown> | undefined;
        if (!slotNode) continue;
        const srgb = slotNode['a:srgbClr'] as Record<string, unknown> | undefined;
        const sys = slotNode['a:sysClr'] as Record<string, unknown> | undefined;
        const hex =
          normalizeHex6(srgb?.['@_val']) ?? normalizeHex6(sys?.['@_lastClr'] ?? sys?.['@_val']);
        if (hex) theme.colors[slot] = hex;
      }
      theme.colors.tx1 = theme.colors.dk1;
      theme.colors.bg1 = theme.colors.lt1;
      theme.colors.tx2 = theme.colors.dk2;
      theme.colors.bg2 = theme.colors.lt2;
    }
    const fontScheme = elems?.['a:fontScheme'] as Record<string, unknown> | undefined;
    const majorLatin = (
      (fontScheme?.['a:majorFont'] as Record<string, unknown> | undefined)?.['a:latin'] as
        | Record<string, unknown>
        | undefined
    )?.['@_typeface'];
    const minorLatin = (
      (fontScheme?.['a:minorFont'] as Record<string, unknown> | undefined)?.['a:latin'] as
        | Record<string, unknown>
        | undefined
    )?.['@_typeface'];
    theme.majorFont = cleanFontFamily(majorLatin);
    theme.minorFont = cleanFontFamily(minorLatin);
  } catch {
    // Keep defaults if theme XML is malformed
  }
  return theme;
}

function collectPlaceholdersFromTree(
  tree: Record<string, unknown> | undefined,
  theme: PptxTheme,
  into: Map<string, PlaceholderLayout>
): void {
  if (!tree) return;
  for (const sp of asArray(tree['p:sp'] as Record<string, unknown> | Record<string, unknown>[])) {
    const nvSpPr = sp['p:nvSpPr'] as Record<string, unknown> | undefined;
    const nvPr = nvSpPr?.['p:nvPr'] as Record<string, unknown> | undefined;
    const ph = nvPr?.['p:ph'] as Record<string, unknown> | undefined;
    if (!ph) continue;
    const phType = String(ph['@_type'] ?? '');
    const phIdx = ph['@_idx'] !== undefined ? String(ph['@_idx']) : '';
    const spPr = sp['p:spPr'] as Record<string, unknown> | undefined;
    const xfrm = spPr?.['a:xfrm'] as Record<string, unknown> | undefined;
    const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
    const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;
    const txBody = sp['p:txBody'] as Record<string, unknown> | undefined;
    const bodyPr = txBody?.['a:bodyPr'] as Record<string, unknown> | undefined;
    const anchor = String(bodyPr?.['@_anchor'] ?? '');
    const vAlign: PlaceholderLayout['vAlign'] =
      anchor === 'ctr' ? 'middle' : anchor === 'b' ? 'bottom' : anchor === 't' ? 'top' : undefined;
    const lstStyle = txBody?.['a:lstStyle'] as Record<string, unknown> | undefined;
    const lvl1pPr = lstStyle?.['a:lvl1pPr'] as Record<string, unknown> | undefined;
    const defRPr = lvl1pPr?.['a:defRPr'] as Record<string, unknown> | undefined;
    const algn = String(lvl1pPr?.['@_algn'] ?? '');
    const align: PlaceholderLayout['align'] =
      algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'l' ? 'left' : undefined;
    const szNum = Number(defRPr?.['@_sz']);
    const fontSizePt = Number.isFinite(szNum) && szNum > 0 ? szNum / 100 : undefined;
    const bold =
      defRPr?.['@_b'] === '1' || defRPr?.['@_b'] === 1 || defRPr?.['@_b'] === true
        ? true
        : defRPr?.['@_b'] === '0' || defRPr?.['@_b'] === 0
          ? false
          : undefined;
    const color = extractColorFromFill(
      defRPr?.['a:solidFill'] as Record<string, unknown> | undefined,
      theme
    );

    const layout: PlaceholderLayout = {
      x: off?.['@_x'] !== undefined ? Number(off['@_x']) : undefined,
      y: off?.['@_y'] !== undefined ? Number(off['@_y']) : undefined,
      cx: ext?.['@_cx'] !== undefined ? Number(ext['@_cx']) : undefined,
      cy: ext?.['@_cy'] !== undefined ? Number(ext['@_cy']) : undefined,
      align,
      vAlign,
      fontSizePt,
      bold,
      color,
    };
    const key = phType && phIdx ? `${phType}:${phIdx}` : phType || (phIdx ? `idx:${phIdx}` : '');
    if (key && !into.has(key)) into.set(key, layout);
    if (phType && !into.has(phType)) into.set(phType, layout);
  }
}

function mapOoxmlAnchor(raw: unknown): 'top' | 'middle' | 'bottom' | undefined {
  const val = String(raw ?? '');
  if (val === 'ctr') return 'middle';
  if (val === 'b') return 'bottom';
  if (val === 't') return 'top';
  return undefined;
}

function extractBgFill(
  bgNode: Record<string, unknown> | undefined,
  theme?: PptxTheme
): { color?: string; explicitNoFill: boolean } {
  if (!bgNode) return { explicitNoFill: false };
  const bgPr = bgNode['p:bgPr'] as Record<string, unknown> | undefined;
  const fromPr = extractFillColor(bgPr, theme);
  if (fromPr.color || fromPr.explicitNoFill) return fromPr;
  const bgRef = bgNode['p:bgRef'] as Record<string, unknown> | undefined;
  if (bgRef) {
    const refColor = extractColorFromFill(bgRef, theme);
    if (refColor) return { color: refColor, explicitNoFill: false };
  }
  return { explicitNoFill: false };
}

function readOrderedPptxText(node: OrderedXmlNode, insideTextLeaf = false): string {
  let out = '';
  if (
    insideTextLeaf &&
    '#text' in node &&
    (typeof node['#text'] === 'string' || typeof node['#text'] === 'number')
  ) {
    out += String(node['#text']);
  }
  const nodeIsTextLeaf = oxTag(node) === 'a:t';
  for (const child of oxChildren(node)) {
    const tag = oxTag(child);
    if (!tag) {
      if (
        (insideTextLeaf || nodeIsTextLeaf) &&
        '#text' in child &&
        (typeof child['#text'] === 'string' || typeof child['#text'] === 'number')
      ) {
        out += String(child['#text']);
      }
      continue;
    }
    if (tag === 'a:br') {
      out += '\n';
    } else if (tag === 'a:t') {
      out += readOrderedPptxText(child, true);
    } else if (tag === 'a:r' || tag === 'a:fld') {
      const tNode = oxFindChild(child, 'a:t');
      if (tNode) out += readOrderedPptxText(tNode, true);
    }
  }
  return out;
}

function getOrderedParagraphTexts(orderedTxBody: OrderedXmlNode | undefined): string[] {
  if (!orderedTxBody) return [];
  return oxFindChildren(orderedTxBody, 'a:p').map((pNode) => readOrderedPptxText(pNode));
}

function extractTextFromParagraphNode(
  pNode: Record<string, unknown>,
  theme: PptxTheme,
  fitScale: number,
  autoNumState?: { count: number },
  orderedFullText?: string
): {
  text: string;
  fontSizePt?: number;
  fontSize?: number;
  allBold: boolean;
  allItalic: boolean;
  allUnderline: boolean;
  hasText: boolean;
  color?: string;
  fontFamily?: string;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number;
} {
  const pPr = pNode['a:pPr'] as Record<string, unknown> | undefined;
  const algn = String(pPr?.['@_algn'] ?? '');
  const align: 'left' | 'center' | 'right' | undefined =
    algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : algn === 'l' ? 'left' : undefined;

  let bulletPrefix = '';
  if (pPr && !('a:buNone' in pPr)) {
    const buChar = pPr['a:buChar'] as Record<string, unknown> | undefined;
    const buAutoNum = pPr['a:buAutoNum'] as Record<string, unknown> | undefined;
    if (buChar?.['@_char']) {
      bulletPrefix = `${String(buChar['@_char'])} `;
      if (autoNumState) autoNumState.count = 0;
    } else if (buAutoNum) {
      if (autoNumState) {
        if (autoNumState.count === 0 && buAutoNum['@_startAt']) {
          autoNumState.count = Math.max(1, Number(buAutoNum['@_startAt']) || 1);
        } else {
          autoNumState.count += 1;
        }
        bulletPrefix = `${autoNumState.count}. `;
      } else {
        bulletPrefix = '1. ';
      }
    } else if (autoNumState) {
      autoNumState.count = 0;
    }
  } else if (autoNumState) {
    autoNumState.count = 0;
  }

  let lineHeight: number | undefined;
  const lnSpc = pPr?.['a:lnSpc'] as Record<string, unknown> | undefined;
  const spcPct = lnSpc?.['a:spcPct'] as Record<string, unknown> | undefined;
  if (spcPct?.['@_val']) {
    const pct = Number(spcPct['@_val']) / 100000;
    if (Number.isFinite(pct) && pct >= 0.8 && pct <= 2.5) {
      lineHeight = Number((pct * 1.15).toFixed(2));
    }
  }

  const defRPr = pPr?.['a:defRPr'] as Record<string, unknown> | undefined;
  const defBold =
    defRPr?.['@_b'] === '1' || defRPr?.['@_b'] === 1 || defRPr?.['@_b'] === true;
  const defItalic =
    defRPr?.['@_i'] === '1' || defRPr?.['@_i'] === 1 || defRPr?.['@_i'] === true;

  const runs = asArray(pNode['a:r'] as Record<string, unknown> | Record<string, unknown>[]);
  const fields = asArray(pNode['a:fld'] as Record<string, unknown> | Record<string, unknown>[]);
  let full = '';
  let fontSizePt: number | undefined;
  let color: string | undefined;
  let fontFamily: string | undefined;
  let hasText = false;
  let allBold = true;
  let allItalic = true;
  let allUnderline = true;

  for (const r of [...runs, ...fields]) {
    const t = r['a:t'];
    let chunk = '';
    if (typeof t === 'string' || typeof t === 'number') {
      chunk = String(t);
    } else if (t && typeof t === 'object' && '#text' in (t as Record<string, unknown>)) {
      chunk = String((t as Record<string, unknown>)['#text'] ?? '');
    }
    full += chunk;
    const rPr = r['a:rPr'] as Record<string, unknown> | undefined;
    if (chunk.trim()) {
      hasText = true;
      const isB =
        rPr?.['@_b'] === '1' || rPr?.['@_b'] === 1 || rPr?.['@_b'] === true
          ? true
          : rPr?.['@_b'] === '0' || rPr?.['@_b'] === 0
            ? false
            : defBold;
      const isI =
        rPr?.['@_i'] === '1' || rPr?.['@_i'] === 1 || rPr?.['@_i'] === true
          ? true
          : rPr?.['@_i'] === '0' || rPr?.['@_i'] === 0
            ? false
            : defItalic;
      const isU = Boolean(
        rPr?.['@_u'] && String(rPr['@_u']).toLowerCase() !== 'none'
      );
      if (!isB) allBold = false;
      if (!isI) allItalic = false;
      if (!isU) allUnderline = false;
    }
    if (rPr) {
      if (rPr['@_sz'] && !fontSizePt) {
        const pt = Number(rPr['@_sz']) / 100;
        if (Number.isFinite(pt) && pt > 0) fontSizePt = pt;
      }
      const c = extractColorFromFill(
        rPr['a:solidFill'] as Record<string, unknown> | undefined,
        theme
      );
      if (c && !color) color = c;
      const latin = rPr['a:latin'] as Record<string, unknown> | undefined;
      if (latin?.['@_typeface'] && !fontFamily) {
        fontFamily = resolvePptxFontFamily(latin['@_typeface'], theme);
      }
    }
  }

  if (!fontSizePt && defRPr?.['@_sz']) {
    const pt = Number(defRPr['@_sz']) / 100;
    if (Number.isFinite(pt) && pt > 0) fontSizePt = pt;
  }
  if (!color && defRPr?.['a:solidFill']) {
    color = extractColorFromFill(defRPr['a:solidFill'] as Record<string, unknown>, theme);
  }
  if (!fontFamily && (defRPr?.['a:latin'] as Record<string, unknown> | undefined)?.['@_typeface']) {
    fontFamily = resolvePptxFontFamily(
      (defRPr!['a:latin'] as Record<string, unknown>)['@_typeface'],
      theme
    );
  }

  // Prefer exact XML-ordered text (preserves interleaved <a:r>, <a:br/> newlines, and <a:fld>)
  const resolvedFull = orderedFullText !== undefined ? orderedFullText : full;
  if (resolvedFull.trim()) hasText = true;
  const textOut = `${hasText ? bulletPrefix : ''}${resolvedFull}`;
  const fontSize = fontSizePt
    ? Math.max(9, Math.min(96, Math.round(fontSizePt * fitScale * EMU_PER_PT)))
    : undefined;

  return {
    text: textOut,
    fontSizePt,
    fontSize,
    allBold: hasText && allBold,
    allItalic: hasText && allItalic,
    allUnderline: hasText && allUnderline,
    hasText,
    color,
    fontFamily,
    align,
    lineHeight,
  };
}

function projectRect(
  t: SlideTransform,
  emuX: number,
  emuY: number,
  emuCx: number,
  emuCy: number,
  minW = 2,
  minH = 2
): { x: number; y: number; w: number; h: number } {
  const rawX = Math.round(t.offsetX + emuX * t.scaleX);
  const rawY = Math.round(t.offsetY + emuY * t.scaleY);
  const rawW = Math.max(minW, Math.round(emuCx * t.scaleX));
  const rawH = Math.max(minH, Math.round(emuCy * t.scaleY));
  const x = Math.max(0, Math.min(SLIDE_CANVAS_W - minW, rawX));
  const y = Math.max(0, Math.min(SLIDE_CANVAS_H - minH, rawY));
  const w = Math.max(minW, Math.min(SLIDE_CANVAS_W - x, rawW));
  const h = Math.max(minH, Math.min(SLIDE_CANVAS_H - y, rawH));
  return { x, y, w, h };
}

export async function importPptxToYDoc(
  buffer: Buffer,
  ydoc: Y.Doc
): Promise<{ slidesCount: number; updateBytes: Uint8Array }> {
  const zip = await safeLoadZip(buffer);
  const budget = { remaining: MAX_ZIP_TOTAL_BYTES };
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    processEntities: false,
  });
  const orderedParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: true,
    processEntities: false,
    trimValues: false,
  });

  const theme = await parsePptxTheme(zip, parser, budget);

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
      const relMap = readRelsMap(parser, await safeReadZipText(presRelsFile, budget));
      const sldIdLst = pres?.['p:sldIdLst'] as Record<string, unknown> | undefined;
      for (const sldId of asArray(
        sldIdLst?.['p:sldId'] as Record<string, unknown> | Record<string, unknown>[]
      )) {
        const rId = String(sldId['@_r:id'] ?? '');
        const rel = relMap.get(rId);
        if (rel?.target) {
          orderedSlidePaths.push(resolveRelPath('ppt', rel.target));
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

  // Uniform aspect-preserving scale centered inside 1280x720 (prevents 4:3 stretching & overflow)
  const fitScale = Math.min(SLIDE_CANVAS_W / slideCx, SLIDE_CANVAS_H / slideCy);
  const rootTransform: SlideTransform = {
    scaleX: fitScale,
    scaleY: fitScale,
    offsetX: (SLIDE_CANVAS_W - slideCx * fitScale) / 2,
    offsetY: (SLIDE_CANVAS_H - slideCy * fitScale) / 2,
  };

  const importedSlides: SlideData[] = [];

  for (let i = 0; i < orderedSlidePaths.length; i += 1) {
    const slidePath = orderedSlidePaths[i];
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    // Load slide relationships for images, notes, layout -> master
    const slideFileName = slidePath.split('/').pop()!;
    const slideRelPath = `ppt/slides/_rels/${slideFileName}.rels`;
    const slideRels = new Map<string, { target: string; type: string }>();
    const relsFile = zip.file(slideRelPath);
    if (relsFile) {
      const map = readRelsMap(parser, await safeReadZipText(relsFile, budget));
      for (const [k, v] of map) slideRels.set(k, v);
    }

    // Load slideLayout and slideMaster backgrounds & placeholder boxes
    let inheritedBg: string | undefined;
    const placeholders = new Map<string, PlaceholderLayout>();
    const slideTheme: PptxTheme = { ...theme, colors: { ...theme.colors } };

    let layoutTarget: string | undefined;
    for (const rel of slideRels.values()) {
      if (rel.type.includes('slideLayout') || rel.target.includes('slideLayout')) {
        layoutTarget = resolveRelPath('ppt/slides', rel.target);
        break;
      }
    }

    if (layoutTarget) {
      const layoutFile = zip.file(layoutTarget);
      if (layoutFile) {
        try {
          const lXml = parser.parse(await safeReadZipText(layoutFile, budget)) as Record<
            string,
            unknown
          >;
          const lRoot = lXml['p:sldLayout'] as Record<string, unknown> | undefined;
          const lCsld = lRoot?.['p:cSld'] as Record<string, unknown> | undefined;
          const lBgFill = extractBgFill(
            lCsld?.['p:bg'] as Record<string, unknown> | undefined,
            slideTheme
          );
          if (lBgFill.color) inheritedBg = lBgFill.color;
          collectPlaceholdersFromTree(
            lCsld?.['p:spTree'] as Record<string, unknown> | undefined,
            slideTheme,
            placeholders
          );

          const layoutFileName = layoutTarget.split('/').pop()!;
          const layoutDir = layoutTarget.slice(0, layoutTarget.lastIndexOf('/'));
          const layoutRelFile = zip.file(`${layoutDir}/_rels/${layoutFileName}.rels`);
          if (layoutRelFile) {
            const layoutRels = readRelsMap(parser, await safeReadZipText(layoutRelFile, budget));
            for (const rel of layoutRels.values()) {
              if (rel.type.includes('slideMaster') || rel.target.includes('slideMaster')) {
                const masterPath = resolveRelPath(layoutDir, rel.target);
                const masterFile = zip.file(masterPath);
                if (masterFile) {
                  const mXml = parser.parse(await safeReadZipText(masterFile, budget)) as Record<
                    string,
                    unknown
                  >;
                  const mRoot = mXml['p:sldMaster'] as Record<string, unknown> | undefined;
                  const clrMap = mRoot?.['p:clrMap'] as Record<string, unknown> | undefined;
                  if (clrMap) {
                    for (const alias of ['bg1', 'tx1', 'bg2', 'tx2']) {
                      const mapped = String(clrMap[`@_${alias}`] ?? '');
                      if (mapped && slideTheme.colors[mapped]) {
                        slideTheme.colors[alias] = slideTheme.colors[mapped];
                      }
                    }
                  }
                  const mCsld = mRoot?.['p:cSld'] as Record<string, unknown> | undefined;
                  if (!inheritedBg) {
                    const mBgFill = extractBgFill(
                      mCsld?.['p:bg'] as Record<string, unknown> | undefined,
                      slideTheme
                    );
                    if (mBgFill.color) inheritedBg = mBgFill.color;
                  }
                  collectPlaceholdersFromTree(
                    mCsld?.['p:spTree'] as Record<string, unknown> | undefined,
                    slideTheme,
                    placeholders
                  );
                }
                break;
              }
            }
          }
        } catch {
          // Optional layout/master inheritance
        }
      }
    }

    const slideXmlText = await safeReadZipText(slideFile, budget);
    const parsed = parser.parse(slideXmlText) as Record<string, unknown>;
    const orderedSlideNodes = orderedParser.parse(slideXmlText) as OrderedXmlNode[];
    const orderedSld = orderedSlideNodes.find((n) => oxTag(n) === 'p:sld');
    const orderedCsld = orderedSld ? oxFindChild(orderedSld, 'p:cSld') : undefined;
    const orderedSpTree = orderedCsld ? oxFindChild(orderedCsld, 'p:spTree') : undefined;
    const pSld = parsed['p:sld'] as Record<string, unknown> | undefined;
    const cSld = pSld?.['p:cSld'] as Record<string, unknown> | undefined;

    let bg = inheritedBg ?? '#ffffff';
    const bgNode = cSld?.['p:bg'] as Record<string, unknown> | undefined;
    const bgFill = extractBgFill(bgNode, slideTheme);
    if (bgFill.color) bg = bgFill.color;
    const bgIsDark = isDarkHex(bg);
    const defaultTextColor = bgIsDark ? '#f4f4f5' : '#09090b';

    const spTree = cSld?.['p:spTree'] as Record<string, unknown> | undefined;
    const elements: SlideElement[] = [];
    let detectedTitle = `Slide ${i + 1}`;
    let zCounter = 1;

    const processSp = (
      sp: Record<string, unknown>,
      ordSp: OrderedXmlNode | undefined,
      t: SlideTransform,
      avgScale: number
    ) => {
      const nvSpPr = sp['p:nvSpPr'] as Record<string, unknown> | undefined;
      const nvPr = nvSpPr?.['p:nvPr'] as Record<string, unknown> | undefined;
      const ph = nvPr?.['p:ph'] as Record<string, unknown> | undefined;
      const phType = String(ph?.['@_type'] ?? '');
      const phIdx = ph?.['@_idx'] !== undefined ? String(ph['@_idx']) : '';
      const phLayout =
        placeholders.get(phType && phIdx ? `${phType}:${phIdx}` : phType) ??
        placeholders.get(phType);

      const spPr = sp['p:spPr'] as Record<string, unknown> | undefined;
      const xfrm = spPr?.['a:xfrm'] as Record<string, unknown> | undefined;
      const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
      const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;

      const emuX = off?.['@_x'] !== undefined ? Number(off['@_x']) : (phLayout?.x ?? 0);
      const emuY = off?.['@_y'] !== undefined ? Number(off['@_y']) : (phLayout?.y ?? 0);
      const emuCx = ext?.['@_cx'] !== undefined ? Number(ext['@_cx']) : (phLayout?.cx ?? 4000000);
      const emuCy = ext?.['@_cy'] !== undefined ? Number(ext['@_cy']) : (phLayout?.cy ?? 900000);
      const rot = xfrm?.['@_rot'] ? Math.round(Number(xfrm['@_rot']) / 60000) : undefined;

      const prstGeom = spPr?.['a:prstGeom'] as Record<string, unknown> | undefined;
      const prst = String(prstGeom?.['@_prst'] ?? '');
      const isLineShape = prst === 'line' || prst.startsWith('straightConnector');

      const pStyle = sp['p:style'] as Record<string, unknown> | undefined;
      const directFill = extractFillColor(spPr, slideTheme);
      let shapeFill = directFill.color;
      if (!shapeFill && !directFill.explicitNoFill) {
        const fillRef = pStyle?.['a:fillRef'] as Record<string, unknown> | undefined;
        if (fillRef && Number(fillRef['@_idx'] ?? 0) > 0) {
          shapeFill = extractColorFromFill(fillRef, slideTheme);
        }
      }

      const ln = spPr?.['a:ln'] as Record<string, unknown> | undefined;
      const lnFill = extractFillColor(ln, slideTheme);
      let borderColor = lnFill.color;
      let borderWidth: number | undefined;
      if (ln && !lnFill.explicitNoFill && ln['@_w']) {
        borderWidth = Math.max(1, Math.min(8, Math.round(Number(ln['@_w']) * avgScale)));
      }
      if (!borderColor && !lnFill.explicitNoFill && !ph) {
        const lnRef = pStyle?.['a:lnRef'] as Record<string, unknown> | undefined;
        if (lnRef && Number(lnRef['@_idx'] ?? 0) > 0) {
          const c = extractColorFromFill(lnRef, slideTheme);
          if (c) {
            borderColor = c;
            borderWidth = borderWidth ?? 1;
          }
        }
      }
      if (borderColor && !borderWidth) borderWidth = 1;

      const txBody = sp['p:txBody'] as Record<string, unknown> | undefined;
      const ordTxBody = ordSp ? oxFindChild(ordSp, 'p:txBody') : undefined;
      const orderedParaTexts = getOrderedParagraphTexts(ordTxBody);
      const bodyPr = txBody?.['a:bodyPr'] as Record<string, unknown> | undefined;
      const normAutofit = bodyPr?.['a:normAutofit'] as Record<string, unknown> | undefined;
      const autoFitScale = normAutofit?.['@_fontScale']
        ? Math.max(0.4, Math.min(1, Number(normAutofit['@_fontScale']) / 100000))
        : 1;
      const vAlign =
        mapOoxmlAnchor(bodyPr?.['@_anchor']) ??
        phLayout?.vAlign ??
        (shapeFill ? 'middle' : 'top');
      const padT = Math.max(
        0,
        Math.min(32, Math.round((Number(bodyPr?.['@_tIns'] ?? 45720) || 0) * avgScale))
      );
      const padR = Math.max(
        0,
        Math.min(32, Math.round((Number(bodyPr?.['@_rIns'] ?? 91440) || 0) * avgScale))
      );
      const padB = Math.max(
        0,
        Math.min(32, Math.round((Number(bodyPr?.['@_bIns'] ?? 45720) || 0) * avgScale))
      );
      const padL = Math.max(
        0,
        Math.min(32, Math.round((Number(bodyPr?.['@_lIns'] ?? 91440) || 0) * avgScale))
      );

      const paras = asArray(txBody?.['a:p'] as Record<string, unknown> | Record<string, unknown>[]);
      const lines: string[] = [];
      let firstFontSize: number | undefined;
      let hasAnyText = false;
      let allParasBold = true;
      let allParasItalic = true;
      let allParasUnderline = true;
      let textColor: string | undefined;
      let fontFamily: string | undefined;
      let textAlign: 'left' | 'center' | 'right' | undefined;
      let lineHeight: number | undefined;
      const autoNumState = { count: 0 };

      for (let pi = 0; pi < paras.length; pi += 1) {
        const p = paras[pi];
        const info = extractTextFromParagraphNode(
          p,
          slideTheme,
          avgScale * autoFitScale,
          autoNumState,
          orderedParaTexts.length === paras.length ? orderedParaTexts[pi] : undefined
        );
        if (info.hasText) {
          lines.push(info.text);
          hasAnyText = true;
          if (!info.allBold) allParasBold = false;
          if (!info.allItalic) allParasItalic = false;
          if (!info.allUnderline) allParasUnderline = false;
        } else if (lines.length > 0 && pi !== paras.length - 1) {
          lines.push('');
        }
        if (info.fontSize && !firstFontSize) firstFontSize = info.fontSize;
        if (info.color && !textColor) textColor = info.color;
        if (info.fontFamily && !fontFamily) fontFamily = info.fontFamily;
        if (info.align && !textAlign) textAlign = info.align;
        if (info.lineHeight && !lineHeight) lineHeight = info.lineHeight;
      }

      if (!textColor) {
        const fontRef = pStyle?.['a:fontRef'] as Record<string, unknown> | undefined;
        const refColor = extractColorFromFill(fontRef, slideTheme);
        if (refColor) textColor = refColor;
      }

      const combinedText = lines.join('\n').trim();
      if (!combinedText && !shapeFill && !borderColor && !isLineShape) return;

      const isTitle = phType === 'title' || phType === 'ctrTitle';
      if (isTitle && combinedText) {
        detectedTitle = combinedText.split('\n')[0].slice(0, 48);
      }

      const elType: SlideElement['type'] =
        prst === 'ellipse'
          ? 'circle'
          : isLineShape
            ? 'line'
            : prst === 'roundRect'
              ? 'callout'
              : shapeFill || borderColor
                ? 'rect'
                : isTitle
                  ? 'heading'
                  : 'text';

      const rect = projectRect(t, emuX, emuY, emuCx, emuCy, 4, isLineShape ? 2 : 4);

      const defaultFontPt = phLayout?.fontSizePt ?? (isTitle ? 36 : 16);
      const computedFontSize =
        firstFontSize ?? Math.max(9, Math.min(96, Math.round(defaultFontPt * avgScale * EMU_PER_PT)));
      const resolvedBold =
        hasAnyText && allParasBold
          ? true
          : isTitle && phLayout?.bold !== false && !hasAnyText
            ? true
            : false;
      const resolvedTextColor =
        textColor ??
        phLayout?.color ??
        (shapeFill ? (isDarkHex(shapeFill) ? '#f4f4f5' : '#09090b') : defaultTextColor);

      elements.push({
        id: `el-${crypto.randomUUID().slice(0, 8)}`,
        type: elType,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        text: combinedText,
        fontSize: computedFontSize,
        fontWeight: resolvedBold ? 'bold' : 'normal',
        fontStyle: hasAnyText && allParasItalic ? 'italic' : 'normal',
        textDecoration: hasAnyText && allParasUnderline ? 'underline' : 'none',
        fontFamily: fontFamily ?? slideTheme.minorFont,
        textAlign: textAlign ?? phLayout?.align ?? 'left',
        verticalAlign: vAlign,
        lineHeight,
        padding: [padT, padR, padB, padL],
        color: resolvedTextColor,
        bgColor: shapeFill,
        borderColor,
        borderWidth,
        borderRadius: elType === 'callout' ? 10 : elType === 'circle' ? undefined : 0,
        rotation: rot && rot !== 0 ? rot : undefined,
        zIndex: zCounter++,
      });
    };

    const processCxn = (cxn: Record<string, unknown>, t: SlideTransform, avgScale: number) => {
      const spPr = cxn['p:spPr'] as Record<string, unknown> | undefined;
      const xfrm = spPr?.['a:xfrm'] as Record<string, unknown> | undefined;
      const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
      const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;
      const ln = spPr?.['a:ln'] as Record<string, unknown> | undefined;
      const lnFill = extractFillColor(ln, slideTheme);
      if (lnFill.explicitNoFill) return;
      const borderWidth = ln?.['@_w']
        ? Math.max(1, Math.min(8, Math.round(Number(ln['@_w']) * avgScale)))
        : 2;
      const rect = projectRect(
        t,
        Number(off?.['@_x'] ?? 0) || 0,
        Number(off?.['@_y'] ?? 0) || 0,
        Number(ext?.['@_cx'] ?? 0) || 1000000,
        Math.max(Number(ext?.['@_cy'] ?? 0) || 0, 20000),
        4,
        2
      );
      elements.push({
        id: `el-${crypto.randomUUID().slice(0, 8)}`,
        type: 'line',
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: Math.max(2, rect.h),
        borderColor: lnFill.color ?? defaultTextColor,
        borderWidth,
        color: lnFill.color ?? defaultTextColor,
        zIndex: zCounter++,
      });
    };

    const processPic = async (pic: Record<string, unknown>, t: SlideTransform) => {
      const spPr = pic['p:spPr'] as Record<string, unknown> | undefined;
      const xfrm = spPr?.['a:xfrm'] as Record<string, unknown> | undefined;
      const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
      const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;

      const blipFill = pic['p:blipFill'] as Record<string, unknown> | undefined;
      const blip = blipFill?.['a:blip'] as Record<string, unknown> | undefined;
      const rId = String(blip?.['@_r:embed'] ?? '');
      const rel = slideRels.get(rId);
      if (!rel?.target) return;

      const mediaPath = resolveRelPath('ppt/slides', rel.target);
      const mediaFile = zip.file(mediaPath);
      if (!mediaFile) return;

      const mime = mimeFromExt(mediaPath);
      if (!mime) return;
      const b64 = await safeReadZipBase64(mediaFile, budget);
      if (!b64 || b64.length > 2 * 1024 * 1024) return;

      const rect = projectRect(
        t,
        Number(off?.['@_x'] ?? 0) || 0,
        Number(off?.['@_y'] ?? 0) || 0,
        Number(ext?.['@_cx'] ?? 0) || 4000000,
        Number(ext?.['@_cy'] ?? 0) || 3000000,
        24,
        24
      );
      const rot = xfrm?.['@_rot'] ? Math.round(Number(xfrm['@_rot']) / 60000) : undefined;

      elements.push({
        id: `el-${crypto.randomUUID().slice(0, 8)}`,
        type: 'image',
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        rotation: rot && rot !== 0 ? rot : undefined,
        src: `data:${mime};base64,${b64}`,
        zIndex: zCounter++,
      });
    };

    const processGraphicFrame = (gf: Record<string, unknown>, t: SlideTransform, avgScale: number) => {
      const xfrm = gf['p:xfrm'] as Record<string, unknown> | undefined;
      const off = xfrm?.['a:off'] as Record<string, unknown> | undefined;
      const ext = xfrm?.['a:ext'] as Record<string, unknown> | undefined;
      const graphic = gf['a:graphic'] as Record<string, unknown> | undefined;
      const gData = graphic?.['a:graphicData'] as Record<string, unknown> | undefined;
      const tbl = gData?.['a:tbl'] as Record<string, unknown> | undefined;
      if (!tbl) return;

      const tblGrid = tbl['a:tblGrid'] as Record<string, unknown> | undefined;
      const gridCols = asArray(
        tblGrid?.['a:gridCol'] as Record<string, unknown> | Record<string, unknown>[]
      )
        .map((gc) => Number(gc['@_w']))
        .filter((n) => Number.isFinite(n) && n > 0);
      const gridSum = gridCols.reduce((a, b) => a + b, 0);
      const tableColWidths =
        gridCols.length > 0 && gridSum > 0
          ? gridCols.map((w) => Number(((w / gridSum) * 100).toFixed(2)))
          : undefined;

      const tblPr = tbl['a:tblPr'] as Record<string, unknown> | undefined;
      const firstRowFlag = tblPr?.['@_firstRow'] === '1' || tblPr?.['@_firstRow'] === 1;

      const rows: string[][] = [];
      const tableCellStyles: SlideTableCellStyle[][] = [];
      const trNodes = asArray(tbl['a:tr'] as Record<string, unknown> | Record<string, unknown>[]);

      for (let ri = 0; ri < trNodes.length; ri += 1) {
        const tr = trNodes[ri];
        const cells: string[] = [];
        const styleRow: SlideTableCellStyle[] = [];
        for (const tc of asArray(tr['a:tc'] as Record<string, unknown> | Record<string, unknown>[])) {
          const tcPr = tc['a:tcPr'] as Record<string, unknown> | undefined;
          const cellFill = extractFillColor(tcPr, slideTheme).color;
          const cellVAlign = mapOoxmlAnchor(tcPr?.['@_anchor']) ?? 'middle';

          const txBody = tc['a:txBody'] as Record<string, unknown> | undefined;
          const textLines: string[] = [];
          let cellColor: string | undefined;
          let cellAlign: 'left' | 'center' | 'right' | undefined;
          let cellFontSize: number | undefined;
          let hasCellText = false;
          let cellAllBold = true;
          let cellAllItalic = true;

          for (const p of asArray(txBody?.['a:p'] as Record<string, unknown> | Record<string, unknown>[])) {
            const info = extractTextFromParagraphNode(p, slideTheme, avgScale);
            if (info.hasText) {
              hasCellText = true;
              textLines.push(info.text.trim());
              if (!info.allBold) cellAllBold = false;
              if (!info.allItalic) cellAllItalic = false;
            }
            if (info.color && !cellColor) cellColor = info.color;
            if (info.align && !cellAlign) cellAlign = info.align;
            if (info.fontSize && !cellFontSize) cellFontSize = info.fontSize;
          }
          cells.push(textLines.join('\n'));
          styleRow.push({
            bgColor: cellFill,
            color:
              cellColor ??
              (cellFill ? (isDarkHex(cellFill) ? '#f4f4f5' : '#09090b') : '#09090b'),
            bold: hasCellText ? cellAllBold || (firstRowFlag && ri === 0 && !cellFill) : false,
            italic: hasCellText ? cellAllItalic : false,
            align: cellAlign ?? 'left',
            vAlign: cellVAlign,
            fontSize: cellFontSize,
          });
        }
        if (cells.length) {
          rows.push(cells);
          tableCellStyles.push(styleRow);
        }
      }
      if (rows.length === 0) return;

      const rect = projectRect(
        t,
        Number(off?.['@_x'] ?? 0) || 0,
        Number(off?.['@_y'] ?? 0) || 0,
        Number(ext?.['@_cx'] ?? 0) || 8000000,
        Number(ext?.['@_cy'] ?? 0) || 3000000,
        120,
        60
      );

      elements.push({
        id: `el-${crypto.randomUUID().slice(0, 8)}`,
        type: 'table',
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        rows,
        tableColWidths,
        tableCellStyles,
        zIndex: zCounter++,
      });
    };

    const processTree = async (
      tree: Record<string, unknown> | undefined,
      ordTree: OrderedXmlNode | undefined,
      t: SlideTransform
    ) => {
      if (!tree) return;
      const avgScale = (Math.abs(t.scaleX) + Math.abs(t.scaleY)) / 2;

      const dispatchGroup = async (
        grp: Record<string, unknown>,
        ordGrp: OrderedXmlNode | undefined
      ) => {
        const grpSpPr = grp['p:grpSpPr'] as Record<string, unknown> | undefined;
        const gXfrm = grpSpPr?.['a:xfrm'] as Record<string, unknown> | undefined;
        const gOff = gXfrm?.['a:off'] as Record<string, unknown> | undefined;
        const gExt = gXfrm?.['a:ext'] as Record<string, unknown> | undefined;
        const chOff = gXfrm?.['a:chOff'] as Record<string, unknown> | undefined;
        const chExt = gXfrm?.['a:chExt'] as Record<string, unknown> | undefined;

        const grpOffX = Number(gOff?.['@_x'] ?? 0) || 0;
        const grpOffY = Number(gOff?.['@_y'] ?? 0) || 0;
        const grpExtCx = Number(gExt?.['@_cx'] ?? 0) || 0;
        const grpExtCy = Number(gExt?.['@_cy'] ?? 0) || 0;
        const childOffX = Number(chOff?.['@_x'] ?? 0) || 0;
        const childOffY = Number(chOff?.['@_y'] ?? 0) || 0;
        const childExtCx = Number(chExt?.['@_cx'] ?? 0) || 0;
        const childExtCy = Number(chExt?.['@_cy'] ?? 0) || 0;

        const chScaleX = childExtCx > 0 && grpExtCx > 0 ? grpExtCx / childExtCx : 1;
        const chScaleY = childExtCy > 0 && grpExtCy > 0 ? grpExtCy / childExtCy : 1;

        const childTransform: SlideTransform = {
          scaleX: t.scaleX * chScaleX,
          scaleY: t.scaleY * chScaleY,
          offsetX: t.offsetX + t.scaleX * (grpOffX - childOffX * chScaleX),
          offsetY: t.offsetY + t.scaleY * (grpOffY - childOffY * chScaleY),
        };
        await processTree(grp, ordGrp, childTransform);
      };

      const spList = asArray(tree['p:sp'] as Record<string, unknown> | Record<string, unknown>[]);
      const cxnList = asArray(tree['p:cxnSp'] as Record<string, unknown> | Record<string, unknown>[]);
      const picList = asArray(tree['p:pic'] as Record<string, unknown> | Record<string, unknown>[]);
      const gfList = asArray(tree['p:graphicFrame'] as Record<string, unknown> | Record<string, unknown>[]);
      const grpList = asArray(tree['p:grpSp'] as Record<string, unknown> | Record<string, unknown>[]);

      // Traverse children in exact XML painter's-algorithm order so background images stay behind text
      if (ordTree) {
        const idxMap: Record<string, number> = {
          'p:sp': 0,
          'p:cxnSp': 0,
          'p:pic': 0,
          'p:graphicFrame': 0,
          'p:grpSp': 0,
        };
        for (const child of oxChildren(ordTree)) {
          const tag = oxTag(child);
          if (!tag || !(tag in idxMap)) continue;
          const idx = idxMap[tag];
          idxMap[tag] = idx + 1;
          if (tag === 'p:sp' && spList[idx]) processSp(spList[idx], child, t, avgScale);
          else if (tag === 'p:cxnSp' && cxnList[idx]) processCxn(cxnList[idx], t, avgScale);
          else if (tag === 'p:pic' && picList[idx]) await processPic(picList[idx], t);
          else if (tag === 'p:graphicFrame' && gfList[idx]) processGraphicFrame(gfList[idx], t, avgScale);
          else if (tag === 'p:grpSp' && grpList[idx]) await dispatchGroup(grpList[idx], child);
        }
        return;
      }

      for (const sp of spList) processSp(sp, undefined, t, avgScale);
      for (const cxn of cxnList) processCxn(cxn, t, avgScale);
      for (const pic of picList) await processPic(pic, t);
      for (const gf of gfList) processGraphicFrame(gf, t, avgScale);
      for (const grp of grpList) await dispatchGroup(grp, undefined);
    };

    await processTree(spTree, orderedSpTree, rootTransform);

    // Check matching notesSlide via rels (skip slide number, header, footer, date placeholders)
    let notes = '';
    for (const rel of slideRels.values()) {
      if (rel.target.includes('notesSlide')) {
        const notesPath = resolveRelPath('ppt/slides', rel.target);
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
            const nPh = ((nSp['p:nvSpPr'] as Record<string, unknown> | undefined)?.[
              'p:nvPr'
            ] as Record<string, unknown> | undefined)?.['p:ph'] as
              | Record<string, unknown>
              | undefined;
            const nPhType = String(nPh?.['@_type'] ?? '');
            if (['sldNum', 'hdr', 'ftr', 'dt'].includes(nPhType)) continue;
            const nTx = nSp['p:txBody'] as Record<string, unknown> | undefined;
            for (const p of asArray(nTx?.['a:p'] as Record<string, unknown> | Record<string, unknown>[])) {
              const info = extractTextFromParagraphNode(p, slideTheme, fitScale);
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

  writeSlidesToYDoc(ydoc, importedSlides, 'slides-import');
  const updateBytes = Y.encodeStateAsUpdate(ydoc);
  return { slidesCount: importedSlides.length, updateBytes };
}

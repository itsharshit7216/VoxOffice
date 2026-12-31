import { Extension, Mark, Node } from '@tiptap/core';

const SAFE_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)|rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(?:0|1|0?\.\d+)\s*\)|transparent)$/;
const SAFE_FONT_SIZE_RE = /^\d+(?:\.\d+)?(?:px|pt|em|rem)$/;
const SAFE_FONT_FAMILY_RE = /^[a-zA-Z0-9 ,'"_-]{1,120}$/;
const SAFE_VERTICAL_ALIGN_RE = /^(top|middle|bottom)$/;
const SAFE_LINE_HEIGHT_RE = /^(?:0?\.\d+|[1-3](?:\.\d+)?)$/;

function sanitizeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : null;
}

function sanitizeFontSize(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_FONT_SIZE_RE.test(trimmed) ? trimmed : null;
}

function sanitizeFontFamily(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_FONT_FAMILY_RE.test(trimmed) ? trimmed : null;
}

function sanitizeVerticalAlign(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'center') return 'middle';
  return SAFE_VERTICAL_ALIGN_RE.test(trimmed) ? trimmed : null;
}

function sanitizeLineHeight(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const trimmed = String(value).trim();
  return SAFE_LINE_HEIGHT_RE.test(trimmed) ? trimmed : null;
}

function sanitizeIndent(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(6, Math.round(num));
}

export const DocTextStyle = Mark.create({
  name: 'textStyle',

  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => sanitizeColor(el.style.color),
        renderHTML: (attrs) => {
          const color = sanitizeColor(attrs.color);
          return color ? { style: `color: ${color}` } : {};
        },
      },
      fontSize: {
        default: null,
        parseHTML: (el) => sanitizeFontSize(el.style.fontSize),
        renderHTML: (attrs) => {
          const fontSize = sanitizeFontSize(attrs.fontSize);
          return fontSize ? { style: `font-size: ${fontSize}` } : {};
        },
      },
      fontFamily: {
        default: null,
        parseHTML: (el) => sanitizeFontFamily(el.style.fontFamily),
        renderHTML: (attrs) => {
          const fontFamily = sanitizeFontFamily(attrs.fontFamily);
          return fontFamily ? { style: `font-family: ${fontFamily}` } : {};
        },
      },
      bgColor: {
        default: null,
        parseHTML: (el) => sanitizeColor(el.style.backgroundColor),
        renderHTML: (attrs) => {
          const bg = sanitizeColor(attrs.bgColor);
          return bg ? { style: `background-color: ${bg}` } : {};
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span',
        getAttrs: (el) => {
          if (!(el instanceof HTMLElement)) return false;
          const hasAny =
            Boolean(sanitizeColor(el.style.color)) ||
            Boolean(sanitizeFontSize(el.style.fontSize)) ||
            Boolean(sanitizeFontFamily(el.style.fontFamily)) ||
            Boolean(sanitizeColor(el.style.backgroundColor));
          return hasAny ? {} : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0];
  },
});

export const DocSubscript = Mark.create({
  name: 'subscript',
  excludes: 'superscript',
  parseHTML() {
    return [{ tag: 'sub' }];
  },
  renderHTML() {
    return ['sub', 0];
  },
});

export const DocSuperscript = Mark.create({
  name: 'superscript',
  excludes: 'subscript',
  parseHTML() {
    return [{ tag: 'sup' }];
  },
  renderHTML() {
    return ['sup', 0];
  },
});

export const DocPageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-page-break]' }];
  },
  renderHTML() {
    return [
      'div',
      { 'data-page-break': 'true', class: 'vox-page-break', contenteditable: 'false' },
      'Page Break',
    ];
  },
});

export const DocTableCellFormatting = Extension.create({
  name: 'docTableCellFormatting',

  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          lineHeight: {
            default: null,
            parseHTML: (el) => sanitizeLineHeight(el.style.lineHeight),
            renderHTML: (attrs) => {
              const lh = sanitizeLineHeight(attrs.lineHeight);
              return lh ? { style: `line-height: ${lh}` } : {};
            },
          },
          indent: {
            default: 0,
            parseHTML: (el) => {
              const ml = parseFloat(el.style.marginLeft || '0');
              return ml > 0 ? sanitizeIndent(ml / 28) : 0;
            },
            renderHTML: (attrs) => {
              const lvl = sanitizeIndent(attrs.indent);
              return lvl > 0 ? { style: `margin-left: ${lvl * 28}px` } : {};
            },
          },
        },
      },
      {
        types: ['tableCell', 'tableHeader'],
        attributes: {
          bgColor: {
            default: null,
            parseHTML: (el) => sanitizeColor(el.style.backgroundColor || el.getAttribute('bgcolor')),
            renderHTML: (attrs) => {
              const bg = sanitizeColor(attrs.bgColor);
              return bg ? { style: `background-color: ${bg}` } : {};
            },
          },
          verticalAlign: {
            default: null,
            parseHTML: (el) =>
              sanitizeVerticalAlign(el.style.verticalAlign || el.getAttribute('valign')),
            renderHTML: (attrs) => {
              const va = sanitizeVerticalAlign(attrs.verticalAlign);
              return va ? { style: `vertical-align: ${va}` } : {};
            },
          },
          borderColor: {
            default: null,
            parseHTML: (el) => sanitizeColor(el.style.borderColor),
            renderHTML: (attrs) => {
              const bc = sanitizeColor(attrs.borderColor);
              if (!bc) return {};
              if (bc === 'transparent') {
                return { style: 'border-color: transparent' };
              }
              return { style: `border-color: ${bc}` };
            },
          },
        },
      },
      {
        types: ['table'],
        attributes: {
          borderless: {
            default: null,
            parseHTML: (el) => (el.getAttribute('data-borderless') === 'true' ? true : null),
            renderHTML: (attrs) =>
              attrs.borderless ? { 'data-borderless': 'true' } : {},
          },
        },
      },
    ];
  },
});

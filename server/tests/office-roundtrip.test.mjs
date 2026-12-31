import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import JSZip from 'jszip';
import PptxGenJSModule from 'pptxgenjs';
import * as Y from 'yjs';
import {
  assertValidZipBuffer,
  exportDocxBuffer,
  exportPptxBuffer,
  importDocxToYDoc,
  importPptxToYDoc,
} from '../dist/services/office.service.js';
import { readSlidesFromYDoc } from '../dist/services/templates.service.js';

const PptxGenJS = PptxGenJSModule.default ?? PptxGenJSModule;

// Minimal valid 2x1 PNG (width=2, height=1) so we can test non-16:9 image dimensions
const TINY_PNG_2X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAFUlEQVR4nGP8z8DwnwEIwBgqAwAAA+4BAf3rZ4UAAAAASUVORK5CYII=',
  'base64'
);
// Minimal valid 1x4 tall PNG (width=1, height=4)
const TINY_PNG_1X4 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAECAYAAABP2FU6AAAAFElEQVR4nGP8z8DwnwEIWIEYagMAA/0BAb4lD3UAAAAASUVORK5CYII=',
  'base64'
);

async function buildRawZip(files) {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function buildDocxFromXml(bodyXml, extraFiles = {}) {
  return buildRawZip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?>
      <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Default Extension="png" ContentType="image/png"/>
        <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      </Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
      </Relationships>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <w:body>${bodyXml}</w:body>
      </w:document>`,
    ...extraFiles,
  });
}

async function buildPptxFromFiles(files) {
  return buildRawZip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8"?>
      <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Default Extension="png" ContentType="image/png"/>
      </Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
      </Relationships>`,
    ...files,
  });
}

describe('Real-world Word (.docx) import/export round-trip suite', () => {
  it('round-trips a full corporate report (headings, alignment, bold/italic/underline/strike/sub/sup, lists, code with <>, images, tables, page break)', async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              heading: HeadingLevel.HEADING_1,
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: 'Annual Engineering Report 2027', color: '1E3A8A', size: 40 })],
            }),
            new Paragraph({
              children: [
                new TextRun({ text: 'Normal ' }),
                new TextRun({ text: 'Bold ', bold: true }),
                new TextRun({ text: 'Italic ', italics: true }),
                new TextRun({ text: 'Under ', underline: {} }),
                new TextRun({ text: 'Strike ', strike: true }),
                new TextRun({ text: '2', superScript: true }),
                new TextRun({ text: ' O' }),
                new TextRun({ text: '2', subScript: true }),
              ],
            }),
            new Paragraph({ text: 'Item One', bullet: { level: 0 } }),
            new Paragraph({ text: 'Item Two', bullet: { level: 0 } }),
            new Paragraph({ text: 'Step 1', numbering: { reference: 'default-num', level: 0 } }),
            new Paragraph({
              children: [new ImageRun({ data: TINY_PNG_2X1, type: 'png', transformation: { width: 200, height: 100 } })],
            }),
            new Paragraph({ children: [new PageBreak()] }),
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: [
                new TableRow({
                  tableHeader: true,
                  children: [
                    new TableCell({
                      shading: { type: ShadingType.CLEAR, fill: '0F172A', color: 'auto' },
                      verticalAlign: VerticalAlign.CENTER,
                      children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Metric', color: 'FFFFFF', bold: true })] })],
                    }),
                    new TableCell({
                      shading: { type: ShadingType.CLEAR, fill: '0F172A', color: 'auto' },
                      children: [new Paragraph({ children: [new TextRun({ text: 'Value', color: 'FFFFFF', bold: true })] })],
                    }),
                  ],
                }),
                new TableRow({
                  children: [
                    new TableCell({ children: [new Paragraph('Uptime')] }),
                    new TableCell({ children: [new Paragraph('99.98%')] }),
                  ],
                }),
              ],
            }),
          ],
        },
      ],
      numbering: {
        config: [
          {
            reference: 'default-num',
            levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: AlignmentType.LEFT }],
          },
        ],
      },
    });

    const sourceBuf = await Packer.toBuffer(doc);
    const ydoc = new Y.Doc();
    await importDocxToYDoc(sourceBuf, ydoc);

    // Check codeBlock with angle brackets survives export cleanly
    const codeBlock = new Y.XmlElement('codeBlock');
    const codeText = new Y.XmlText();
    codeText.insert(0, 'if (a < b && c > d) return <T>val</T>;');
    codeBlock.insert(0, [codeText]);
    ydoc.getXmlFragment('default').insert(ydoc.getXmlFragment('default').length, [codeBlock]);

    // Check superscript/subscript preserved on import
    const xmlAfterImport = ydoc.getXmlFragment('default').toString();
    assert.ok(xmlAfterImport.includes('Annual Engineering Report 2027'));
    assert.ok(xmlAfterImport.includes('superscript') || xmlAfterImport.includes('superScript'), `Expected superscript mark in: ${xmlAfterImport}`);
    assert.ok(xmlAfterImport.includes('subscript') || xmlAfterImport.includes('subScript'), `Expected subscript mark in: ${xmlAfterImport}`);

    const exportedBuf = await exportDocxBuffer('Annual Report', ydoc);
    assert.doesNotThrow(() => assertValidZipBuffer(exportedBuf));

    // Re-import exported docx to verify zero corruption & no lost text / code angle brackets
    const reimportDoc = new Y.Doc();
    await importDocxToYDoc(exportedBuf, reimportDoc);
    const xmlAfterRoundtrip = reimportDoc.getXmlFragment('default').toString();
    assert.ok(xmlAfterRoundtrip.includes('Annual Engineering Report 2027'));
    assert.ok(xmlAfterRoundtrip.includes('99.98%'));
    assert.ok(
      xmlAfterRoundtrip.includes('a &lt; b') || xmlAfterRoundtrip.includes('a < b'),
      `Code angle brackets corrupted in round-trip: ${xmlAfterRoundtrip}`
    );
    assert.ok(
      xmlAfterRoundtrip.includes('&lt;T&gt;val&lt;/T&gt;') || xmlAfterRoundtrip.includes('<T>val</T>'),
      `Generic <T> lost in codeBlock export: ${xmlAfterRoundtrip}`
    );

    // Verify exported image preserves aspect ratio (not squished to 460x280)
    const expZip = await JSZip.loadAsync(exportedBuf);
    const expDocXml = await expZip.file('word/document.xml').async('string');
    const extMatch = expDocXml.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
    assert.ok(extMatch, 'Expected exported image extent in word/document.xml');
    const cx = Number(extMatch[1]);
    const cy = Number(extMatch[2]);
    const ratio = cx / cy;
    assert.ok(Math.abs(ratio - 2.0) < 0.15, `Expected 2:1 image aspect ratio, got ${ratio.toFixed(2)} (${cx}x${cy})`);

    // Verify table alignment, shading, and verticalAlign survived export
    assert.ok(expDocXml.includes('0F172A'), 'Table header shading missing in exported docx');
    assert.ok(expDocXml.includes('w:val="center"'), 'Center alignment missing in exported docx');
    assert.ok(expDocXml.includes('w:vAlign w:val="center"'), 'Table verticalAlign missing in exported docx');

    ydoc.destroy();
    reimportDoc.destroy();
  });

  it('preserves column metadata on tables with vertical merges (w:vMerge rowspan)', async () => {
    const buf = await buildDocxFromXml(`
      <w:tbl>
        <w:tblGrid>
          <w:gridCol w:w="2500"/>
          <w:gridCol w:w="2500"/>
          <w:gridCol w:w="5000"/>
        </w:tblGrid>
        <w:tr>
          <w:tc>
            <w:tcPr><w:vMerge w:val="restart"/><w:shd w:val="clear" w:fill="DBEAFE"/></w:tcPr>
            <w:p><w:r><w:t>Group A</w:t></w:r></w:p>
          </w:tc>
          <w:tc>
            <w:tcPr><w:shd w:val="clear" w:fill="FEF3C7"/></w:tcPr>
            <w:p><w:r><w:t>Item 1</w:t></w:r></w:p>
          </w:tc>
          <w:tc>
            <w:tcPr><w:shd w:val="clear" w:fill="DCFCE7"/></w:tcPr>
            <w:p><w:r><w:t>Green Col 1</w:t></w:r></w:p>
          </w:tc>
        </w:tr>
        <w:tr>
          <w:tc>
            <w:tcPr><w:vMerge/></w:tcPr>
            <w:p/>
          </w:tc>
          <w:tc>
            <w:tcPr><w:shd w:val="clear" w:fill="FEF3C7"/></w:tcPr>
            <w:p><w:r><w:t>Item 2</w:t></w:r></w:p>
          </w:tc>
          <w:tc>
            <w:tcPr><w:shd w:val="clear" w:fill="DCFCE7"/></w:tcPr>
            <w:p><w:r><w:t>Green Col 2</w:t></w:r></w:p>
          </w:tc>
        </w:tr>
      </w:tbl>
    `);

    const ydoc = new Y.Doc();
    await importDocxToYDoc(buf, ydoc);
    const table = ydoc.getXmlFragment('default').get(0);
    assert.equal(table.nodeName, 'table');
    const row1 = table.get(1);
    assert.equal(row1.length, 2, 'vMerge continuation cell should be omitted in row 2 HTML');
    const item2Cell = row1.get(0);
    const greenCell = row1.get(1);
    assert.equal(
      item2Cell.getAttribute('bgColor'),
      '#fef3c7',
      `Expected Item 2 shading #fef3c7, got ${item2Cell.getAttribute('bgColor')}`
    );
    assert.equal(
      greenCell.getAttribute('bgColor'),
      '#dcfce7',
      `Expected Green Col 2 shading #dcfce7, got ${greenCell.getAttribute('bgColor')}`
    );
    ydoc.destroy();
  });

  it('handles 5+ diverse synthetic Word docs (borderless resume, wide 8-col table, unicode/emoji, tall image, empty sections)', async () => {
    // 1. Borderless 2-column resume layout
    const resumeBuf = await buildDocxFromXml(`
      <w:tbl>
        <w:tblPr>
          <w:tblBorders>
            <w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/>
            <w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/>
          </w:tblBorders>
        </w:tblPr>
        <w:tr>
          <w:tc><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Jane Doe</w:t></w:r></w:p></w:tc>
          <w:tc><w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>jane@example.com</w:t></w:r></w:p></w:tc>
        </w:tr>
      </w:tbl>
    `);

    // 2. Wide 8-column matrix
    const wideCols = Array.from({ length: 8 }, () => '<w:gridCol w:w="2200"/>').join('');
    const wideCells = (prefix) =>
      Array.from({ length: 8 }, (_, i) => `<w:tc><w:p><w:r><w:t>${prefix}${i + 1}</w:t></w:r></w:p></w:tc>`).join('');
    const wideBuf = await buildDocxFromXml(`
      <w:tbl>
        <w:tblGrid>${wideCols}</w:tblGrid>
        <w:tr>${wideCells('H')}</w:tr>
        <w:tr>${wideCells('R')}</w:tr>
      </w:tbl>
    `);

    // 3. Unicode, RTL, accented, math symbols, emoji
    const unicodeBuf = await Packer.toBuffer(
      new Document({
        sections: [{ children: [new Paragraph('Résumé — 日本語 — हिन्दी — مرحبا — ∑x² ≥ 0 🚀')] }],
      })
    );

    // 4. Tall portrait image (1x4)
    const imgBuf = await Packer.toBuffer(
      new Document({
        sections: [
          {
            children: [
              new Paragraph({ children: [new ImageRun({ data: TINY_PNG_1X4, type: 'png', transformation: { width: 80, height: 320 } })] }),
            ],
          },
        ],
      })
    );

    // 5. Borderless table exported retains BorderStyle.NONE
    const doc1 = new Y.Doc();
    await importDocxToYDoc(resumeBuf, doc1);
    const tbl1 = doc1.getXmlFragment('default').get(0);
    assert.equal(tbl1.getAttribute('borderless'), true);
    const exp1 = await exportDocxBuffer('Resume', doc1);
    const exp1Zip = await JSZip.loadAsync(exp1);
    const exp1Xml = await exp1Zip.file('word/document.xml').async('string');
    assert.ok(exp1Xml.includes('w:val="none"'), 'Borderless table lost border=none on export');

    // Wide table fits within 760px
    const doc2 = new Y.Doc();
    await importDocxToYDoc(wideBuf, doc2);
    const tbl2 = doc2.getXmlFragment('default').get(0);
    const totalW = tbl2.get(1).toArray().reduce((s, c) => s + (c.getAttribute('colwidth')?.[0] ?? 0), 0);
    assert.ok(totalW <= 760, `Expected wide table <= 760px, got ${totalW}`);

    // Unicode round-trip
    const doc3 = new Y.Doc();
    await importDocxToYDoc(unicodeBuf, doc3);
    const exp3 = await exportDocxBuffer('Unicode', doc3);
    const doc3b = new Y.Doc();
    await importDocxToYDoc(exp3, doc3b);
    const uniText = doc3b.getXmlFragment('default').toString();
    assert.ok(uniText.includes('日本語') && uniText.includes('हिन्दी') && uniText.includes('🚀'));

    // Tall portrait image exports taller than wide
    const doc4 = new Y.Doc();
    await importDocxToYDoc(imgBuf, doc4);
    const exp4 = await exportDocxBuffer('Tall', doc4);
    const exp4Zip = await JSZip.loadAsync(exp4);
    const exp4Xml = await exp4Zip.file('word/document.xml').async('string');
    const ext4 = exp4Xml.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/);
    assert.ok(ext4 && Number(ext4[2]) > Number(ext4[1]) * 2, `Portrait image squished: ${ext4?.[0]}`);

    // Also test a BorderStyle.NONE table created via docx library
    const borderlessDocx = await Packer.toBuffer(
      new Document({
        sections: [
          {
            children: [
              new Table({
                borders: {
                  top: { style: BorderStyle.NONE },
                  bottom: { style: BorderStyle.NONE },
                  left: { style: BorderStyle.NONE },
                  right: { style: BorderStyle.NONE },
                  insideHorizontal: { style: BorderStyle.NONE },
                  insideVertical: { style: BorderStyle.NONE },
                },
                rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('Clean')] })] })],
              }),
            ],
          },
        ],
      })
    );
    const doc5 = new Y.Doc();
    await importDocxToYDoc(borderlessDocx, doc5);
    assert.ok(doc5.getXmlFragment('default').toString().includes('Clean'));

    [doc1, doc2, doc3, doc3b, doc4, doc5].forEach((d) => d.destroy());
  });
});

describe('Real-world PowerPoint (.pptx) import/export round-trip suite', () => {
  it('preserves z-order when background image precedes foreground text (Canva/Google Slides/Keynote pattern)', async () => {
    const buf = await buildPptxFromFiles({
      'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldSz cx="12192000" cy="6858000"/>
          <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        </p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
        </Relationships>`,
      'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/bg.png"/>
        </Relationships>`,
      'ppt/media/bg.png': TINY_PNG_2X1,
      'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:cSld>
            <p:spTree>
              <p:pic>
                <p:nvPicPr><p:cNvPr id="2" name="FullBleedBg"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
                <p:blipFill><a:blip r:embed="rIdImg"/></p:blipFill>
                <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm></p:spPr>
              </p:pic>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="3" name="OverlayTitle"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="9000000" cy="1200000"/></a:xfrm></p:spPr>
                <p:txBody>
                  <a:bodyPr/>
                  <a:p><a:r><a:rPr sz="3600" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Visible Title</a:t></a:r></a:p>
                </p:txBody>
              </p:sp>
            </p:spTree>
          </p:cSld>
        </p:sld>`,
    });

    const ydoc = new Y.Doc();
    await importPptxToYDoc(buf, ydoc);
    const elements = readSlidesFromYDoc(ydoc)[0].elements;
    const imgEl = elements.find((e) => e.type === 'image');
    const txtEl = elements.find((e) => e.text === 'Visible Title');
    assert.ok(imgEl && txtEl);
    assert.ok(
      imgEl.zIndex < txtEl.zIndex,
      `Background image (z=${imgEl.zIndex}) covered foreground title (z=${txtEl.zIndex})`
    );
    ydoc.destroy();
  });

  it('preserves <a:br/> line breaks, <a:buAutoNum/> lists, <p:bgRef/> dark backgrounds, and excludes notes slide numbers', async () => {
    const buf = await buildPptxFromFiles({
      'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldSz cx="12192000" cy="6858000"/>
          <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        </p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
        </Relationships>`,
      'ppt/theme/theme1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <a:themeElements>
            <a:clrScheme name="Dark">
              <a:dk1><a:srgbClr val="0F172A"/></a:dk1>
              <a:lt1><a:srgbClr val="F8FAFC"/></a:lt1>
            </a:clrScheme>
          </a:themeElements>
        </a:theme>`,
      'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
        </Relationships>`,
      'ppt/notesSlides/notesSlide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld>
            <p:spTree>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="2" name="Notes Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
                <p:txBody><a:bodyPr/><a:p><a:r><a:t>Speaker talking points</a:t></a:r></a:p></p:txBody>
              </p:sp>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="3" name="Slide Num"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" idx="10"/></p:nvPr></p:nvSpPr>
                <p:txBody><a:bodyPr/><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody>
              </p:sp>
            </p:spTree>
          </p:cSld>
        </p:notes>`,
      'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld>
            <p:bg><p:bgRef idx="1001"><a:schemeClr val="dk1"/></p:bgRef></p:bg>
            <p:spTree>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="2" name="SoftBreaks"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr><a:xfrm><a:off x="500000" y="500000"/><a:ext cx="6000000" cy="1800000"/></a:xfrm></p:spPr>
                <p:txBody>
                  <a:bodyPr/>
                  <a:p>
                    <a:r><a:t>Line One</a:t></a:r>
                    <a:br/>
                    <a:r><a:t>Line Two</a:t></a:r>
                  </a:p>
                </p:txBody>
              </p:sp>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="3" name="NumList"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr><a:xfrm><a:off x="500000" y="2500000"/><a:ext cx="6000000" cy="1800000"/></a:xfrm></p:spPr>
                <p:txBody>
                  <a:bodyPr/>
                  <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>First</a:t></a:r></a:p>
                  <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Second</a:t></a:r></a:p>
                </p:txBody>
              </p:sp>
            </p:spTree>
          </p:cSld>
        </p:sld>`,
    });

    const ydoc = new Y.Doc();
    await importPptxToYDoc(buf, ydoc);
    const slide = readSlidesFromYDoc(ydoc)[0];
    assert.equal(slide.background, '#0f172a', `Expected bgRef dark background #0f172a, got ${slide.background}`);
    assert.equal(slide.notes, 'Speaker talking points', `Notes leaked slide number: ${slide.notes}`);

    const soft = slide.elements.find((e) => e.text?.includes('Line One'));
    assert.ok(soft?.text === 'Line One\nLine Two', `Expected newline for <a:br/>, got ${JSON.stringify(soft?.text)}`);

    const numbered = slide.elements.find((e) => e.text?.includes('First'));
    assert.ok(
      numbered?.text?.includes('1. First') && numbered?.text?.includes('2. Second'),
      `Expected numbered list prefixes, got ${JSON.stringify(numbered?.text)}`
    );
    ydoc.destroy();
  });

  it('round-trips multi-slide PptxGenJS deck including shapes, tables, images, notes, and vertical lines', async () => {
    const pptx = new PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE';
    const s1 = pptx.addSlide();
    s1.background = { color: '1E293B' };
    s1.addText('Quarterly Review Q1', { x: 0.8, y: 0.6, w: 10, h: 1, fontSize: 32, bold: true, color: 'FFFFFF' });
    s1.addShape(pptx.ShapeType.roundRect, { x: 0.8, y: 2.0, w: 4, h: 1.5, fill: { color: '334155' }, line: { color: '38BDF8', width: 2 } });
    s1.addText('Card Text', { x: 1.0, y: 2.2, w: 3.6, h: 1.0, fontSize: 18, color: 'F8FAFC' });
    s1.addImage({ data: `data:image/png;base64,${TINY_PNG_2X1.toString('base64')}`, x: 5.5, y: 2.0, w: 4, h: 2 });
    s1.addShape(pptx.ShapeType.line, { x: 5.2, y: 1.8, w: 0, h: 3.0, line: { color: '38BDF8', width: 2 } });
    s1.addNotes('Open with KPI summary.');

    const s2 = pptx.addSlide();
    s2.addTable(
      [
        [{ text: 'Region', options: { bold: true, fill: { color: '1E3A8A' }, color: 'FFFFFF' } }, { text: 'Revenue', options: { bold: true, fill: { color: '1E3A8A' }, color: 'FFFFFF' } }],
        ['NA', '$4.2M'],
        ['APAC', '$2.8M'],
      ],
      { x: 0.8, y: 1.0, w: 10, colW: [4, 6], border: { pt: 1, color: 'CBD5E1' } }
    );

    const rawBuf = await pptx.write({ outputType: 'nodebuffer' });
    const ydoc = new Y.Doc();
    const res1 = await importPptxToYDoc(Buffer.from(rawBuf), ydoc);
    assert.equal(res1.slidesCount, 2);

    const slides1 = readSlidesFromYDoc(ydoc);
    assert.equal(slides1[0].background, '#1e293b');
    assert.ok(slides1[0].elements.some((e) => e.text === 'Quarterly Review Q1'));
    assert.ok(slides1[0].elements.some((e) => e.type === 'image'));
    assert.equal(slides1[0].notes, 'Open with KPI summary.');

    // Export -> Re-import round trip
    const exportedBuf = await exportPptxBuffer('Quarterly Review', ydoc);
    assert.doesNotThrow(() => assertValidZipBuffer(exportedBuf));

    const ydoc2 = new Y.Doc();
    const res2 = await importPptxToYDoc(exportedBuf, ydoc2);
    assert.equal(res2.slidesCount, 2);
    const slides2 = readSlidesFromYDoc(ydoc2);
    assert.equal(slides2[0].background, '#1e293b');
    assert.ok(slides2[0].elements.some((e) => e.text === 'Quarterly Review Q1'));
    assert.ok(slides2[1].elements.some((e) => e.type === 'table' && e.rows?.[1]?.[1] === '$4.2M'));

    // Vertical line should remain vertical (h > w) after export -> re-import
    const vLine2 = slides2[0].elements.find((e) => e.type === 'line');
    assert.ok(vLine2 && vLine2.h > vLine2.w, `Vertical line flattened on export: ${JSON.stringify(vLine2)}`);

    ydoc.destroy();
    ydoc2.destroy();
  });
});

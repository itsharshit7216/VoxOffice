import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import * as Y from 'yjs';
import { importPptxToYDoc } from '../dist/services/office.service.js';
import { readSlidesFromYDoc } from '../dist/services/templates.service.js';

async function buildPptx(files) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
    </Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
    </Relationships>`
  );
  for (const [name, content] of Object.entries(files)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('PPTX import to Yjs', () => {
  it('fits a 4:3 deck uniformly centered inside 1280x720 and resolves theme colors', async () => {
    const buffer = await buildPptx({
      'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>
          <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        </p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
        </Relationships>`,
      'ppt/theme/theme1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Custom">
          <a:themeElements>
            <a:clrScheme name="Custom">
              <a:dk1><a:srgbClr val="112233"/></a:dk1>
              <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
              <a:accent1><a:srgbClr val="0F766E"/></a:accent1>
            </a:clrScheme>
            <a:fontScheme name="Custom">
              <a:majorFont><a:latin typeface="Georgia"/></a:majorFont>
              <a:minorFont><a:latin typeface="Verdana"/></a:minorFont>
            </a:fontScheme>
          </a:themeElements>
        </a:theme>`,
      'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld>
            <p:spTree>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="2" name="BgBox"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr>
                  <a:xfrm><a:off x="0" y="0"/><a:ext cx="9144000" cy="6858000"/></a:xfrm>
                  <a:prstGeom prst="rect"/>
                  <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
                  <a:ln><a:noFill/></a:ln>
                </p:spPr>
              </p:sp>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="3" name="MixedText"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr>
                  <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="4572000" cy="1828800"/></a:xfrm>
                  <a:prstGeom prst="rect"/>
                </p:spPr>
                <p:txBody>
                  <a:bodyPr anchor="ctr"/>
                  <a:p>
                    <a:pPr algn="ctr"/>
                    <a:r><a:rPr b="1" sz="2400"><a:latin typeface="+mj-lt"/></a:rPr><a:t>Label: </a:t></a:r>
                    <a:r><a:rPr b="0" sz="2400"/><a:t>Body text</a:t></a:r>
                  </a:p>
                </p:txBody>
              </p:sp>
            </p:spTree>
          </p:cSld>
        </p:sld>`,
    });

    const ydoc = new Y.Doc();
    const res = await importPptxToYDoc(buffer, ydoc);
    assert.equal(res.slidesCount, 1);
    assert.ok(res.updateBytes.byteLength > 0);

    const slides = readSlidesFromYDoc(ydoc);
    assert.equal(slides.length, 1);
    const [bgBox, textBox] = slides[0].elements;

    // 4:3 scaled uniformly into 1280x720 occupies 960x720 centered at x=160
    assert.equal(bgBox.x, 160);
    assert.equal(bgBox.y, 0);
    assert.equal(bgBox.w, 960);
    assert.equal(bgBox.h, 720);
    assert.equal(bgBox.bgColor, '#0f766e');
    assert.equal(bgBox.borderColor, undefined);

    // Mixed bold + normal runs must NOT flatten whole textbox to bold
    assert.equal(textBox.fontWeight, 'normal');
    assert.equal(textBox.textAlign, 'center');
    assert.equal(textBox.verticalAlign, 'middle');
    assert.equal(textBox.fontFamily, 'Georgia');
    assert.equal(textBox.fontSize, 32); // 24pt * (96/72) = 32px
    assert.ok(textBox.x + textBox.w <= 1280 && textBox.y + textBox.h <= 720);

    // Peer sync via updateBytes works cleanly
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, res.updateBytes, 'remote');
    assert.equal(readSlidesFromYDoc(peerDoc).length, 1);
  });

  it('applies group transforms and preserves table column widths and cell styles', async () => {
    const buffer = await buildPptx({
      'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <p:sldSz cx="12192000" cy="6858000"/>
          <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        </p:presentation>`,
      'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
        </Relationships>`,
      'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
        <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
          <p:cSld>
            <p:spTree>
              <p:grpSp>
                <p:grpSpPr>
                  <a:xfrm>
                    <a:off x="6096000" y="3429000"/>
                    <a:ext cx="6096000" cy="3429000"/>
                    <a:chOff x="0" y="0"/>
                    <a:chExt cx="6096000" cy="3429000"/>
                  </a:xfrm>
                </p:grpSpPr>
                <p:sp>
                  <p:nvSpPr><p:cNvPr id="2" name="Child"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                  <p:spPr>
                    <a:xfrm><a:off x="0" y="0"/><a:ext cx="3048000" cy="1714500"/></a:xfrm>
                    <a:prstGeom prst="roundRect"/>
                    <a:solidFill><a:srgbClr val="E2E8F0"/></a:solidFill>
                  </p:spPr>
                  <p:txBody><a:bodyPr/><a:p><a:r><a:rPr b="1"/><a:t>Grouped</a:t></a:r></a:p></p:txBody>
                </p:sp>
              </p:grpSp>
              <p:graphicFrame>
                <p:xfrm><a:off x="0" y="0"/><a:ext cx="6096000" cy="2000000"/></p:xfrm>
                <a:graphic>
                  <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
                    <a:tbl>
                      <a:tblGrid>
                        <a:gridCol w="1000000"/>
                        <a:gridCol w="3000000"/>
                      </a:tblGrid>
                      <a:tr>
                        <a:tc>
                          <a:txBody><a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>Col1</a:t></a:r></a:p></a:txBody>
                          <a:tcPr><a:solidFill><a:srgbClr val="1E3A8A"/></a:solidFill></a:tcPr>
                        </a:tc>
                        <a:tc>
                          <a:txBody><a:p><a:r><a:rPr b="0"/><a:t>Col2</a:t></a:r></a:p></a:txBody>
                          <a:tcPr/>
                        </a:tc>
                      </a:tr>
                    </a:tbl>
                  </a:graphicData>
                </a:graphic>
              </p:graphicFrame>
            </p:spTree>
          </p:cSld>
        </p:sld>`,
    });

    const ydoc = new Y.Doc();
    await importPptxToYDoc(buffer, ydoc);
    const elements = readSlidesFromYDoc(ydoc)[0].elements;
    const grouped = elements.find((e) => e.type === 'callout');
    const table = elements.find((e) => e.type === 'table');
    assert.ok(grouped && table);

    // Group starts at (50%, 50%) -> (640, 360)
    assert.equal(grouped.x, 640);
    assert.equal(grouped.y, 360);
    assert.equal(grouped.w, 320);
    assert.equal(grouped.h, 180);
    assert.equal(grouped.fontWeight, 'bold');

    assert.equal(table.type, 'table');
    assert.deepEqual(table.tableColWidths, [25, 75]);
    assert.equal(table.tableCellStyles[0][0].bgColor, '#1e3a8a');
    assert.equal(table.tableCellStyles[0][0].color, '#ffffff');
    assert.equal(table.tableCellStyles[0][0].align, 'center');
    assert.equal(table.tableCellStyles[0][0].bold, true);
    assert.equal(table.tableCellStyles[0][1].bold, false);
  });
});

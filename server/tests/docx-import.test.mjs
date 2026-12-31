import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
} from 'docx';
import * as Y from 'yjs';
import { importDocxToYDoc } from '../dist/services/office.service.js';

describe('DOCX import to Yjs', () => {
  it('preserves forward inline run order, lists, and tables and emits syncable updateBytes', async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              heading: HeadingLevel.HEADING_1,
              children: [
                new TextRun({ text: 'Hello ', bold: true }),
                new TextRun({ text: 'Middle ', italics: true }),
                new TextRun({ text: 'World' }),
              ],
            }),
            new Paragraph({ text: 'First bullet', bullet: { level: 0 } }),
            new Paragraph({ text: 'Nested bullet', bullet: { level: 1 } }),
            new Paragraph({ text: 'Second bullet', bullet: { level: 0 } }),
            new Table({
              rows: [
                new TableRow({
                  children: [
                    new TableCell({ children: [new Paragraph('Col A')] }),
                    new TableCell({ children: [new Paragraph('Col B')] }),
                  ],
                }),
                new TableRow({
                  children: [
                    new TableCell({ children: [new Paragraph('Val 1')] }),
                    new TableCell({ children: [new Paragraph('Val 2')] }),
                  ],
                }),
              ],
            }),
          ],
        },
      ],
    });
    const buffer = await Packer.toBuffer(doc);

    const serverDoc = new Y.Doc();
    const peerDoc = new Y.Doc();
    const seed = new Y.XmlElement('paragraph');
    const seedTxt = new Y.XmlText();
    seedTxt.insert(0, 'Untitled Meeting');
    seed.insert(0, [seedTxt]);
    serverDoc.getXmlFragment('default').insert(0, [seed]);
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(serverDoc));

    const origErr = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args.join(' '));
    let res;
    try {
      res = await importDocxToYDoc(buffer, serverDoc);
    } finally {
      console.error = origErr;
    }

    assert.equal(errors.some((e) => e.includes('Invalid access')), false);
    assert.ok(res.blocksCount >= 3);
    assert.ok(res.updateBytes.byteLength > 0);

    const xml = serverDoc.getXmlFragment('default').toString();
    assert.equal(xml.includes('Untitled Meeting'), false);
    assert.ok(xml.indexOf('Hello ') < xml.indexOf('Middle '));
    assert.ok(xml.indexOf('Middle ') < xml.indexOf('World'));
    assert.ok(xml.includes('First bullet'));
    assert.ok(xml.includes('Nested bullet'));
    assert.ok(xml.includes('Second bullet'));
    assert.ok(xml.includes('Col A'));
    assert.ok(xml.includes('Val 2'));

    // Apply updateBytes twice (simulating HTTP response + WS delivery) — must stay identical
    Y.applyUpdate(peerDoc, res.updateBytes, 'remote');
    Y.applyUpdate(peerDoc, res.updateBytes, 'remote');
    assert.equal(peerDoc.getXmlFragment('default').toString(), xml);
  });

  it('does not leak bold/italic marks onto trailing plain text runs', async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Paragraph({
              children: [
                new TextRun({ text: 'Bold', bold: true }),
                new TextRun({ text: ' Plain ' }),
                new TextRun({ text: 'Italic', italics: true }),
                new TextRun({ text: ' End' }),
              ],
            }),
          ],
        },
      ],
    });
    const buffer = await Packer.toBuffer(doc);
    const ydoc = new Y.Doc();
    await importDocxToYDoc(buffer, ydoc);

    const p = ydoc.getXmlFragment('default').get(0);
    const txt = p.get(0);
    const delta = txt.toDelta();
    assert.deepEqual(delta, [
      { insert: 'Bold', attributes: { bold: {} } },
      { insert: ' Plain ' },
      { insert: 'Italic', attributes: { italic: {} } },
      { insert: ' End' },
    ]);
  });

  it('syncs self-contained updateBytes to fresh, lagging, and differently-seeded clients', async () => {
    const makeDoc = (text) =>
      Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ text })] }] }));

    const buf1 = await makeDoc('First import content');
    const buf2 = await makeDoc('Second import content');

    const instanceADoc = new Y.Doc();
    const seedA = new Y.XmlElement('paragraph');
    const seedATxt = new Y.XmlText();
    seedATxt.insert(0, 'Seed A');
    seedA.insert(0, [seedATxt]);
    instanceADoc.getXmlFragment('default').insert(0, [seedA]);

    const instanceBDoc = new Y.Doc();
    const seedB = new Y.XmlElement('paragraph');
    const seedBTxt = new Y.XmlText();
    seedBTxt.insert(0, 'Seed B');
    seedB.insert(0, [seedBTxt]);
    instanceBDoc.getXmlFragment('default').insert(0, [seedB]);

    const clientFromA = new Y.Doc();
    Y.applyUpdate(clientFromA, Y.encodeStateAsUpdate(instanceADoc));
    const freshClient = new Y.Doc();
    const laggingClient = new Y.Doc();
    Y.applyUpdate(laggingClient, Y.encodeStateAsUpdate(instanceBDoc));

    // Import #1 on Instance B
    const res1 = await importDocxToYDoc(buf1, instanceBDoc);
    // Client that synced from differently-seeded Instance A still receives imported content (no pendingStructs)
    Y.applyUpdate(clientFromA, res1.updateBytes, 'remote');
    assert.equal(clientFromA.store.pendingStructs, null);
    assert.ok(clientFromA.getXmlFragment('default').toString().includes('First import content'));

    // Fresh empty client receives import #1 directly
    Y.applyUpdate(freshClient, res1.updateBytes, 'remote');
    assert.equal(freshClient.store.pendingStructs, null);
    assert.equal(
      freshClient.getXmlFragment('default').toString(),
      instanceBDoc.getXmlFragment('default').toString()
    );

    // Import #2 on Instance B; lagging client missed import #1
    const res2 = await importDocxToYDoc(buf2, instanceBDoc);
    Y.applyUpdate(laggingClient, res2.updateBytes, 'remote');
    assert.equal(laggingClient.store.pendingStructs, null);
    assert.equal(
      laggingClient.getXmlFragment('default').toString(),
      instanceBDoc.getXmlFragment('default').toString()
    );
  });

  it('flattens nested tables cleanly instead of breaking table XML', async () => {
    const doc = new Document({
      sections: [
        {
          children: [
            new Table({
              rows: [
                new TableRow({
                  children: [
                    new TableCell({
                      children: [
                        new Table({
                          rows: [
                            new TableRow({
                              children: [
                                new TableCell({ children: [new Paragraph('Inner cell')] }),
                              ],
                            }),
                          ],
                        }),
                      ],
                    }),
                    new TableCell({ children: [new Paragraph('Right cell')] }),
                  ],
                }),
              ],
            }),
          ],
        },
      ],
    });
    const buffer = await Packer.toBuffer(doc);
    const ydoc = new Y.Doc();
    const res = await importDocxToYDoc(buffer, ydoc);
    const xml = ydoc.getXmlFragment('default').toString();

    assert.equal(res.blocksCount, 1);
    assert.ok(xml.includes('Inner cell'));
    assert.ok(xml.includes('Right cell'));
    assert.equal((xml.match(/<table[ >]/g) || []).length, 1);
  });

  it('rejects an empty docx without wiping existing document content', async () => {
    const doc = new Document({
      sections: [{ children: [new Paragraph({ text: '   ' })] }],
    });
    const buffer = await Packer.toBuffer(doc);
    const ydoc = new Y.Doc();
    const keep = new Y.XmlElement('paragraph');
    const keepTxt = new Y.XmlText();
    keepTxt.insert(0, 'Keep me');
    keep.insert(0, [keepTxt]);
    ydoc.getXmlFragment('default').insert(0, [keep]);

    await assert.rejects(() => importDocxToYDoc(buffer, ydoc), /No readable text or images/);
    assert.ok(ydoc.getXmlFragment('default').toString().includes('Keep me'));
  });
});

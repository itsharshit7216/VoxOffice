import * as Y from 'yjs';
import type { WorkspaceTab } from '../types/index.js';

function cloneXmlNode(node: unknown): Y.XmlElement | Y.XmlText | null {
  if (node instanceof Y.XmlText) {
    const copy = new Y.XmlText();
    const delta = node.toDelta() as Array<{
      insert: string | Record<string, unknown>;
      attributes?: Record<string, unknown>;
    }>;
    if (delta.length > 0) {
      copy.applyDelta(delta);
    }
    return copy;
  }

  if (node instanceof Y.XmlElement) {
    const copy = new Y.XmlElement(node.nodeName);
    const attrs = node.getAttributes();
    for (const [key, val] of Object.entries(attrs)) {
      if (val !== undefined) {
        copy.setAttribute(key, val as string);
      }
    }
    const children: Array<Y.XmlElement | Y.XmlText> = [];
    for (const child of node.toArray()) {
      const cloned = cloneXmlNode(child);
      if (cloned) children.push(cloned);
    }
    if (children.length > 0) {
      copy.insert(0, children);
    }
    return copy;
  }

  return null;
}

function cloneYValue(value: unknown): unknown {
  if (value instanceof Y.Map) {
    const copy = new Y.Map<unknown>();
    for (const [k, v] of value.entries()) {
      copy.set(k, cloneYValue(v));
    }
    return copy;
  }
  if (value instanceof Y.Array) {
    const copy = new Y.Array<unknown>();
    const items = value.toArray().map((item) => cloneYValue(item));
    if (items.length > 0) {
      copy.push(items);
    }
    return copy;
  }
  if (value && typeof value === 'object') {
    return JSON.parse(JSON.stringify(value));
  }
  return value;
}

/**
 * Reverts a live Yjs document to an exact previous binary snapshot inside a
 * single Yjs transaction so all connected clients converge immediately via CRDT
 * delete/insert operations (re-applying an old snapshot alone does not remove
 * newer CRDT ops).
 */
export function revertYDocToSnapshot(
  targetDoc: Y.Doc,
  workspace: WorkspaceTab,
  prevStateBytes: Uint8Array,
  origin = 'undo'
): void {
  const restored = new Y.Doc();
  try {
    Y.applyUpdate(restored, prevStateBytes);

    targetDoc.transact(() => {
      if (workspace === 'doc') {
        const dstFrag = targetDoc.getXmlFragment('default');
        const srcFrag = restored.getXmlFragment('default');
        if (dstFrag.length > 0) {
          dstFrag.delete(0, dstFrag.length);
        }
        const nodes: Array<Y.XmlElement | Y.XmlText> = [];
        for (const child of srcFrag.toArray()) {
          const cloned = cloneXmlNode(child);
          if (cloned) nodes.push(cloned);
        }
        if (nodes.length > 0) {
          dstFrag.insert(0, nodes);
        }
      } else {
        const dstOrder = targetDoc.getArray<string>('slideOrder');
        const srcOrder = restored.getArray<string>('slideOrder');
        const dstMap = targetDoc.getMap<unknown>('slidesMap');
        const srcMap = restored.getMap<unknown>('slidesMap');

        if (dstOrder.length > 0) {
          dstOrder.delete(0, dstOrder.length);
        }
        for (const existingKey of Array.from(dstMap.keys())) {
          dstMap.delete(existingKey);
        }
        for (const [key, val] of srcMap.entries()) {
          dstMap.set(key, cloneYValue(val));
        }
        const ids = srcOrder.toArray();
        if (ids.length > 0) {
          dstOrder.push(ids);
        }
      }
    }, origin);
  } finally {
    restored.destroy();
  }
}

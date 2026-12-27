import * as React from 'react';
import { cn } from './utils';

type AnyProps = Record<string, unknown>;

export function composeRefs<T>(...refs: Array<React.Ref<T> | undefined>): React.RefCallback<T> {
  return (node: T) => {
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === 'function') {
        ref(node);
      } else {
        (ref as React.MutableRefObject<T | null>).current = node;
      }
    }
  };
}

const EVENT_KEYS = [
  'onClick',
  'onMouseEnter',
  'onMouseLeave',
  'onFocus',
  'onBlur',
  'onKeyDown',
] as const;

export function mergeElementProps(baseProps: AnyProps, elementProps: AnyProps): AnyProps {
  const merged: AnyProps = { ...baseProps, ...elementProps };

  if (baseProps.className || elementProps.className) {
    merged.className = cn(
      baseProps.className as string | undefined,
      elementProps.className as string | undefined
    );
  }

  if (baseProps.style || elementProps.style) {
    merged.style = {
      ...(baseProps.style as React.CSSProperties | undefined),
      ...(elementProps.style as React.CSSProperties | undefined),
    };
  }

  for (const key of EVENT_KEYS) {
    const fnBase = baseProps[key] as ((e: unknown) => void) | undefined;
    const fnEl = elementProps[key] as ((e: unknown) => void) | undefined;
    if (fnBase && fnEl) {
      merged[key] = (e: unknown) => {
        fnEl(e);
        fnBase(e);
      };
    } else if (fnBase || fnEl) {
      merged[key] = fnEl || fnBase;
    }
  }

  return merged;
}

export function renderWithSlot(
  defaultTag: keyof JSX.IntrinsicElements,
  render: React.ReactElement | undefined,
  props: AnyProps,
  children?: React.ReactNode
): React.ReactElement {
  if (render && React.isValidElement(render)) {
    const elProps = (render.props ?? {}) as AnyProps;
    const elRef = (render as unknown as { ref?: React.Ref<unknown> }).ref;
    const propRef = props.ref as React.Ref<unknown> | undefined;
    const merged = mergeElementProps(props, elProps);
    if (elRef || propRef) {
      merged.ref = composeRefs(propRef, elRef);
    }
    const finalChildren =
      elProps.children !== undefined ? (elProps.children as React.ReactNode) : children;
    return React.cloneElement(render, merged, finalChildren);
  }

  return React.createElement(defaultTag, props, children);
}

'use client';

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]';
const stack: HTMLElement[] = [];

export function useModal(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    const node = ref.current;
    if (!open || !node) return;
    const opener = document.activeElement as HTMLElement | null;
    const focusable = () =>
      [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== node || !node.getClientRects().length || e.defaultPrevented) return;
      if (e.key === 'Escape') close.current();
      if (e.key !== 'Tab') return;
      const items = focusable();
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey ? i > 0 : i >= 0 && i < items.length - 1) return;
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0]?.focus();
    };
    stack.push(node);
    (node.querySelector<HTMLElement>('[data-autofocus]') ?? focusable()[0])?.focus();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      stack.splice(stack.indexOf(node), 1);
      if (document.activeElement === document.body || node.contains(document.activeElement)) opener?.focus();
    };
  }, [ref, open]);
}

import type { BrowserBounds } from '../shared/types';

type Rect = { x: number; y: number; width: number; height: number };
export function clipBrowserRect(slot: Rect, viewport: Rect, ancestors: { rect: Rect; x: boolean; y: boolean }[]): Rect {
  let left = Math.max(slot.x, viewport.x), top = Math.max(slot.y, viewport.y);
  let right = Math.min(slot.x + slot.width, viewport.x + viewport.width);
  let bottom = Math.min(slot.y + slot.height, viewport.y + viewport.height);
  for (const ancestor of ancestors) {
    if (ancestor.x) { left = Math.max(left, ancestor.rect.x); right = Math.min(right, ancestor.rect.x + ancestor.rect.width); }
    if (ancestor.y) { top = Math.max(top, ancestor.rect.y); bottom = Math.min(bottom, ancestor.rect.y + ancestor.rect.height); }
  }
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

export function browserBounds(element: HTMLElement, visible: boolean): BrowserBounds {
  const rect = element.getBoundingClientRect();
  const ancestors: { rect: Rect; x: boolean; y: boolean }[] = [];
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    const x = /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
    const y = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
    if (x || y) {
      const bounds = ancestor.getBoundingClientRect();
      ancestors.push({ x, y, rect: { x: bounds.x + ancestor.clientLeft, y: bounds.y + ancestor.clientTop, width: ancestor.clientWidth, height: ancestor.clientHeight } });
    }
  }
  const clip = clipBrowserRect(rect, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, ancestors);
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, clip, visible: visible && clip.width > 0 && clip.height > 0 };
}

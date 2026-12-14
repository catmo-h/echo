export type LearningShortcut = 'toggle' | 'replay' | 'previous' | 'next' | 'reveal';

const editableSelector = 'textarea,select,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"]';

export function learningShortcut(event: KeyboardEvent): LearningShortcut | null {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const space = event.code === 'Space' || event.key === ' ' || event.key === 'Spacebar';
  // composedPath also finds an editor hosted inside a shadow root.
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  if (path.some(target => {
    if (!(target instanceof Element)) return false;
    if ((target instanceof HTMLElement && target.isContentEditable) || target.closest(editableSelector)) return true;
    const input = target.closest('input');
    if (!input) return false;
    const type = (input.getAttribute('type') || 'text').toLowerCase();
    return !['range', 'button', 'submit', 'reset', 'checkbox', 'radio'].includes(type) || (type === 'range' && !space);
  })) return null;
  if (space) return 'toggle';
  const key = event.key.toLowerCase();
  return key === 'r' ? 'replay' : key === 'arrowleft' ? 'previous' : key === 'arrowright' ? 'next' : key === 't' ? 'reveal' : null;
}

export function consumeLearningShortcut(event: KeyboardEvent): LearningShortcut | null {
  const shortcut = learningShortcut(event);
  if (!shortcut) return null;
  event.preventDefault(); event.stopImmediatePropagation();
  // Consume repeat events too, so neither scrolling nor a focused button can
  // handle the held key after the first press has controlled playback.
  return event.repeat ? null : shortcut;
}

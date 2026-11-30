import { soundEffects } from './sound-effects.js?v=20261025-v115';

const shortcuts = new Map([
  ['ArrowLeft', 'previous'], ['j', 'previous'], ['ArrowRight', 'next'], ['k', 'next'],
  ['ArrowUp', 'first'], ['Home', 'first'], ['ArrowDown', 'latest'], ['End', 'latest'],
  ['[', 'prevKeyMoment'], [']', 'nextKeyMoment'],
  ['f', 'flip'], ['F', 'flip'], ['m', 'sound'], ['M', 'sound']
]);

export function boardShortcut(event, active = document.activeElement) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
      || active?.isContentEditable || active?.closest('input, textarea, select, [role="textbox"]')) return null;
  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown')
      && active?.closest('[role="listbox"], [role="menu"], [role="tablist"], [role="slider"]')) return null;
  if (event.shiftKey) {
    if (event.key === 'ArrowLeft') return 'prevKeyMoment';
    if (event.key === 'ArrowRight') return 'nextKeyMoment';
    return null;
  }
  if (['1', '2', '3'].includes(event.key)) return `candidate${event.key}`;
  if ((event.key === ' ' || event.code === 'Space') && !active?.closest('button, a, summary')) return 'play';
  return shortcuts.get(event.key) ?? null;
}

const wheelBindings = new WeakMap();

export function bindBoardWheel(element, onStep, canStep = () => true) {
  if (!element) return () => {};
  wheelBindings.get(element)?.();
  let accumulated = 0;
  let lastStepAt = 0;
  let lastWheelAt = 0;
  const handler = event => {
    if (event.ctrlKey || event.metaKey) return;
    const minDelta = event.deltaMode === 0 ? 4 : 0.01;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY) || Math.abs(event.deltaY) < minDelta) return;
    const direction = event.deltaY > 0 ? 1 : -1;
    if (!canStep(direction)) {
      accumulated = 0;
      return;
    }
    event.preventDefault();
    const now = performance.now();
    if (now - lastWheelAt > 260) accumulated = 0;
    lastWheelAt = now;
    accumulated += event.deltaY;
    const threshold = event.deltaMode === 0 ? 28 : 1;
    if (Math.abs(accumulated) < threshold || now - lastStepAt < 140) return;
    accumulated = 0;
    lastStepAt = now;
    onStep(direction);
  };
  element.addEventListener('wheel', handler, { passive: false });
  const unbind = () => {
    element.removeEventListener('wheel', handler);
    if (wheelBindings.get(element) === unbind) wheelBindings.delete(element);
  };
  wheelBindings.set(element, unbind);
  return unbind;
}

export function playNavigationSound(previous, next, san) {
  if (next > previous && san) soundEffects.playSoundForMove(san);
  else if (next < previous) soundEffects.playMove(next ? 0.4 : 0.3);
}

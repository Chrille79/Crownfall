import type { RTSCameraController } from './rtsCamera';

/** Fingers and pens go through the touch controls. Mice and trackpads, also on an iPad, do not. */
export const isTouch = (e: PointerEvent): boolean => e.pointerType === 'touch' || e.pointerType === 'pen';

/** Main input is a finger, as on phones and tablets. */
export const isTouchDevice = (): boolean => window.matchMedia('(pointer: coarse)').matches;

export interface ScreenBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface TouchHandlers {
  /** `at` is when it happened, in milliseconds. */
  onTap: (x: number, y: number, at: number) => void;
  /** A finger held still and then lifted. */
  onHold: (x: number, y: number) => void;
  /** Whether holding means something now; otherwise it is a slow tap. */
  canHold: () => boolean;
  /** Whether a drag draws a selection box at once, without holding first. */
  isBoxMode: () => boolean;
  /** The box while it is drawn, or null when it goes away. */
  onBoxChange: (box: ScreenBox | null) => void;
  onBoxSelect: (box: ScreenBox) => void;
  /** Where on the screen something is that a finger can drag along, if anywhere. */
  getDraggable: () => { x: number; y: number } | null;
  onDragTo: (x: number, y: number) => void;
}

const DRAG_START_PX = 9;
const HOLD_MS = 380;
const GRAB_RADIUS_PX = 70;
/** Two fingers have to move this far before it is clear if they pinch, twist or tilt. */
const TWO_FINGER_START_PX = 14;
/** Pinching always twists a little, so the view turns only after this much. */
const TWIST_START = 0.16;
const TILT_PER_PX = 0.0052;

type Mode = 'none' | 'pending' | 'hold' | 'pan' | 'box' | 'drag' | 'two' | 'pinch' | 'tilt';

interface Finger {
  x: number;
  y: number;
}

/**
 * One finger: tap, drag to move the camera, hold and drag to select many.
 * Two fingers: pinch to zoom, twist to turn, both up or down to tilt.
 */
export function createTouchControls(canvas: HTMLElement, camera: RTSCameraController, handlers: TouchHandlers): void {
  const fingers = new Map<number, Finger>(); // At most two; more are ignored
  let mode: Mode = 'none';
  let holdTimer = 0;
  let downAt = 0;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let grabX = 0;
  let grabY = 0;
  let last = { x: 0, y: 0, spread: 1, angle: 0 };
  let start = last;
  let twist = 0;

  const setMode = (next: Mode) => {
    window.clearTimeout(holdTimer);
    if (mode === 'box' || mode === 'hold') handlers.onBoxChange(null);
    mode = next;
  };

  const boxTo = (x: number, y: number): ScreenBox => ({
    minX: Math.min(downX, x),
    minY: Math.min(downY, y),
    maxX: Math.max(downX, x),
    maxY: Math.max(downY, y),
  });

  const readTwoFingers = () => {
    const [a, b] = [...fingers.values()];
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      spread: Math.max(20, Math.hypot(b.x - a.x, b.y - a.y)),
      angle: Math.atan2(b.y - a.y, b.x - a.x),
    };
  };

  const onTwoFingersMove = () => {
    const now = readTwoFingers();
    if (mode === 'two') {
      const pinched = Math.abs(now.spread - start.spread);
      const turned = Math.abs(shortestAngle(now.angle - start.angle)) * now.spread * 0.5;
      const moved = Math.hypot(now.x - start.x, now.y - start.y);
      if (Math.max(pinched, turned, moved) < TWO_FINGER_START_PX) return;
      const isTilt = Math.abs(now.y - start.y) > Math.max(pinched, turned, Math.abs(now.x - start.x));
      setMode(isTilt ? 'tilt' : 'pinch');
      last = now;
      return;
    }
    if (mode === 'tilt') {
      camera.turnBy(0, (now.y - last.y) * TILT_PER_PX);
    } else {
      camera.zoomBy(last.spread / now.spread);
      camera.panByPixels(now.x - last.x, now.y - last.y);
      const turn = shortestAngle(now.angle - last.angle);
      if (Math.abs(twist) > TWIST_START) camera.turnBy(turn, 0);
      twist += turn;
    }
    last = now;
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (!isTouch(e) || fingers.size >= 2) return;
    canvas.setPointerCapture(e.pointerId); // Keeps the drag when the finger passes over a panel
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      setMode('two');
      start = last = readTwoFingers();
      twist = 0;
      return;
    }
    setMode('pending');
    downX = lastX = e.clientX;
    downY = lastY = e.clientY;
    downAt = e.timeStamp;
    if (!handlers.canHold()) return;
    holdTimer = window.setTimeout(() => {
      setMode('hold');
      // A small square under the finger shows that the hold was noticed
      handlers.onBoxChange({ minX: downX - 34, minY: downY - 34, maxX: downX + 34, maxY: downY + 34 });
    }, HOLD_MS);
  });

  canvas.addEventListener('pointermove', (e) => {
    const finger = fingers.get(e.pointerId);
    if (!finger) return;
    finger.x = e.clientX;
    finger.y = e.clientY;
    if (fingers.size === 2) {
      onTwoFingersMove();
      return;
    }

    if (mode === 'pending' || mode === 'hold') {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) <= DRAG_START_PX) return;
      const target = handlers.getDraggable();
      // When the game stutters, the timer can come after the finger has moved on
      const held = mode === 'hold' || (handlers.canHold() && e.timeStamp - downAt >= HOLD_MS);
      if (held || handlers.isBoxMode()) {
        setMode('box');
      } else if (target && Math.hypot(target.x - downX, target.y - downY) < GRAB_RADIUS_PX) {
        setMode('drag');
        grabX = target.x - downX;
        grabY = target.y - downY;
      } else {
        setMode('pan');
      }
      lastX = e.clientX;
      lastY = e.clientY;
    }
    if (mode === 'pan') camera.panByPixels(e.clientX - lastX, e.clientY - lastY);
    else if (mode === 'box') handlers.onBoxChange(boxTo(e.clientX, e.clientY));
    else if (mode === 'drag') handlers.onDragTo(e.clientX + grabX, e.clientY + grabY);
    lastX = e.clientX;
    lastY = e.clientY;
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!fingers.delete(e.pointerId)) return;
    if (fingers.size === 1) {
      // The finger that is left goes on moving the camera
      const [left] = fingers.values();
      setMode('pan');
      lastX = left.x;
      lastY = left.y;
      return;
    }
    const ended = mode;
    setMode('none');
    if (ended === 'pending') handlers.onTap(e.clientX, e.clientY, e.timeStamp);
    else if (ended === 'hold') handlers.onHold(e.clientX, e.clientY);
    else if (ended === 'box') handlers.onBoxSelect(boxTo(e.clientX, e.clientY));
  });

  // The system took over, for a notification or a swipe between apps
  canvas.addEventListener('pointercancel', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.clear();
    setMode('none');
  });
}

function shortestAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

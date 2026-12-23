import * as THREE from 'three';
import { WATER_Y } from '../world/mapData';
import type { MapCameraPreset, WorldMapData } from '../world/worldMap';
import { isTouch } from './touchControls';

export interface RTSCameraController {
  configureForMap: (map: WorldMapData) => void;
  focusPreset: (presetId: string) => void;
  focusPoint: (x: number, y: number, z: number, distance?: number, yaw?: number, pitch?: number) => void;
  panToWorld: (x: number, z: number) => void;
  /** Moves the ground along with a finger, so many screen pixels. */
  panByPixels: (dx: number, dy: number) => void;
  /** Above 1 moves away. */
  zoomBy: (factor: number) => void;
  turnBy: (yaw: number, pitch: number) => void;
  getTarget: () => THREE.Vector3;
  getDistance: () => number;
  getYaw: () => number;
  /** Turns the view slowly by itself, as a backdrop for the menu. */
  drift: (yaw: number) => void;
  /** Whether the keyboard moves the camera. */
  setKeysEnabled: (enabled: boolean) => void;
  update: (dt: number) => void;
  dispose: () => void;
}

export function createRTSCamera(
  camera: THREE.PerspectiveCamera,
  domElement: HTMLElement,
  canLeftPan?: () => boolean,
  suppressKeyA?: () => boolean
): RTSCameraController {
  let activePresets: MapCameraPreset[] = [];
  let panBound = { x: 54, z: 54 };
  let maxDist = 94;
  let sampleHeight = (_x: number, _z: number) => 2.0;

  const desiredTarget = new THREE.Vector3(0, 3, 0);
  const currentTarget = desiredTarget.clone();

  let desiredDistance = 76;
  let currentDistance = 76;

  let desiredYaw = 0.34;
  let currentYaw = 0.34;

  let desiredPitch = 0.76;
  let currentPitch = 0.76;

  const MIN_DIST = 10;
  const MIN_PITCH = 0.32;
  const MAX_PITCH = 1.24;

  const keys = new Set<string>();
  let keysEnabled = true;
  let dragMode: 'none' | 'pending_left_pan' | 'pan' | 'orbit' = 'none';
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;

  const forwardVec = new THREE.Vector3();
  const rightVec = new THREE.Vector3();

  const clampState = () => {
    desiredTarget.x = Math.max(-panBound.x, Math.min(panBound.x, desiredTarget.x));
    desiredTarget.z = Math.max(-panBound.z, Math.min(panBound.z, desiredTarget.z));
    desiredDistance = Math.max(MIN_DIST, Math.min(maxDist, desiredDistance));
    desiredPitch = Math.max(MIN_PITCH, Math.min(MAX_PITCH, desiredPitch));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (!keysEnabled || (e.code === 'KeyA' && suppressKeyA?.())) return;
    keys.add(e.code);
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (isTouch(e)) return;
    // Left-drag (without Ctrl) pans camera; Ctrl+Left-drag draws the selection box; Middle-drag pans; Right-drag orbits!
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && (!canLeftPan || canLeftPan())) {
      dragMode = 'pending_left_pan';
    } else if (e.button === 1) {
      dragMode = 'pan';
      domElement.style.cursor = 'grabbing';
    } else if (e.button === 2) {
      dragMode = 'orbit';
    } else {
      return;
    }
    downX = e.clientX;
    downY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;
    domElement.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (dragMode === 'none' || isTouch(e)) return;
    if (dragMode === 'pending_left_pan') {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) <= 5) return;
      dragMode = 'pan';
      lastX = e.clientX;
      lastY = e.clientY;
      domElement.style.cursor = 'grabbing';
      return;
    }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;

    if (dragMode === 'pan') {
      const panScale = currentDistance * 0.00145;
      forwardVec.set(-Math.sin(currentYaw), 0, -Math.cos(currentYaw)).normalize();
      rightVec.set(Math.cos(currentYaw), 0, -Math.sin(currentYaw)).normalize();
      desiredTarget.addScaledVector(rightVec, -dx * panScale);
      desiredTarget.addScaledVector(forwardVec, dy * panScale);
      clampState();
    } else if (dragMode === 'orbit') {
      desiredYaw -= dx * 0.0062;
      desiredPitch += dy * 0.0052;
      clampState();
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    if (isTouch(e)) return;
    if (dragMode === 'pan') domElement.style.cursor = '';
    dragMode = 'none';
    if (domElement.hasPointerCapture(e.pointerId)) {
      domElement.releasePointerCapture(e.pointerId);
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const zoomStep = e.deltaY * 0.0011 * desiredDistance;
    desiredDistance += zoomStep;
    clampState();
  };

  const onContextMenu = (e: MouseEvent) => e.preventDefault();

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  domElement.addEventListener('pointerdown', onPointerDown);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('pointercancel', onPointerUp);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('contextmenu', onContextMenu);

  const applyCameraTransform = () => {
    const cosPitch = Math.cos(currentPitch);
    const offsetX = Math.sin(currentYaw) * cosPitch * currentDistance;
    const offsetY = Math.sin(currentPitch) * currentDistance;
    const offsetZ = Math.cos(currentYaw) * cosPitch * currentDistance;

    camera.position.set(
      currentTarget.x + offsetX,
      currentTarget.y + offsetY,
      currentTarget.z + offsetZ
    );
    camera.lookAt(currentTarget);
  };

  const snapToPreset = (preset: MapCameraPreset) => {
    desiredTarget.set(...preset.target);
    currentTarget.copy(desiredTarget);
    desiredDistance = preset.distance;
    currentDistance = preset.distance;
    desiredYaw = preset.yaw;
    currentYaw = preset.yaw;
    desiredPitch = preset.pitch;
    currentPitch = preset.pitch;
    clampState();
    applyCameraTransform();
  };

  return {
    configureForMap(map: WorldMapData) {
      activePresets = map.cameraPresets;
      panBound = {
        x: Math.max(...map.outline.map(([x]) => x)) - 8,
        z: Math.max(...map.outline.map(([, z]) => z)) - 8,
      };
      maxDist = map.maxCameraDist;
      sampleHeight = map.getTerrainHeight;
      const def = activePresets.find((p) => p.id === map.defaultCameraId) ?? activePresets[0];
      if (def) snapToPreset(def);
    },

    focusPreset(presetId: string) {
      const p = activePresets.find((item) => item.id === presetId);
      if (!p) return;
      desiredTarget.set(...p.target);
      desiredDistance = p.distance;
      const diff = ((p.yaw - desiredYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      desiredYaw += diff < -Math.PI ? diff + Math.PI * 2 : diff;
      desiredPitch = p.pitch;
      clampState();
    },

    focusPoint(x: number, y: number, z: number, distance = 15, yaw = 0.55, pitch = 0.44) {
      desiredTarget.set(x, y, z);
      desiredDistance = distance;
      const diff = ((yaw - desiredYaw + Math.PI) % (Math.PI * 2)) - Math.PI;
      desiredYaw += diff < -Math.PI ? diff + Math.PI * 2 : diff;
      desiredPitch = pitch;
      clampState();
    },

    panToWorld(x: number, z: number) {
      desiredTarget.x = x;
      desiredTarget.z = z;
      clampState();
    },

    panByPixels(dx: number, dy: number) {
      const perPixel = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * currentDistance) / window.innerHeight;
      const beforeX = desiredTarget.x;
      const beforeZ = desiredTarget.z;
      forwardVec.set(-Math.sin(currentYaw), 0, -Math.cos(currentYaw));
      rightVec.set(Math.cos(currentYaw), 0, -Math.sin(currentYaw));
      desiredTarget.addScaledVector(rightVec, -dx * perPixel);
      // The ground is seen at an angle, so a pixel upwards is further than one sideways
      desiredTarget.addScaledVector(forwardVec, (dy * perPixel) / Math.max(0.5, Math.sin(currentPitch)));
      clampState();
      // At once, without the usual smoothing: the ground has to stay under the finger
      currentTarget.x += desiredTarget.x - beforeX;
      currentTarget.z += desiredTarget.z - beforeZ;
    },

    zoomBy(factor: number) {
      desiredDistance *= factor;
      clampState();
    },

    turnBy(yaw: number, pitch: number) {
      desiredYaw += yaw;
      desiredPitch += pitch;
      clampState();
    },

    getTarget() {
      return currentTarget;
    },

    getDistance() {
      return currentDistance;
    },

    getYaw() {
      return currentYaw;
    },

    drift(yaw: number) {
      desiredYaw += yaw;
    },

    setKeysEnabled(enabled: boolean) {
      keysEnabled = enabled;
      keys.clear();
    },

    update(dt: number) {
      const panSpeed = (20 + currentDistance * 0.55) * dt;
      forwardVec.set(-Math.sin(currentYaw), 0, -Math.cos(currentYaw)).normalize();
      rightVec.set(Math.cos(currentYaw), 0, -Math.sin(currentYaw)).normalize();

      if (keys.has('KeyW') || keys.has('ArrowUp')) desiredTarget.addScaledVector(forwardVec, panSpeed);
      if (keys.has('KeyS') || keys.has('ArrowDown')) desiredTarget.addScaledVector(forwardVec, -panSpeed);
      if (keys.has('KeyD') || keys.has('ArrowRight')) desiredTarget.addScaledVector(rightVec, panSpeed);
      if (keys.has('KeyA') || keys.has('ArrowLeft')) desiredTarget.addScaledVector(rightVec, -panSpeed);
      if (keys.has('KeyQ')) desiredYaw -= 1.35 * dt;
      if (keys.has('KeyE')) desiredYaw += 1.35 * dt;

      clampState();

      const groundH = Math.max(WATER_Y + 0.4, sampleHeight(desiredTarget.x, desiredTarget.z));
      desiredTarget.y = groundH * 0.72 + 1.2;

      const smooth = 1 - Math.exp(-dt * 8.5);
      currentTarget.lerp(desiredTarget, smooth);
      currentDistance += (desiredDistance - currentDistance) * smooth;
      currentYaw += (desiredYaw - currentYaw) * smooth;
      currentPitch += (desiredPitch - currentPitch) * smooth;

      applyCameraTransform();
    },

    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      domElement.removeEventListener('pointerdown', onPointerDown);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', onPointerUp);
      domElement.removeEventListener('pointercancel', onPointerUp);
      domElement.removeEventListener('wheel', onWheel);
      domElement.removeEventListener('contextmenu', onContextMenu);
    },
  };
}

export type SoundEvent =
  | 'chop'
  | 'treeCreak'
  | 'treeThud'
  | 'mine'
  | 'hammer'
  | 'dropoffWood'
  | 'dropoffStone'
  | 'dropoffGold'
  | 'meleeSwing'
  | 'meleeHit'
  | 'bowShoot'
  | 'arrowHit'
  | 'catapultFire'
  | 'siegeHit'
  | 'buildingDestroyed'
  | 'heal'
  | 'unitDeath'
  | 'buildPlace'
  | 'buildDone'
  | 'trainUnit'
  | 'uiClick'
  | 'selectUnit'
  | 'orderMove'
  | 'orderAttack'
  | 'victory';

interface SoundSpec {
  files: string[];
  volume: number;
  pitchMin: number;
  pitchMax: number;
  cooldownMs: number;
  maxDist?: number;
}

const SOUND_SPECS: Record<SoundEvent, SoundSpec> = {
  chop: {
    files: [
      'assets/audio/kenney/chop.ogg',
      'assets/audio/kenney/impactWood_medium_000.ogg',
      'assets/audio/kenney/impactWood_medium_001.ogg',
      'assets/audio/kenney/impactWood_medium_002.ogg',
      'assets/audio/kenney/impactWood_medium_003.ogg',
    ],
    volume: 0.52,
    pitchMin: 0.9,
    pitchMax: 1.12,
    cooldownMs: 130,
    maxDist: 75,
  },
  treeCreak: {
    files: [
      'assets/audio/kenney/creak1.ogg',
      'assets/audio/kenney/creak2.ogg',
      'assets/audio/kenney/creak3.ogg',
    ],
    volume: 0.45,
    pitchMin: 0.85,
    pitchMax: 1.05,
    cooldownMs: 220,
    maxDist: 80,
  },
  treeThud: {
    files: [
      'assets/audio/kenney/impactWood_heavy_000.ogg',
      'assets/audio/kenney/impactWood_heavy_001.ogg',
      'assets/audio/kenney/impactWood_heavy_002.ogg',
      'assets/audio/kenney/impactWood_heavy_003.ogg',
    ],
    volume: 0.62,
    pitchMin: 0.8,
    pitchMax: 0.96,
    cooldownMs: 220,
    maxDist: 85,
  },
  mine: {
    files: [
      'assets/audio/kenney/impactMining_000.ogg',
      'assets/audio/kenney/impactMining_001.ogg',
      'assets/audio/kenney/impactMining_002.ogg',
      'assets/audio/kenney/impactMining_003.ogg',
      'assets/audio/kenney/impactMining_004.ogg',
    ],
    volume: 0.5,
    pitchMin: 0.92,
    pitchMax: 1.12,
    cooldownMs: 140,
    maxDist: 75,
  },
  hammer: {
    files: [
      'assets/audio/kenney/impactPlank_medium_000.ogg',
      'assets/audio/kenney/impactPlank_medium_001.ogg',
      'assets/audio/kenney/impactPlank_medium_002.ogg',
      'assets/audio/kenney/impactPlank_medium_003.ogg',
      'assets/audio/kenney/impactPlank_medium_004.ogg',
    ],
    volume: 0.52,
    pitchMin: 0.9,
    pitchMax: 1.14,
    cooldownMs: 140,
    maxDist: 80,
  },
  dropoffWood: {
    files: [
      'assets/audio/kenney/impactWood_light_000.ogg',
      'assets/audio/kenney/impactWood_light_001.ogg',
      'assets/audio/kenney/impactWood_light_002.ogg',
    ],
    volume: 0.45,
    pitchMin: 0.95,
    pitchMax: 1.1,
    cooldownMs: 110,
    maxDist: 85,
  },
  dropoffStone: {
    files: [
      'assets/audio/kenney/impactPlate_light_000.ogg',
      'assets/audio/kenney/impactPlate_light_001.ogg',
      'assets/audio/kenney/impactPlate_light_002.ogg',
    ],
    volume: 0.42,
    pitchMin: 0.92,
    pitchMax: 1.08,
    cooldownMs: 110,
    maxDist: 85,
  },
  dropoffGold: {
    files: [
      'assets/audio/kenney/handleCoins.ogg',
      'assets/audio/kenney/handleCoins2.ogg',
    ],
    volume: 0.5,
    pitchMin: 0.96,
    pitchMax: 1.08,
    cooldownMs: 120,
    maxDist: 90,
  },
  meleeSwing: {
    files: [
      'assets/audio/crownfall/swing-1.ogg',
      'assets/audio/crownfall/swing-2.ogg',
      'assets/audio/crownfall/swing-3.ogg',
      'assets/audio/crownfall/swing-4.ogg',
    ],
    volume: 0.34,
    pitchMin: 0.94,
    pitchMax: 1.16,
    cooldownMs: 90,
    maxDist: 85,
  },
  meleeHit: {
    files: [
      'assets/audio/kenney/impactMetal_medium_000.ogg',
      'assets/audio/kenney/impactMetal_medium_001.ogg',
      'assets/audio/kenney/impactMetal_medium_002.ogg',
      'assets/audio/kenney/impactMetal_medium_003.ogg',
      'assets/audio/kenney/knifeSlice.ogg',
      'assets/audio/kenney/knifeSlice2.ogg',
    ],
    volume: 0.5,
    pitchMin: 0.9,
    pitchMax: 1.12,
    cooldownMs: 80,
    maxDist: 85,
  },
  bowShoot: {
    files: [
      'assets/audio/crownfall/bow-1.ogg',
      'assets/audio/crownfall/bow-2.ogg',
      'assets/audio/crownfall/bow-3.ogg',
    ],
    volume: 0.32,
    pitchMin: 0.94,
    pitchMax: 1.08,
    cooldownMs: 75,
    maxDist: 90,
  },
  catapultFire: {
    files: ['assets/audio/kenney/impactWood_heavy_001.ogg', 'assets/audio/kenney/impactWood_heavy_003.ogg'],
    volume: 0.5,
    pitchMin: 0.62,
    pitchMax: 0.74,
    cooldownMs: 90,
    maxDist: 100,
  },
  arrowHit: {
    files: [
      'assets/audio/kenney/impactWood_medium_000.ogg',
      'assets/audio/kenney/impactWood_medium_001.ogg',
      'assets/audio/kenney/impactWood_medium_002.ogg',
      'assets/audio/kenney/impactWood_medium_003.ogg',
      'assets/audio/kenney/impactWood_medium_004.ogg',
    ],
    volume: 0.54,
    pitchMin: 1.3,
    pitchMax: 1.6,
    cooldownMs: 65,
    maxDist: 95,
  },
  heal: {
    files: ['assets/audio/kenney/impactBell_heavy_000.ogg', 'assets/audio/kenney/impactBell_heavy_001.ogg'],
    volume: 0.12,
    pitchMin: 1.9,
    pitchMax: 2.2,
    cooldownMs: 900,
    maxDist: 60,
  },
  siegeHit: {
    files: [
      'assets/audio/kenney/impactWood_heavy_000.ogg',
      'assets/audio/kenney/impactWood_heavy_004.ogg',
      'assets/audio/kenney/impactPlate_heavy_000.ogg',
      'assets/audio/kenney/impactPlate_heavy_001.ogg',
    ],
    volume: 0.58,
    pitchMin: 0.84,
    pitchMax: 1.04,
    cooldownMs: 95,
    maxDist: 95,
  },
  buildingDestroyed: {
    files: [
      'assets/audio/kenney/impactMetal_heavy_000.ogg',
      'assets/audio/kenney/impactMetal_heavy_001.ogg',
      'assets/audio/kenney/impactPlate_heavy_002.ogg',
    ],
    volume: 0.78,
    pitchMin: 0.76,
    pitchMax: 0.92,
    cooldownMs: 180,
    maxDist: 140,
  },
  unitDeath: {
    files: [
      'assets/audio/kenney/impactPunch_heavy_000.ogg',
      'assets/audio/kenney/impactPunch_heavy_001.ogg',
      'assets/audio/kenney/impactPunch_heavy_002.ogg',
    ],
    volume: 0.52,
    pitchMin: 0.82,
    pitchMax: 0.98,
    cooldownMs: 95,
    maxDist: 95,
  },
  buildPlace: {
    files: [
      'assets/audio/kenney/impactWood_medium_000.ogg',
      'assets/audio/kenney/impactWood_medium_004.ogg',
    ],
    volume: 0.55,
    pitchMin: 0.94,
    pitchMax: 1.06,
    cooldownMs: 60,
  },
  buildDone: {
    files: [
      'assets/audio/kenney/doorOpen_1.ogg',
      'assets/audio/kenney/doorOpen_2.ogg',
    ],
    volume: 0.62,
    pitchMin: 0.96,
    pitchMax: 1.06,
    cooldownMs: 140,
  },
  trainUnit: {
    files: [
      'assets/audio/kenney/handleCoins.ogg',
      'assets/audio/kenney/handleCoins2.ogg',
    ],
    volume: 0.45,
    pitchMin: 1.02,
    pitchMax: 1.12,
    cooldownMs: 70,
  },
  uiClick: {
    files: ['assets/audio/kenney/metalClick.ogg'],
    volume: 0.3,
    pitchMin: 0.96,
    pitchMax: 1.06,
    cooldownMs: 35,
  },
  selectUnit: {
    files: [
      'assets/audio/kenney/metalLatch.ogg',
      'assets/audio/kenney/drawKnife1.ogg',
    ],
    volume: 0.34,
    pitchMin: 0.95,
    pitchMax: 1.08,
    cooldownMs: 70,
  },
  orderMove: {
    files: [
      'assets/audio/kenney/bookPlace1.ogg',
      'assets/audio/kenney/bookPlace2.ogg',
      'assets/audio/kenney/bookPlace3.ogg',
    ],
    volume: 0.38,
    pitchMin: 0.96,
    pitchMax: 1.08,
    cooldownMs: 65,
  },
  orderAttack: {
    files: [
      'assets/audio/kenney/drawKnife1.ogg',
      'assets/audio/kenney/drawKnife2.ogg',
      'assets/audio/kenney/drawKnife3.ogg',
    ],
    volume: 0.44,
    pitchMin: 0.92,
    pitchMax: 1.06,
    cooldownMs: 70,
  },
  victory: {
    files: [
      'assets/audio/kenney/impactBell_heavy_000.ogg',
      'assets/audio/kenney/impactBell_heavy_001.ogg',
    ],
    volume: 0.78,
    pitchMin: 0.94,
    pitchMax: 1.02,
    cooldownMs: 400,
  },
};

class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rawCache = new Map<string, ArrayBuffer>();
  private bufferCache = new Map<string, AudioBuffer>();
  private lastPlayed = new Map<SoundEvent, number>();
  private enabled = true;
  private masterVolume = 0.65;
  private listenerX = 0;
  private listenerZ = 0;
  private cameraDist = 45;
  private preloadStarted = false;
  private totalFiles = 0;
  private fetchedFiles = 0;

  constructor() {
    const unlock = () => {
      this.ensureContext();
      this.resume();
      this.decodePendingBuffers();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('pointerup', unlock, { passive: true }); // A finger counts only when it is lifted
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.resume();
    });
    window.addEventListener('keydown', unlock, { passive: true });
  }

  /** The browser stops the sound at first, and iOS also after a phone call or another app ("interrupted"). */
  private resume(): void {
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.enabled ? this.masterVolume : 0;
    this.masterGain.connect(this.ctx.destination);
    return this.ctx;
  }

  private decodePendingBuffers(): void {
    if (!this.ctx) return;
    for (const [url, raw] of this.rawCache.entries()) {
      if (this.bufferCache.has(url)) continue;
      // Copy ArrayBuffer because decodeAudioData detaches it
      const copy = raw.slice(0);
      this.ctx
        .decodeAudioData(copy)
        .then((decoded) => {
          this.bufferCache.set(url, decoded);
        })
        .catch(() => {
          // Ignore individual decode failure cleanly
        });
    }
  }

  preload(): void {
    if (this.preloadStarted) return;
    this.preloadStarted = true;

    const uniqueUrls = new Set<string>();
    for (const spec of Object.values(SOUND_SPECS)) {
      for (const f of spec.files) uniqueUrls.add(f);
    }
    this.totalFiles = uniqueUrls.size;

    for (const url of uniqueUrls) {
      fetch(url)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.arrayBuffer();
        })
        .then((buf) => {
          this.rawCache.set(url, buf);
          this.fetchedFiles++;
          if (this.ctx) {
            this.ctx
              .decodeAudioData(buf.slice(0))
              .then((decoded) => {
                this.bufferCache.set(url, decoded);
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    }
  }

  setListenerPosition(x: number, z: number, cameraDist: number): void {
    this.listenerX = x;
    this.listenerZ = z;
    this.cameraDist = cameraDist;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? this.masterVolume : 0, this.ctx.currentTime, 0.02);
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && this.enabled) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.02);
    }
  }

  getStats(): { fetched: number; decoded: number; total: number; enabled: boolean } {
    return {
      fetched: this.fetchedFiles,
      decoded: this.bufferCache.size,
      total: this.totalFiles,
      enabled: this.enabled,
    };
  }

  playUI(event: SoundEvent, volumeMult = 1.0): void {
    this.playInternal(event, volumeMult, 0);
  }

  playAt(event: SoundEvent, wx: number, wz: number, volumeMult = 1.0): void {
    const spec = SOUND_SPECS[event];
    const maxDist = (spec.maxDist ?? 80) + Math.max(0, this.cameraDist - 40) * 0.45;
    const dx = wx - this.listenerX;
    const dz = wz - this.listenerZ;
    const dist = Math.hypot(dx, dz);
    if (dist > maxDist) return;

    const fullDist = 20;
    const atten = dist <= fullDist ? 1.0 : Math.pow(1.0 - (dist - fullDist) / (maxDist - fullDist), 1.65);
    if (atten < 0.03) return;

    const pan = Math.max(-0.7, Math.min(0.7, dx / (maxDist * 0.75)));
    this.playInternal(event, volumeMult * atten, pan);
  }

  private playInternal(event: SoundEvent, volumeMult: number, pan: number): void {
    if (!this.enabled) return;
    if (!this.ctx || this.ctx.state !== 'running' || !this.masterGain) return;

    const spec = SOUND_SPECS[event];
    const now = performance.now();
    const prev = this.lastPlayed.get(event) ?? 0;
    if (now - prev < spec.cooldownMs) return;

    // Pick a decoded buffer from this event's file list
    const ready: AudioBuffer[] = [];
    for (const f of spec.files) {
      const b = this.bufferCache.get(f);
      if (b) ready.push(b);
    }
    if (ready.length === 0) return;

    this.lastPlayed.set(event, now);

    const buffer = ready[Math.floor(Math.random() * ready.length)];
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value =
      spec.pitchMin + Math.random() * (spec.pitchMax - spec.pitchMin);

    const gain = this.ctx.createGain();
    gain.gain.value = Math.min(1.0, spec.volume * volumeMult);

    if (typeof this.ctx.createStereoPanner === 'function' && Math.abs(pan) > 0.01) {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;
      source.connect(gain);
      gain.connect(panner);
      panner.connect(this.masterGain);
    } else {
      source.connect(gain);
      gain.connect(this.masterGain);
    }

    source.start();
  }
}

export const soundManager = new SoundManager();

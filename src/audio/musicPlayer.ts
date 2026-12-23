/**
 * Background music that follows the game: day or night, calm or battle.
 *
 * All tracks share tempo and length, and they share one clock here. Changing track is therefore a crossfade
 * on the beat to the same place in the other track. The tracks are split into segments
 * (see scripts/prepare-music.py), so only a few seconds of music need to be unpacked in memory.
 */
type Track = 'day' | 'night' | 'day-battle' | 'night-battle';

const TRACKS: Track[] = ['day', 'day-battle', 'night', 'night-battle'];

// Must match scripts/prepare-music.py
const BEAT = 0.75;
const BAR = BEAT * 4;
const SEGMENT = BAR * 8;
const SEGMENTS = 6;
const PRE_ROLL = 0.06;

/** Seconds before a segment starts that it is unpacked and scheduled. */
const LOOKAHEAD = 4;
/** After almost three calm rounds the music rests, so that the world is heard on its own for a while. */
const REST_CYCLE = SEGMENTS * 3;
const REST_FROM = REST_CYCLE - 2;

const BATTLE_HITS = 3;
const BATTLE_HITS_WINDOW_MS = 6000;
const BATTLE_CALM_MS = 12000;

const STORAGE_KEY = 'crownfall-music';

interface Voice {
  gain: GainNode;
  /** Scheduled or loading segments, by their number on the shared clock. */
  segments: Map<number, AudioBufferSourceNode | null>;
  /** On the audio clock, when a faded out voice can be stopped. */
  stopAt: number;
}

class MusicPlayer {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private startTime = 0;
  private voices = new Map<Track, Voice>();
  private current: Track | null = null;
  private files = new Map<string, Promise<ArrayBuffer>>();
  private preloading = false;
  private enabled = true;
  private volume = 0.5;
  private night = false;
  private hits: number[] = [];
  private battleUntil = 0;

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
      if (typeof saved.enabled === 'boolean') this.enabled = saved.enabled;
      if (typeof saved.volume === 'number') this.volume = Math.max(0, Math.min(1, saved.volume));
    } catch {
      // Keep the defaults
    }
    // Browsers allow sound only after the player has done something on the page
    const unlock = () => this.start();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('pointerup', unlock, { passive: true }); // A finger counts only when it is lifted
    window.addEventListener('keydown', unlock, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.resume();
      this.applyVolume();
    });
    window.setInterval(() => this.tick(), 250);
  }

  setNightFactor(nightFactor: number): void {
    // The gap between the limits keeps the music from flickering at dusk and dawn
    if (nightFactor > 0.55) this.night = true;
    else if (nightFactor < 0.4) this.night = false;
  }

  /** Call for every hit in a fight that concerns the player. */
  reportHit(): void {
    const now = performance.now();
    this.hits = this.hits.filter((t) => now - t < BATTLE_HITS_WINDOW_MS);
    this.hits.push(now);
    // A stray arrow is no battle, but once it is on every hit keeps it going
    if (this.hits.length >= BATTLE_HITS || now < this.battleUntil) this.battleUntil = now + BATTLE_CALM_MS;
  }

  /** Call when a new map starts. */
  reset(): void {
    this.hits = [];
    this.battleUntil = 0;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getVolume(): number {
    return this.volume;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.save();
    this.start();
    this.applyVolume();
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.save();
    this.applyVolume();
  }

  getState() {
    return {
      track: this.current,
      context: this.ctx?.state ?? 'none',
      position: this.ctx ? this.ctx.currentTime - this.startTime : 0,
      voices: [...this.voices].map(([track, v]) => ({ track, gain: v.gain.gain.value, segments: [...v.segments.keys()] })),
    };
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: this.enabled, volume: this.volume }));
    } catch {
      // The setting then lasts until the page is closed
    }
  }

  private start(): void {
    if (!this.enabled) return;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.bus = this.ctx.createGain();
      this.bus.gain.value = 0;
      this.bus.connect(this.ctx.destination);
      this.startTime = this.ctx.currentTime + 0.3;
      this.applyVolume();
    }
    this.resume();
  }

  /** The browser stops the sound at first, and iOS also after a phone call or another app ("interrupted"). */
  private resume(): void {
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  private applyVolume(): void {
    if (!this.ctx || !this.bus) return;
    const audible = this.enabled && !document.hidden;
    // Squared, because the ear hears loudness that way: half the slider sounds like about half
    this.bus.gain.setTargetAtTime(audible ? this.volume ** 2 : 0, this.ctx.currentTime, 0.15);
  }

  private wantedTrack(segment: number): Track | null {
    if (performance.now() < this.battleUntil) return this.night ? 'night-battle' : 'day-battle';
    if (segment % REST_CYCLE >= REST_FROM) return null;
    return this.night ? 'night' : 'day';
  }

  private tick(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.enabled) return;
    const now = ctx.currentTime;
    const position = now - this.startTime;
    if (position < 0) return;
    const segment = Math.floor(position / SEGMENT);

    const wanted = this.wantedTrack(segment);
    if (wanted !== this.current) this.changeTo(wanted, position);

    for (const [track, voice] of this.voices) {
      if (now > voice.stopAt) {
        for (const source of voice.segments.values()) source?.stop();
        voice.gain.disconnect();
        this.voices.delete(track);
        continue;
      }
      this.schedule(track, voice, segment);
      if (position + LOOKAHEAD > (segment + 1) * SEGMENT) this.schedule(track, voice, segment + 1);
    }
  }

  private changeTo(wanted: Track | null, position: number): void {
    const ctx = this.ctx!;
    const wasBattle = this.current?.endsWith('battle') ?? false;
    const toBattle = wanted?.endsWith('battle') ?? false;
    // Battle breaks in on the next beat, everything else waits for a new bar.
    // The margin gives the segment time to be unpacked
    const grid = toBattle ? BEAT : BAR;
    const at = this.startTime + PRE_ROLL + Math.ceil((position + 0.35 - PRE_ROLL) / grid) * grid;
    const fade = toBattle ? BEAT : wasBattle ? BAR * 2 : BAR * 3;

    const old = this.current && this.voices.get(this.current);
    if (old) {
      this.fadeFrom(old, 0, at, fade);
      old.stopAt = at + fade + 0.1;
    }
    if (wanted) {
      let voice = this.voices.get(wanted);
      if (!voice) {
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(this.bus!);
        voice = { gain, segments: new Map(), stopAt: Infinity };
        this.voices.set(wanted, voice);
      }
      voice.stopAt = Infinity;
      this.fadeFrom(voice, 1, at, this.current ? fade : 0.05);
    }
    this.current = wanted;
  }

  /** Equal-power crossfade, so that the music does not dip in the middle. */
  private fadeFrom(voice: Voice, target: number, at: number, duration: number): void {
    const param = voice.gain.gain;
    const from = param.value;
    param.cancelScheduledValues(0);
    param.setValueAtTime(from, this.ctx!.currentTime);
    const curve = new Float32Array(33);
    for (let i = 0; i < curve.length; i++) {
      const a = (i / (curve.length - 1)) * (Math.PI / 2);
      curve[i] = target > from ? from + (target - from) * Math.sin(a) : target + (from - target) * Math.cos(a);
    }
    param.setValueCurveAtTime(curve, at, duration);
  }

  private schedule(track: Track, voice: Voice, segment: number): void {
    if (voice.segments.has(segment)) return;
    voice.segments.set(segment, null);
    const ctx = this.ctx!;
    this.load(track, segment % SEGMENTS)
      .then((data) => ctx.decodeAudioData(data.slice(0))) // Decoding empties the buffer it is given
      .then((buffer) => {
        if (this.voices.get(track) !== voice) return;
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(voice.gain);
        source.onended = () => {
          source.disconnect();
          voice.segments.delete(segment);
        };
        const startsAt = this.startTime + segment * SEGMENT;
        const late = ctx.currentTime + 0.02 - startsAt;
        if (late < 0) source.start(startsAt);
        else if (late < buffer.duration) source.start(startsAt + late, late);
        else {
          voice.segments.delete(segment);
          return;
        }
        voice.segments.set(segment, source);
        this.preload();
      })
      .catch(() => {
        // Try again in a while, the game works without music
        window.setTimeout(() => voice.segments.delete(segment), 5000);
      });
  }

  private load(track: Track, index: number): Promise<ArrayBuffer> {
    const url = `assets/audio/music/${track}-${index}.ogg`;
    let file = this.files.get(url);
    if (!file) {
      file = fetch(url).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      });
      file.catch(() => this.files.delete(url));
      this.files.set(url, file);
    }
    return file;
  }

  /** Fetches the rest one file at a time once the music plays, so that a battle can start without delay. */
  private async preload(): Promise<void> {
    if (this.preloading) return;
    this.preloading = true;
    for (const track of TRACKS) {
      for (let i = 0; i < SEGMENTS; i++) await this.load(track, i).catch(() => {});
    }
  }
}

export const musicPlayer = new MusicPlayer();

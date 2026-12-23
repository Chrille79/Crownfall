"""Cuts the original tracks in music-source/ into small, seamless OGG segments for the game.

Run from the project folder: python scripts/prepare-music.py   (needs numpy and soundfile)
Every track must be 80 BPM in 4/4. src/audio/musicPlayer.ts relies on the timing constants here.
"""
from pathlib import Path

import numpy as np
import soundfile as sf

BAR = 3.0  # Seconds: four beats at 80 BPM
LOOP_BARS = 48
SEGMENT_BARS = 8
OVERLAP = 0.03  # Neighbouring segments crossfade over this time
PRE_ROLL = 0.06  # Keeps the first beat clear of the crossfade
OUT = Path('public/assets/audio/music')

# name in the game: (original file, time of the first downbeat, loudness in dB)
TRACKS = {
    'day': ('Daytime Realms.wav', 0.820, -18.0),
    'night': ('Nighttime Realms.wav', 0.824, -19.0),
    'day-battle': ('Daytime Battle.wav', 0.075, -17.5),
    'night-battle': ('Nighttime Battle.wav', 0.066, -17.5),
}

OUT.mkdir(parents=True, exist_ok=True)
total = 0
for name, (file, downbeat, loudness) in TRACKS.items():
    audio, rate = sf.read(Path('music-source') / file)
    start = round((downbeat - PRE_ROLL) * rate)
    length = round(LOOP_BARS * BAR * rate)
    loop = audio[start:start + length].copy()
    assert len(loop) == length, f'{file} is too short'
    # The last notes ring out over the start of the next round
    tail = audio[start + length:][:length]
    loop[:len(tail)] += tail
    loop *= 10 ** (loudness / 20) / np.sqrt((loop ** 2).mean())
    peak = abs(loop).max()
    if peak > 0.95:
        loop *= 0.95 / peak

    seg = round(SEGMENT_BARS * BAR * rate)
    fade = round(OVERLAP * rate)
    ramp = np.linspace(0, 1, fade, endpoint=False)[:, None]
    for i in range(LOOP_BARS // SEGMENT_BARS):
        part = loop[np.arange(i * seg, (i + 1) * seg + fade) % length]
        part[:fade] *= ramp
        part[-fade:] *= 1 - ramp
        path = OUT / f'{name}-{i}.ogg'
        with sf.SoundFile(path, 'w', rate, 2, format='OGG', subtype='VORBIS', compression_level=0.7) as out:
            for block in range(0, len(part), 4096):  # libsndfile can crash on large OGG writes
                out.write(part[block:block + 4096])
        total += path.stat().st_size
    print(f'{name}: peak before limit {peak:.2f}')
print(f'Total {total / 1e6:.1f} MB')

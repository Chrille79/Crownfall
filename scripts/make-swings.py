"""Makes the sounds of swinging weapons and shooting bows. Run from the project folder; needs numpy and soundfile."""
from pathlib import Path

import numpy as np
import soundfile as sf

OUT = Path('public/assets/audio/crownfall')
RATE = 44100
rng = np.random.default_rng(7)


def whoosh(seconds, low, high, sharpness):
    """Noise through a band that rises to `high` Hz as the weapon passes and then falls back."""
    n = int(seconds * RATE)
    t = np.linspace(0, 1, n)
    peak = np.exp(-(((t - 0.42) / 0.2) ** 2))
    freq = low + (high - low) * peak
    noise = rng.standard_normal(n)
    out = np.zeros(n)
    a = b = 0.0
    for i in range(n):  # State variable filter
        f = 2 * np.sin(np.pi * freq[i] / RATE)
        b += f * a
        a += f * (noise[i] - b - a / sharpness)
        out[i] = a
    return out * peak * np.minimum(1, (1 - t) * 8)


def bow(pitch):
    """The string snapping back, and the arrow leaving."""
    air = whoosh(0.22, 900, 3200, 1.4)
    t = np.arange(len(air)) / RATE
    string = sum(np.sin(2 * np.pi * pitch * k * t) * np.exp(-t * (26 + 14 * k)) / k for k in (1, 2, 3, 5))
    return air / np.abs(air).max() * 0.6 + string * 0.45


def save(name, audio):
    OUT.mkdir(parents=True, exist_ok=True)
    fade = np.minimum(1, np.arange(len(audio)) / (0.002 * RATE))
    audio = audio * fade * fade[::-1]
    sf.write(OUT / f'{name}.ogg', (audio / np.abs(audio).max() * 0.8).astype('float32'), RATE, format='OGG', subtype='VORBIS')


for i, (seconds, low, high) in enumerate([(0.3, 250, 1500), (0.34, 220, 1250), (0.27, 300, 1800), (0.38, 200, 1100)], 1):
    save(f'swing-{i}', whoosh(seconds, low, high, 1.6))
for i, pitch in enumerate([165, 185, 205], 1):
    save(f'bow-{i}', bow(pitch))

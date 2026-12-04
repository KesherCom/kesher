"""Plays a test melody into one station's mic and records what the other
station plays, as a WAV for listening. Clicks and dropouts are easy to hear in
steady tones.

Usage: py listen.py out.wav [seconds] [device-name-part] [L|R] [level-dBFS]
L: out L -> in 1 (default), R: out R -> in 2.
"""

import sys
import wave

import numpy as np
import sounddevice as sd

RATE = 48000
out_path = sys.argv[1] if len(sys.argv) > 1 else "listen.wav"
seconds = float(sys.argv[2]) if len(sys.argv) > 2 else 20.0
part = sys.argv[3] if len(sys.argv) > 3 else "USB AUDIO  CODEC"
side = 1 if len(sys.argv) > 4 and sys.argv[4].upper() == "R" else 0
amp = 10 ** (float(sys.argv[5]) / 20) if len(sys.argv) > 5 else 0.25
dev = [i for i, d in enumerate(sd.query_devices()) if sd.query_hostapis(d["hostapi"])["name"] == "Windows WASAPI" and part in d["name"]]
out = next(i for i in dev if sd.query_devices(i)["max_output_channels"] >= 2)
inp = next(i for i in dev if sd.query_devices(i)["max_input_channels"] >= 2)

# A slow melody of held notes: crackle, dropouts and distortion stand out.
notes = [440.0, 554.4, 659.3, 880.0, 659.3, 554.4]
note_len = int(0.8 * RATE)
t = np.arange(note_len) / RATE
env = np.minimum(1.0, np.minimum(t, 0.8 - t) / 0.02)
melody = np.concatenate([env * np.sin(2 * np.pi * f * t) for f in notes])
reps = int(np.ceil(seconds * RATE / len(melody)))
signal = np.zeros((reps * len(melody) + RATE, 2), np.float32)
signal[: reps * len(melody), side] = amp * np.tile(melody, reps)

rec = sd.playrec(signal, RATE, device=(inp, out), channels=2, dtype="float32")
sd.wait()
x = rec[:, side]
peak = 20 * np.log10(max(1e-9, float(np.max(np.abs(x)))))
x = x / max(1e-6, float(np.max(np.abs(x)))) * 0.7  # same loudness for every file; ratios stay
with wave.open(out_path, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(RATE)
    w.writeframes((x * 32767).astype(np.int16).tobytes())
print(f"saved {out_path}: {len(x) / RATE:.0f} s, recorded peak {peak:.1f} dBFS, normalised")

"""End-to-end frequency response: a log sweep (50 Hz .. 20 kHz) goes into one
station's mic and is recorded from the other station's headphone output.

Usage: py sweep.py out.json [L|R] [level-dBFS] [device-name-part]
L: out L -> in 1, R: out R -> in 2. Prints and stores dB relative to 1 kHz.
"""

import json
import sys

import numpy as np
import sounddevice as sd

RATE = 48000
T = 6.0
F0, F1 = 50.0, 20000.0
POINTS = [63, 100, 200, 300, 500, 1000, 2000, 3000, 4000, 6000, 8000, 10000, 12000, 16000]

out_path = sys.argv[1] if len(sys.argv) > 1 else "sweep.json"
side = 1 if len(sys.argv) > 2 and sys.argv[2].upper() == "R" else 0
amp = 10 ** (float(sys.argv[3]) / 20) if len(sys.argv) > 3 else 0.25
part = sys.argv[4] if len(sys.argv) > 4 else "USB AUDIO  CODEC"
dev = [i for i, d in enumerate(sd.query_devices()) if sd.query_hostapis(d["hostapi"])["name"] == "Windows WASAPI" and part in d["name"]]
out = next(i for i in dev if sd.query_devices(i)["max_output_channels"] >= 2)
inp = next(i for i in dev if sd.query_devices(i)["max_input_channels"] >= 2)

t = np.arange(int(T * RATE)) / RATE
phase = 2 * np.pi * F0 * T / np.log(F1 / F0) * (np.exp(t / T * np.log(F1 / F0)) - 1)
fade = np.minimum(1.0, np.minimum(t, T - t) / 0.02)
signal = np.zeros((int((T + 2.5) * RATE), 2), np.float32)
signal[RATE : RATE + len(t), side] = amp * fade * np.sin(phase)

rec = sd.playrec(signal, RATE, device=(inp, out), channels=2, dtype="float32")
sd.wait()
x = rec[:, side]

win = int(0.02 * RATE)
env = np.array([np.sqrt(np.mean(x[i : i + win] ** 2)) for i in range(0, len(x) - win, win)])
floor = np.median(env[: int(0.8 / 0.02)])
onset = int(np.argmax(env > floor * 10))


def level_at(f: float) -> float:
    k = int(round(T * np.log(f / F0) / np.log(F1 / F0) / 0.02)) + onset
    return float(20 * np.log10(env[max(0, k - 1) : k + 2].mean() + 1e-12))


ref = level_at(1000)
response = {str(f): round(level_at(f) - ref, 2) for f in POINTS}
json.dump({"side": "LR"[side], "ref_dbfs": ref, "response_db": response}, open(out_path, "w"), indent=1)
print(" ".join(f"{f}:{v:+.1f}" for f, v in response.items()))

"""Analog end-to-end measurement through two Kesher stations.

Runs on the PC with the measuring interface (2 in / 2 out). Wiring as in
cabletest.py: out L -> station A mic, station B headphones -> in 1;
out R -> station B mic, station A headphones -> in 2.

1. Latency: short chirps, one direction at a time, delay found by
   cross-correlation (sample accurate, no clock sync needed).
2. Full duplex continuity: both directions at once with steady tones;
   counts dropouts (5 ms windows far below the median level) and the
   signal-to-noise-and-distortion ratio (SINAD) of each received tone.

Writes a JSON result file. Usage:
  py measure.py [out.json] [device-name-part] [level-dBFS] [chirps] [duplex-s]
"""

import json
import sys
import time

import numpy as np
import sounddevice as sd

RATE = 48000
CHIRP_S = 0.04
SEARCH_S = 0.5
DIRECTIONS = [("A->B", 0, 0), ("B->A", 1, 1)]  # (name, out channel, in channel)
DUPLEX_HZ = (600.0, 1100.0)


def find_device(part: str, want_input: bool) -> int:
    for i, d in enumerate(sd.query_devices()):
        api = sd.query_hostapis(d["hostapi"])["name"]
        ch = d["max_input_channels"] if want_input else d["max_output_channels"]
        if api == "Windows WASAPI" and part.lower() in d["name"].lower() and ch >= 2:
            return i
    raise SystemExit(f"no 2-channel WASAPI device matching {part!r}")


def chirp(amp: float) -> np.ndarray:
    t = np.arange(int(CHIRP_S * RATE)) / RATE
    f0, f1 = 500.0, 4000.0
    phase = 2 * np.pi * (f0 * t + (f1 - f0) / (2 * CHIRP_S) * t * t)
    return (amp * np.hanning(len(t)) * np.sin(phase)).astype(np.float32)


def dbfs(x: np.ndarray) -> float:
    rms = float(np.sqrt(np.mean(np.square(x)))) if len(x) else 0.0
    return 20 * np.log10(rms) if rms > 0 else -120.0


def sinad_db(x: np.ndarray, freq: float) -> float:
    """Tone power vs. everything else (noise + distortion), +-20 Hz band."""
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
    hz = np.fft.rfftfreq(len(x), 1 / RATE)
    band = np.abs(hz - freq) <= 20
    sig, rest = spec[band].sum(), spec[~band & (hz > 50)].sum()
    return 10 * np.log10(sig / rest) if rest > 0 else 99.0


def main() -> None:
    out_path = sys.argv[1] if len(sys.argv) > 1 else "result.json"
    part = sys.argv[2] if len(sys.argv) > 2 else "USB AUDIO  CODEC"
    level_db = float(sys.argv[3]) if len(sys.argv) > 3 else -12.0
    n_chirps = int(sys.argv[4]) if len(sys.argv) > 4 else 30
    duplex_s = float(sys.argv[5]) if len(sys.argv) > 5 else 20.0
    amp = 10 ** (level_db / 20)
    out_dev, in_dev = find_device(part, False), find_device(part, True)
    rng = np.random.default_rng(1)

    # Signal: lead-in, chirps per direction, pause, full-duplex tones, tail.
    tpl = chirp(amp)
    pieces, events = [np.zeros((RATE, 2), np.float32)], []
    pos = RATE
    for name, out_ch, in_ch in DIRECTIONS:
        for _ in range(n_chirps):
            gap = int(rng.uniform(0.55, 0.8) * RATE)
            block = np.zeros((gap, 2), np.float32)
            block[: len(tpl), out_ch] = tpl
            pieces.append(block)
            events.append((name, in_ch, pos))
            pos += gap
    pieces.append(np.zeros((RATE, 2), np.float32))
    pos += RATE
    duplex_start = pos
    t = np.arange(int(duplex_s * RATE)) / RATE
    fade = np.minimum(1.0, np.minimum(t, duplex_s - t) / 0.02)
    tones = np.stack([amp * fade * np.sin(2 * np.pi * f * t) for f in DUPLEX_HZ], axis=1)
    pieces.append(tones.astype(np.float32))
    pos += len(t)
    pieces.append(np.zeros((RATE, 2), np.float32))
    signal = np.concatenate(pieces)

    started = time.time()
    rec = sd.playrec(signal, samplerate=RATE, device=(in_dev, out_dev), channels=2, dtype="float32")
    sd.wait()
    latency_in, latency_out = sd.query_devices(in_dev), sd.query_devices(out_dev)

    # Latency per chirp.
    noise = [dbfs(rec[: RATE - 2000, ch]) for ch in range(2)]
    lat = {name: [] for name, _, _ in DIRECTIONS}
    missed = {name: 0 for name, _, _ in DIRECTIONS}
    for name, in_ch, at in events:
        win = rec[at : at + int(SEARCH_S * RATE), in_ch]
        corr = np.correlate(win, tpl, mode="valid")
        peak = int(np.argmax(np.abs(corr)))
        score = float(np.abs(corr[peak]) / (np.linalg.norm(tpl) * np.linalg.norm(win[peak : peak + len(tpl)]) + 1e-12))
        if score > 0.5:
            lat[name].append(peak / RATE * 1000)
        else:
            missed[name] += 1

    # Full duplex: steady part only (skip 1 s at both ends for VAD and fades).
    duplex = {}
    for (name, _, in_ch), freq in zip(DIRECTIONS, DUPLEX_HZ):
        seg = rec[duplex_start + RATE : duplex_start + len(t) - RATE, in_ch]
        win = int(0.005 * RATE)
        levels = np.array([dbfs(seg[i : i + win]) for i in range(0, len(seg) - win, win)])
        median = float(np.median(levels))
        drops = levels < median - 10
        # A dropout = a run of quiet windows; count runs and total time.
        runs = int(np.sum(drops[1:] & ~drops[:-1]) + (1 if drops[0] else 0))
        duplex[name] = {
            "freq_hz": freq,
            "level_dbfs": median,
            "sinad_db": sinad_db(seg, freq),
            "dropouts": runs,
            "dropout_ms": float(drops.sum() * 5),
            "seconds": len(seg) / RATE,
            "level_trace": levels[::20].round(1).tolist(),  # one value per 100 ms
        }

    result = {
        "started_unix": started,
        "device_out": latency_out["name"],
        "device_in": latency_in["name"],
        "interface_latency_ms": {
            "input_default_low": latency_in["default_low_input_latency"] * 1000,
            "output_default_low": latency_out["default_low_output_latency"] * 1000,
        },
        "level_dbfs": level_db,
        "noise_dbfs": noise,
        "latency_ms": lat,
        "missed": missed,
        "duplex": duplex,
    }
    with open(out_path, "w") as f:
        json.dump(result, f, indent=1)
    for name in lat:
        v = np.array(lat[name])
        if len(v):
            print(f"{name}: n={len(v)} missed={missed[name]} median={np.median(v):.1f} ms p95={np.percentile(v, 95):.1f} ms min={v.min():.1f} max={v.max():.1f}")
        else:
            print(f"{name}: no chirp detected (missed {missed[name]})")
    for name, d in duplex.items():
        print(f"duplex {name}: level {d['level_dbfs']:.1f} dBFS, SINAD {d['sinad_db']:.1f} dB, dropouts {d['dropouts']} ({d['dropout_ms']:.0f} ms in {d['seconds']:.0f} s)")


if __name__ == "__main__":
    main()

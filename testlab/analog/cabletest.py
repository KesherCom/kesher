"""Cable test for the analog lab: which interface input hears which output.

Plays a tone on the left output (600 Hz), then on the right (1100 Hz), and
records both inputs of the same interface. Prints, per tone, the level and
dominant frequency on each input and the delay until the tone appeared.

Wiring (docs/testing/home-lab-plan.md): out L -> station A mic, station B
headphones -> in 1; out R -> station B mic, station A headphones -> in 2.

Usage: py cabletest.py [device-name-part] [output-level-dBFS]
"""

import sys

import numpy as np
import sounddevice as sd

RATE = 48000
TONE_S = 1.5
GAP_S = 1.0
TONES = [("L", 0, 600.0), ("R", 1, 1100.0)]


def find_device(part: str, want_input: bool) -> int:
    for i, d in enumerate(sd.query_devices()):
        api = sd.query_hostapis(d["hostapi"])["name"]
        channels = d["max_input_channels"] if want_input else d["max_output_channels"]
        if api == "Windows WASAPI" and part.lower() in d["name"].lower() and channels >= 2:
            return i
    raise SystemExit(f"no WASAPI {'input' if want_input else 'output'} with 2 channels matching {part!r}")


def build_signal(level_db: float) -> tuple[np.ndarray, list[tuple[str, int, float, int, int]]]:
    amp = 10 ** (level_db / 20)
    n_tone, n_gap = int(TONE_S * RATE), int(GAP_S * RATE)
    total = n_gap + len(TONES) * (n_tone + n_gap)
    out = np.zeros((total, 2), dtype=np.float32)
    t = np.arange(n_tone) / RATE
    fade = np.minimum(1.0, np.minimum(t, TONE_S - t) / 0.01)  # 10 ms fades, no clicks
    spans = []
    start = n_gap
    for name, ch, freq in TONES:
        out[start : start + n_tone, ch] = amp * fade * np.sin(2 * np.pi * freq * t)
        spans.append((name, ch, freq, start, start + n_tone))
        start += n_tone + n_gap
    return out, spans


def dominant_hz(x: np.ndarray) -> float:
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x))))
    return float(np.argmax(spec[1:]) + 1) * RATE / len(x)


def dbfs(x: np.ndarray) -> float:
    rms = float(np.sqrt(np.mean(np.square(x)))) if len(x) else 0.0
    return 20 * np.log10(rms) if rms > 0 else -120.0


def onset_ms(x: np.ndarray, floor_db: float) -> float | None:
    """First 5 ms window more than 15 dB above the noise floor."""
    win = int(0.005 * RATE)
    for i in range(0, len(x) - win, win):
        if dbfs(x[i : i + win]) > floor_db + 15:
            return i / RATE * 1000
    return None


def main() -> None:
    part = sys.argv[1] if len(sys.argv) > 1 else "USB AUDIO  CODEC"
    level_db = float(sys.argv[2]) if len(sys.argv) > 2 else -30.0
    out_dev, in_dev = find_device(part, False), find_device(part, True)
    signal, spans = build_signal(level_db)
    print(f"output: {sd.query_devices(out_dev)['name']}")
    print(f"input:  {sd.query_devices(in_dev)['name']}")
    print(f"tone level {level_db:.0f} dBFS\n")

    rec = sd.playrec(signal, samplerate=RATE, device=(in_dev, out_dev), channels=2, dtype="float32")
    sd.wait()

    gap = int(GAP_S * RATE)
    for ch in range(2):
        print(f"in {ch + 1}: noise {dbfs(rec[: gap - 1000, ch]):6.1f} dBFS")
    print()
    for name, _, freq, start, end in spans:
        print(f"tone {name} ({freq:.0f} Hz):")
        for ch in range(2):
            floor = dbfs(rec[: gap - 1000, ch])
            # Look from the tone start until the next gap ends, to catch a late arrival.
            seg = rec[start : end + gap, ch]
            body = rec[start + int(0.5 * RATE) : end, ch]
            level = dbfs(body)
            heard = level > floor + 15
            hz = dominant_hz(body) if heard else 0.0
            delay = onset_ms(seg, floor) if heard else None
            verdict = "HEARD" if heard and abs(hz - freq) < 50 else ("other signal" if heard else "-")
            delay_txt = f"{delay:6.1f} ms" if delay is not None else "      -"
            print(f"  in {ch + 1}: {level:6.1f} dBFS  {hz:6.0f} Hz  delay {delay_txt}  {verdict}")
        print()


if __name__ == "__main__":
    main()

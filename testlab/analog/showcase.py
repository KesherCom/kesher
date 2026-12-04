"""PDF summary of one complete analog lab run (measure.py with many chirps,
sweep.py per direction, single-direction SNR from listen.py recordings).

Usage: python showcase.py <run-dir> <context.json> <out.pdf>
<run-dir> holds final.json, sweep-L.json, sweep-R.json, single_direction_snr.json.
Needs matplotlib and reportlab.
"""

import io
import json
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet  # noqa: E402
from reportlab.lib.units import mm  # noqa: E402
from reportlab.platypus import Image, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle  # noqa: E402


def de(v: float, digits: int = 1) -> str:
    return f"{v:.{digits}f}".replace(".", ",")


def fig_image(fig, width_mm: float) -> Image:
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=200, bbox_inches="tight")
    plt.close(fig)
    buf.seek(0)
    img = Image(buf)
    k = width_mm * mm / img.drawWidth
    img.drawWidth, img.drawHeight = img.drawWidth * k, img.drawHeight * k
    return img


def table(rows, widths, header=True):
    t = Table(rows, colWidths=[w * mm for w in widths])
    st = [
        ("FONT", (0, 0), (-1, -1), "Helvetica", 9),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.25, colors.HexColor("#d0d7de")),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        st += [("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 9), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f0f3f6"))]
    t.setStyle(TableStyle(st))
    return t


def main() -> None:
    run, ctx_path, out_pdf = sys.argv[1:4]
    r = json.load(open(os.path.join(run, "final.json")))
    snr = json.load(open(os.path.join(run, "single_direction_snr.json")))
    c = json.load(open(ctx_path, encoding="utf-8"))
    base = c["interface_baseline_ms"]
    # measure.py names directions by interface channel; the context maps them to stations.
    dirs = c["directions"]  # e.g. {"B->A": {"name": "PC1 nach PC2", "sweep": "sweep-R.json", "snr": "PC1->PC2", "main": true}, ...}
    order = sorted(dirs, key=lambda k: not dirs[k].get("main"))
    color = {k: ("#1f6feb" if dirs[k].get("main") else "#9aa4ae") for k in dirs}
    lat = {k: np.array(r["latency_ms"][k]) - base for k in order}
    sweeps = {k: json.load(open(os.path.join(run, dirs[k]["sweep"]))) for k in order}
    main = order[0]

    styles = getSampleStyleSheet()
    h1, h2, body = styles["Title"], styles["Heading2"], styles["BodyText"]
    small = ParagraphStyle("small", parent=body, fontSize=8.5, leading=11, textColor=colors.HexColor("#57606a"))
    big = ParagraphStyle("big", parent=body, fontSize=13, leading=17)
    p = lambda t, s=body: Paragraph(t, s)  # noqa: E731

    m = lat[main]
    d_main = r["duplex"][main]
    story = [
        p("Kesher: Mund-zu-Ohr-Latenz und Audioqualität", h1),
        p(f"Analoge Ende-zu-Ende-Messung im Heim-Testlabor, {c['date']}", small),
        Spacer(1, 8),
        p(f"<b>{dirs[main]['name']}: {de(np.median(m))} ms</b> von Mund zu Ohr (Median), "
          f"95 % aller Messungen unter {de(np.percentile(m, 95))} ms. "
          f"Frequenzgang {c['flat_range']} innerhalb ±1 dB, {de(snr[dirs[main]['snr']])} dB Rauschabstand, "
          f"{d_main['dropouts']} Aussetzer in {de(d_main['seconds'], 0)} s Vollduplex.", big),
        Spacer(1, 6),
        p("Gemessen wird der ganze Weg: Mikrofoneingang einer Station, Kodierung, Netz, Server, "
          "zweite Station, Kopfhörerausgang. Ein Messinterface spielt das Testsignal ins Mikrofon "
          "und nimmt am Kopfhörer auf; Ein- und Ausgabe laufen im selben Takt, daher braucht es "
          f"keine synchronen Uhren. Die Eigenlatenz des Messinterfaces ({de(base)} ms, mit Kabel "
          "direkt von Aus- zu Eingang gemessen) ist abgezogen."),
        p("Ergebnisse", h2),
    ]
    rows = [["", *[dirs[k]["name"] for k in order]]]
    rows += [
        ["Latenz Median", *[f"{de(np.median(lat[k]))} ms" for k in order]],
        ["Latenz 95 % / 99 %", *[f"{de(np.percentile(lat[k], 95))} / {de(np.percentile(lat[k], 99))} ms" for k in order]],
        ["Latenz kleinster / größter Wert", *[f"{de(lat[k].min())} / {de(lat[k].max())} ms" for k in order]],
        ["Messungen erkannt", *[f"{len(lat[k])} von {len(lat[k]) + r['missed'][k]}" for k in order]],
        ["Frequenzgang 200 Hz – 12 kHz", *[f"{de(min(v for f, v in sweeps[k]['response_db'].items() if 200 <= int(f) <= 12000))} … {de(max(v for f, v in sweeps[k]['response_db'].items() if 200 <= int(f) <= 12000), 1)} dB" for k in order]],
        ["Rauschabstand (eine Richtung)", *[f"{de(snr[dirs[k]['snr']])} dB" for k in order]],
        ["Vollduplex: Aussetzer", *[f"{r['duplex'][k]['dropouts']} in {de(r['duplex'][k]['seconds'], 0)} s" for k in order]],
        ["Vollduplex: SINAD", *[f"{de(r['duplex'][k]['sinad_db'])} dB" for k in order]],
    ]
    story += [table(rows, [58, 55, 55]), Spacer(1, 4), p(c["second_direction_note"], small)]

    fig, ax = plt.subplots(figsize=(7, 2.6))
    bins = np.arange(np.floor(min(v.min() for v in lat.values())), np.ceil(max(v.max() for v in lat.values())) + 0.5, 0.5)
    for k in order:
        ax.hist(lat[k], bins=bins, alpha=0.75, color=color[k], label=dirs[k]["name"])
    ax.set_xlabel("Mund-zu-Ohr-Latenz (ms)")
    ax.set_ylabel("Anzahl Messungen")
    ax.grid(alpha=0.3)
    ax.legend(frameon=False)
    story += [KeepTogether([p("Verteilung der Latenz", h2), fig_image(fig, 165), p(
        f"{len(lat[main]) + r['missed'][main]} Messungen je Richtung mit kurzen Sweeps (500 bis 4000 Hz, 40 ms), "
        "Verzögerung per Kreuzkorrelation auf das Sample genau. Die Streuung entsteht im "
        "Empfangspuffer, der Schwankungen im Netz ausgleicht.", small)])]

    fig, ax = plt.subplots(figsize=(7, 2.6))
    for k in order:
        f = np.array([int(x) for x in sweeps[k]["response_db"]])
        v = np.array(list(sweeps[k]["response_db"].values()))
        ax.semilogx(f, v, "o-", ms=3, color=color[k], label=dirs[k]["name"])
    ax.set_ylim(-6, 3)
    ax.set_xlabel("Frequenz (Hz)")
    ax.set_ylabel("Pegel rel. 1 kHz (dB)")
    ax.grid(alpha=0.3, which="both")
    ax.legend(frameon=False, loc="lower left")
    story += [KeepTogether([p("Frequenzgang durch das ganze System", h2), fig_image(fig, 165), p(c["sweep_note"], small)])]

    fig, ax = plt.subplots(figsize=(7, 1.7))
    for k in order:
        tr = r["duplex"][k]["level_trace"]
        ax.plot(np.arange(len(tr)) * 0.1, tr, lw=1, color=color[k], label=dirs[k]["name"])
    mid = np.median([np.median(r["duplex"][k]["level_trace"]) for k in order])
    ax.set_ylim(mid - 12, mid + 6)  # a scale where a real dropout (10 dB) would show
    ax.set_xlabel("Zeit (s)")
    ax.set_ylabel("Pegel (dBFS)")
    ax.grid(alpha=0.3)
    ax.legend(frameon=False, loc="lower right", ncol=2)
    story += [KeepTogether([p("Vollduplex: beide sprechen gleichzeitig", h2), fig_image(fig, 165), p(
        "Beide Richtungen gleichzeitig mit Dauerton (600 und 1100 Hz). Aussetzer = 5-ms-Abschnitt "
        "mehr als 10 dB unter dem Median.", small)])]

    cell = ParagraphStyle("cell", parent=body, fontSize=9, leading=11)
    story += [p("Aufbau", h2), table([[k, Paragraph(v, cell)] for k, v in c["setup"]], [32, 136], header=False)]
    story += [p("Einordnung", h2), p(c["conclusion"])]
    doc = SimpleDocTemplate(out_pdf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                            topMargin=16 * mm, bottomMargin=16 * mm, title="Kesher Latenzmessung")
    doc.build(story)


if __name__ == "__main__":
    main()

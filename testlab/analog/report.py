"""PDF report for an analog measurement (measure.py result + context JSON).

Usage: python report.py result.json context.json out.pdf
Needs matplotlib and reportlab.
"""

import io
import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from reportlab.lib import colors  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet  # noqa: E402
from reportlab.lib.units import mm  # noqa: E402
from reportlab.platypus import Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle  # noqa: E402

NAMES = {"A->B": "PC1 nach PC2", "B->A": "PC2 nach PC1"}
COLORS = {"A->B": "#1f6feb", "B->A": "#d4762a"}


def fig_image(fig, width_mm: float) -> Image:
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=200, bbox_inches="tight")
    plt.close(fig)
    buf.seek(0)
    img = Image(buf)
    scale = width_mm * mm / img.drawWidth
    img.drawWidth, img.drawHeight = img.drawWidth * scale, img.drawHeight * scale
    return img


def latency_plot(r: dict) -> Image:
    fig, ax = plt.subplots(figsize=(7, 2.6))
    for name, values in r["latency_ms"].items():
        ax.plot(range(1, len(values) + 1), values, "o-", ms=3, lw=1, color=COLORS[name], label=NAMES[name])
    ax.set_xlabel("Messung Nr.")
    ax.set_ylabel("Latenz (ms)")
    ax.grid(alpha=0.3)
    ax.legend(frameon=False, loc="center right")
    lo = min(min(v) for v in r["latency_ms"].values() if v)
    hi = max(max(v) for v in r["latency_ms"].values() if v)
    ax.set_ylim(lo - 5, hi + 5)
    return fig_image(fig, 165)


def duplex_plot(r: dict) -> Image:
    fig, ax = plt.subplots(figsize=(7, 2.4))
    for name, d in r["duplex"].items():
        trace = d["level_trace"]
        ax.plot(np.arange(len(trace)) * 0.1, trace, lw=1, color=COLORS[name], label=f"{NAMES[name]} ({d['freq_hz']:.0f} Hz)")
    ax.set_xlabel("Zeit (s)")
    ax.set_ylabel("Pegel (dBFS)")
    ax.grid(alpha=0.3)
    lo = min(min(d["level_trace"]) for d in r["duplex"].values())
    hi = max(max(d["level_trace"]) for d in r["duplex"].values())
    ax.set_ylim(lo - 2, hi + 4)  # room above the traces for the legend
    ax.legend(frameon=False, loc="upper center", ncol=2)
    return fig_image(fig, 165)


def table(rows: list[list[str]], widths: list[float], header: bool = True) -> Table:
    t = Table(rows, colWidths=[w * mm for w in widths])
    style = [
        ("FONT", (0, 0), (-1, -1), "Helvetica", 9),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.25, colors.HexColor("#d0d7de")),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        style += [("FONT", (0, 0), (-1, 0), "Helvetica-Bold", 9), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f0f3f6"))]
    t.setStyle(TableStyle(style))
    return t


def main() -> None:
    result_path, context_path, out_path = sys.argv[1:4]
    r = json.load(open(result_path))
    c = json.load(open(context_path, encoding="utf-8"))
    styles = getSampleStyleSheet()
    h1, h2, body = styles["Title"], styles["Heading2"], styles["BodyText"]
    small = ParagraphStyle("small", parent=body, fontSize=8.5, leading=11, textColor=colors.HexColor("#57606a"))
    p = lambda text, style=body: Paragraph(text, style)  # noqa: E731

    lat = {k: np.array(v) for k, v in r["latency_ms"].items()}
    story = [
        p("Kesher: analoge Ende-zu-Ende-Messung", h1),
        p(f"Heim-Testlabor, {c['date']}. Ein Messinterface spielt Testsignale in das Mikrofon "
          "einer Station und nimmt auf, was am Kopfhörer der anderen Station herauskommt. "
          "Gemessen wird also der ganze Weg: Mikrofoneingang, Audio-Engine, Netz, Server, "
          "zweite Station, Kopfhörerausgang."),
        Spacer(1, 6),
        p("Ergebnis auf einen Blick", h2),
    ]
    base = c.get("interface_baseline_ms")  # measured with a cable out -> in of the interface
    rows = [["Richtung", "gemessen", "Kesher netto", "95 %", "Streuung", "erkannt", "Aussetzer", "SINAD"]]
    for name, v in lat.items():
        d = r["duplex"][name]
        rows.append([
            NAMES[name],
            f"{np.median(v):.1f} ms",
            f"{np.median(v) - base:.1f} ms" if base else "-",
            f"{np.percentile(v, 95):.1f} ms",
            f"{v.max() - v.min():.1f} ms",
            f"{len(v)}/{len(v) + r['missed'][name]}",
            f"{d['dropouts']} in {d['seconds']:.0f} s",
            f"{d['sinad_db']:.1f} dB",
        ])
    story += [table(rows, [27, 19, 22, 17, 18, 16, 26, 17]), Spacer(1, 6)]
    if base:
        story.append(p(
            f"<b>Kesher netto</b> = gemessen minus {base:.1f} ms Eigenlatenz des Messinterfaces "
            "(Kabel direkt von Ausgang zu Eingang, gleiche Einstellungen, 20 von 20 Messungen exakt gleich). "
            "Das ist die Zeit von Mund zu Ohr über beide Stationen, inklusive ihrer USB-Soundkarten."))
    else:
        story.append(p(
            "<b>Wichtig zur Latenz:</b> Die Werte enthalten auch die Puffer des Messinterfaces; "
            "seine Eigenlatenz ist noch nicht gemessen."))

    story += [p("Latenz je Messung", h2), latency_plot(r), p(
        f"30 kurze Sweeps je Richtung (500 bis 4000 Hz, 40 ms, {r['level_dbfs']:.0f} dBFS), Verzögerung per "
        "Kreuzkorrelation auf das Sample genau. Beide Richtungen laufen durch PC2 (Puffer 10 ms statt "
        "2,7 ms an PC1), einmal über seinen Ausgang, einmal über seinen Eingang. Der Unterschied von "
        "etwa 7 ms kommt vermutlich daher, dass die Wiedergabe den ganzen Puffer vorhält, die "
        "Aufnahme nur einen Teil davon.", small)]

    story += [p("Vollduplex: beide sprechen gleichzeitig", h2), duplex_plot(r), p(
        "Beide Richtungen gleichzeitig mit Dauerton (600 und 1100 Hz), ausgewertet ohne die erste "
        "und letzte Sekunde. Aussetzer = Abschnitt von 5 ms, der mehr als 10 dB unter dem "
        "Median liegt. SINAD = Ton gegenüber Rauschen und Verzerrung zusammen.", small)]

    if c.get("cards"):
        story += [p("USB-Soundkarten der Stationen allein", h2)]
        story.append(table([["Puffer", "PC1 Umlauf", "PC2 Umlauf"]] + c["cards"], [60, 50, 50]))
        story.append(p(c.get("cards_note", ""), small))

    if c.get("repeats"):
        story += [p("Wiederholbarkeit", h2)]
        story.append(table([["Lauf", "PC1 nach PC2", "PC2 nach PC1"]] + c["repeats"], [60, 50, 50]))

    story += [p("Aufbau", h2)]
    setup = [
        ["Server", f"{c['server']['host']}, {c['server']['cpu']}, {c['server']['os']}, Kesher {c['server']['kesher']}"],
        ["Last am Server", f"CPU {c['server']['cpu_load']}, Speicher {c['server']['mem']}"],
    ]
    for s in c["stations"]:
        setup.append([s["name"], f"{s['cpu']}; {s['audio']}; Puffer {s['buffer']}"])
    setup += [
        ["Messplatz", f"{c['meter']['host']}; {c['meter']['interface']}"],
        ["Netz", c["network"]],
        ["Stationen", c["mode"]],
        ["Grundrauschen", f"Eingang 1: {r['noise_dbfs'][0]:.1f} dBFS, Eingang 2: {r['noise_dbfs'][1]:.1f} dBFS"],
    ]
    story.append(table(setup, [32, 132], header=False))

    story += [p("Statistik der Stationen (Minute der Messung)", h2)]
    story.append(table([[s["name"], s["minute"]] for s in c["stations"]], [32, 132], header=False))
    story.append(p(
        "„Verdeckt“ sind Pakete, die die Station selbst ergänzt hat. Sie entstehen hier vor allem an "
        "Anfang und Ende jedes Sweeps, wenn die Sprach-Erkennung den Strom öffnet und schließt "
        "(60 Sweeps); im Dauerton gab es keine Aussetzer.", small))

    story += [p("Einordnung", h2), p(
        c.get("conclusion", ""))]

    doc = SimpleDocTemplate(out_path, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm,
                            topMargin=16 * mm, bottomMargin=16 * mm, title="Kesher analoge Messung")
    doc.build(story)


if __name__ == "__main__":
    main()

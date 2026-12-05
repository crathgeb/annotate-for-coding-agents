#!/usr/bin/env python3
"""The "how it fits together" diagram for the README and the landing page, in light and dark.

    python3 marketing/brand/diagram/generate.py

Writes docs/assets/how-it-works-light.svg and docs/assets/how-it-works-dark.svg.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "docs" / "assets"

THEMES = {
    "light": dict(
        bg="#ffffff", card="#f6f8fa", card2="#ffffff", border="#d0d7de", text="#1f2328", muted="#59636e",
        faint="#8c959f", accent="#4c6ef5", accent2="#8b5cf6", zone="#f3f0ff", zone_border="#c9bcff",
        ok="#1a7f37", page="#ffffff", page_line="#d8dee4", shadow="#1f2328", shadow_op=".08",
    ),
    "dark": dict(
        bg="#0d1117", card="#161b22", card2="#0d1117", border="#30363d", text="#e6edf3", muted="#9198a1",
        faint="#6e7681", accent="#79a6ff", accent2="#b083ff", zone="#17142a", zone_border="#3d3466",
        ok="#3fb950", page="#1c2230", page_line="#2d3544", shadow="#000000", shadow_op=".5",
    ),
}

W, H = 960, 400
FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif"
MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"


def svg(t):
    c = THEMES[t]

    def card(x, y, w, h, title, sub):
        return f"""
  <g filter="url(#sh)"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" fill="{c['card']}" stroke="{c['border']}"/></g>
  <text x="{x + 20}" y="{y + 32}" class="h">{title}</text>
  <text x="{x + 20}" y="{y + 52}" class="s">{sub}</text>"""

    def arrow(x1, x2, y, label, back=False):
        a, b = (x2, x1) if back else (x1, x2)
        mid = (x1 + x2) / 2
        return f"""
  <line x1="{a}" y1="{y}" x2="{b + (8 if back else -8)}" y2="{y}" stroke="{c['accent2'] if not back else c['accent']}" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M{b} {y} l{10 if back else -10} -6 v12 z" fill="{c['accent2'] if not back else c['accent']}"/>
  <text x="{mid}" y="{y - 10}" class="a" text-anchor="middle">{label}</text>"""

    # Chrome card: a tiny browser with a marked-up page and the side panel.
    bx, by = 24, 70
    chrome = card(bx, by, 252, 262, "Chrome", "your dev site, as you browse it")
    chrome += f"""
  <g transform="translate({bx + 20} {by + 72})">
    <rect width="212" height="166" rx="9" fill="{c['page']}" stroke="{c['border']}"/>
    <path d="M0 9a9 9 0 0 1 9-9h194a9 9 0 0 1 9 9v13H0z" fill="{c['card2']}"/>
    <line x1="0" y1="22" x2="212" y2="22" stroke="{c['border']}"/>
    <circle cx="12" cy="11" r="3.2" fill="{c['faint']}"/><circle cx="23" cy="11" r="3.2" fill="{c['faint']}"/><circle cx="34" cy="11" r="3.2" fill="{c['faint']}"/>
    <rect x="48" y="6" width="96" height="10" rx="5" fill="{c['page_line']}"/>
    <rect x="12" y="36" width="96" height="9" rx="4.5" fill="{c['page_line']}"/>
    <rect x="12" y="52" width="116" height="6" rx="3" fill="{c['page_line']}"/>
    <rect x="12" y="64" width="112" height="6" rx="3" fill="{c['page_line']}"/>
    <rect x="12" y="88" width="62" height="20" rx="6" fill="{c['accent']}" opacity=".85"/>
    <rect x="6" y="82" width="74" height="32" rx="7" fill="none" stroke="{c['accent2']}" stroke-width="2.2" stroke-dasharray="5 4"/>
    <circle cx="80" cy="82" r="9" fill="{c['accent2']}"/><text x="80" y="86" class="n" text-anchor="middle">1</text>
    <rect x="12" y="128" width="116" height="6" rx="3" fill="{c['page_line']}"/>
    <rect x="12" y="140" width="96" height="6" rx="3" fill="{c['page_line']}"/>
    <line x1="140" y1="22" x2="140" y2="166" stroke="{c['border']}"/>
    <rect x="148" y="32" width="56" height="34" rx="6" fill="{c['card']}" stroke="{c['border']}"/>
    <rect x="154" y="40" width="40" height="5" rx="2.5" fill="{c['muted']}" opacity=".6"/>
    <rect x="154" y="51" width="30" height="5" rx="2.5" fill="{c['faint']}" opacity=".6"/>
    <rect x="148" y="74" width="56" height="46" rx="6" fill="{c['card']}" stroke="{c['accent2']}"/>
    <rect x="154" y="82" width="44" height="5" rx="2.5" fill="{c['muted']}" opacity=".6"/>
    <rect x="154" y="92" width="34" height="5" rx="2.5" fill="{c['faint']}" opacity=".6"/>
    <rect x="154" y="103" width="30" height="11" rx="4" fill="{c['ok']}"/>
    <text x="176" y="152" class="t" text-anchor="middle">side panel</text>
  </g>"""

    # The local machine zone around the server and the session.
    zx, zy, zw, zh = 356, 26, 580, 350
    zone = f"""
  <rect x="{zx}" y="{zy}" width="{zw}" height="{zh}" rx="20" fill="{c['zone']}" stroke="{c['zone_border']}" stroke-dasharray="6 6"/>
  <text x="{zx + 22}" y="{zy + 28}" class="z">RUNS ON YOUR MACHINE · NO ACCOUNT</text>"""

    sx, sy = 380, 92
    server = card(sx, sy, 208, 196, "Local server", "started by the plugin")
    server += f"""
  <g transform="translate({sx + 20} {sy + 74})">
    <rect width="168" height="28" rx="7" fill="{c['card2']}" stroke="{c['border']}"/>
    <text x="12" y="19" class="m">127.0.0.1</text>
    <text x="0" y="56" class="t">notes and screenshots on disk</text>
    <text x="0" y="78" class="t">a queue of jobs you approved</text>
    <text x="0" y="100" class="t">only your extension gets in</text>
  </g>"""

    cx, cy = 660, 92
    session = card(cx, cy, 252, 196, "Claude Code", "your session, in your repo")
    session += f"""
  <g transform="translate({cx + 20} {cy + 74})">
    <rect width="212" height="44" rx="8" fill="{c['card2']}" stroke="{c['border']}"/>
    <text x="12" y="19" class="b">Chat</text><text x="12" y="35" class="t">reads your code, edits nothing</text>
    <rect y="54" width="212" height="44" rx="8" fill="{c['card2']}" stroke="{c['accent2']}"/>
    <text x="12" y="73" class="b">Jobs</text><text x="12" y="89" class="t">a subagent, once you approve</text>
  </g>"""

    repo = f"""
  <g transform="translate({sx} 312)">
    <rect width="{cx + 252 - sx}" height="44" rx="12" fill="{c['card']}" stroke="{c['border']}"/>
    <path d="M18 15h13l4 4h11v13H18z" fill="none" stroke="{c['muted']}" stroke-width="1.6" stroke-linejoin="round"/>
    <text x="58" y="27" class="b">Your repo</text>
    <text x="{cx + 252 - sx - 18}" y="27" class="t" text-anchor="end">fix now · worktree · pull request · GitHub issue</text>
  </g>
  <line x1="{cx + 126}" y1="{cy + 196}" x2="{cx + 126}" y2="303" stroke="{c['accent2']}" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M{cx + 126} 312 l-6 -10 h12 z" fill="{c['accent2']}"/>"""

    arrows = arrow(276, 380, 168, "notes") + arrow(276, 380, 222, "answers", back=True)
    arrows += arrow(588, 660, 168, "wakes it") + arrow(588, 660, 222, "replies", back=True)

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="t d">
  <title id="t">How Annotate for Coding Agents fits together</title>
  <desc id="d">The Chrome extension sends your notes to a local server on 127.0.0.1, which wakes your Claude Code session. Chat only reads your code; a job changes your repo only after you approve it.</desc>
  <defs>
    <linearGradient id="ink" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="{c['accent']}"/><stop offset="1" stop-color="{c['accent2']}"/></linearGradient>
    <linearGradient id="inkv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{c['accent']}"/><stop offset="1" stop-color="{c['accent2']}"/></linearGradient>
    <filter id="sh" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="{c['shadow']}" flood-opacity="{c['shadow_op']}"/></filter>
    <style>
      text {{ font-family: {FONT}; }}
      .h {{ font-size: 17px; font-weight: 650; fill: {c['text']}; }}
      .s {{ font-size: 12.5px; fill: {c['muted']}; }}
      .t {{ font-size: 12px; fill: {c['muted']}; }}
      .b {{ font-size: 13px; font-weight: 600; fill: {c['text']}; }}
      .a {{ font-size: 11.5px; font-weight: 500; fill: {c['muted']}; }}
      .m {{ font-family: {MONO}; font-size: 12.5px; fill: {c['text']}; }}
      .n {{ font-size: 10px; font-weight: 700; fill: #fff; }}
      .z {{ font-size: 11px; font-weight: 600; letter-spacing: .08em; fill: {c['accent2']}; }}
    </style>
  </defs>
  <rect width="{W}" height="{H}" rx="24" fill="{c['bg']}"/>{zone}{chrome}{server}{session}{repo}{arrows}
</svg>
"""


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for t in THEMES:
        (OUT / f"how-it-works-{t}.svg").write_text(svg(t))
        print(OUT / f"how-it-works-{t}.svg")

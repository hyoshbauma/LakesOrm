"""Builds docs/lakesorm-examples.pdf, the LakesORM documentation.

    python3 -m venv .venv && .venv/bin/pip install reportlab pygments
    .venv/bin/python docs/make_pdf.py docs/lakesorm-examples.pdf

Needs macOS for the Menlo font (falls back to Courier elsewhere). The version comes from package.json.
"""
import os
import re
import sys
from xml.sax.saxutils import escape

from pygments.lexers import BashLexer, TypeScriptLexer
from pygments.token import Token
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.fonts import addMapping
from reportlab.platypus import (PageBreak, KeepTogether, ListFlowable, ListItem, Paragraph, SimpleDocTemplate,
                                Spacer, Table, TableStyle, XPreformatted)

OUT = sys.argv[1]

# --- fonts --------------------------------------------------------------------------
try:
    for index, name in enumerate(["Mono", "Mono-Bold", "Mono-Italic", "Mono-BoldItalic"]):
        pdfmetrics.registerFont(TTFont(name, "/System/Library/Fonts/Menlo.ttc", subfontIndex=index))
    addMapping("Mono", 0, 0, "Mono"); addMapping("Mono", 1, 0, "Mono-Bold")
    addMapping("Mono", 0, 1, "Mono-Italic"); addMapping("Mono", 1, 1, "Mono-BoldItalic")
    MONO = "Mono"
except Exception:
    MONO = "Courier"

# --- palette ------------------------------------------------------------------------
INK = colors.HexColor("#1f2933")
MUTED = colors.HexColor("#52606d")
ACCENT = colors.HexColor("#3b6fd4")
BANNER = colors.HexColor("#1b2233")
CODE_BG = colors.HexColor("#1e2430")
CODE_TAB = colors.HexColor("#2a3142")
PAGE_W = A4[0] - 36 * mm

# One Dark-like token colours
THEME = {
    "default": "#d7dae0",
    "keyword": "#c678dd",
    "type": "#e5c07b",
    "string": "#98c379",
    "number": "#d19a66",
    "comment": "#7f8696",
    "function": "#61afef",
    "decorator": "#e5c07b",
    "property": "#e06c75",
    "punct": "#abb2bf",
}
TYPE_NAMES = {"string", "number", "boolean", "Date", "Promise", "null", "undefined", "void", "any", "unknown"}

# --- styles -------------------------------------------------------------------------
title = ParagraphStyle("t", fontName="Helvetica-Bold", fontSize=24, leading=29, textColor=colors.white)
subtitle = ParagraphStyle("s", fontName="Helvetica", fontSize=10.5, leading=15, textColor=colors.HexColor("#c9d3e3"))
h1 = ParagraphStyle("h1", fontName="Helvetica-Bold", fontSize=14.5, leading=18, textColor=INK)
badge = ParagraphStyle("badge", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=colors.white, alignment=1)
body = ParagraphStyle("b", fontName="Helvetica", fontSize=9.6, leading=14, textColor=INK, spaceAfter=6)
code_line = ParagraphStyle("cl", fontName=MONO, fontSize=7.5, leading=10.2, textColor=colors.HexColor(THEME["default"]))
tab_style = ParagraphStyle("tab", fontName=MONO, fontSize=7.3, leading=9, textColor=colors.HexColor("#9aa4b8"))


def inline(text):
    """`<font face='Courier'>x</font>` in the content becomes a highlighted inline code span."""
    return re.sub(r"<font face='Courier'>(.*?)</font>",
                  rf"<font face='{MONO}' size='8.6' color='#a3307a' backColor='#f3eef7'>&nbsp;\1&nbsp;</font>", text)


def p(text):
    return Paragraph(inline(text), body)


def bullets(items):
    return ListFlowable([ListItem(Paragraph(inline(i), body), leftIndent=14, value="circle") for i in items],
                        bulletType="bullet", start="circle", leftIndent=14, bulletFontSize=6,
                        bulletColor=ACCENT, bulletOffsetY=-2)


class Heading(list):
    """A section heading: kept on the same page as what follows it."""


def h(text):
    number, _, label = text.partition(". ")
    head = Table([[Paragraph(number, badge), Paragraph(label, h1)]], colWidths=[10 * mm, PAGE_W - 10 * mm])
    head.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, 0), ACCENT),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (1, 0), (1, 0), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LINEBELOW", (1, 0), (1, 0), 0.8, colors.HexColor("#d9e2ec")),
    ]))
    return Heading([Spacer(1, 10), head, Spacer(1, 8)])


def colour_for(ttype, value, next_value):
    if ttype in Token.Comment:
        return THEME["comment"], True
    if ttype in Token.String:
        return THEME["string"], False
    if ttype in Token.Number:
        return THEME["number"], False
    if ttype in Token.Keyword or ttype in Token.Operator.Word:
        if value in TYPE_NAMES:
            return THEME["type"], False
        return THEME["keyword"], False
    if ttype in Token.Name:
        if value.startswith("@"):
            return THEME["decorator"], False
        if value in TYPE_NAMES or (value[:1].isupper() and value[:1].isalpha()):
            return THEME["type"], False
        if next_value.startswith("("):
            return THEME["function"], False
        return THEME["default"], False
    if ttype in Token.Operator or ttype in Token.Punctuation:
        return THEME["punct"], False
    return THEME["default"], False


def highlight(source, lexer=None):
    """TypeScript source -> one reportlab markup string per line."""
    tokens = [t for t in (lexer or TypeScriptLexer(stripnl=False, ensurenl=False)).get_tokens(source)]
    lines, current = [], []
    for i, (ttype, value) in enumerate(tokens):
        # the next non-blank token tells a call (name followed by "(") from a plain name
        nxt = next((v for _, v in tokens[i + 1:] if v.strip()), "")
        colour, italic = colour_for(ttype, value, nxt)
        # decorators come as "@" + name: colour both
        if ttype in Token.Name and i > 0 and tokens[i - 1][1] == "@":
            colour = THEME["decorator"]
        parts = value.split("\n")
        for j, part in enumerate(parts):
            if j > 0:
                lines.append("".join(current)); current = []
            if part:
                text = escape(part)
                if italic:
                    text = f"<i>{text}</i>"
                current.append(f"<font color='{colour}'>{text}</font>")
    lines.append("".join(current))
    return lines


HERE = os.path.dirname(os.path.abspath(__file__))
EMOJI_DIR = os.path.join(HERE, "pdf-assets", "emoji")
EMOJI_FILES = {"\u2705": "success", "\u26a0": "warn", "\u274c": "fail"}


def emoji_imgs(line):
    """The PDF fonts have no emoji: each one becomes a picture two monospace characters wide."""
    line = line.replace("\ufe0f", "")
    for ch, name in EMOJI_FILES.items():
        # exactly two characters of Menlo wide (0.602 em each), the emoji centred in it
        w = code_line.fontSize * 0.602 * 2
        line = line.replace(ch, f"<img src='{EMOJI_DIR}/{name}-code.png' width='{w:.3f}' height='{w * 7.2 / 9:.3f}' valign='-1.2'/>")
    return line


def c(text, lang='ts'):
    text = text.strip("\n")
    file_name = None
    first, _, rest = text.partition("\n")
    if first.startswith("// src/"):
        file_name, text = first[3:], rest

    # the Bash lexer needs a newline after a comment on the last line, or it is not a comment
    highlighted = highlight(text, BashLexer(stripnl=False, ensurenl=True) if lang == 'sh' else None)
    if lang == 'sh' and len(highlighted) > len(text.split("\n")):
        highlighted = highlighted[:len(text.split("\n"))]
    lines = [emoji_imgs(line) or "&#160;" for line in highlighted]
    # one row: a code block is never split across pages; one that does not fit moves whole to the next page
    rows = [[XPreformatted("\n".join(lines), code_line)]]
    style = [
        ("BACKGROUND", (0, 0), (-1, -1), CODE_BG),
        ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, 0), 8), ("BOTTOMPADDING", (0, -1), (-1, -1), 8),
    ]
    if file_name:
        rows.insert(0, [Paragraph(f"<font color='#ff5f57'>&#9679;</font> <font color='#febc2e'>&#9679;</font> "
                                  f"<font color='#28c840'>&#9679;</font>&nbsp;&nbsp;&nbsp;{escape(file_name)}", tab_style)])
        style += [
            ("BACKGROUND", (0, 0), (-1, 0), CODE_TAB),
            ("TOPPADDING", (0, 0), (-1, 0), 5), ("BOTTOMPADDING", (0, 0), (-1, 0), 5),
            ("TOPPADDING", (0, 1), (-1, 1), 8),
        ]
    table = Table(rows, colWidths=[PAGE_W], cornerRadii=[5, 5, 5, 5])
    table.setStyle(TableStyle(style))
    return KeepTogether([Spacer(1, 2), table, Spacer(1, 10)])

cell = ParagraphStyle("cell", fontName="Helvetica", fontSize=8.6, leading=11.5, textColor=INK)
cell_head = ParagraphStyle("cellh", fontName="Helvetica-Bold", fontSize=8.6, leading=11.5, textColor=colors.white)


cell_mono = ParagraphStyle("cellm", fontName=MONO, fontSize=7.9, leading=11.5, textColor=colors.HexColor("#a3307a"))


def ref_table(head, rows, widths, mono=()):
    def cell_of(i, v):
        if i in mono:
            return Paragraph(re.sub(r"</?font[^>]*>", "", v), cell_mono)
        return Paragraph(inline(v), cell)
    data = [[Paragraph(h_, cell_head) for h_ in head]] + [[cell_of(i, v) for i, v in enumerate(row)] for row in rows]
    t = Table(data, colWidths=[w * PAGE_W for w in widths], repeatRows=1, cornerRadii=[4, 4, 4, 4])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), ACCENT),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f5f7fa")]),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, colors.HexColor("#e4e9f0")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return [Spacer(1, 2), t, Spacer(1, 10)]



def part(label, title_text, text, first=False):
    """A part of the document: a band above the sections it groups."""
    band = Table([[Paragraph(label.upper(), ParagraphStyle("pl", fontName="Helvetica-Bold", fontSize=8.5, leading=11,
                                                           textColor=colors.HexColor("#7fa7ff")))],
                  [Paragraph(title_text, ParagraphStyle("pt", fontName="Helvetica-Bold", fontSize=20, leading=24,
                                                        textColor=colors.white))],
                  [Paragraph(inline(text).replace("#a3307a", "#ffd479").replace("#f3eef7", "#2a3550"),
                             ParagraphStyle("pd", fontName="Helvetica", fontSize=9.5, leading=13,
                                            textColor=colors.HexColor("#c9d3e3")))]],
                 colWidths=[PAGE_W], cornerRadii=[6, 6, 6, 6])
    band.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), ACCENT if not first else ACCENT),
        ("BACKGROUND", (0, 0), (-1, -1), BANNER),
        ("LEFTPADDING", (0, 0), (-1, -1), 14), ("RIGHTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, 0), 12), ("BOTTOMPADDING", (0, -1), (-1, -1), 12),
        ("TOPPADDING", (0, 1), (-1, -1), 2),
    ]))
    return [Heading([Spacer(1, 4 if first else 0), band, Spacer(1, 6)])]


def M(text):
    """Inline code."""
    return f"<font face='Courier'>{text}</font>"


# --- flow diagrams: how a call reaches the database --------------------------------------------
from reportlab.graphics.shapes import Drawing, Rect, String, Line, Polygon
from reportlab.pdfbase.pdfmetrics import stringWidth

FLOW_COLOURS = {
    "model":   ("#e8f0ff", "#3b6fd4"),
    "builder": ("#f1ebfb", "#7b4fc4"),
    "sql":     ("#fff5dc", "#c98a12"),
    "db":      ("#e4f5ec", "#2f9e66"),
    "tx":      ("#eef1f5", "#5b6b7c"),
    "crypt":   ("#fde8ef", "#c43d6b"),
}


def _fit(text, font, size, width):
    while size > 5 and stringWidth(text, font, size) > width:
        size -= 0.2
    return size


def flow(steps, back=None):
    """A row of boxes joined by arrows: steps are (kind, title, detail); `back` labels the dashed return line."""
    n = len(steps)
    gap, box_h = 8 * mm, 15 * mm
    box_w = (PAGE_W - (n - 1) * gap) / n
    ret_h = 8 * mm if back else 0
    d = Drawing(PAGE_W, box_h + ret_h + 2)
    top = ret_h + 1
    for i, (kind, title_text, detail) in enumerate(steps):
        fill, stroke = FLOW_COLOURS[kind]
        x = i * (box_w + gap)
        d.add(Rect(x, top, box_w, box_h, rx=4, ry=4, fillColor=colors.HexColor(fill),
                   strokeColor=colors.HexColor(stroke), strokeWidth=1))
        size = _fit(title_text, "Helvetica-Bold", 8.6, box_w - 6)
        d.add(String(x + box_w / 2, top + box_h - 6 * mm + 1.5, title_text, fontName="Helvetica-Bold", fontSize=size,
                     fillColor=colors.HexColor(stroke), textAnchor="middle"))
        if detail:
            size = _fit(detail, MONO, 6.8, box_w - 6)
            d.add(String(x + box_w / 2, top + 3.6 * mm, detail, fontName=MONO, fontSize=size,
                         fillColor=colors.HexColor("#3e4c59"), textAnchor="middle"))
        if i < n - 1:
            y = top + box_h / 2
            x1, x2 = x + box_w + 1.2, x + box_w + gap - 1.2
            d.add(Line(x1, y, x2 - 2.2, y, strokeColor=colors.HexColor("#7b8794"), strokeWidth=1.2))
            d.add(Polygon([x2, y, x2 - 3, y + 2.2, x2 - 3, y - 2.2], fillColor=colors.HexColor("#7b8794"), strokeWidth=0))
    if back:
        y = 3.2 * mm
        first_x, last_x = box_w / 2, (n - 1) * (box_w + gap) + box_w / 2
        grey = colors.HexColor("#9aa5b1")
        d.add(Line(last_x, top - 1, last_x, y, strokeColor=grey, strokeWidth=0.9, strokeDashArray=[2, 2]))
        d.add(Line(last_x, y, first_x, y, strokeColor=grey, strokeWidth=0.9, strokeDashArray=[2, 2]))
        d.add(Line(first_x, y, first_x, top - 3, strokeColor=grey, strokeWidth=0.9, strokeDashArray=[2, 2]))
        d.add(Polygon([first_x, top - 1, first_x - 2, top - 4, first_x + 2, top - 4], fillColor=grey, strokeWidth=0))
        label = back
        w = stringWidth(label, "Helvetica-Oblique", 7.2) + 8
        mid = (first_x + last_x) / 2
        d.add(Rect(mid - w / 2, y - 3.2 * mm / 2, w, 3.2 * mm, fillColor=colors.white, strokeColor=None, strokeWidth=0))
        d.add(String(mid, y - 0.9 * mm, label, fontName="Helvetica-Oblique", fontSize=7.2,
                     fillColor=colors.HexColor("#52606d"), textAnchor="middle"))
    return [Spacer(1, 2), d, Spacer(1, 8)]

# =====================================================================================
# Design: cover, contents, a colour per part, page header and footer, callouts, diagrams
# =====================================================================================
import json
import math
from reportlab.graphics.shapes import Circle, Ellipse, PolyLine, Image as DImage
from reportlab.platypus import BaseDocTemplate, PageTemplate, Frame, NextPageTemplate, Flowable
from reportlab.platypus.flowables import PageBreakIfNotEmpty
from reportlab.platypus.tableofcontents import TableOfContents

VERSION = json.load(open(os.path.join(HERE, '..', 'package.json')))['version']
NAVY = colors.HexColor("#0f172a")
SLATE = colors.HexColor("#64748b")
LINE = colors.HexColor("#e2e8f0")

# number: (name, colour, light background, bright colour on navy)
PARTS = {
    0: ("Overview", "#334155", "#f1f5f9", "#cbd5e1"),
    1: ("Getting started", "#2563eb", "#eaf1ff", "#93b4ff"),
    2: ("Model queries", "#0d9488", "#e3f6f3", "#5eead4"),
    3: ("Builder queries", "#7c3aed", "#f1ebfe", "#c4b5fd"),
    4: ("DB queries", "#d97706", "#fff4e2", "#fcd34d"),
    5: ("Aliases", "#0891b2", "#e0f4f8", "#67e8f9"),
    6: ("Tools", "#db2777", "#fde9f2", "#f9a8d4"),
}
CURRENT = {"part": 0}
SECTIONS = {n: [] for n in PARTS}


def CF(text):
    return "<font face='Courier'>" + text + "</font>"


def C(value):
    return colors.HexColor(value) if isinstance(value, str) else value


def pc(n=None):
    return C(PARTS[CURRENT["part"] if n is None else n][1])


def pl(n=None):
    return C(PARTS[CURRENT["part"] if n is None else n][2])


h1 = ParagraphStyle("h1", fontName="Helvetica-Bold", fontSize=17, leading=21, textColor=INK)
eyebrow_style = ParagraphStyle("eb", fontName="Helvetica-Bold", fontSize=7, leading=9, textColor=SLATE)
caption_style = ParagraphStyle("cap", fontName="Helvetica-Oblique", fontSize=7.8, leading=10, textColor=SLATE, alignment=1)
callout_body = ParagraphStyle("cb", parent=body, spaceAfter=0)


class Marker(Flowable):
    """Takes no room: tells the document where a part or a section starts (contents, outline, page header)."""

    def __init__(self, level, text, part, section="", toc=True):
        super().__init__()
        self.level, self.text, self.part, self.section, self.toc = level, text, part, section, toc

    def wrap(self, aw, ah):
        return 0, 0

    def draw(self):
        pass


def num_badge(number, colour):
    d = Drawing(10 * mm, 10 * mm)
    d.add(Rect(0, 0, 10 * mm, 10 * mm, rx=2.6 * mm, ry=2.6 * mm, fillColor=colour, strokeColor=None))
    d.add(String(5 * mm, 3.4 * mm, number, fontName="Helvetica-Bold", fontSize=12 if len(number) < 2 else 11,
                 fillColor=colors.white, textAnchor="middle"))
    return d


def h(text):
    number, _, label = text.partition(". ")
    n = CURRENT["part"]
    SECTIONS[n].append((number, label))
    eyebrow = Paragraph(f"<font color='{PARTS[n][1]}'>PART {n}</font>&nbsp;&nbsp;·&nbsp;&nbsp;{PARTS[n][0].upper()}",
                        eyebrow_style)
    head = Table([[num_badge(number, pc()), [eyebrow, Spacer(1, 1.5), Paragraph(label, h1)]]],
                 colWidths=[13 * mm, PAGE_W - 13 * mm])
    head.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
    ]))
    rule = Drawing(PAGE_W, 3)
    rule.add(Rect(0, 1, PAGE_W, 0.7, fillColor=LINE, strokeColor=None))
    rule.add(Rect(0, 0.35, 24 * mm, 2, rx=1, ry=1, fillColor=pc(), strokeColor=None))
    return Heading([Spacer(1, 14), Marker(1, f"{number}.  {label}", n, label), head, Spacer(1, 6), rule, Spacer(1, 10)])


def bullets(items):
    return ListFlowable([ListItem(Paragraph(inline(i), body), leftIndent=14, value="circle") for i in items],
                        bulletType="bullet", start="circle", leftIndent=14, bulletFontSize=6,
                        bulletColor=pc(), bulletOffsetY=-2)


def ref_table(head, rows, widths, mono=()):
    def cell_of(i, v):
        if i in mono:
            return Paragraph(re.sub(r"</?font[^>]*>", "", v), cell_mono)
        return Paragraph(inline(v), cell)
    data = [[Paragraph(h_, cell_head) for h_ in head]] + [[cell_of(i, v) for i, v in enumerate(row)] for row in rows]
    t = Table(data, colWidths=[w * PAGE_W for w in widths], repeatRows=1, cornerRadii=[5, 5, 5, 5])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), pc()),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
        ("BOX", (0, 0), (-1, -1), 0.5, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
    ]))
    return [Spacer(1, 2), t, Spacer(1, 10)]


class PartHero(Flowable):
    """The opening band of a part: its number, title, what it covers, and its sections."""

    def __init__(self, n, title_text, text):
        super().__init__()
        self.n, self.title_text, self.text = n, title_text, text

    def _chips(self, width):
        rows, row, x = [], [], 0
        for number, label in SECTIONS[self.n]:
            t = f"{number}   {label.split(':')[0]}"
            w = stringWidth(t, "Helvetica-Bold", 8) + 14
            if row and x + w > width:
                rows.append(row); row, x = [], 0
            row.append((t, w)); x += w + 5
        if row:
            rows.append(row)
        return rows

    def wrap(self, aw, ah):
        self.width = aw
        bright, back = PARTS[self.n][3], "#1e293b"
        text = inline(self.text).replace("#a3307a", bright).replace("#f3eef7", back)
        self.desc = Paragraph(text, ParagraphStyle("hd", fontName="Helvetica", fontSize=10.5, leading=15,
                                                   textColor=colors.HexColor("#cbd5e1")))
        _, self.dh = self.desc.wrap(aw - 64 * mm, 1000)
        self.rows = self._chips(aw - 24 * mm)
        self.height = 36 * mm + self.dh + len(self.rows) * 8 * mm + 8 * mm
        return aw, self.height

    def draw(self):
        c, W, H, n = self.canv, self.width, self.height, self.n
        colour, bright = pc(n), C(PARTS[n][3])
        c.saveState()
        clip = c.beginPath(); clip.roundRect(0, 0, W, H, 12)
        c.clipPath(clip, stroke=0, fill=0)
        c.setFillColor(NAVY); c.rect(0, 0, W, H, fill=1, stroke=0)
        for x, y, r, a in [(W - 14 * mm, H + 4 * mm, 46 * mm, 0.55), (W - 58 * mm, -18 * mm, 30 * mm, 0.28),
                           (W + 6 * mm, 12 * mm, 24 * mm, 0.35)]:
            c.setFillColor(colour); c.setFillAlpha(a); c.circle(x, y, r, fill=1, stroke=0)
        c.setFillAlpha(0.13); c.setFillColor(colors.white); c.setFont("Helvetica-Bold", 92)
        c.drawRightString(W - 8 * mm, H - 36 * mm, f"0{n}")
        c.setFillAlpha(1)
        c.setFillColor(bright); c.setFont("Helvetica-Bold", 8.5)
        c.drawString(12 * mm, H - 12 * mm, f"PART {n}")
        c.setFillColor(colour); c.roundRect(12 * mm, H - 15.5 * mm, 16 * mm, 1.8, 0.9, fill=1, stroke=0)
        c.setFillColor(colors.white); c.setFont("Helvetica-Bold", 26)
        c.drawString(12 * mm, H - 27 * mm, self.title_text)
        self.desc.drawOn(c, 12 * mm, H - 31 * mm - self.dh)
        y = H - 31 * mm - self.dh - 10 * mm
        c.setFont("Helvetica-Bold", 8)
        for row in self.rows:
            x = 12 * mm
            for t, w in row:
                c.setFillColor(colors.white); c.setFillAlpha(0.09)
                c.roundRect(x, y, w, 6 * mm, 3 * mm, fill=1, stroke=0)
                c.setFillAlpha(1); c.setStrokeColor(bright); c.setLineWidth(0.5); c.setStrokeAlpha(0.5)
                c.roundRect(x, y, w, 6 * mm, 3 * mm, fill=0, stroke=1)
                c.setStrokeAlpha(1); c.setFillColor(colors.white)
                c.drawString(x + 7, y + 2.1 * mm, t)
                x += w + 5
            y -= 8 * mm
        c.restoreState()


def part(label, title_text, text, first=False):
    n = int(label.split()[-1])
    CURRENT["part"] = n
    return [PageBreakIfNotEmpty(), Heading([Marker(0, f"Part {n}  ·  {title_text}", n), PartHero(n, title_text, text), Spacer(1, 12)])]


CALLOUT = {"note": ("#2563eb", "#eff6ff"), "upgrade": ("#d97706", "#fffbeb"), "warn": ("#dc2626", "#fef2f2"),
           "tip": ("#0d9488", "#f0fdfa")}


def callout(kind, text):
    colour, back = CALLOUT[kind]
    icon = Drawing(6.5 * mm, 6.5 * mm)
    icon.add(Circle(3.25 * mm, 3.25 * mm, 3.25 * mm, fillColor=C(colour), strokeColor=None))
    if kind == "upgrade":
        cx, cy = 3.25 * mm, 3.25 * mm
        icon.add(Polygon([cx, cy + 2.3 * mm, cx - 1.9 * mm, cy + 0.2 * mm, cx - 0.7 * mm, cy + 0.2 * mm,
                          cx - 0.7 * mm, cy - 2.1 * mm, cx + 0.7 * mm, cy - 2.1 * mm, cx + 0.7 * mm, cy + 0.2 * mm,
                          cx + 1.9 * mm, cy + 0.2 * mm], fillColor=colors.white, strokeColor=None))
    else:
        glyph = {"note": "i", "warn": "!", "tip": "?"}[kind]
        icon.add(String(3.25 * mm, 1.95 * mm, glyph, fontName="Helvetica-Bold", fontSize=10, fillColor=colors.white,
                        textAnchor="middle"))
    t = Table([[icon, Paragraph(inline(text), callout_body)]], colWidths=[11 * mm, PAGE_W - 11 * mm],
              cornerRadii=[5, 5, 5, 5])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), C(back)),
        ("LINEBEFORE", (0, 0), (0, -1), 3, C(colour)),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (0, -1), 9), ("LEFTPADDING", (1, 0), (1, -1), 2),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    return KeepTogether([Spacer(1, 2), t, Spacer(1, 10)])


# --- drawing helpers --------------------------------------------------------------------
def _txt(d, x, y, s, size=8, col=INK, font="Helvetica", anchor="start", width=None):
    if width:
        size = _fit(s, font, size, width)
    d.add(String(x, y, s, fontName=font, fontSize=size, fillColor=C(col), textAnchor=anchor))


def _box(d, x, y, w, h_, fill, stroke=None, r=3, sw=0.8, shadow=False, dash=None):
    if shadow:
        d.add(Rect(x + 0.9, y - 1.3, w, h_, rx=r, ry=r, fillColor=colors.HexColor("#e2e8f0"), strokeColor=None))
    d.add(Rect(x, y, w, h_, rx=r, ry=r, fillColor=C(fill) if fill else None, strokeColor=C(stroke) if stroke else None,
               strokeWidth=sw, strokeDashArray=dash))


def _arrow(d, x1, y1, x2, y2, col="#94a3b8", sw=1.1, dash=None, head=3.2):
    ang = math.atan2(y2 - y1, x2 - x1)
    bx, by = x2 - head * math.cos(ang), y2 - head * math.sin(ang)
    d.add(Line(x1, y1, bx, by, strokeColor=C(col), strokeWidth=sw, strokeDashArray=dash))
    px, py = -math.sin(ang) * head * 0.68, math.cos(ang) * head * 0.68
    d.add(Polygon([x2, y2, bx + px, by + py, bx - px, by - py], fillColor=C(col), strokeColor=None, strokeWidth=0))


def _cylinder(d, cx, y, w, h_, fill="#dcfce7", stroke="#16a34a", top="#bbf7d0"):
    e = h_ * 0.15
    d.add(Ellipse(cx, y + e, w / 2, e, fillColor=C(fill), strokeColor=C(stroke), strokeWidth=0.9))
    d.add(Rect(cx - w / 2, y + e, w, h_ - 2 * e, fillColor=C(fill), strokeColor=None))
    d.add(Line(cx - w / 2, y + e, cx - w / 2, y + h_ - e, strokeColor=C(stroke), strokeWidth=0.9))
    d.add(Line(cx + w / 2, y + e, cx + w / 2, y + h_ - e, strokeColor=C(stroke), strokeWidth=0.9))
    d.add(Ellipse(cx, y + h_ - e, w / 2, e, fillColor=C(top), strokeColor=C(stroke), strokeWidth=0.9))


def _lines(d, x, y, text, size, col, font="Helvetica", anchor="middle", leading=None, width=None):
    """Several lines (split on \\n), the first at y, going down."""
    for i, line in enumerate(text.split("\n")):
        _txt(d, x, y - i * (leading or size * 1.25), line, size, col, font, anchor, width)


def figure(drawing, caption=None):
    items = [Spacer(1, 4), drawing]
    if caption:
        items += [Spacer(1, 5), Paragraph(caption, caption_style)]
    return KeepTogether(items + [Spacer(1, 12)])


# --- diagrams -----------------------------------------------------------------------------
def architecture():
    W, lh, gap, lw = PAGE_W, 16 * mm, 9 * mm, 33 * mm
    layers = [
        (1, "Your project", "the code you write", ["Table models", "DB.table()", "DB.rawQuery()", "DB.transaction()", "Seeds", "lakes CLI"]),
        (3, "Query layer", "typed calls become SQL", ["Query builders", "Joins", "Eager loading", "Writes", "Schema builders", "TransactionBuilder"]),
        (4, "Runtime", "runs the query", ["Hydrator", "Dialect", "LakesCrypto", "LakesPool", "LakesLogger"]),
    ]
    gaps = [("builds a query", "typed rows"), ("SQL & params", "camelCase, decrypted"), ("DB_DRIVER picks the pool", "typed rows")]
    cyl = 20 * mm
    H = 3 * lh + 3 * gap + cyl + 2
    d = Drawing(W, H)
    y = H - lh - 1
    for i, (n, name, sub, chips) in enumerate(layers):
        colour, light = PARTS[n][1], PARTS[n][2]
        _box(d, 0, y, W, lh, light, colour, r=6, sw=0.9, shadow=True)
        _txt(d, 5 * mm, y + lh / 2 + 0.8, name, 9.6, colour, "Helvetica-Bold")
        _txt(d, 5 * mm, y + lh / 2 - 8, sub, 6.6, SLATE)
        k, cg = len(chips), 2.2 * mm
        cw = (W - lw - 3 * mm - (k - 1) * cg) / k
        for j, chip in enumerate(chips):
            x = lw + j * (cw + cg)
            _box(d, x, y + 3.3 * mm, cw, lh - 6.6 * mm, "#ffffff", colour, r=3.5, sw=0.6)
            _txt(d, x + cw / 2, y + lh / 2 - 2.6, chip, 7.4, INK, "Helvetica-Bold", "middle", cw - 5)
        down, up = gaps[i]
        top, bottom = y - 0.8, y - gap + 0.8
        if i == len(layers) - 1:
            bus = y - gap * 0.55
            _arrow(d, W * 0.44, top, W * 0.44, bus, "#64748b", head=0.1)
            _arrow(d, W * 0.56, bus, W * 0.56, top, "#64748b")
            d.add(Line(W * 0.2, bus, W * 0.8, bus, strokeColor=C("#64748b"), strokeWidth=1.1))
            for k, bx in enumerate((W * 0.2, W * 0.5, W * 0.8)):
                _arrow(d, bx, bus, bx, cyl + 0.8, "#64748b" if k < 2 else "#cbd5e1", dash=None if k < 2 else [2, 2])
            _txt(d, W * 0.44 - 2.2 * mm, bus + 2.2 * mm, down, 6.8, SLATE, "Helvetica-Oblique", "end")
            _txt(d, W * 0.56 + 2.2 * mm, bus + 2.2 * mm, up, 6.8, SLATE, "Helvetica-Oblique", "start")
            y -= lh + gap
            continue
        _arrow(d, W * 0.44, top, W * 0.44, bottom, "#64748b")
        _arrow(d, W * 0.56, bottom, W * 0.56, top, "#64748b")
        _txt(d, W * 0.44 - 2.2 * mm, y - gap / 2 - 2.4, down, 6.8, SLATE, "Helvetica-Oblique", "end")
        _txt(d, W * 0.56 + 2.2 * mm, y - gap / 2 - 2.4, up, 6.8, SLATE, "Helvetica-Oblique", "start")
        y -= lh + gap
    # the databases, one pool each: PostgreSQL and SQLite; MySQL not yet
    dbs = [(W * 0.2, "PostgreSQL", "PostgresPool · pg", True), (W * 0.5, "SQLite", "SqlitePool · bun:sqlite", True),
           (W * 0.8, "MySQL", "MySqlPool · not yet", False)]
    for cx, name, sub, live in dbs:
        if live:
            _cylinder(d, cx, 0, 40 * mm, cyl)
            _txt(d, cx, cyl * 0.42, name, 10, "#15803d", "Helvetica-Bold", "middle")
            _txt(d, cx, cyl * 0.42 - 9, sub, 6.6, "#166534", MONO, "middle")
        else:
            _cylinder(d, cx, 0, 40 * mm, cyl, fill="#f8fafc", stroke="#cbd5e1", top="#f1f5f9")
            _txt(d, cx, cyl * 0.42, name, 10, "#94a3b8", "Helvetica-Bold", "middle")
            _txt(d, cx, cyl * 0.42 - 9, sub, 6.6, "#94a3b8", MONO, "middle")
    return d


def entry_points():
    W = PAGE_W
    rows = [
        (2, "Model queries", "Part 2", [("model", "Model", "userTable.where(...)"), ("builder", "Query builder", "QueryBuilder<User>"),
                                        ("sql", "SQL & params", "WHERE last_name = $1"), ("db", "Database", "LakesPool")]),
        (3, "Builder queries", "Part 3", [("builder", "Query builder", "createQuery()..."), ("sql", "SQL & params", "build()"),
                                          ("db", "Database", "execute()")]),
        (4, "DB queries", "Part 4", [("sql", "SQL & params", "DB.rawQuery(sql, params)"), ("db", "Database", "LakesPool")]),
    ]
    lw, cols, gap, bh, rg = 31 * mm, 4, 6.5 * mm, 12.5 * mm, 4.5 * mm
    bw = (W - lw - (cols - 1) * gap) / cols
    H = 3 * bh + 2 * rg + 2
    d = Drawing(W, H)
    for r, (n, name, part_label, steps) in enumerate(rows):
        y = H - (r + 1) * bh - r * rg - 1
        colour, light = PARTS[n][1], PARTS[n][2]
        _box(d, 0, y + 1 * mm, lw - 6 * mm, bh - 2 * mm, colour, None, r=4)
        _txt(d, (lw - 6 * mm) / 2, y + bh / 2 + 0.4, name, 8.2, "#ffffff", "Helvetica-Bold", "middle")
        _txt(d, (lw - 6 * mm) / 2, y + bh / 2 - 7.6, part_label, 6.4, light, "Helvetica", "middle")
        start = cols - len(steps)
        first_x = lw + start * (bw + gap)
        _arrow(d, lw - 6 * mm + 1.5, y + bh / 2, first_x - 1.2, y + bh / 2, colour, 1, [2, 2])
        for k, (kind, title_text, detail) in enumerate(steps):
            x = lw + (start + k) * (bw + gap)
            fill, stroke = FLOW_COLOURS[kind]
            _box(d, x, y, bw, bh, fill, stroke, r=4, sw=0.9, shadow=True)
            _txt(d, x + bw / 2, y + bh - 4.9 * mm, title_text, 8.2, stroke, "Helvetica-Bold", "middle", bw - 5)
            _txt(d, x + bw / 2, y + 2.9 * mm, detail, 6.4, "#3e4c59", MONO, "middle", bw - 5)
            if k < len(steps) - 1:
                _arrow(d, x + bw + 1.2, y + bh / 2, x + bw + gap - 1.2, y + bh / 2, "#7b8794", 1.2)
    return d


class Card(Flowable):
    def __init__(self, width, n, title_text, text, height=None):
        super().__init__()
        self.w, self.n, self.title_text, self.text, self.fixed = width, n, title_text, text, height
        self.p = Paragraph(inline(text), ParagraphStyle("ct", fontName="Helvetica", fontSize=8.4, leading=11.6,
                                                        textColor=colors.HexColor("#334155")))

    def wrap(self, aw, ah):
        _, ph = self.p.wrap(self.w - 10 * mm, 1000)
        self.ph = ph
        self.height = self.fixed or (17 * mm + ph)
        return self.w, self.height

    def draw(self):
        c, W, H = self.canv, self.w, self.height
        colour, light = pc(self.n), pl(self.n)
        c.saveState()
        c.setFillColor(colors.HexColor("#e2e8f0")); c.roundRect(0.8, -1.2, W, H, 6, fill=1, stroke=0)
        c.setFillColor(colors.white); c.setStrokeColor(LINE); c.setLineWidth(0.7)
        c.roundRect(0, 0, W, H, 6, fill=1, stroke=1)
        c.setFillColor(light); c.circle(9 * mm, H - 8.5 * mm, 4.2 * mm, fill=1, stroke=0)
        c.setFillColor(colour); c.circle(9 * mm, H - 8.5 * mm, 1.9 * mm, fill=1, stroke=0)
        c.setFillColor(INK); c.setFont("Helvetica-Bold", 10)
        c.drawString(16 * mm, H - 9.7 * mm, self.title_text)
        self.p.drawOn(c, 5 * mm, H - 14.5 * mm - self.ph)
        c.restoreState()


def feature_grid():
    items = [
        (1, "Typed models", "A table is a class with a TypeScript interface: column names are checked by the compiler."),
        (1, "Migrations and seeds", "Generated by the CLI, or imported from an existing database; seeds put rows in once each (seed -e makes them from existing tables), and sample data stays out of production."),
        (3, "Query builders", "<font face='Courier'>build()</font> shows the SQL and its params, <font face='Courier'>execute()</font> runs it. Values are always parameters."),
        (4, "Transactions", "<font face='Courier'>DB.transaction()</font>, a manual begin / commit, savepoints, row locks and <font face='Courier'>TransactionBuilder</font>."),
        (6, "Encryption", "Columns with AES-256 and a random IV; ids deterministic, so lookups and joins still work."),
        (2, "Connection pool", "One pool per database, kept open and reused; reads go to the replicas first, writes keep half the write database."),
        (5, "PostgreSQL & SQLite", "<font face='Courier'>DB_DRIVER=pgsql</font> or <font face='Courier'>sqlite</font>: the same models, queries and migrations; each database's SQL comes from its dialect."),
        (1, "Checked before deploy", "<font face='Courier'>lakes database -k</font> reads every setting and connects once to every database; any problem exits with code 1."),
        (6, "Ids and passwords", "<font face='Courier'>uuidv7()</font> ids that sort by time, and passwords hashed one way with argon2id or bcrypt."),
    ]
    gap = 4 * mm
    cw = (PAGE_W - 2 * gap) / 3
    cards = [Card(cw, n, t, text) for n, t, text in items]
    for card in cards:
        card.wrap(cw, 1000)
    rows = []
    for i in range(0, len(cards), 3):
        row = cards[i:i + 3]
        tallest = max(card.height for card in row)
        for card in row:
            card.fixed = tallest
        rows.append(row)
    t = Table(rows, colWidths=[cw + gap] * 2 + [cw])
    t.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), gap),
    ]))
    return [Spacer(1, 4), t, Spacer(1, 6)]


# --- the driver pools, SQLite and the dialects ------------------------------------------------
def driver_pools():
    """LakesPool, the ORM pool, runs the pool of DB_DRIVER: PostgresPool, SqlitePool, MySqlPool (not yet)."""
    W, H = PAGE_W, 74 * mm
    d = Drawing(W, H)
    blue, green, grey = "#2563eb", "#16a34a", "#94a3b8"
    # LakesPool, on top
    th = 21 * mm
    ty = H - th - 1
    _box(d, 0, ty, W, th, "#eaf1ff", blue, r=6, sw=1, shadow=True)
    _txt(d, 5 * mm, ty + th - 7 * mm, "LakesPool", 10.5, blue, "Helvetica-Bold")
    _txt(d, 5 * mm, ty + th - 11 * mm, "the ORM pool: the same for every database", 6.6, SLATE)
    chips = ["pool size", "wait time", "read routing", "transactions", "errors"]
    cx0, cg = 64 * mm, 2 * mm
    cw = (W - cx0 - 4 * mm - (len(chips) - 1) * cg) / len(chips)
    for i, chip in enumerate(chips):
        x = cx0 + i * (cw + cg)
        _box(d, x, ty + th / 2 - 3.6 * mm, cw, 7.2 * mm, "#ffffff", blue, r=3, sw=0.6)
        _txt(d, x + cw / 2, ty + th / 2 - 1.1 * mm, chip, 6.8, INK, "Helvetica-Bold", "middle", cw - 4)
    _txt(d, 5 * mm, ty + 3.2 * mm, "models · builders · DB.table() · DB.rawQuery() · transactions · migrations · the CLI",
         6.3, SLATE, "Helvetica-Oblique", "start", 58 * mm)
    # DB_DRIVER: the bus to the three pools
    gap = 4 * mm
    pw = (W - 2 * gap) / 3
    ph = 22 * mm
    py = 19 * mm
    bus = (ty + py + ph) / 2
    d.add(Line(W / 2, ty - 0.8, W / 2, bus, strokeColor=C("#64748b"), strokeWidth=1.1))
    d.add(Line(pw / 2, bus, W - pw / 2, bus, strokeColor=C("#64748b"), strokeWidth=1.1))
    lw_ = stringWidth("DB_DRIVER", MONO, 7.2) + 6 * mm
    _box(d, W / 2 - lw_ / 2, bus - 2.6 * mm, lw_, 5.2 * mm, "#fff5dc", "#c98a12", r=2.6, sw=0.7)
    _txt(d, W / 2, bus - 0.9 * mm, "DB_DRIVER", 7.2, "#8a5a00", MONO, "middle")
    pools = [
        ("pgsql", "PostgresPool", "pools/postgres-pool.ts", ["pg's Pool (bundled)", "SSL_MODE / SSL_PATH", "replicas, several writes"], blue, True),
        ("sqlite", "SqlitePool", "pools/sqlite-pool.ts", ["Bun's bun:sqlite (built in)", "one writer at a time", "one local file"], "#0891b2", True),
        ("mysql", "MySqlPool", "pools/mysql-pool.ts", ["not supported yet:", "DB_DRIVER=mysql is a", "ConfigurationError"], grey, False),
    ]
    for i, (key, name, file, lines, col, live) in enumerate(pools):
        x = i * (pw + gap)
        _arrow(d, x + pw / 2, bus, x + pw / 2, py + ph + 0.8, "#64748b" if live else "#cbd5e1", dash=None if live else [2, 2])
        _box(d, x, py, pw, ph, "#ffffff" if live else "#f8fafc", col, r=4, sw=0.9, shadow=live, dash=None if live else [2.5, 2])
        _txt(d, x + 3.5 * mm, py + ph - 5.5 * mm, name, 8.8, col if live else grey, "Helvetica-Bold")
        _txt(d, x + pw - 3.5 * mm, py + ph - 5.5 * mm, key, 6.6, col if live else grey, MONO, "end")
        _txt(d, x + 3.5 * mm, py + ph - 9.2 * mm, file, 5.9, SLATE if live else grey, MONO)
        for k, line in enumerate(lines):
            _txt(d, x + 3.5 * mm, py + ph - 13.4 * mm - k * 3.2 * mm, line, 6.4, INK if live else grey)
        # the database under it
        cx = x + pw / 2
        _arrow(d, cx, py - 0.8, cx, 14.6 * mm, "#64748b" if live else "#cbd5e1", dash=None if live else [2, 2])
        if live:
            _cylinder(d, cx, 0, 34 * mm, 14 * mm)
        else:
            _cylinder(d, cx, 0, 34 * mm, 14 * mm, fill="#f8fafc", stroke="#cbd5e1", top="#f1f5f9")
        label, sub = [("PostgreSQL server", "DATABASE_URL / writes"), ("database.sqlite", "DATABASE_URL=<file>"),
                      ("MySQL server", "later")][i]
        _txt(d, cx, 6.6 * mm, label, 7.4, green if live else grey, "Helvetica-Bold", "middle")
        _txt(d, cx, 3.6 * mm, sub, 5.8, "#166534" if live else grey, MONO, "middle")
    return d


def sqlite_turn():
    """SQLite: writers take turns in JavaScript; a SELECT outside a transaction runs at once."""
    W, H = PAGE_W, 60 * mm
    d = Drawing(W, H)
    purple, amber, green, teal = "#7c3aed", "#d97706", "#16a34a", "#0891b2"
    lx = 37 * mm
    x0, x1 = lx, W - 2 * mm
    X = lambda t: x0 + (x1 - x0) * t
    lanes = [
        ("Transaction A", "DB.transaction()"),
        ("Write B", "userTable.create()"),
        ("Transaction C", "another request"),
        ("Read D", "userTable.where().get()"),
    ]
    lh, top = 9 * mm, H - 6 * mm
    for i, (name, sub) in enumerate(lanes):
        y = top - (i + 1) * lh
        _txt(d, 0, y + 4.4 * mm, name, 7.6, INK, "Helvetica-Bold")
        _txt(d, 0, y + 1.4 * mm, sub, 6, SLATE, MONO)
        d.add(Line(x0, y + 3 * mm, x1, y + 3 * mm, strokeColor=C("#e2e8f0"), strokeWidth=0.6))

    def bar(i, t0, t1, col, text, wait=False):
        y = top - (i + 1) * lh + 0.8 * mm
        if wait:
            _box(d, X(t0), y, X(t1) - X(t0), 4.4 * mm, "#fff7ed", amber, r=2, sw=0.7, dash=[2, 1.5])
            _txt(d, (X(t0) + X(t1)) / 2, y + 1.4 * mm, text, 5.9, amber, "Helvetica-Bold", "middle", X(t1) - X(t0) - 3)
        else:
            _box(d, X(t0), y, X(t1) - X(t0), 4.4 * mm, col, None, r=2)
            _txt(d, (X(t0) + X(t1)) / 2, y + 1.4 * mm, text, 5.9, "#ffffff", "Helvetica-Bold", "middle", X(t1) - X(t0) - 3)

    bar(0, 0.02, 0.46, purple, "BEGIN IMMEDIATE · INSERT · UPDATE · COMMIT")
    bar(1, 0.14, 0.46, None, "waits for the turn", wait=True)
    bar(1, 0.46, 0.58, green, "INSERT")
    bar(2, 0.30, 0.58, None, "waits", wait=True)
    bar(2, 0.58, 0.97, purple, "BEGIN IMMEDIATE · ... · COMMIT")
    bar(3, 0.22, 0.31, teal, "SELECT")
    bar(3, 0.66, 0.75, teal, "SELECT")
    _txt(d, X(0.32) + 1.5 * mm, top - 4 * lh + 2.2 * mm, "runs at once: committed rows only", 6, teal, "Helvetica-Oblique")
    # the turn of writing
    ty = 3 * mm
    _txt(d, 0, ty + 2.2 * mm, "The turn of writing", 7.4, INK, "Helvetica-Bold")
    _txt(d, 0, ty - 0.8 * mm, "WriteTurn, in JavaScript", 6, SLATE)
    for t0, t1, text, col in [(0.02, 0.46, "held by A, BEGIN to COMMIT", purple), (0.46, 0.58, "B: one statement", green),
                              (0.58, 0.97, "held by C", purple)]:
        _box(d, X(t0), ty - 1 * mm, X(t1) - X(t0) - 0.8, 5.4 * mm, "#f1ebfe" if col == purple else "#dcfce7", col, r=2.4, sw=0.7)
        _txt(d, (X(t0) + X(t1)) / 2, ty + 0.9 * mm, text, 6.1, col, "Helvetica-Bold", "middle", X(t1) - X(t0) - 4)
    _arrow(d, x0, top - 0.5 * mm, x1, top - 0.5 * mm, "#94a3b8", 0.8)
    _txt(d, x1, top + 1 * mm, "time", 6, SLATE, "Helvetica-Oblique", "end")
    return d


def sqlite_values():
    """How JavaScript values go into SQLite and come back: by the column's declared type, as pg does."""
    W = PAGE_W
    rows = [
        ("BOOLEAN", "true", "1", "true"),
        ("TIMESTAMP WITH TIME ZONE", "new Date()", "'2026-12-29T10:30:00.000Z'", "Date"),
        ("DATE", "'2026-12-29'", "'2026-12-29'", "Date, local midnight"),
        ("JSONB", "{ tags: ['vip'] }", "'{\"tags\":[\"vip\"]}'", "{ tags: ['vip'] }"),
        ("BIGINT, NUMERIC", "42", "42", "42 (a number; pg gives '42')"),
        ("COUNT(*), MAX(...)", "", "3", "3: no declared type, as is"),
    ]
    cols = [("Column declared as", 0.25), ("You send", 0.2), ("SQLite stores", 0.27), ("You get back", 0.28)]
    rh, hh = 7.4 * mm, 7 * mm
    H = hh + len(rows) * rh + 2
    d = Drawing(W, H)
    xs, x = [], 0
    for _, f in cols:
        xs.append(x)
        x += W * f
    heads = [("#475569", "#f1f5f9"), ("#2563eb", "#eaf1ff"), ("#0891b2", "#e0f4f8"), ("#16a34a", "#dcfce7")]
    gap = 3.5 * mm
    for k, ((name, f), (col, light)) in enumerate(zip(cols, heads)):
        _box(d, xs[k], H - hh - 1, W * f - gap, hh, col, None, r=3)
        _txt(d, xs[k] + (W * f - gap) / 2, H - hh / 2 - 2.4, name, 7.4, "#ffffff", "Helvetica-Bold", "middle")
    for i, row in enumerate(rows):
        y = H - hh - 1 - (i + 1) * rh
        for k, ((_, f), (col, light)) in enumerate(zip(cols, heads)):
            w = W * f - gap
            text = row[k]
            if not text:
                continue
            _box(d, xs[k], y + 0.9 * mm, w, rh - 1.8 * mm, light, None, r=2.5)
            font = "Helvetica-Bold" if k == 0 else MONO
            _txt(d, xs[k] + 2.5 * mm, y + rh / 2 - 1.1 * mm, text, 6.6 if k else 6.8, col if k else INK, font, "start", w - 5 * mm)
            if 0 < k < 3 and row[k + 1]:
                _arrow(d, xs[k] + w + 0.4, y + rh / 2, xs[k + 1] - 0.4, y + rh / 2, "#94a3b8", 0.9, head=2.2)
    return d


def dialect_diagram():
    """One builder call, the SQL of each database: the dialect of DB_DRIVER writes what differs."""
    W, H = PAGE_W, 56 * mm
    d = Drawing(W, H)
    bw, bh = 46 * mm, 24 * mm
    by = H / 2 - bh / 2
    _step_box(d, 0, by, bw, bh, "model", "One call", "userTable\n.where('email', 'ilike', q)\n.update({ active: true })")
    dx, dw = bw + 8 * mm, 30 * mm
    _arrow(d, bw + 1.2, H / 2, dx - 1.2, H / 2, "#64748b", 1.2)
    _step_box(d, dx, by, dw, bh, "builder", "Query builder", "this.dialect =\ndialectFor(\n DB_DRIVER)")
    ox = dx + dw + 9 * mm
    ow = W - ox
    oh = 23 * mm
    outs = [
        (H - oh - 1, "PgDialect", "pgsql", "#2563eb", "#eaf1ff",
         ["UPDATE users SET active = $2,", "  updated_at = NOW()", "WHERE email ILIKE $1", "RETURNING users.*"]),
        (1, "SqliteDialect", "sqlite", "#0891b2", "#e0f4f8",
         ["UPDATE users SET active = $2,", "  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", "WHERE email LIKE $1",
          "RETURNING *          -- sent with ?1, ?2"]),
    ]
    for y, name, key, col, light, lines in outs:
        _box(d, ox, y, ow, oh, light, col, r=4, sw=0.9, shadow=True)
        _txt(d, ox + 3.5 * mm, y + oh - 5.2 * mm, name, 8.4, col, "Helvetica-Bold")
        _txt(d, ox + ow - 3.5 * mm, y + oh - 5.2 * mm, "DB_DRIVER=" + key, 6.4, col, MONO, "end")
        for k, line in enumerate(lines):
            _txt(d, ox + 3.5 * mm, y + oh - 10 * mm - k * 3.3 * mm, line, 6.3, "#1f2933", MONO, "start", ow - 7 * mm)
        _arrow(d, dx + dw + 1.2, H / 2, ox - 1.2, y + oh / 2, col, 1.2)
    return d


def steps_diagram(items, n):
    W = PAGE_W
    k = len(items)
    H = 33 * mm
    d = Drawing(W, H)
    colour, light = PARTS[n][1], PARTS[n][2]
    seg = W / k
    cy = H - 6 * mm
    d.add(Line(seg / 2, cy, W - seg / 2, cy, strokeColor=C(light), strokeWidth=3.2))
    for i, (title_text, code, note) in enumerate(items):
        cx = seg * i + seg / 2
        d.add(Circle(cx, cy, 5 * mm, fillColor=C(light), strokeColor=None))
        d.add(Circle(cx, cy, 3.6 * mm, fillColor=C(colour), strokeColor=None))
        _txt(d, cx, cy - 3.5, str(i + 1), 10, "#ffffff", "Helvetica-Bold", "middle")
        _txt(d, cx, cy - 10 * mm, title_text, 8.6, INK, "Helvetica-Bold", "middle", seg - 4)
        lines = code.split("\n")
        bh = 2.4 * mm + 3.3 * mm * len(lines)
        _box(d, cx - (seg - 5) / 2, cy - 13.4 * mm - bh, seg - 5, bh, "#f8fafc", LINE, r=2.5, sw=0.6)
        _lines(d, cx, cy - 13.4 * mm - 3.6 * mm, code, 6.8, colour, MONO, "middle", 3.3 * mm, seg - 8)
        _txt(d, cx, cy - 13.4 * mm - bh - 4.2 * mm, note, 6.7, SLATE, "Helvetica", "middle", seg - 4)
    return d


def er_diagram():
    W = PAGE_W
    users = [("id", "SERIAL", "PK"), ("first_name", "TEXT", ""), ("last_name", "TEXT", ""), ("email", "VARCHAR(255)", "UQ"),
             ("telephone", "TEXT", ""), ("settings", "JSONB", ""), ("deleted_at", "TIMESTAMPTZ", ""),
             ("created_at", "TIMESTAMPTZ", ""), ("updated_at", "TIMESTAMPTZ", "")]
    orders = [("id", "SERIAL", "PK"), ("user_id", "INT", "FK"), ("quantity", "INT", ""), ("price", "INT", ""),
              ("status", "VARCHAR(255)", ""), ("total", "INT", "GEN"), ("created_at", "TIMESTAMPTZ", ""),
              ("updated_at", "TIMESTAMPTZ", "")]
    cw, hh, rh = 64 * mm, 11 * mm, 5.3 * mm
    H = hh + len(users) * rh + 2
    d = Drawing(W, H)
    colour = PARTS[1][1]

    def entity(x, name, model, columns):
        top = H - 1
        body_h = len(columns) * rh
        _box(d, x, top - hh - body_h, cw, hh + body_h, "#ffffff", LINE, r=5, sw=0.8, shadow=True)
        _box(d, x, top - hh, cw, hh, colour, None, r=5)
        d.add(Rect(x, top - hh, cw, 3, fillColor=C(colour), strokeColor=None))
        _txt(d, x + 4 * mm, top - hh + 4 * mm, name, 10, "#ffffff", "Helvetica-Bold")
        _txt(d, x + cw - 4 * mm, top - hh + 4 * mm, model, 7, "#dbe6ff", MONO, "end")
        rows_y = {}
        for i, (col, ctype, key) in enumerate(columns):
            y = top - hh - (i + 1) * rh
            if i % 2:
                d.add(Rect(x + 0.5, y, cw - 1, rh, fillColor=colors.HexColor("#f8fafc"), strokeColor=None))
            if key:
                kc = {"PK": "#d97706", "FK": "#2563eb", "UQ": "#0d9488", "GEN": "#7c3aed"}[key]
                _box(d, x + 2.5 * mm, y + 1.1 * mm, 7.5 * mm, 3.2 * mm, kc, None, r=1.6)
                _txt(d, x + 6.25 * mm, y + 1.85 * mm, key, 5.6, "#ffffff", "Helvetica-Bold", "middle")
            _txt(d, x + 12 * mm, y + 1.7 * mm, col, 7.4, INK, MONO)
            _txt(d, x + cw - 3.5 * mm, y + 1.7 * mm, ctype, 6.4, SLATE, MONO, "end")
            rows_y[col] = y + rh / 2
        return rows_y

    u = entity(0, "users", "UserTable", users)
    o = entity(W - cw, "orders", "OrderTable", orders)
    x1, y1 = cw, u["id"]
    x2, y2 = W - cw, o["user_id"]
    mid = (x1 + x2) / 2
    grey = "#475569"
    d.add(Line(x1, y1, mid, y1, strokeColor=C(grey), strokeWidth=1))
    d.add(Line(mid, y1, mid, y2, strokeColor=C(grey), strokeWidth=1))
    d.add(Line(mid, y2, x2, y2, strokeColor=C(grey), strokeWidth=1))
    # one: two bars at the users end
    for dx in (2.2 * mm, 3.4 * mm):
        d.add(Line(x1 + dx, y1 - 1.8 * mm, x1 + dx, y1 + 1.8 * mm, strokeColor=C(grey), strokeWidth=1))
    # many: a crow's foot at the orders end
    for dy in (-2 * mm, 0, 2 * mm):
        d.add(Line(x2 - 3.6 * mm, y2, x2, y2 + dy, strokeColor=C(grey), strokeWidth=1))
    for k, (call, meaning) in enumerate([("userTable.orders()", "hasMany: a user has many orders"),
                                         ("orderTable.user()", "belongsTo: an order has one user")]):
        top_ = y2 - 8 * mm - k * 10.5 * mm
        _box(d, mid - 21 * mm, top_ - 8 * mm, 42 * mm, 8 * mm, "#eaf1ff", None, r=3.5)
        _txt(d, mid, top_ - 3.6 * mm, call, 6.9, colour, MONO, "middle")
        _txt(d, mid, top_ - 6.6 * mm, meaning, 6, SLATE, "Helvetica", "middle")
    return d


def pool_diagram():
    W, H = PAGE_W, 54 * mm
    d = Drawing(W, H)
    blue, amber = "#2563eb", "#d97706"
    # queries
    _txt(d, 0, H - 4 * mm, "Queries", 8.4, INK, "Helvetica-Bold")
    items = [("query", "run"), ("query", "run"), ("transaction", "run"), ("query", "wait"), ("query", "wait")]
    qw = 35 * mm
    for i, (label, state) in enumerate(items):
        y = H - 12.5 * mm - i * 8 * mm
        if state == "run":
            _box(d, 0, y, qw, 6 * mm, "#eaf1ff", blue, r=3, sw=0.7)
        else:
            _box(d, 0, y, qw, 6 * mm, "#fff7ed", amber, r=3, sw=0.7, dash=[2, 1.5])
        _txt(d, 3 * mm, y + 2 * mm, label, 7, INK, MONO)
        _txt(d, qw - 3 * mm, y + 2 * mm, "running" if state == "run" else "waiting", 6.2,
             blue if state == "run" else amber, "Helvetica-Bold", "end")
    # the pool
    px, pw, py, ph = 43 * mm, 78 * mm, 3 * mm, H - 7 * mm
    _arrow(d, qw + 1.5, H / 2, px - 1.5, H / 2, "#64748b", 1.3)
    _box(d, px, py, pw, ph, "#ffffff", blue, r=6, sw=1, shadow=True)
    _txt(d, px + 4 * mm, py + ph - 6.5 * mm, "LakesPool", 9.6, blue, "Helvetica-Bold")
    _txt(d, px + pw - 4 * mm, py + ph - 6.5 * mm, "CONNECTION_LIMIT = 10", 6.6, SLATE, MONO, "end")
    sw_, sh, g = 12 * mm, 8 * mm, 2.5 * mm
    states = ["busy", "busy", "busy", "idle", "idle", "idle", "idle", "free", "free", "free"]
    for i, state in enumerate(states):
        r, k = divmod(i, 5)
        x = px + 4 * mm + k * (sw_ + g)
        y = py + ph - 19 * mm - r * (sh + g)
        if state == "busy":
            _box(d, x, y, sw_, sh, blue, None, r=2.5)
            _txt(d, x + sw_ / 2, y + 3 * mm, "busy", 6.4, "#ffffff", "Helvetica-Bold", "middle")
        elif state == "idle":
            _box(d, x, y, sw_, sh, "#eaf1ff", blue, r=2.5, sw=0.7)
            _txt(d, x + sw_ / 2, y + 3 * mm, "idle", 6.4, blue, "Helvetica-Bold", "middle")
        else:
            _box(d, x, y, sw_, sh, None, "#cbd5e1", r=2.5, sw=0.7, dash=[1.5, 1.5])
            _txt(d, x + sw_ / 2, y + 3 * mm, "not open", 5.8, "#94a3b8", "Helvetica", "middle")
    _box(d, px + 4 * mm, py + 3 * mm, pw - 8 * mm, 7 * mm, "#fff7ed", None, r=3)
    _txt(d, px + 7 * mm, py + 5.5 * mm, "2 waiting: up to CONNECTION_WAIT_TIME (no limit by default)", 6.5, amber,
         "Helvetica-Bold", "start", pw - 14 * mm)
    # the database
    cx, cw_ = W - 20 * mm, 36 * mm
    _cylinder(d, cx, H / 2 - 12 * mm, cw_, 24 * mm)
    _txt(d, cx, H / 2 - 3.5 * mm, "PostgreSQL", 9, "#15803d", "Helvetica-Bold", "middle")
    _txt(d, cx, H / 2 - 7.2 * mm, "DATABASE_URL", 6.2, "#166534", MONO, "middle")
    lx1, lx2 = px + pw + 1.5, cx - cw_ / 2 - 1.5
    for i, offset in enumerate((-4, -1.3, 1.3, 4)):
        y = H / 2 + offset * mm
        d.add(Line(lx1, y, lx2, y, strokeColor=C(blue if i < 3 else "#93b4ff"), strokeWidth=1.1 if i < 3 else 0.8,
                   strokeDashArray=None if i < 3 else [2, 1.5]))
    _txt(d, (lx1 + lx2) / 2, H / 2 + 7 * mm, "kept open,", 6, SLATE, "Helvetica-Oblique", "middle")
    _txt(d, (lx1 + lx2) / 2, H / 2 + 4.9 * mm, "keep-alive", 6, SLATE, "Helvetica-Oblique", "middle")
    return d


def _chips(d, x, y, states, col, light, w=5.2 * mm, h_=4.4 * mm, g=1.3 * mm):
    """A row of connection chips: busy (filled), idle (light), free (dashed)."""
    for i, state in enumerate(states):
        cx = x + i * (w + g)
        if state == "busy":
            _box(d, cx, y, w, h_, col, None, r=1.6)
        elif state == "idle":
            _box(d, cx, y, w, h_, light, col, r=1.6, sw=0.6)
        else:
            _box(d, cx, y, w, h_, None, "#cbd5e1", r=1.6, sw=0.6, dash=[1.2, 1.2])
    return x + len(states) * (w + g) - g


def _source_card(d, x, y, w, h_, title, sub, lines, col, light):
    _box(d, x, y, w, h_, light, col, r=5, sw=0.9, shadow=True)
    _txt(d, x + w / 2, y + h_ - 6 * mm, title, 9.4, col, "Helvetica-Bold", "middle")
    _txt(d, x + w / 2, y + h_ - 9.6 * mm, sub, 6.2, SLATE, "Helvetica-Oblique", "middle")
    for i, line in enumerate(lines):
        ly = y + h_ - 16 * mm - i * 6.2 * mm
        _box(d, x + 3 * mm, ly - 1.6 * mm, w - 6 * mm, 4.9 * mm, "#ffffff", None, r=2.2)
        _txt(d, x + w / 2, ly, line, 6.3, INK, MONO, "middle", w - 8 * mm)


def _db(d, cx, y, w, h_, title, sub, kind):
    palette = {"write": ("#dcfce7", "#16a34a", "#bbf7d0", "#15803d", "#166534"),
               "standby": ("#f1f5f9", "#94a3b8", "#e2e8f0", "#475569", "#64748b"),
               "replica": ("#e0f4f8", "#0891b2", "#bae6fd", "#0e7490", "#155e75")}[kind]
    _cylinder(d, cx, y, w, h_, palette[0], palette[1], palette[2])
    _txt(d, cx, y + h_ / 2 - 0.6 * mm, title, 7.8, palette[3], "Helvetica-Bold", "middle", w - 3 * mm)
    _txt(d, cx, y + h_ / 2 - 4.2 * mm, sub, 5.9, palette[4], MONO, "middle", w - 3 * mm)


def write_db_diagram():
    """LakesPool and the write databases: every change on the first one still reachable; failover to the next."""
    W, H = PAGE_W, 66 * mm
    d = Drawing(W, H)
    blue, light, amber = "#2563eb", "#eaf1ff", "#d97706"

    # what writes
    sw_, sx = 38 * mm, 0
    _source_card(d, sx, H / 2 - 24 * mm, sw_, 48 * mm, "Writes", "every query but a read",
                 ["create() · insert()", "update() · delete()", "upserts · insertUsing()", "DB.rawQuery()", "transactions · migrations"],
                 "#334155", "#f8fafc")

    # LakesPool
    px, pw, py, ph = 47 * mm, 76 * mm, 2 * mm, H - 4 * mm
    _box(d, px, py, pw, ph, "#ffffff", blue, r=6, sw=1, shadow=True)
    _txt(d, px + 4 * mm, py + ph - 6.5 * mm, "LakesPool", 9.6, blue, "Helvetica-Bold")
    _txt(d, px + pw - 4 * mm, py + ph - 6.5 * mm, "writeUrl()", 6.8, SLATE, MONO, "end")
    _box(d, px + 4 * mm, py + ph - 15.5 * mm, pw - 8 * mm, 6 * mm, light, None, r=3)
    _txt(d, px + pw / 2, py + ph - 13.4 * mm, "the first write database still reachable", 6.6, blue, "Helvetica-Bold", "middle", pw - 12 * mm)

    # the two pools
    rows = [("pool of writes[0]", "in use", ["busy", "busy", "idle", "idle", "free", "free"], True),
            ("pool of writes[1]", "opened after a failover", ["free"] * 6, False)]
    pool_y = []
    for i, (name, note, states, active) in enumerate(rows):
        ry = py + ph - 33 * mm - i * 18 * mm
        _box(d, px + 4 * mm, ry, pw - 8 * mm, 14 * mm, "#ffffff" if active else "#f8fafc", blue if active else "#cbd5e1",
             r=3.5, sw=0.8, dash=None if active else [2, 1.5])
        _txt(d, px + 7 * mm, ry + 9.4 * mm, name, 7, INK if active else SLATE, MONO)
        _txt(d, px + pw - 7 * mm, ry + 9.4 * mm, note, 6, blue if active else SLATE, "Helvetica-Bold" if active else "Helvetica-Oblique", "end")
        _chips(d, px + 7 * mm, ry + 2.6 * mm, states, blue, light)
        pool_y.append(ry + 7 * mm)
    _txt(d, px + pw / 2, py + 3 * mm, "each pool: up to connectionLimit connections, kept open", 5.9, SLATE, "Helvetica-Oblique", "middle")

    # source -> LakesPool
    _arrow(d, sx + sw_ + 1.5, H / 2, px - 1.5, H / 2, "#334155", 1.4)

    # the databases
    cx, cw_, ch = W - 20 * mm, 36 * mm, 21 * mm
    top_y, low_y = H - ch - 4 * mm, 4 * mm
    _db(d, cx, top_y, cw_, ch, "Write database 1", "writes[0] · primary", "write")
    _db(d, cx, low_y, cw_, ch, "Write database 2", "writes[1] · standby", "standby")
    lx = px + pw + 1.5
    # active: three connections into the primary, side by side
    for off in (-2.2, 0, 2.2):
        _arrow(d, lx, pool_y[0] + off * mm, cx - cw_ / 2 - 0.8, top_y + ch / 2 + off * mm, blue, 1.1)
    _arrow(d, lx, pool_y[1], cx - cw_ / 2 - 0.8, low_y + ch / 2, "#94a3b8", 1, dash=[2, 1.5])
    # failover
    fx = cx
    _arrow(d, fx, top_y - 0.8, fx, low_y + ch + 0.8, amber, 1.2, dash=[2.2, 1.6])
    _box(d, fx - 21 * mm, H / 2 - 4.3 * mm, 17.5 * mm, 8.6 * mm, "#fff7ed", amber, r=2.5, sw=0.6)
    _lines(d, fx - 12.25 * mm, H / 2 + 1 * mm, "unreachable or\nread-only: failover", 5.4, amber, "Helvetica-Bold")
    return d


def read_db_diagram():
    """LakesPool and the reads: transaction, write database (sticky, usePrimary()) or the replicas first, the write database when they are busy."""
    W, H = PAGE_W, 92 * mm
    d = Drawing(W, H)
    blue, light, teal, tlight, green = "#2563eb", "#eaf1ff", "#0891b2", "#e0f4f8", "#16a34a"

    sw_, sx = 38 * mm, 0
    _source_card(d, sx, H / 2 - 22 * mm, sw_, 48 * mm, "Reads", "SELECT queries",
                 ["get() · first()", "count() · exists()", "pluck() · paginate()", "withOnly() relations", "DB.table() reads"],
                 "#334155", "#f8fafc")
    _box(d, sx, 4 * mm, sw_, 9 * mm, "#f8fafc", "#cbd5e1", r=2.5, sw=0.6, dash=[1.5, 1.5])
    _lines(d, sx + sw_ / 2, 9.4 * mm, "no replica set, or none left:\nevery read on the write database", 5.4, SLATE, "Helvetica-Oblique")

    px, pw, py, ph = 47 * mm, 76 * mm, 2 * mm, H - 4 * mm
    _box(d, px, py, pw, ph, "#ffffff", blue, r=6, sw=1, shadow=True)
    _txt(d, px + 4 * mm, py + ph - 6.5 * mm, "LakesPool", 9.6, blue, "Helvetica-Bold")
    _txt(d, px + pw - 4 * mm, py + ph - 6.5 * mm, "replicaConnection()", 6.8, SLATE, MONO, "end")
    _txt(d, px + 4 * mm, py + ph - 11.5 * mm, "checked in order:", 6, SLATE, "Helvetica-Oblique")
    _arrow(d, sx + sw_ + 1.5, H / 2 + 2 * mm, px - 1.5, H / 2 + 2 * mm, "#334155", 1.4)

    # the three routes
    qx, qw = px + 4 * mm, 38 * mm
    routes = [("1", "inside a transaction?", "its connection"),
              ("2", "usePrimary(), or within\nstickySeconds of a write?", "the write database"),
              ("3", "otherwise", "a replica under 60%\nbusy, in turn")]
    ys = []
    for i, (n, q, a) in enumerate(routes):
        ry = py + ph - 24 * mm - i * 13.5 * mm
        last = i == 2
        col, bg = (teal, tlight) if last else (blue, light)
        _box(d, qx, ry, qw, 10.5 * mm, bg, col, r=3, sw=0.7)
        d.add(Circle(qx + 4.2 * mm, ry + 5.25 * mm, 2.4 * mm, fillColor=C(col), strokeColor=None))
        _txt(d, qx + 4.2 * mm, ry + 4.15 * mm, n, 7, "#ffffff", "Helvetica-Bold", "middle")
        _lines(d, qx + 8 * mm, ry + (6.4 if "\n" in q else 4.4) * mm, q, 6, INK, "Helvetica-Bold", "start", 7.4)
        ax = qx + qw + 1.5 * mm
        _arrow(d, qx + qw + 0.5, ry + 5.25 * mm, ax + 3 * mm, ry + 5.25 * mm, col, 0.9)
        _lines(d, ax + 4 * mm, ry + (6.3 if "\n" in a else 4.3) * mm, a, 6, col, "Helvetica-Bold", "start", 7.4)
        ys.append(ry + 5.25 * mm)

    # the replica pools, each its own
    pools = []
    for i in range(2):
        ry = py + 4 * mm + (1 - i) * 12.5 * mm
        _box(d, qx, ry, pw - 8 * mm, 10 * mm, "#ffffff", teal, r=3, sw=0.8)
        _txt(d, qx + 3.5 * mm, ry + 3.6 * mm, f"pool of replica {i + 1}", 6.6, INK, MONO)
        _chips(d, qx + 36 * mm, ry + 2.9 * mm, ["busy", "idle", "idle", "free", "free"], teal, tlight, w=4.4 * mm, h_=4.2 * mm, g=1.1 * mm)
        pools.append(ry + 5 * mm)
    # route 3 -> the pools, in turn
    top_pool = py + 4 * mm + 12.5 * mm + 10 * mm
    vx = qx + qw / 2
    _arrow(d, vx, ys[2] - 5.25 * mm - 0.5, vx, top_pool + 0.8, teal, 1)
    _txt(d, vx + 2.5 * mm, (ys[2] - 5.25 * mm + top_pool) / 2 - 1 * mm, "one query each, in turn", 6, teal, "Helvetica-Oblique")

    # the databases
    cx, cw_, ch = W - 20 * mm, 36 * mm, 19 * mm
    wy = H - ch - 9 * mm
    _db(d, cx, wy, cw_, ch, "Write database", "writes[0]", "write")
    r1y, r2y = 26 * mm, 3 * mm
    _db(d, cx, r1y, cw_, ch, "Read replica 1", "replicas[0]", "replica")
    _db(d, cx, r2y, cw_, ch, "Read replica 2", "replicas[1]", "replica")
    lx, dx = px + pw + 1.5, cx - cw_ / 2 - 0.8
    _arrow(d, lx, ys[0], dx, wy + ch / 2 + 2 * mm, green, 1.1)
    _arrow(d, lx, ys[1], dx, wy + ch / 2 - 2 * mm, green, 1.1)
    _arrow(d, lx, pools[0], dx, r1y + ch / 2, teal, 1.2)
    _arrow(d, lx, pools[1], dx, r2y + ch / 2, teal, 1.2)
    # route 3: overflow to the write database when every replica is busy
    _arrow(d, lx, ys[2], dx, wy + ch / 2 - 6 * mm, teal, 1.1, dash=[2, 1.5])
    _lines(d, cx + 2 * mm, wy - 4 * mm, "reads only when every replica\nis busy: at most half\nof its connections", 5.4, teal, "Helvetica-Oblique", "middle", 6.4)
    return d

def check_diagram():
    """lakes database -k: LakesPoolCheckCtl reads every setting through LakesPool, then connects to each database through a LakesPool of its own."""
    W, H = PAGE_W, 88 * mm
    d = Drawing(W, H)
    blue, light, green, amber, red = "#2563eb", "#eaf1ff", "#16a34a", "#d97706", "#dc2626"
    top = 20 * mm   # above the report strip

    sw_, sx = 38 * mm, 0
    _source_card(d, sx, top + 8 * mm, sw_, 50 * mm, "database -k", "bun run lakes ... --check",
                 ["reads the settings", "lists the databases", "connects to each one", "prints one line each", "exit 1 on a FAIL"],
                 "#334155", "#f8fafc")

    px, pw, py, ph = 46 * mm, 82 * mm, top, H - top - 1 * mm
    _box(d, px, py, pw, ph, "#ffffff", blue, r=6, sw=1, shadow=True)
    _txt(d, px + 4 * mm, py + ph - 6.5 * mm, "LakesPoolCheckCtl", 9.6, blue, "Helvetica-Bold")
    _txt(d, px + pw - 4 * mm, py + ph - 6.5 * mm, "every step through LakesPool", 6.2, SLATE, "Helvetica-Oblique", "end")
    _arrow(d, sx + sw_ + 1.5, top + 33 * mm, px - 1.5, top + 33 * mm, "#334155", 1.4)

    steps = [("1", "Settings", "databaseConfig() · driver() · size()\nwaitTime() · sslMode() · sslPath() · appKey()"),
             ("2", "Databases", "databaseEntries() · isUnset()\ntoUrl(entry)"),
             ("3", "Connect", "open(url, { waitTime }) →\nconnectClient() · SELECT · end()")]
    qx, qw, rh = px + 4 * mm, pw - 8 * mm, 15 * mm
    ys = []
    for i, (n, title_text, calls) in enumerate(steps):
        ry = py + ph - 26 * mm - i * (rh + 3 * mm)
        _box(d, qx, ry, qw, rh, light, blue, r=3, sw=0.7)
        d.add(Circle(qx + 4.5 * mm, ry + rh / 2, 2.6 * mm, fillColor=C(blue), strokeColor=None))
        _txt(d, qx + 4.5 * mm, ry + rh / 2 - 1.1 * mm, n, 7.2, "#ffffff", "Helvetica-Bold", "middle")
        _txt(d, qx + 9 * mm, ry + rh - 5 * mm, title_text, 7.6, INK, "Helvetica-Bold")
        _lines(d, qx + 9 * mm, ry + rh - 8.6 * mm, calls, 6, blue, MONO, "start", 3.2 * mm, qw - 11 * mm)
        if i < 2:
            _arrow(d, qx + qw / 2, ry - 0.4, qx + qw / 2, ry - 3 * mm + 0.6, blue, 0.9)
        ys.append(ry + rh / 2)

    # the databases, each connected once
    cx, cw_, ch = W - 19 * mm, 36 * mm, 15 * mm
    dbs = [(H - ch - 3 * mm, "Write database", "writes[0]", "write"),
           (H - 2 * ch - 7 * mm, "Standby", "writes[1]", "standby"),
           (top + 1 * mm, "Read replica", "replicas[0]", "replica")]
    lx, dx = px + pw + 1.5, cx - cw_ / 2 - 0.8
    for y, t, sub, kind in dbs:
        _db(d, cx, y, cw_, ch, t, sub, kind)
        col = {"write": green, "standby": "#64748b", "replica": "#0891b2"}[kind]
        _arrow(d, lx, ys[2], dx, y + ch / 2, col, 1)
    _txt(d, cx, top + ch + 5.5 * mm, "one connection each, then the pool is ended", 5.8, SLATE, "Helvetica-Oblique", "middle")

    # the report
    _box(d, 0, 1 * mm, W, 14 * mm, "#f8fafc", LINE, r=3, sw=0.6)
    _txt(d, 4 * mm, 6.6 * mm, "Report", 7.6, INK, "Helvetica-Bold")
    marks = [("SUCCESS", green, "set and reachable"),
             ("WARN", amber, "it works; look at it"),
             ("FAIL", red, "fix it: exit code 1")]
    x = 19 * mm
    widths = [50 * mm, 50 * mm, 50 * mm]
    for (label, col, note), w in zip(marks, widths):
        lw = stringWidth(label, MONO, 6.6) + 9 * mm
        _box(d, x, 5 * mm, lw, 5.2 * mm, "#ffffff", col, r=2.5, sw=0.8)
        name = {"SUCCESS": "success", "WARN": "warn", "FAIL": "fail"}[label]
        d.add(DImage(x + 1.6 * mm, 5.75 * mm, 3.7 * mm, 3.7 * mm, f"{EMOJI_DIR}/{name}.png"))
        _txt(d, x + 6.2 * mm, 6.7 * mm, label, 6.6, col, MONO, "start")
        _txt(d, x + lw + 2 * mm, 6.7 * mm, note, 6.8, SLATE, "Helvetica", "start", w - lw - 3 * mm)
        x += w
    return d

def ssl_settings_diagram():
    """How LakesPool.open() turns SSL_MODE and SSL_PATH into pg's ssl option."""
    W, H = PAGE_W, 118 * mm
    d = Drawing(W, H)
    blue, green, red, slate, amber = "#2563eb", "#16a34a", "#dc2626", "#475569", "#d97706"
    ax, dw, dh = 24 * mm, 36 * mm, 15 * mm
    y_start, y1, y2, y5, y3 = H - 11 * mm, H - 27 * mm, H - 50 * mm, H - 73 * mm, 16 * mm

    def result(x, cy, w, h_, title_text, detail, col, fill):
        _box(d, x, cy - h_ / 2, w, h_, fill, col, r=3, sw=0.9, shadow=True)
        _txt(d, x + w / 2, cy + (1.2 * mm if detail else -1.2 * mm), title_text, 7.4, col, "Helvetica-Bold", "middle", w - 3 * mm)
        if detail:
            _lines(d, x + w / 2, cy - 2.6 * mm, detail, 6, "#3e4c59", MONO, "middle", 2.9 * mm, w - 3 * mm)

    def label(x, y, text, col):
        _txt(d, x, y, text, 6.4, col, "Helvetica-Bold")

    # start
    _box(d, ax - 20 * mm, y_start, 40 * mm, 9 * mm, "#1e2430", None, r=4, shadow=True)
    _txt(d, ax, y_start + 3.2 * mm, "LakesPool.open(url)", 7.4, "#61afef", MONO, "middle")
    _arrow(d, ax, y_start - 0.4, ax, y1 + dh / 2 + 0.6, "#64748b")

    # 1. the URL
    _diamond(d, ax, y1, dw, dh, "#eaf1ff", blue, "sslmode=... in\nthe URL?", 6.8)
    _arrow(d, ax + dw / 2, y1, 52 * mm, y1, slate)
    label(ax + dw / 2 + 1.5 * mm, y1 + 1.3 * mm, "yes", slate)
    result(52 * mm, y1, 66 * mm, 11 * mm, "the URL decides", "it comes before SSL_MODE and SSL_PATH", slate, "#f1f5f9")
    _arrow(d, ax, y1 - dh / 2, ax, y2 + dh / 2 + 0.6, "#64748b")
    label(ax + 1.5 * mm, y1 - dh / 2 - 4 * mm, "no", SLATE)

    # 2. SSL_PATH
    _diamond(d, ax, y2, dw, dh, "#eaf1ff", blue, "SSL_PATH\nset?", 7)
    dx4 = 72 * mm
    _arrow(d, ax + dw / 2, y2, dx4 - 16 * mm, y2, green)
    label(ax + dw / 2 + 1.5 * mm, y2 + 1.3 * mm, "yes", green)
    _diamond(d, dx4, y2, 32 * mm, dh, "#fff7ed", amber, "SSL_MODE\n= false?", 6.8)
    rx = 104 * mm
    _arrow(d, dx4 + 16 * mm, y2, rx - 0.8, y2, red)
    label(dx4 + 17 * mm, y2 + 1.3 * mm, "yes", red)
    result(rx, y2, W - rx, 11 * mm, "ConfigurationError", "SSL_PATH is set but SSL_MODE is false", red, "#fef2f2")

    # the certificate file
    _arrow(d, dx4, y2 - dh / 2, dx4, y5 + 7 * mm + 0.6, amber)
    label(dx4 + 1.5 * mm, y2 - dh / 2 - 4 * mm, "no: true or not set", amber)
    fx, fw = dx4 - 17 * mm, 34 * mm
    _box(d, fx, y5 - 7 * mm, fw, 14 * mm, "#ffffff", blue, r=3, sw=0.9, shadow=True)
    _txt(d, dx4, y5 + 3 * mm, "read SSL_PATH", 7.4, blue, "Helvetica-Bold", "middle")
    _lines(d, dx4, y5 - 1 * mm, ".pem or .crt\nPEM as is · DER → PEM", 6, "#3e4c59", MONO, "middle", 2.9 * mm, fw - 3 * mm)
    _arrow(d, fx + fw, y5 + 2.5 * mm, rx - 0.8, y5 + 6 * mm, green)
    result(rx, y5 + 6 * mm, W - rx, 11 * mm, "ssl: { ca }", "the server is verified with your CA", green, "#f0fdf4")
    _arrow(d, fx + fw, y5 - 2.5 * mm, rx - 0.8, y5 - 7.5 * mm, red, dash=[2, 1.5])
    result(rx, y5 - 7.5 * mm, W - rx, 11 * mm, "ConfigurationError", "other extension, unreadable, no certificate", red, "#fef2f2")

    # 3. SSL_MODE alone
    _arrow(d, ax, y2 - dh / 2, ax, y3 + dh / 2 + 0.6, "#64748b")
    label(ax + 1.5 * mm, y2 - dh / 2 - 4 * mm, "no", SLATE)
    _diamond(d, ax, y3, dw, dh, "#eaf1ff", blue, "SSL_MODE", 7.4)
    outcomes = [("true", "ssl: true", "the system's CAs", green, "#f0fdf4"),
                ("false", "ssl: false", "no SSL", slate, "#f1f5f9"),
                ("not set", "no ssl option", "driver default: no SSL", slate, "#f1f5f9"),
                ("anything else", "ConfigurationError", "true or false only", red, "#fef2f2")]
    bx0, gap = 50 * mm, 3 * mm
    bw = (W - bx0 - gap * (len(outcomes) - 1)) / len(outcomes)
    bus = y3 + 13 * mm
    centres = [bx0 + i * (bw + gap) + bw / 2 for i in range(len(outcomes))]
    d.add(Line(ax + dw / 2, y3, 45 * mm, y3, strokeColor=C("#64748b"), strokeWidth=1.1))
    d.add(Line(45 * mm, y3, 45 * mm, bus, strokeColor=C("#64748b"), strokeWidth=1.1))
    d.add(Line(45 * mm, bus, centres[-1], bus, strokeColor=C("#64748b"), strokeWidth=1.1))
    for (value, title_text, detail, col, fill), cx in zip(outcomes, centres):
        _arrow(d, cx, bus, cx, y3 + 6.5 * mm + 0.6, col)
        last = cx == centres[-1]
        _txt(d, cx + (-1.3 * mm if last else 1.3 * mm), bus - 3.6 * mm, value, 6.2, col, "Helvetica-Bold", "end" if last else "start")
        result(cx - bw / 2, y3, bw, 13 * mm, title_text, detail, col, fill)
    return d


def ssl_handshake_diagram():
    """A connection with SSL on: the certificate is checked before the user name and password are sent."""
    W, H = PAGE_W, 92 * mm
    d = Drawing(W, H)
    blue, green, red, amber = "#2563eb", "#16a34a", "#dc2626", "#d97706"
    xa, xb, xc = 22 * mm, 87 * mm, 152 * mm
    head_y, hw, hh = H - 10 * mm, 42 * mm, 9 * mm
    for x, title_text, sub, col, fill in [(xa, "Your code / LakesPool", "the first query", blue, "#eaf1ff"),
                                          (xb, "pg (TLS)", "the driver", "#334155", "#f8fafc"),
                                          (xc, "PostgreSQL server", "write database or replica", green, "#dcfce7")]:
        _box(d, x - hw / 2, head_y, hw, hh, fill, col, r=4, sw=0.9, shadow=True)
        _txt(d, x, head_y + 4.6 * mm, title_text, 7.6, col, "Helvetica-Bold", "middle")
        _txt(d, x, head_y + 1.6 * mm, sub, 5.8, SLATE, "Helvetica-Oblique", "middle")
        d.add(Line(x, head_y - 0.5, x, 2 * mm, strokeColor=C("#cbd5e1"), strokeWidth=0.8, strokeDashArray=[2, 2]))

    def msg(y, x1, x2, text, col="#475569", dash=None, font="Helvetica"):
        _arrow(d, x1, y, x2 + (-1 if x2 > x1 else 1), y, col, 1, dash)
        _txt(d, (x1 + x2) / 2, y + 1.5 * mm, text, 6.4, col, font, "middle", abs(x2 - x1) - 4 * mm)

    y = head_y - 6 * mm
    msg(y, xa, xb, "pool opened with the ssl option", blue)
    y -= 7 * mm
    msg(y, xb, xc, "SSLRequest")
    y -= 7 * mm
    msg(y, xc, xb, "S: SSL accepted (N: no SSL)", dash=[2, 1.5])
    y -= 7 * mm
    msg(y, xc, xb, "the server's certificate", dash=[2, 1.5])

    # the check
    y -= 15 * mm
    cw = 74 * mm
    _box(d, xb - cw / 2, y, cw, 12 * mm, "#fff7ed", amber, r=3, sw=0.9, shadow=True)
    _txt(d, xb, y + 8.2 * mm, "checked before anything else is sent", 7, amber, "Helvetica-Bold", "middle")
    _txt(d, xb, y + 4.4 * mm, "signed by your CA (SSL_PATH) or the system's CAs?", 6.1, "#3e4c59", "Helvetica", "middle")
    _txt(d, xb, y + 1.4 * mm, "made for this host name?  valid today?", 6.1, "#3e4c59", "Helvetica", "middle")

    # accepted
    top = y - 3 * mm
    band_h = 21 * mm
    d.add(Rect(xa - 18 * mm, top - band_h, xc - xa + 36 * mm, band_h, rx=3, ry=3, fillColor=C("#f0fdf4"), strokeColor=None))
    _txt(d, xa - 16 * mm, top - 4 * mm, "accepted", 6.6, green, "Helvetica-Bold")
    msg(top - 6 * mm, xb, xc, "user name, password, queries: encrypted", green)
    msg(top - 12.5 * mm, xc, xb, "rows: encrypted", green, dash=[2, 1.5])
    msg(top - 19 * mm, xb, xa, "rows", green, dash=[2, 1.5])

    # refused
    rt = top - band_h - 1.5 * mm
    rh = 10 * mm
    d.add(Rect(xa - 18 * mm, rt - rh, xc - xa + 36 * mm, rh, rx=3, ry=3, fillColor=C("#fef2f2"), strokeColor=None))
    _txt(d, xa - 16 * mm, rt - 4 * mm, "refused", 6.6, red, "Helvetica-Bold")
    msg(rt - 6.5 * mm, xb, xa, "ConnectionError that says what to fix", red)
    _txt(d, xc, rt - 6 * mm, "the password is never sent", 6.2, red, "Helvetica-Oblique", "middle")
    return d

def di_diagram():
    """Models and dependency injection: one model instance, a builder per query, LakesPool picks the connection."""
    W, H = PAGE_W, 84 * mm
    d = Drawing(W, H)
    blue, violet, pink, green, teal, grey = "#2563eb", "#7b4fc4", "#c43d6b", "#16a34a", "#0891b2", "#64748b"
    top = H - 4 * mm
    # column titles
    cols = [(0, 40 * mm, "Your code"), (47 * mm, 40 * mm, "One model instance"),
            (94 * mm, 38 * mm, "A builder per query"), (139 * mm, W - 139 * mm, "LakesPool, at execute()")]
    for x, w, t in cols:
        _txt(d, x + w / 2, top, t, 8, INK, "Helvetica-Bold", "middle")

    # ---- column 1: the container, the services, a migration
    x1, w1 = 0, 40 * mm
    _box(d, x1, H - 19 * mm, w1, 10 * mm, "#eef1f5", grey, r=4, sw=0.8)
    _txt(d, x1 + w1 / 2, H - 13 * mm, "new Container()", 7, INK, "Helvetica-Bold", "middle")
    _txt(d, x1 + w1 / 2, H - 16.6 * mm, ".register([UserService, ...])", 5.9, SLATE, MONO, "middle", w1 - 3 * mm)
    svc = [("UserService", "users: UserTable, injected"), ("ReportService", "users: UserTable, injected")]
    svc_y = []
    for i, (name, sub) in enumerate(svc):
        y = H - 36 * mm - i * 15 * mm
        _box(d, x1, y, w1, 11 * mm, "#e8f0ff", blue, r=4, sw=0.9, shadow=True)
        _txt(d, x1 + w1 / 2, y + 6.6 * mm, name, 7.6, blue, "Helvetica-Bold", "middle")
        _txt(d, x1 + w1 / 2, y + 2.9 * mm, sub, 5.6, SLATE, MONO, "middle", w1 - 3 * mm)
        svc_y.append(y + 5.5 * mm)
        _arrow(d, x1 + w1 / 2, H - 19 * mm - 0.5, x1 + w1 / 2, y + 11 * mm + 1, grey, 0.8, [2, 1.5], head=2.6) if i == 0 else None
    _txt(d, x1 + w1 / 2 + 1.5 * mm, H - 22.6 * mm, "builds, injects", 5.6, SLATE, "Helvetica-Oblique", "start")
    my = 7 * mm
    _box(d, x1, my, w1, 11 * mm, None, grey, r=4, sw=0.8, dash=[2, 1.5])
    _txt(d, x1 + w1 / 2, my + 6.6 * mm, "migration, script, test", 7, INK, "Helvetica-Bold", "middle")
    _txt(d, x1 + w1 / 2, my + 2.9 * mm, "new UserTable(): the same one", 5.6, SLATE, MONO, "middle", w1 - 3 * mm)

    # ---- column 2: the model, a singleton
    x2, w2 = 47 * mm, 40 * mm
    my2, mh2 = 18 * mm, 46 * mm
    _box(d, x2, my2, w2, mh2, "#f1ebfb", violet, r=6, sw=1.1, shadow=True)
    _txt(d, x2 + w2 / 2, my2 + mh2 - 7 * mm, "UserTable", 9.6, violet, "Helvetica-Bold", "middle")
    _txt(d, x2 + w2 / 2, my2 + mh2 - 11 * mm, "@Singleton @Injectable()", 5.9, SLATE, MONO, "middle")
    lines = ["tableName", "encryptedColumns", "encryptedIds, hidden", "relations: orders()"]
    for i, line in enumerate(lines):
        ly = my2 + mh2 - 18.5 * mm - i * 5.6 * mm
        _box(d, x2 + 3 * mm, ly - 1.5 * mm, w2 - 6 * mm, 4.5 * mm, "#ffffff", None, r=2)
        _txt(d, x2 + w2 / 2, ly, line, 5.9, INK, MONO, "middle", w2 - 8 * mm)
    _txt(d, x2 + w2 / 2, my2 + 3.2 * mm, "settings only: no connection", 5.9, violet, "Helvetica-Oblique", "middle")
    for i, y in enumerate(svc_y):
        _arrow(d, x1 + w1 + 1, y, x2 - 1.5, my2 + mh2 - 12 * mm - i * 9 * mm, blue, 1)
    _arrow(d, x1 + w1 + 1, my + 5.5 * mm, x2 - 1.5, my2 + 6 * mm, grey, 1, [2, 1.5])

    # ---- column 3: a new builder for each query
    x3, w3 = 94 * mm, 38 * mm
    builders = [("where().get()", "QueryBuilder"), ("create()", "CreateBuilder"), ("with().get()", "QueryWithBuilder")]
    b_mid = []
    for i, (call, cls) in enumerate(builders):
        y = H - 24 * mm - i * 19 * mm
        _box(d, x3, y, w3, 14.5 * mm, "#fff5dc", "#c98a12", r=4, sw=0.9, shadow=True)
        _txt(d, x3 + w3 / 2, y + 10.2 * mm, cls, 7.4, "#a16207", "Helvetica-Bold", "middle")
        _txt(d, x3 + w3 / 2, y + 6.6 * mm, "userTable." + call, 5.8, INK, MONO, "middle", w3 - 3 * mm)
        _box(d, x3 + 3 * mm, y + 1.6 * mm, w3 - 6 * mm, 3.8 * mm, "#ffffff", None, r=1.8)
        _txt(d, x3 + w3 / 2, y + 2.6 * mm, "LakesPool.connection()", 5.5, blue, MONO, "middle", w3 - 8 * mm)
        b_mid.append(y + 7.2 * mm)
        _arrow(d, x2 + w2 + 1, my2 + mh2 / 2, x3 - 1.5, y + 7.2 * mm, "#c98a12", 0.9)
    _txt(d, x3 + w3 / 2, 6 * mm, "its own where(), values, settings:", 5.6, SLATE, "Helvetica-Oblique", "middle")
    _txt(d, x3 + w3 / 2, 3.4 * mm, "nothing shared between requests", 5.6, SLATE, "Helvetica-Oblique", "middle")

    # ---- column 4: LakesPool picks the connection, then the databases
    x4, w4 = 139 * mm, W - 139 * mm
    rh = 33 * mm
    ry = H - 9 * mm - rh
    _box(d, x4, ry, w4, rh, "#ffffff", blue, r=6, sw=1, shadow=True)
    routes = [("in DB.transaction()", "its client", "#5b6b7c"), ("a write", "write pool", green),
              ("a read", "a replica pool,", teal), ("", "or write read slot", teal)]
    for i, (when, where, col) in enumerate(routes):
        y = ry + rh - 7 * mm - i * 5.4 * mm
        if when:
            _txt(d, x4 + 2.5 * mm, y, when, 5.8, INK, "Helvetica-Bold", "start")
        _txt(d, x4 + w4 - 2.5 * mm, y, where, 5.8, col, "Helvetica", "end")
    d.add(Line(x4 + 3 * mm, ry + 8 * mm, x4 + w4 - 3 * mm, ry + 8 * mm, strokeColor=C("#dbe4f5"), strokeWidth=0.6))
    _txt(d, x4 + w4 / 2, ry + 3.4 * mm, "one pool per database", 6.2, blue, "Helvetica-Bold", "middle")
    for y in b_mid:
        _arrow(d, x3 + w3 + 1, y, x4 - 1.5, min(max(y, ry + 4 * mm), ry + rh - 4 * mm), blue, 0.8)
    cw = (w4 - 4 * mm) / 2
    _db(d, x4 + cw / 2, 8 * mm, cw, 19 * mm, "write", "writes", "write")
    _db(d, x4 + w4 - cw / 2, 8 * mm, cw, 19 * mm, "replica", "reads first", "replica")
    _arrow(d, x4 + cw / 2, ry - 0.5, x4 + cw / 2, 27.5 * mm, green, 1)
    _arrow(d, x4 + w4 - cw / 2, ry - 0.5, x4 + w4 - cw / 2, 27.5 * mm, teal, 1)
    return d


def eager_diagram():
    W, H = PAGE_W, 40 * mm
    d = Drawing(W, H)
    cw, sw_, rw, g = 46 * mm, 66 * mm, 50 * mm, 6 * mm
    # the call
    _box(d, 0, 3 * mm, cw, H - 6 * mm, "#1e2430", None, r=5, shadow=True)
    for i, dot in enumerate(("#ff5f57", "#febc2e", "#28c840")):
        d.add(Circle(4 * mm + i * 3.2 * mm, H - 7 * mm, 0.95 * mm, fillColor=C(dot), strokeColor=None))
    code = [("userTable", "#e5c07b"), ("  .with(orderTable.user())", "#61afef"), ("  .where('id', 1)", "#61afef"),
            ("  .first();", "#61afef")]
    for i, (line, col) in enumerate(code):
        _txt(d, 4 * mm, H - 13.5 * mm - i * 4.6 * mm, line, 7, col, MONO, "start", cw - 7 * mm)
    # the two queries
    x = cw + g
    sql = [("1", "SELECT * FROM users WHERE id = $1 LIMIT 1"), ("2", "SELECT * FROM orders WHERE user_id IN ($1)")]
    fill, stroke = FLOW_COLOURS["sql"]
    for i, (num, text) in enumerate(sql):
        y = H - 15 * mm - i * 13 * mm
        _box(d, x, y, sw_, 10 * mm, fill, stroke, r=4, sw=0.8, shadow=True)
        d.add(Circle(x + 5 * mm, y + 5 * mm, 2.6 * mm, fillColor=C(stroke), strokeColor=None))
        _txt(d, x + 5 * mm, y + 3.9 * mm, num, 8, "#ffffff", "Helvetica-Bold", "middle")
        _txt(d, x + 9.5 * mm, y + 3.8 * mm, text, 6.4, "#3e4c59", MONO, "start", sw_ - 12 * mm)
    _txt(d, x + sw_ / 2, 1.5 * mm, "2 queries for any number of rows: no N + 1", 6.6, SLATE, "Helvetica-Oblique", "middle")
    _arrow(d, cw + 1.2, H / 2, x - 1.2, H / 2, "#7b8794", 1.2)
    # the result
    rx = x + sw_ + g
    _arrow(d, x + sw_ + 1.2, H / 2, rx - 1.2, H / 2, "#7b8794", 1.2)
    fill, stroke = FLOW_COLOURS["db"]
    _box(d, rx, 3 * mm, rw, H - 6 * mm, fill, stroke, r=5, sw=0.8, shadow=True)
    _txt(d, rx + 4 * mm, H - 9 * mm, "one user, orders attached", 7.2, stroke, "Helvetica-Bold", "start", rw - 6 * mm)
    result = ["{ id: 1, firstName: 'John', ...", "  orders: [", "    { id: 1, status: 'paid' },",
              "    { id: 2, status: 'pending' },", "  ] }"]
    for i, line in enumerate(result):
        _txt(d, rx + 4 * mm, H - 14.5 * mm - i * 4 * mm, line, 6.5, "#1f2933", MONO, "start", rw - 7 * mm)
    return d


def tx_timeline():
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    events = [
        ("BEGIN", "DB.transaction(...)", "#475569"),
        ("INSERT INTO\nusers", "userTable.create()", "#16a34a"),
        ("SAVEPOINT\nlakes_savepoint_1", "nested\nDB.transaction()", "#7c3aed"),
        ("INSERT INTO\naudit", "DB.rawQuery()\nthrows", "#dc2626"),
        ("ROLLBACK TO\nSAVEPOINT", "the audit row\nis undone", "#d97706"),
        ("COMMIT", "the callback\nreturns", "#16a34a"),
    ]
    margin = 13 * mm
    step = (W - 2 * margin) / (len(events) - 1)
    axis = H / 2 + 1 * mm
    xs = [margin + i * step for i in range(len(events))]
    # what is undone
    d.add(Rect(xs[2], axis - 4 * mm, xs[4] - xs[2], 8 * mm, fillColor=C("#fde9f2"), strokeColor=None))
    _txt(d, (xs[2] + xs[4]) / 2, axis - 6.5 * mm, "undone", 6.4, "#db2777", "Helvetica-Bold", "middle")
    d.add(Line(xs[0], axis, xs[-1], axis, strokeColor=C("#cbd5e1"), strokeWidth=2))
    # one connection, all along
    top = H - 3 * mm
    d.add(Line(xs[0], top, xs[-1], top, strokeColor=C(PARTS[4][1]), strokeWidth=0.8))
    for x in (xs[0], xs[-1]):
        d.add(Line(x, top, x, top - 2 * mm, strokeColor=C(PARTS[4][1]), strokeWidth=0.8))
    _box(d, W / 2 - 30 * mm, top - 2.2 * mm, 60 * mm, 4.4 * mm, "#ffffff", None)
    _txt(d, W / 2, top - 1.1 * mm, "one connection, one transaction", 7, PARTS[4][1], "Helvetica-Bold", "middle")
    for x, (sql, code, colour) in zip(xs, events):
        d.add(Circle(x, axis, 3.1 * mm, fillColor=colors.white, strokeColor=C(colour), strokeWidth=1.4))
        if colour == "#dc2626":
            for sgn in (1, -1):
                d.add(Line(x - 1.4 * mm, axis - sgn * 1.4 * mm, x + 1.4 * mm, axis + sgn * 1.4 * mm,
                           strokeColor=C(colour), strokeWidth=1.4))
        else:
            d.add(Circle(x, axis, 1.4 * mm, fillColor=C(colour), strokeColor=None))
        _lines(d, x, axis + 9.5 * mm, sql, 6.6, colour, MONO, "middle", 8, step - 3)
        _lines(d, x, axis - 12 * mm, code, 6.6, SLATE, "Helvetica", "middle", 8, step - 3)
    return d


def lock_lanes():
    """Two transactions take FOR UPDATE on the same row: B waits for A's COMMIT, then reads A's value."""
    W, H = PAGE_W, 60 * mm
    d = Drawing(W, H)
    x0 = 30 * mm
    step = (W - x0 - 10 * mm) / 5
    xs = [x0 + i * step for i in range(6)]
    ya, yb = H - 17 * mm, 17 * mm
    blue, purple, orange, green, grey = "#2563eb", "#7c3aed", "#d97706", "#16a34a", "#94a3b8"
    for y, name, col in ((ya, "Transaction A", blue), (yb, "Transaction B", purple)):
        _box(d, 0, y - 4 * mm, 25 * mm, 8 * mm, "#ffffff", col, r=4, sw=0.9)
        _txt(d, 12.5 * mm, y - 1.2 * mm, name, 7.4, col, "Helvetica-Bold", "middle")
        d.add(Line(x0 - 3 * mm, y, W - 4 * mm, y, strokeColor=C("#cbd5e1"), strokeWidth=1.6))
    # B waits from its SELECT (slot 2) to A's COMMIT (slot 3)
    d.add(Rect(xs[2], yb - 2.6 * mm, xs[3] - xs[2], 5.2 * mm, fillColor=C("#fff1d6"), strokeColor=C(orange), strokeWidth=0.7, strokeDashArray=[2, 1.5]))
    _txt(d, (xs[2] + xs[3]) / 2, yb - 8 * mm, "waits for A's lock", 6.8, orange, "Helvetica-Bold", "middle")
    # A's COMMIT releases the lock
    _arrow(d, xs[3], ya - 3.4 * mm, xs[3], yb + 3.6 * mm, green, 1.1, dash=[3, 2])
    _txt(d, xs[3] + 1.6 * mm, (ya + yb) / 2, "lock released", 6.8, green, "Helvetica-Bold", "start")
    events_a = [(0, "BEGIN", "", grey), (1, "SELECT ... FOR UPDATE", "quantity 5: locked", blue),
                (2, "UPDATE", "quantity = 4", blue), (3, "COMMIT", "", green)]
    events_b = [(1, "BEGIN", "", grey), (2, "SELECT ... FOR UPDATE", "same row: waits", purple),
                (3.35, "reads", "quantity 4", purple), (4.2, "UPDATE", "quantity = 3", purple), (5, "COMMIT", "", green)]
    for y, events in ((ya, events_a), (yb, events_b)):
        for slot, sql, note, col in events:
            x = x0 + slot * step
            d.add(Circle(x, y, 2.6 * mm, fillColor=colors.white, strokeColor=C(col), strokeWidth=1.3))
            d.add(Circle(x, y, 1.1 * mm, fillColor=C(col), strokeColor=None))
            _txt(d, x, y + 4.6 * mm, sql, 6.6, col, MONO, "middle", step - 2)
            if note and not (y == yb and slot == 2):
                _txt(d, x, y - 6.6 * mm, note, 6.4, SLATE, "Helvetica", "middle", step - 2)
            elif note:
                _txt(d, x, y + 8.4 * mm, note, 6.4, SLATE, "Helvetica", "middle", step - 2)
    return d


def table_files():
    """How the CLI finds a table: its files, read by name (no list of tables), and what each command does with them."""
    W, H = PAGE_W, 74 * mm
    d = Drawing(W, H)
    grey, red, green = "#64748b", "#dc2626", "#16a34a"
    fw, fh = 58 * mm, 15 * mm
    gap = 4 * mm
    top = H - (H - 3 * fh - 2 * gap) / 2
    ys = [top - fh, top - 2 * fh - gap, top - 3 * fh - 2 * gap]
    files = [("model", "tables/user.ts", "class UserTable\nextends BaseModel<User>"),
             ("sql", "migration/<time>_create_user.ts", "the create migration"),
             ("sql", "migration/<time>_alter_user.ts", "0, 1 or more: table -a")]
    for y, (kind, name, detail) in zip(ys, files):
        _step_box(d, 0, y, fw, fh, kind, name, detail)
    # the table, as the files give it
    tw, th = 40 * mm, 26 * mm
    tx = fw + 16 * mm
    ty = (ys[0] + fh + ys[2]) / 2 - th / 2
    _step_box(d, tx, ty, tw, th, "builder", "the table user", "key: user\ninterface: User\nmigrations: by file name")
    for y in ys:
        _arrow(d, fw + 1.2, y + fh / 2, tx - 1.2, ty + th / 2, grey, 0.9)
    # what the commands do
    uses = [("db", "schema.ts", "user : User (each model file)", green),
            ("tx", "table -c User", "refused: its files are there", red),
            ("tx", "table -a, seed -t", "need the model file", grey),
            ("crypt", "table -d User", "deletes the files there are", red)]
    uw, uh = 52 * mm, 12.5 * mm
    ux = W - uw
    ugap = (H - 2 - 4 * uh) / 3
    for i, (kind, name, detail, col) in enumerate(uses):
        uy = H - 1 - uh - i * (uh + ugap)
        _step_box(d, ux, uy, uw, uh, kind, name, detail)
        _arrow(d, tx + tw + 1.2, ty + th / 2, ux - 1.2, uy + uh / 2, col, 0.9)
    return d


def _step_box(d, x, y, w, h_, kind, title_text, detail=None):
    """A flow box: title, and one or two detail lines (split on \\n), in the colours of `kind`."""
    fill, stroke = FLOW_COLOURS[kind]
    _box(d, x, y, w, h_, fill, stroke, r=4, sw=0.9, shadow=True)
    lines = detail.split("\n") if detail else []
    top = y + h_ - 5.2 * mm if lines else y + h_ / 2 - 1.2 * mm
    _txt(d, x + w / 2, top, title_text, 8.2, stroke, "Helvetica-Bold", "middle", w - 5)
    for i, line in enumerate(lines):
        _txt(d, x + w / 2, top - 4.6 * mm - i * 3.4 * mm, line, 6.3, "#3e4c59", MONO, "middle", w - 5)


def seed_run():
    """seed -r: the lock, the pending-migrations check, then each seed, oldest first, and what can happen to it."""
    W, H = PAGE_W, 78 * mm
    d = Drawing(W, H)
    grey, red = "#64748b", "#dc2626"
    bh = 15 * mm
    ty = H - bh - 1
    # seed -r -> the lock -> pending migration? -> each seed
    w1, w2, dw, w4 = 30 * mm, 36 * mm, 30 * mm, 38 * mm
    gap = (W - w1 - w2 - dw - w4) / 3
    x1 = 0
    x2 = x1 + w1 + gap
    dcx = x2 + w2 + gap + dw / 2
    x4 = W - w4
    _step_box(d, x1, ty, w1, bh, "model", "seed -r", "[name] [--again]")
    _step_box(d, x2, ty, w2, bh, "tx", "The lock", "schema_migrations_lock\n(shared with migrate)")
    _diamond(d, dcx, ty + bh / 2, dw, bh, "#fff5dc", "#c98a12", "migration\npending?", 7)
    _step_box(d, x4, ty, w4, bh, "builder", "Each seed", "oldest first\n(its timestamp)")
    _arrow(d, x1 + w1 + 1.2, ty + bh / 2, x2 - 1.2, ty + bh / 2, grey, 1.2)
    _arrow(d, x2 + w2 + 1.2, ty + bh / 2, dcx - dw / 2 - 1.2, ty + bh / 2, grey, 1.2)
    _arrow(d, dcx + dw / 2 + 1.2, ty + bh / 2, x4 - 1.2, ty + bh / 2, "#16a34a", 1.2)
    _txt(d, (dcx + dw / 2 + x4) / 2, ty + bh / 2 + 2 * mm, "no", 7, "#16a34a", "Helvetica-Bold", "middle")
    # yes: stop before any seed
    sy = ty - 13 * mm
    _arrow(d, dcx, ty - 1.2, dcx, sy + 7 * mm + 1.2, red, 1.1)
    _txt(d, dcx + 2 * mm, ty - 5 * mm, "yes", 7, red, "Helvetica-Bold", "start")
    sw_ = 52 * mm
    _box(d, dcx - sw_ / 2, sy, sw_, 7 * mm, "#fef2f2", red, r=3, sw=0.8)
    _txt(d, dcx, sy + 2.4 * mm, "stops: run bun lakes migrate -u first", 6.6, red, "Helvetica-Bold", "middle", sw_ - 4)
    # what happens to each seed
    cy, ch = 2 * mm, 30 * mm
    cards = [
        ("Already run", "SKIP", "#64748b", "#f1f5f9",
         ["recorded in schema_seeds:", "skipped, unless --again", "changed since: a warning"]),
        ("Not for production", "SKIP", "#d97706", "#fff7ed",
         ["LAKES_ENV=production and", "production = false:", "skipped, not recorded"]),
        ("Runs", "OK", "#16a34a", "#f0fdf4",
         ["BEGIN · run() · its row", "in schema_seeds · COMMIT", "models and DB.table() join it"]),
        ("Throws", "FAIL", red, "#fef2f2",
         ["ROLLBACK: none of its rows,", "not recorded; the run stops", "(the seeds before it stay)"]),
    ]
    cg = 3 * mm
    cw = (W - 3 * cg) / 4
    hub = x4 + w4 / 2
    _arrow(d, hub, ty - 1.2, hub, cy + ch + 9 * mm, grey, 1.1)
    d.add(Line(cw / 2, cy + ch + 9 * mm, W - cw / 2, cy + ch + 9 * mm, strokeColor=C(grey), strokeWidth=1.1))
    for i, (title_text, tag, col, back, lines) in enumerate(cards):
        x = i * (cw + cg)
        _arrow(d, x + cw / 2, cy + ch + 9 * mm, x + cw / 2, cy + ch + 1.2, grey, 1.1)
        _box(d, x, cy, cw, ch, back, col, r=4, sw=0.9, shadow=True)
        _box(d, x + cw - 13 * mm, cy + ch - 6.6 * mm, 10.5 * mm, 4.6 * mm, col, None, r=2)
        _txt(d, x + cw - 7.75 * mm, cy + ch - 5.2 * mm, tag, 6.4, "#ffffff", "Helvetica-Bold", "middle")
        _txt(d, x + 3 * mm, cy + ch - 5.4 * mm, title_text, 7.8, col, "Helvetica-Bold", "start", cw - 18 * mm)
        for j, line in enumerate(lines):
            _txt(d, x + 3 * mm, cy + ch - 12 * mm - j * 4.2 * mm, line, 6.3, "#3e4c59", "Helvetica", "start", cw - 6 * mm)
    return d


def seed_states():
    """Where a seed stands (seed -s): pending, run, changed since it ran, file gone; and what moves it."""
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    grey = "#64748b"
    bw, bh = 34 * mm, 16 * mm
    states = [
        ("file", "seed -c", "writes the file", "model"),
        ("pending", "[ ] pending", "no row in schema_seeds", "sql"),
        ("run", "[x] run", "its row: name, time, checksum", "db"),
    ]
    gap = (W - 3 * bw) / 2
    ty = H - bh - 2 * mm
    xs = [i * (bw + gap) for i in range(3)]
    for (key, title_text, detail, kind), x in zip(states, xs):
        _step_box(d, x, ty, bw, bh, kind, title_text, detail)
    _arrow(d, xs[0] + bw + 1.2, ty + bh / 2, xs[1] - 1.2, ty + bh / 2, grey, 1.2)
    _txt(d, (xs[0] + bw + xs[1]) / 2, ty + bh / 2 + 2 * mm, "fill in run()", 6.6, grey, "Helvetica-Oblique", "middle")
    _arrow(d, xs[1] + bw + 1.2, ty + bh / 2, xs[2] - 1.2, ty + bh / 2, "#16a34a", 1.2)
    _txt(d, (xs[1] + bw + xs[2]) / 2, ty + bh / 2 + 2 * mm, "seed -r: COMMIT", 6.6, "#16a34a", "Helvetica-Bold", "middle")
    _txt(d, (xs[1] + bw + xs[2]) / 2, ty + bh / 2 - 4 * mm, "throws: stays pending", 6.2, "#dc2626", "Helvetica-Oblique", "middle")
    # below "run": changed, file gone
    ly = 2 * mm
    cx = xs[2] - gap / 2 - bw / 2 + 4 * mm
    _step_box(d, xs[1] + 6 * mm, ly, bw + 4 * mm, bh, "sql", "[x] changed since", "run() edited after it ran:\nskipped, with a warning")
    _step_box(d, xs[2], ly, bw, bh, "crypt", "[?] file gone", "its row stays;\nso do its rows")
    rx = xs[2] + bw / 2
    _arrow(d, rx, ty - 1.2, rx, ly + bh + 1.2, grey, 1.1)
    _txt(d, rx + 2 * mm, (ty + ly + bh) / 2, "seed -d", 6.6, grey, "Helvetica-Oblique", "start")
    _arrow(d, xs[2] + 4 * mm, ty - 1.2, xs[1] + 6 * mm + bw + 4 * mm - 6 * mm, ly + bh + 1.2, grey, 1.1)
    _txt(d, xs[1] + bw + 2 * mm, (ty + ly + bh) / 2 + 2 * mm, "file edited", 6.6, grey, "Helvetica-Oblique", "end")
    # --again
    _box(d, 0, ly + 1 * mm, xs[1] - 2 * mm, bh - 2 * mm, "#f8fafc", "#cbd5e1", r=4, sw=0.7, dash=[2, 1.5])
    _lines(d, (xs[1] - 2 * mm) / 2, ly + bh - 6 * mm, "seed -r --again\nruns a seed that ran once more:\nits row gets the new checksum and time", 6.4, grey, "Helvetica", "middle", 3.4 * mm)
    return d


def seed_export():
    """seed -e: the tables of a database, read parents first, become one seed per table; seed -r puts the rows in another database."""
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    grey, green, purple = "#64748b", "#16a34a", "#7c3aed"
    bh = 16.5 * mm
    # the database: users, posts -> users, tags (empty)
    dw = 40 * mm
    _box(d, 0, 2 * mm, dw, H - 4 * mm, "#f0fdf4", green, r=5, sw=0.9, shadow=True)
    _txt(d, dw / 2, H - 8 * mm, "the database", 8, green, "Helvetica-Bold", "middle")
    for k, (name, note) in enumerate([("users", "2 rows"), ("posts", "2 rows · user_id -> users"), ("tags", "no rows")]):
        y = H - 19 * mm - k * 10 * mm
        _box(d, 3 * mm, y, dw - 6 * mm, 8 * mm, "#ffffff", "#86efac", r=3, sw=0.7)
        _txt(d, 5 * mm, y + 4.6 * mm, name, 7, INK, MONO)
        _txt(d, 5 * mm, y + 1.6 * mm, note, 5.6, grey)
    # seed -e
    ax = dw + 3 * mm
    ex = ax + 21 * mm
    _arrow(d, dw + 1, H / 2, ex - 1, H / 2, grey, 1.2)
    _txt(d, (dw + ex) / 2, H / 2 + 2.5 * mm, "seed -e", 7.2, purple, MONO, "middle")
    _txt(d, (dw + ex) / 2, H / 2 - 4 * mm, "parents first", 6.2, grey, "Helvetica-Oblique", "middle")
    # the files
    fw = 50 * mm
    for k, (name, detail) in enumerate([("..._users-data.ts", "DB.table('users'), 2 rows\nsyncIds('users')"), ("..._posts-data.ts", "DB.table('posts'), 2 rows\nruns after users-data")]):
        y = H - 2 * mm - bh - k * (bh + 3 * mm)
        _step_box(d, ex, y, fw, bh, "model", name, detail)
    _txt(d, ex + fw / 2, 3 * mm, "tags: no rows, no seed", 6.4, grey, "Helvetica-Oblique", "middle")
    # seed -r into another database
    rx = ex + fw + 3 * mm
    tx = rx + 18 * mm
    _arrow(d, ex + fw + 1, H / 2, tx - 1, H / 2, green, 1.2)
    _txt(d, (ex + fw + tx) / 2, H / 2 + 2.5 * mm, "seed -r", 7.2, green, MONO, "middle")
    _step_box(d, tx, H / 2 - 8.5 * mm, W - tx, 17 * mm, "db", "another database", "the same rows,\nas stored")
    _txt(d, tx + (W - tx) / 2, H / 2 - 13 * mm, "encrypted: the same APP_KEY", 6.2, grey, "Helvetica-Oblique", "middle")
    return d


def seed_chunks(seed=True):
    """insertInChunks(): the rows cut into INSERTs of 500 (fewer for wide rows), all inside one transaction:
    the seed's, or (seed=False, the insert builder) one of its own, a savepoint inside DB.transaction()."""
    W, H = PAGE_W, 46 * mm
    d = Drawing(W, H)
    purple, amber, green = "#7c3aed", "#c98a12", "#16a34a"
    lx = 30 * mm
    # the rows
    _txt(d, 0, H - 7 * mm, "1,234 rows", 8, INK, "Helvetica-Bold")
    _txt(d, 0, H - 10.5 * mm, "3 columns each", 6.4, SLATE)
    total = 1234
    bw = W - lx
    y1 = H - 11 * mm
    x = lx
    for size in (500, 500, 234):
        w = bw * size / total
        _box(d, x, y1, w - 1.2, 7 * mm, "#fff5dc", amber, r=2.5, sw=0.8)
        label = f"INSERT · {size} rows · {size * 3:,} params" if w > 55 * mm else f"{size} rows"
        _txt(d, x + w / 2, y1 + 2.4 * mm, label, 6.6, amber, "Helvetica-Bold", "middle", w - 4)
        x += w
    # wide rows
    _txt(d, 0, y1 - 11 * mm, "700 rows", 8, INK, "Helvetica-Bold")
    _txt(d, 0, y1 - 14.5 * mm, "100 columns each", 6.4, SLATE)
    y2 = y1 - 15 * mm
    x = lx
    for size in (300, 300, 100):
        w = bw * size / 700
        _box(d, x, y2, w - 1.2, 7 * mm, "#f1ebfb", purple, r=2.5, sw=0.8)
        label = f"{size} rows · {size * 100:,} params" if w > 55 * mm else f"{size} rows"
        _txt(d, x + w / 2, y2 + 2.4 * mm, label, 6.6, purple, "Helvetica-Bold", "middle", w - 4)
        x += w
    _txt(d, lx, y2 - 4 * mm, "at most 30,000 params per INSERT: under SQLite's 32,766 and PostgreSQL's 65,535", 6.3, SLATE, "Helvetica-Oblique")
    # the transaction
    ty = 2 * mm
    _box(d, lx, ty, bw, 6 * mm, "#f0fdf4", green, r=3, sw=0.8)
    text = ("BEGIN  ·  every INSERT of the seed  ·  its row in schema_seeds  ·  COMMIT (a failure: ROLLBACK of them all)" if seed
            else "BEGIN  ·  every INSERT  ·  COMMIT (a savepoint inside DB.transaction(); a failure: ROLLBACK of them all)")
    _txt(d, lx + bw / 2, ty + 2 * mm, text, 6.6, green, "Helvetica-Bold", "middle", bw - 4)
    _txt(d, 0, ty + 2 * mm, "one transaction", 7.4, INK, "Helvetica-Bold")
    return d


def pool_creation():
    """How the shared pool is created: the first query opens it, every later query finds it."""
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    bh = 15 * mm
    top_y, low_y = H - bh - 1, 2 * mm
    grey = "#64748b"
    # first query -> LakesPool.pool() -> already open?
    qw, lw = 31 * mm, 33 * mm
    _step_box(d, 0, top_y, qw, bh, "model", "First query", "model, builder,\nDB.rawQuery()")
    lx = qw + 7 * mm
    _step_box(d, lx, top_y, lw, bh, "tx", "LakesPool.pool()", "DATABASE_URL")
    _arrow(d, qw + 1.2, top_y + bh / 2, lx - 1.2, top_y + bh / 2, grey, 1.2)
    dcx, dw, dh = lx + lw + 7 * mm + 13 * mm, 26 * mm, 15 * mm
    _arrow(d, lx + lw + 1.2, top_y + bh / 2, dcx - dw / 2 - 1.2, top_y + bh / 2, grey, 1.2)
    _diamond(d, dcx, top_y + bh / 2, dw, dh, "#fff5dc", "#c98a12", "already\nopen?", 7)
    # yes -> the shared pool
    pw = 40 * mm
    px = W - pw
    _step_box(d, px, top_y, pw, bh, "db", "Shared pool", "up to CONNECTION_LIMIT\nconnections")
    _arrow(d, dcx + dw / 2 + 1.2, top_y + bh / 2, px - 1.2, top_y + bh / 2, "#16a34a", 1.2)
    _txt(d, (dcx + dw / 2 + px) / 2, top_y + bh / 2 + 2 * mm, "yes", 7, "#16a34a", "Helvetica-Bold", "middle")
    # no -> LakesPool.open() -> kept by its URL -> the shared pool
    ow = 52 * mm
    ox = dcx - ow / 2
    _arrow(d, dcx, top_y + bh / 2 - dh / 2 - 1.2, dcx, low_y + bh + 1.2, "#c98a12", 1.2)
    _txt(d, dcx + 2.5 * mm, (top_y + bh / 2 - dh / 2 + low_y + bh) / 2 - 1.2 * mm,
         "no: the first query, or after DB.disconnect()", 6.6, "#c98a12", "Helvetica-Bold", "start")
    _step_box(d, ox, low_y, ow, bh, "tx", "LakesPool.open()", "reads CONNECTION_LIMIT, CONNECTION_WAIT_TIME;\nthe pool of DB_DRIVER")
    kw = pw
    _step_box(d, px, low_y, kw, bh, "tx", "Kept by its URL", "every later query\nfinds it")
    _arrow(d, ox + ow + 1.2, low_y + bh / 2, px - 1.2, low_y + bh / 2, grey, 1.2)
    _arrow(d, px + kw / 2, low_y + bh + 1.2, px + pw / 2, top_y - 1.2, grey, 1.2)
    return d


def tx_pool():
    """A transaction keeps one connection of the shared pool from BEGIN to COMMIT, then gives it back."""
    W, H = PAGE_W, 56 * mm
    d = Drawing(W, H)
    blue, green = "#2563eb", "#16a34a"
    # the shared pool, all along
    band_h = 11 * mm
    band_y = H - band_h - 1
    _box(d, 0, band_y, W, band_h, "#eaf1ff", blue, r=5, sw=0.9)
    _txt(d, 4 * mm, band_y + band_h / 2 - 1.2 * mm, "Shared pool", 9, blue, "Helvetica-Bold")
    _txt(d, W - 4 * mm, band_y + band_h / 2 - 1.2 * mm,
         "queries made outside the transaction keep borrowing its other connections", 6.6, SLATE, "Helvetica-Oblique", "end")
    # the transaction's connection
    events = [
        ("BEGIN", "DB.transaction(work)", "#475569"),
        ("INSERT ...", "userTable.create()\ninside work", green),
        ("UPDATE ...", "DB.rawQuery()\ninside work", green),
        ("COMMIT", "ROLLBACK if\nwork throws", "#475569"),
    ]
    x0, x1 = 30 * mm, W - 30 * mm
    axis = 20 * mm
    step = (x1 - x0) / (len(events) - 1)
    xs = [x0 + i * step for i in range(len(events))]
    d.add(Line(x0, axis, x1, axis, strokeColor=C("#cbd5e1"), strokeWidth=2))
    _txt(d, 0, axis - 1.2 * mm, "one connection,", 6.8, PARTS[4][1], "Helvetica-Bold")
    _txt(d, 0, axis - 4.2 * mm, "kept until the end", 6.8, PARTS[4][1], "Helvetica-Bold")
    # lent at BEGIN, given back after COMMIT
    _arrow(d, x0 - 18 * mm, band_y - 1, x0 - 3.8 * mm, axis + 1.2 * mm, blue, 1.2)
    _txt(d, x0 - 19 * mm, band_y - 5 * mm, "lends one", 6.4, blue, "Helvetica-Bold", "end")
    _txt(d, x0 - 19 * mm, band_y - 8 * mm, "connection", 6.4, blue, "Helvetica-Bold", "end")
    _arrow(d, x1 + 3.8 * mm, axis + 1.2 * mm, x1 + 18 * mm, band_y - 1, blue, 1.2)
    _txt(d, x1 + 19 * mm, band_y - 5 * mm, "given back,", 6.4, blue, "Helvetica-Bold", "start")
    _txt(d, x1 + 19 * mm, band_y - 8 * mm, "open", 6.4, blue, "Helvetica-Bold", "start")
    for x, (sql, code, colour) in zip(xs, events):
        d.add(Circle(x, axis, 3.1 * mm, fillColor=colors.white, strokeColor=C(colour), strokeWidth=1.4))
        d.add(Circle(x, axis, 1.4 * mm, fillColor=C(colour), strokeColor=None))
        _txt(d, x, axis + 5.5 * mm, sql, 6.8, colour, MONO, "middle", step - 3)
        _lines(d, x, axis - 7.5 * mm, code, 6.5, SLATE, "Helvetica", "middle", 8, step - 3)
    return d


def envelope_diagram():
    W, H = PAGE_W, 46 * mm
    d = Drawing(W, H)
    rows = [
        ("encryptedColumns", "'+243 81 000 0000'", ("AES-256-CBC", "random IV"), ("HMAC-SHA256", "of IV + ciphertext"),
         [("IV", 0.24), ("ciphertext", 0.5), ("MAC", 0.26)], "base64: a different text every time",
         "#db2777", "#fde9f2"),
        ("encryptedIds", "42", ("HMAC of the id", "becomes the IV"), ("AES-256-CTR", "with that IV"),
         [("MAC", 0.42), ("ciphertext", 0.58)], "base64url: the same text for the same id",
         "#7c3aed", "#f1ebfe"),
    ]
    lw, vw, p1, p2, g = 27 * mm, 25 * mm, 28 * mm, 28 * mm, 4.5 * mm
    bw = W - lw - vw - p1 - p2 - 4 * g
    for r, (label, value, proc1, proc2, segments, note, colour, light) in enumerate(rows):
        y = H - 17 * mm - r * 24 * mm
        bh = 12 * mm
        _box(d, 0, y + 2 * mm, lw - 2 * mm, bh - 4 * mm, colour, None, r=4)
        _txt(d, (lw - 2 * mm) / 2, y + bh / 2 - 2.3, label, 7, "#ffffff", MONO, "middle", lw - 5 * mm)
        x = lw
        _box(d, x, y, vw, bh, "#ffffff", "#cbd5e1", r=4, sw=0.7, shadow=True)
        _txt(d, x + vw / 2, y + bh - 4.4 * mm, "value", 6.2, SLATE, "Helvetica", "middle")
        _txt(d, x + vw / 2, y + 2.8 * mm, value, 7, INK, MONO, "middle", vw - 4)
        x += vw
        for proc, width in ((proc1, p1), (proc2, p2)):
            _arrow(d, x + 1, y + bh / 2, x + g - 1, y + bh / 2, "#7b8794", 1.1)
            x += g
            _box(d, x, y, width, bh, light, colour, r=4, sw=0.8, shadow=True)
            _txt(d, x + width / 2, y + bh - 4.6 * mm, proc[0], 7.4, colour, "Helvetica-Bold", "middle", width - 4)
            _txt(d, x + width / 2, y + 2.8 * mm, proc[1], 6.3, "#475569", "Helvetica", "middle", width - 4)
            x += width
        _arrow(d, x + 1, y + bh / 2, x + g - 1, y + bh / 2, "#7b8794", 1.1)
        x += g
        _txt(d, x, y + bh + 1.6 * mm, "stored in the column", 6.2, SLATE, "Helvetica-Bold")
        sx = x
        shades = ["#94a3b8", colour, "#475569"] if len(segments) == 3 else ["#475569", colour]
        for (name, share), shade in zip(segments, shades):
            sw_ = bw * share
            d.add(Rect(sx, y + 2 * mm, sw_, bh - 4 * mm, fillColor=C(shade), strokeColor=colors.white, strokeWidth=1))
            _txt(d, sx + sw_ / 2, y + bh / 2 - 2.2, name, 6.6, "#ffffff", "Helvetica-Bold", "middle", sw_ - 2)
            sx += sw_
        _txt(d, x, y - 2.6 * mm, note, 6.4, colour, "Helvetica-Oblique", "start", bw)
    return d


def uuid_layout():
    W, H = PAGE_W, 60 * mm
    d = Drawing(W, H)
    v7 = [("unix_ts_ms", 48, "#2563eb", "48 bits · Unix time in ms"), ("ver", 4, "#7c3aed", "7"),
          ("counter", 12, "#d97706", "12 bits · counter"), ("var", 2, "#64748b", "10"),
          ("random", 62, "#0d9488", "62 bits · random")]
    v4 = [("random", 48, "#94a3b8", ""), ("ver", 4, "#7c3aed", "4"), ("random", 12, "#94a3b8", ""),
          ("var", 2, "#64748b", "10"), ("random", 62, "#94a3b8", "")]

    def bar(y, segments, title_text, name_inside=True):
        _txt(d, 0, y + 11.5 * mm, title_text, 8.4, INK, "Helvetica-Bold")
        x = 0
        for name, bits, colour, label in segments:
            w = W * bits / 128
            d.add(Rect(x, y, w, 8 * mm, fillColor=C(colour), strokeColor=colors.white, strokeWidth=1.2))
            if bits >= 12:
                text = label or name
                _txt(d, x + w / 2, y + 3 * mm, text, 6.8, "#ffffff", "Helvetica-Bold", "middle", w - 3)
            else:
                if bits > 2:
                    _txt(d, x + w / 2, y + 3 * mm, label, 7, "#ffffff", "Helvetica-Bold", "middle")
                _txt(d, x + w / 2, y + 9.4 * mm, name if bits > 2 else f"{name} {label}", 5.8, colour, MONO, "middle")
            x += w

    bar(H - 21 * mm, v7, "uuidv7(): sorted by creation time")
    # the example id, coloured like the bar
    sample = "01a29fad-6338-76f7-9313-ea898af206f3"
    colours = []
    hex_index = 0
    for ch in sample:
        if ch == "-":
            colours.append("#cbd5e1"); continue
        if hex_index < 12:
            colours.append("#2563eb")
        elif hex_index == 12:
            colours.append("#7c3aed")
        elif hex_index < 16:
            colours.append("#d97706")
        else:
            colours.append("#0d9488")
        hex_index += 1
    size = 11
    cw = stringWidth("0", MONO, size)
    x = (W - cw * len(sample)) / 2
    y = H - 30 * mm
    for ch, colour in zip(sample, colours):
        _txt(d, x, y, ch, size, colour, MONO)
        x += cw
    _txt(d, W / 2, y - 4.5 * mm, "uuidv7Date(id) reads the first 48 bits back as a Date", 6.6, SLATE, "Helvetica-Oblique", "middle")
    bar(2 * mm, v4, "uuidv4(): 122 random bits")
    return d


# --- more diagrams: parts 2, 3 and 4 ----------------------------------------------------------
def _diamond(d, cx, cy, w, h_, fill, stroke, text, size=7):
    d.add(Polygon([cx, cy + h_ / 2, cx + w / 2, cy, cx, cy - h_ / 2, cx - w / 2, cy], fillColor=C(fill),
                  strokeColor=C(stroke), strokeWidth=0.9))
    _lines(d, cx, cy + (size * 0.55 if "\n" in text else -size * 0.35), text, size, stroke, "Helvetica-Bold", "middle",
           size * 1.2, w * 0.62)


def _tick(d, x, y, ok, size=2.6 * mm):
    if ok:
        d.add(Circle(x, y, size * 0.75, fillColor=C("#dcfce7"), strokeColor=None))
        d.add(PolyLine([x - size * 0.38, y, x - size * 0.08, y - size * 0.32, x + size * 0.42, y + size * 0.3],
                       strokeColor=C("#16a34a"), strokeWidth=1.3))
    else:
        d.add(Circle(x, y, size * 0.75, fillColor=C("#fee2e2"), strokeColor=None))
        for sgn in (1, -1):
            d.add(Line(x - size * 0.3, y - sgn * size * 0.3, x + size * 0.3, y + sgn * size * 0.3,
                       strokeColor=C("#dc2626"), strokeWidth=1.3))


def query_anatomy():
    """Each call of a chain, and the part of the SQL it writes."""
    W, H = PAGE_W, 44 * mm
    d = Drawing(W, H)
    pieces = [
        ("userTable", "SELECT * FROM users", "#2563eb"),
        (".where('lastName', 'Doe')", "WHERE last_name = $1", "#0d9488"),
        (".orderBy('firstName')", "ORDER BY first_name ASC", "#7c3aed"),
        (".limit(10)", "LIMIT 10", "#d97706"),
        (".get()", "runs it", "#16a34a"),
    ]
    weights = [0.17, 0.27, 0.23, 0.14, 0.13]
    g = 2.5 * mm
    usable = W - g * (len(pieces) - 1)
    x = 0
    top, bottom = H - 11 * mm, 14 * mm
    _txt(d, 0, H - 3 * mm, "YOUR CALL", 6.6, SLATE, "Helvetica-Bold")
    for (call, sql, colour), weight in zip(pieces, weights):
        w = usable * weight
        light = "#f8fafc"
        _box(d, x, top, w, 7.5 * mm, "#1e2430", None, r=3)
        _txt(d, x + w / 2, top + 2.6 * mm, call, 7, "#e5c07b" if call == "userTable" else "#61afef", MONO, "middle", w - 4)
        d.add(Rect(x, top - 1.6, w, 1.6, fillColor=C(colour), strokeColor=None))
        _arrow(d, x + w / 2, top - 2.2, x + w / 2, bottom + 8.6 * mm, colour, 1, [2, 1.6])
        _box(d, x, bottom, w, 7.5 * mm, light, colour, r=3, sw=0.9)
        _txt(d, x + w / 2, bottom + 2.6 * mm, sql, 6.8, colour, MONO, "middle", w - 4)
        x += w + g
    _box(d, 0, 1 * mm, W, 8 * mm, "#fff7ed", None, r=3)
    _txt(d, 4 * mm, 3.8 * mm, "SELECT * FROM users WHERE last_name = $1 ORDER BY first_name ASC LIMIT 10", 7, INK, MONO)
    _txt(d, W - 4 * mm, 3.8 * mm, "params: ['Doe']", 7, "#d97706", MONO, "end")
    return d


def join_venn():
    """join(), leftJoin() and rightJoin() as two overlapping sets."""
    W, H = PAGE_W, 47 * mm
    d = Drawing(W, H)
    panels = [("join()", "INNER JOIN", "orders that have a user", "inner"),
              ("leftJoin()", "LEFT JOIN", "every order; user columns or null", "left"),
              ("rightJoin()", "RIGHT JOIN", "every user; order columns or null", "right")]
    pw = W / 3
    r = 10.5 * mm
    colour, light = PARTS[2][1], "#99e3d8"
    for i, (method, sql, meaning, kind) in enumerate(panels):
        cx = i * pw + pw / 2
        cy = H - 15 * mm
        x1, x2 = cx - 6.5 * mm, cx + 6.5 * mm
        if kind == "left":
            d.add(Circle(x1, cy, r, fillColor=C(light), strokeColor=None))
        if kind == "right":
            d.add(Circle(x2, cy, r, fillColor=C(light), strokeColor=None))
        # the overlap
        a = (x2 - x1) / 2
        ang = math.atan2(math.sqrt(r * r - a * a), a)
        pts = []
        for k in range(25):
            t = -ang + 2 * ang * k / 24
            pts += [x1 + r * math.cos(t), cy + r * math.sin(t)]
        for k in range(25):
            t = math.pi - ang + 2 * ang * k / 24
            pts += [x2 + r * math.cos(t), cy + r * math.sin(t)]
        d.add(Polygon(pts, fillColor=C(colour), strokeColor=None))
        for x in (x1, x2):
            d.add(Circle(x, cy, r, fillColor=None, strokeColor=C("#334155"), strokeWidth=0.9))
        _txt(d, x1 - 3 * mm, cy - 1.2 * mm, "orders", 6.4, "#334155", "Helvetica-Bold", "middle")
        _txt(d, x2 + 3 * mm, cy - 1.2 * mm, "users", 6.4, "#334155", "Helvetica-Bold", "middle")
        _txt(d, cx, 11 * mm, method, 8.4, colour, MONO, "middle")
        _txt(d, cx, 7 * mm, sql, 6.8, INK, "Helvetica-Bold", "middle")
        _txt(d, cx, 3 * mm, meaning, 6.6, SLATE, "Helvetica", "middle", pw - 6 * mm)
    return d


def pagination_diagram():
    W, H = PAGE_W, 44 * mm
    d = Drawing(W, H)
    colour = PARTS[2][1]
    total, per = 31, 15
    cell, g = 3.2 * mm, 0.9 * mm
    x0, y0 = 0, H - 13 * mm
    _txt(d, 0, H - 4 * mm, "31 orders, 15 per page", 7.4, INK, "Helvetica-Bold")
    page_x = []
    x = x0
    for page in range(3):
        start = x
        count = min(per, total - page * per)
        for k in range(count):
            fill = colour if page == 1 else "#e2e8f0"
            d.add(Rect(x, y0, cell, cell * 1.6, rx=0.8, ry=0.8, fillColor=C(fill), strokeColor=None))
            x += cell + g
        page_x.append((start, x - g))
        x += 3 * mm
    for page, (a, b) in enumerate(page_x):
        mid = (a + b) / 2
        d.add(Line(a, y0 - 1.8 * mm, b, y0 - 1.8 * mm, strokeColor=C(colour if page == 1 else "#cbd5e1"), strokeWidth=1))
        _txt(d, mid, y0 - 5.4 * mm, f"page {page + 1}", 6.8, colour if page == 1 else SLATE,
             "Helvetica-Bold" if page == 1 else "Helvetica", "middle")
    # the two queries and the result
    qy = 3 * mm
    fill, stroke = FLOW_COLOURS["sql"]
    qw = 60 * mm
    for k, (sql, note) in enumerate([("SELECT COUNT(*) FROM orders", "total: 31"),
                                     ("SELECT * FROM orders LIMIT 15 OFFSET 15", "data: page 2")]):
        y = qy + (1 - k) * 9.5 * mm
        _box(d, 0, y, qw, 7.5 * mm, fill, stroke, r=3, sw=0.8)
        _txt(d, 3 * mm, y + 2.6 * mm, sql, 6.6, "#3e4c59", MONO, "start", qw - 6 * mm)
        _arrow(d, qw + 1, y + 3.75 * mm, qw + 9 * mm, y + 3.75 * mm, "#94a3b8", 1)
        _txt(d, qw + 11 * mm, y + 2.6 * mm, note, 6.8, stroke, "Helvetica-Bold")
    rx = qw + 36 * mm
    _box(d, rx, qy, W - rx, 17 * mm, "#1e2430", None, r=4, shadow=True)
    _txt(d, rx + 4 * mm, qy + 12 * mm, "orderTable.paginate(15, 2)", 7.2, "#61afef", MONO)
    _txt(d, rx + 4 * mm, qy + 7 * mm, "{ data: [...15], total: 31, perPage: 15,", 6.8, "#d7dae0", MONO, "start", W - rx - 7 * mm)
    _txt(d, rx + 4 * mm, qy + 3 * mm, "  currentPage: 2, lastPage: 3 }", 6.8, "#d7dae0", MONO, "start", W - rx - 7 * mm)
    return d


def write_guard():
    W, H = PAGE_W, 40 * mm
    d = Drawing(W, H)
    colour = PARTS[2][1]
    _box(d, 0, H / 2 - 6 * mm, 36 * mm, 12 * mm, "#1e2430", None, r=4, shadow=True)
    _txt(d, 18 * mm, H / 2 + 0.6 * mm, "updateQuery()", 7.2, "#61afef", MONO, "middle")
    _txt(d, 18 * mm, H / 2 - 3.4 * mm, "deleteQuery()", 7.2, "#61afef", MONO, "middle")
    d1x, d2x = 60 * mm, 104 * mm
    _arrow(d, 36 * mm + 1, H / 2, d1x - 16 * mm, H / 2, "#64748b")
    _diamond(d, d1x, H / 2, 30 * mm, 19 * mm, "#e3f6f3", colour, "a where()?", 7.4)
    _arrow(d, d1x + 15 * mm, H / 2, d2x - 15 * mm, H / 2, "#64748b")
    _txt(d, (d1x + d2x) / 2, H / 2 + 1.5 * mm, "no", 6.6, SLATE, "Helvetica-Bold", "middle")
    _diamond(d, d2x, H / 2, 30 * mm, 19 * mm, "#e3f6f3", colour, "all() called?", 7.4)
    # yes from the first: runs with its condition
    rx, rw = 132 * mm, W - 132 * mm
    top_y, mid_y, low_y = H - 9 * mm, H / 2 - 4 * mm, 1 * mm
    d.add(Line(d1x, H / 2 + 9.5 * mm, d1x, top_y + 4 * mm, strokeColor=C("#16a34a"), strokeWidth=1.1))
    _arrow(d, d1x, top_y + 4 * mm, rx - 1, top_y + 4 * mm, "#16a34a", 1.1)
    _txt(d, d1x + 2 * mm, H / 2 + 11 * mm, "yes", 6.6, "#16a34a", "Helvetica-Bold")
    _box(d, rx, top_y, rw, 8 * mm, "#f0fdf4", "#16a34a", r=3)
    _txt(d, rx + rw / 2, top_y + 2.8 * mm, "runs: UPDATE ... WHERE ...", 7, "#15803d", "Helvetica-Bold", "middle", rw - 4)
    # yes from the second: every row, on purpose
    _arrow(d, d2x + 15 * mm, H / 2, rx - 1, H / 2, "#d97706", 1.1)
    _txt(d, d2x + 17 * mm, H / 2 + 1.4 * mm, "yes", 6.6, "#d97706", "Helvetica-Bold")
    _box(d, rx, mid_y, rw, 8 * mm, "#fff7ed", "#d97706", r=3)
    _txt(d, rx + rw / 2, mid_y + 2.8 * mm, "runs on every row", 7, "#b45309", "Helvetica-Bold", "middle", rw - 4)
    # no: throws
    d.add(Line(d2x, H / 2 - 9.5 * mm, d2x, low_y + 4 * mm, strokeColor=C("#dc2626"), strokeWidth=1.1))
    _arrow(d, d2x, low_y + 4 * mm, rx - 1, low_y + 4 * mm, "#dc2626", 1.1)
    _txt(d, d2x + 2 * mm, H / 2 - 13 * mm, "no", 6.6, "#dc2626", "Helvetica-Bold")
    _box(d, rx, low_y, rw, 8 * mm, "#fef2f2", "#dc2626", r=3)
    _txt(d, rx + rw / 2, low_y + 2.8 * mm, "throws a LakesError", 7, "#b91c1c", "Helvetica-Bold", "middle", rw - 4)
    return d


def builder_fork():
    W, H = PAGE_W, 58 * mm
    d = Drawing(W, H)
    colour, light = PARTS[3][1], PARTS[3][2]
    factories = ["selectQuery()", "selectWithQuery()", "selectJoinQuery()", "createQuery()", "insertQuery()",
                 "updateQuery()", "upsertQuery()", "deleteQuery()", "insertUsingQuery()"]
    fw, fh, fg = 36 * mm, 5 * mm, 1.1 * mm
    _txt(d, 0, H - 3 * mm, "userTable.", 7, colour, MONO)
    for i, name in enumerate(factories):
        y = H - 10 * mm - i * (fh + fg)
        _box(d, 0, y, fw, fh, light, colour, r=2.5, sw=0.6)
        _txt(d, 3 * mm, y + 1.6 * mm, name, 6.6, colour, MONO, "start", fw - 5 * mm)
    # the chain
    cx, cw_ = fw + 9 * mm, 40 * mm
    cy = H / 2 - 9 * mm
    _arrow(d, fw + 1, H / 2 - 2 * mm, cx - 1, H / 2 - 2 * mm, "#64748b", 1.2)
    _box(d, cx, cy, cw_, 22 * mm, "#ffffff", colour, r=5, sw=1, shadow=True)
    _txt(d, cx + cw_ / 2, cy + 16 * mm, "the chain", 8.2, colour, "Helvetica-Bold", "middle")
    for k, line in enumerate([".values({ ... })", ".set(...) .where(...)", ".conflictOn(...) .all()"]):
        _txt(d, cx + cw_ / 2, cy + 10.5 * mm - k * 4 * mm, line, 6.5, "#334155", MONO, "middle", cw_ - 5 * mm)
    # the fork
    fx = cx + cw_
    bx = fx + 14 * mm
    bw = W - bx
    top_y, low_y = H - 23 * mm, 4 * mm
    for y, colour_, title_text, lines in [
        (top_y, "#d97706", "build()", ["returns { sql, params }: nothing is sent", "a list of them after insertInChunks()", "print it, test it, or send it with c.query()"]),
        (low_y, "#16a34a", "execute()", ["sends it on a pooled connection and returns", "what the model's interface types:", "User | null, Order[], a count ..."]),
    ]:
        _arrow(d, fx + 1, cy + 11 * mm, bx - 1, y + 9 * mm, colour_, 1.2)
        _box(d, bx, y, bw, 18 * mm, "#ffffff", colour_, r=5, sw=1, shadow=True)
        d.add(Rect(bx, y, 2.2, 18 * mm, fillColor=C(colour_), strokeColor=None))
        _txt(d, bx + 5 * mm, y + 12.6 * mm, title_text, 9.4, colour_, MONO)
        for k, line in enumerate(lines):
            _txt(d, bx + 5 * mm, y + (8.4 - k * 3.4) * mm, line, 6.6, "#334155", "Helvetica", "start", bw - 8 * mm)
    return d


def upsert_flow():
    W, H = PAGE_W, 34 * mm
    d = Drawing(W, H)
    colour = PARTS[3][1]
    _box(d, 0, H / 2 - 6 * mm, 40 * mm, 12 * mm, "#f1ebfe", colour, r=4, sw=0.9, shadow=True)
    _txt(d, 20 * mm, H / 2 + 0.8 * mm, "INSERT the row", 7.6, colour, "Helvetica-Bold", "middle")
    _txt(d, 20 * mm, H / 2 - 3.4 * mm, "email: 'john@doe.com'", 6.3, "#334155", MONO, "middle")
    dx = 72 * mm
    _arrow(d, 40 * mm + 1, H / 2, dx - 18 * mm, H / 2, "#64748b")
    _diamond(d, dx, H / 2, 36 * mm, 22 * mm, "#f1ebfe", colour, "a row with\nthis email?", 7)
    rx, rw = 110 * mm, W - 110 * mm
    for y, colour_, fill, title_text, detail, label in [
        (H - 11 * mm, "#16a34a", "#f0fdf4", "inserted", "a new row", "no"),
        (1 * mm, "#d97706", "#fff7ed", "DO UPDATE SET first_name, last_name", "or DO NOTHING when nothing is left to update", "yes"),
    ]:
        _arrow(d, dx + 18 * mm, H / 2, rx - 1, y + 5 * mm, colour_, 1.1)
        _txt(d, dx + 22 * mm, (H / 2 + y + 5 * mm) / 2 + (1.5 * mm if label == "no" else -3 * mm), label, 6.6, colour_,
             "Helvetica-Bold")
        _box(d, rx, y, rw, 10 * mm, fill, colour_, r=3)
        _txt(d, rx + 4 * mm, y + 5.6 * mm, title_text, 7.2, colour_, "Helvetica-Bold", "start", rw - 6 * mm)
        _txt(d, rx + 4 * mm, y + 2 * mm, detail, 6.3, "#475569", "Helvetica", "start", rw - 6 * mm)
    return d


def txbuilder_queue():
    W, H = PAGE_W, 56 * mm
    d = Drawing(W, H)
    colour, light = PARTS[3][1], PARTS[3][2]
    qw = 46 * mm
    _txt(d, 0, H - 3 * mm, "QUEUED", 6.4, SLATE, "Helvetica-Bold")
    queue = [("addOperation", "INSERT INTO users"), ("savePoint", ""), ("addOperation", "INSERT INTO audit")]
    y = H - 15 * mm
    for kind, text in queue:
        if kind == "savePoint":
            d.add(Line(0, y + 6 * mm, qw, y + 6 * mm, strokeColor=C("#7c3aed"), strokeWidth=1.2, strokeDashArray=[3, 2]))
            _box(d, qw / 2 - 12 * mm, y + 3.8 * mm, 24 * mm, 4.4 * mm, "#7c3aed", None, r=2.2)
            _txt(d, qw / 2, y + 5.2 * mm, ".savePoint()", 6.4, "#ffffff", MONO, "middle")
            y -= 6 * mm
            continue
        _box(d, 0, y, qw, 9 * mm, "#ffffff", colour, r=3, sw=0.8, shadow=True)
        _txt(d, 3 * mm, y + 5.4 * mm, f".{kind}(c => ...)", 6.6, colour, MONO)
        _txt(d, 3 * mm, y + 1.8 * mm, text, 6.4, "#334155", MONO)
        y -= 13 * mm
    # commit()
    cx = qw + 6 * mm
    _box(d, cx, H / 2 - 5 * mm, 20 * mm, 10 * mm, colour, None, r=4)
    _txt(d, cx + 10 * mm, H / 2 - 1.2 * mm, "commit()", 7.6, "#ffffff", MONO, "middle")
    _arrow(d, qw + 1, H / 2, cx - 1, H / 2, "#64748b")
    lx = cx + 26 * mm
    lanes = [
        ("all succeed", "#16a34a", ["BEGIN", "INSERT users", "SAVEPOINT", "INSERT audit", "COMMIT"], None,
         "{ success: true, ... }"),
        ("the audit insert fails", "#dc2626", ["BEGIN", "INSERT users", "SAVEPOINT", "INSERT audit", "ROLLBACK TO", "COMMIT"], 3,
         "users saved, error thrown"),
    ]
    lw_ = W - lx
    for k, (title_text, colour_, steps, failed, result) in enumerate(lanes):
        ly = H - 22 * mm - k * 26 * mm
        _arrow(d, cx + 20 * mm + 1, H / 2, lx - 1, ly + 7 * mm, colour_, 1)
        _txt(d, lx, ly + 15 * mm, title_text, 7.2, colour_, "Helvetica-Bold")
        sw_ = (lw_ - (len(steps) - 1) * 1.6 * mm) / len(steps)
        for i, step in enumerate(steps):
            x = lx + i * (sw_ + 1.6 * mm)
            if i == failed:
                fill, stroke, ink = "#fef2f2", "#dc2626", "#b91c1c"
            elif step == "ROLLBACK TO":
                fill, stroke, ink = "#fff7ed", "#d97706", "#b45309"
            elif step == "SAVEPOINT":
                fill, stroke, ink = light, "#7c3aed", "#6d28d9"
            else:
                fill, stroke, ink = "#f8fafc", "#cbd5e1", "#334155"
            _box(d, x, ly + 4 * mm, sw_, 7 * mm, fill, stroke, r=2.5, sw=0.7)
            _txt(d, x + sw_ / 2, ly + 6.6 * mm, step, 6, ink, MONO, "middle", sw_ - 2)
        _txt(d, lx, ly, result, 6.6, SLATE, "Helvetica-Oblique")
    return d


def table_vs_model():
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    rows = [("Typed columns and values", True, True, "with an interface: DB.table<User>()"),
            ("where, orderBy, paginate, create, update ...", True, True, "the queries of Part 2"),
            ("Relationship methods (hasMany, belongsTo)", True, False, "they are methods of a model class"),
            ("Encrypted columns and ids", True, True, "as an option: { encryptedColumns }"),
            ("updated_at = NOW() on updates", True, False, "off by default: { timestamps: true }")]
    lw, cw_ = 82 * mm, (W - 82 * mm) / 2
    hh = 11 * mm
    top = H - hh
    for k, (title_text, code, colour) in enumerate([("A model", "class UserTable extends BaseModel<User>", PARTS[1][1]),
                                                     ("DB.table()", "DB.table<User>('users', options?)", PARTS[4][1])]):
        x = lw + k * cw_
        _box(d, x + 1 * mm, top, cw_ - 2 * mm, hh, colour, None, r=4)
        _txt(d, x + cw_ / 2, top + 6 * mm, title_text, 8.6, "#ffffff", "Helvetica-Bold", "middle")
        _txt(d, x + cw_ / 2, top + 2.2 * mm, code, 6, "#ffffff", MONO, "middle", cw_ - 6 * mm)
    rh = (top - 1 * mm) / len(rows)
    for i, (label, model, table, note) in enumerate(rows):
        y = top - (i + 1) * rh
        if i % 2 == 0:
            d.add(Rect(0, y, W, rh, fillColor=C("#f8fafc"), strokeColor=None))
        _txt(d, 3 * mm, y + rh / 2 + 0.4 * mm, label, 7.4, INK, "Helvetica-Bold", "start", lw - 6 * mm)
        _txt(d, 3 * mm, y + rh / 2 - 3.2 * mm, note, 6.2, SLATE, "Helvetica", "start", lw - 6 * mm)
        _tick(d, lw + cw_ / 2, y + rh / 2, model)
        _tick(d, lw + cw_ + cw_ / 2, y + rh / 2, table)
    d.add(Line(0, 0.5, W, 0.5, strokeColor=LINE, strokeWidth=0.6))
    return d


def raw_params():
    W, H = PAGE_W, 42 * mm
    d = Drawing(W, H)
    colour = PARTS[4][1]
    size = 8.4
    cw = stringWidth("0", MONO, size)
    parts = [("SELECT * FROM orders WHERE status = ", None), ("$1", 0), (" AND price >= ", None), ("$2", 1)]
    sql_y = H - 8 * mm
    _box(d, 0, sql_y - 3.6 * mm, W, 10.5 * mm, "#1e2430", None, r=4, shadow=True)
    _txt(d, 4 * mm, sql_y, "sql", 6.4, "#7f8696", MONO)
    x = 16 * mm
    anchors = {}
    for text, index in parts:
        _txt(d, x, sql_y, text, size, "#fcd34d" if index is not None else "#d7dae0", MONO)
        if index is not None:
            anchors[index] = x + cw * len(text) / 2
        x += cw * len(text)
    # the params, each under its placeholder
    py = 13 * mm
    for index, (value, col) in enumerate([("'paid'", "#98c379"), ("100", "#d19a66")]):
        ax = anchors[index]
        w = 26 * mm
        _arrow(d, ax, sql_y - 4.2 * mm, ax, py + 8.4 * mm, colour, 1.2)
        _box(d, ax - w / 2, py, w, 8 * mm, "#1e2430", None, r=3, shadow=True)
        _txt(d, ax, py + 2.8 * mm, value, size, col, MONO, "middle")
        _txt(d, ax, py - 3.6 * mm, f"params[{index}]", 6.4, colour, MONO, "middle")
    # what it buys: on the left, ending before the first param's box
    nw = anchors[0] - 13 * mm - 5 * mm
    _box(d, 0, 2 * mm, nw, 21 * mm, "#fff4e2", None, r=4)
    d.add(Rect(0, 2 * mm, 2.2, 21 * mm, fillColor=C(colour), strokeColor=None))
    for k, line in enumerate(["The values travel apart from the SQL:",
                              "the database never reads them as SQL, so",
                              "status = \"'; DROP TABLE orders; --\"",
                              "is only a string that matches no row."]):
        _txt(d, 5 * mm, 17.5 * mm - k * 4 * mm, line, 6.8, "#92400e" if k != 2 else colour,
             MONO if k == 2 else "Helvetica", "start", nw - 8 * mm)
    return d


def nesting_levels():
    W, H = PAGE_W, 44 * mm
    d = Drawing(W, H)
    colour = PARTS[4][1]
    steps = [("DB.beginTransaction()", "BEGIN"), ("DB.beginTransaction()", "SAVEPOINT lakes_savepoint_1"),
             ("DB.rawQuery('DELETE ...')", "DELETE FROM sessions"), ("DB.rollBack()", "ROLLBACK TO SAVEPOINT"),
             ("DB.commit()", "COMMIT")]
    n = len(steps)
    seg = W / n
    xs = [seg * i + seg / 2 for i in range(n)]
    # level bars
    _box(d, xs[0] - 4 * mm, 13 * mm, xs[4] - xs[0] + 8 * mm, 6 * mm, "#fff4e2", colour, r=3, sw=0.8)
    _txt(d, xs[0] - 2 * mm, 15 * mm, "level 1", 6.4, colour, "Helvetica-Bold")
    _box(d, xs[1] - 4 * mm, 21 * mm, xs[3] - xs[1] + 8 * mm, 6 * mm, "#f1ebfe", "#7c3aed", r=3, sw=0.8)
    _txt(d, xs[1] - 2 * mm, 23 * mm, "level 2", 6.4, "#7c3aed", "Helvetica-Bold")
    d.add(Rect(xs[2] - 9 * mm, 21.6 * mm, 18 * mm, 4.8 * mm, fillColor=C("#fde9f2"), strokeColor=None))
    _txt(d, xs[2], 23 * mm, "undone", 6.4, "#db2777", "Helvetica-Bold", "middle")
    for x, (call, sql) in zip(xs, steps):
        _txt(d, x, H - 4 * mm, call, 6.8, "#2563eb", MONO, "middle", seg - 3)
        _txt(d, x, H - 9 * mm, sql, 6.4, "#334155", MONO, "middle", seg - 3)
        d.add(Line(x, H - 11 * mm, x, 11 * mm, strokeColor=C("#cbd5e1"), strokeWidth=0.6, strokeDashArray=[1.5, 1.5]))
    _txt(d, W / 2, 4 * mm, "each beginTransaction() opens a level; the next commit() or rollBack() ends the innermost one",
         6.8, SLATE, "Helvetica-Oblique", "middle", W - 4 * mm)
    return d


# --- part 5: aliases --------------------------------------------------------------------------
def alias_anatomy():
    """What you write, the SQL it becomes, and the key it gets in the row."""
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    colour = PARTS[5][1]
    rows = [
        ("'users.email as contact'", "users.email AS contact", "{ contact: 'john@doe.com' }", "a column, renamed"),
        ("'createdAt as joinedAt'", "created_at AS joined_at", "{ joinedAt: Date }", "camelCase  ->  snake_case  ->  camelCase"),
        (".selectSum('total', 'revenue')", "SUM(total) AS revenue", "{ revenue: 250.5 }", "pg sends '250.50': read back as a number"),
    ]
    heads = ["YOU WRITE", "SQL", "ROW"]
    cw, gap = (W - 2 * 9 * mm) / 3, 9 * mm
    bh, rg = 8.5 * mm, 5.2 * mm
    top = H - 6 * mm
    for i, head in enumerate(heads):
        _txt(d, i * (cw + gap), top + 1.2 * mm, head, 6.6, SLATE, "Helvetica-Bold")
    for r, (code, sql, row, note) in enumerate(rows):
        y = top - (r + 1) * bh - r * rg
        _box(d, 0, y, cw, bh, "#1e2430", None, r=3)
        _txt(d, cw / 2, y + 3 * mm, code, 7, "#98c379", MONO, "middle", cw - 4)
        x2 = cw + gap
        _box(d, x2, y, cw, bh, PARTS[5][2], colour, r=3, sw=0.9)
        _txt(d, x2 + cw / 2, y + 3 * mm, sql, 7, colour, MONO, "middle", cw - 4)
        x3 = 2 * (cw + gap)
        _box(d, x3, y, cw, bh, "#ecfdf3", "#16a34a", r=3, sw=0.9)
        _txt(d, x3 + cw / 2, y + 3 * mm, row, 7, "#15803d", MONO, "middle", cw - 4)
        for x in (cw, 2 * cw + gap):
            _arrow(d, x + 1.2, y + bh / 2, x + gap - 1.2, y + bh / 2, "#7b8794", 1.1)
        _txt(d, x2 + cw / 2, y - 3.3 * mm, note, 6.3, SLATE, "Helvetica-Oblique", "middle", 2 * cw)
    return d


def group_by_diagram():
    """Rows of orders, grouped by user, become one row per user."""
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    colour = PARTS[5][1]
    users = {7: "#0891b2", 9: "#db2777"}
    orders = [(1, 7, "100.00"), (2, 9, "40.00"), (3, 7, "120.50"), (4, 7, "30.00"), (5, 9, "60.00")]
    tw, rh = 54 * mm, 6 * mm
    top = H - 9 * mm
    _txt(d, 0, H - 3.5 * mm, "orders  WHERE status = 'paid'", 7, SLATE, "Helvetica-Bold")
    cols = [("id", 0.18), ("user_id", 0.36), ("total", 0.46)]
    x = 0
    for name, wgt in cols:
        _txt(d, x + 2 * mm, top - 4 * mm, name, 6.6, SLATE, MONO)
        x += tw * wgt
    for i, (oid, uid, total) in enumerate(orders):
        y = top - (i + 2) * rh
        _box(d, 0, y, tw, rh - 1, "#ffffff", users[uid], r=2, sw=0.8)
        d.add(Rect(0, y, 1.6 * mm, rh - 1, fillColor=C(users[uid]), strokeColor=None))
        x = 0
        for (name, wgt), value in zip(cols, (oid, uid, total)):
            _txt(d, x + 3 * mm, y + 1.6 * mm, str(value), 6.8, INK, MONO)
            x += tw * wgt
    # the arrow and what it does
    ax1, ax2 = tw + 5 * mm, W - 74 * mm
    mid = top - 4.2 * rh
    _arrow(d, ax1, mid, ax2, mid, colour, 1.4)
    lw = min(40 * mm, ax2 - ax1 - 4 * mm)
    _box(d, (ax1 + ax2) / 2 - lw / 2, mid + 2.5 * mm, lw, 7 * mm, PARTS[5][2], colour, r=3, sw=0.8)
    _txt(d, (ax1 + ax2) / 2, mid + 4.9 * mm, "GROUP BY user_id", 7, colour, MONO, "middle")
    _txt(d, (ax1 + ax2) / 2, mid - 4.6 * mm, "COUNT(*), SUM(total), MAX(created_at)", 6.2, SLATE, MONO, "middle", ax2 - ax1)
    _txt(d, (ax1 + ax2) / 2, mid - 8.4 * mm, "computed for each group", 6.4, SLATE, "Helvetica-Oblique", "middle")
    # the result
    rw = 74 * mm - 2 * mm
    rx = W - rw
    _txt(d, rx, H - 3.5 * mm, "rows", 7, SLATE, "Helvetica-Bold")
    result = [(7, 3, 250.5), (9, 2, 100)]
    for i, (uid, count, revenue) in enumerate(result):
        y = top - (i + 1) * 11 * mm - 2 * mm
        _box(d, rx, y, rw, 9 * mm, "#ffffff", users[uid], r=3, sw=1, shadow=True)
        d.add(Rect(rx, y, 1.8 * mm, 9 * mm, fillColor=C(users[uid]), strokeColor=None))
        _txt(d, rx + 4.5 * mm, y + 3.4 * mm, f"{{ userId: {uid}, orders: {count}, revenue: {revenue} }}", 7, INK, MONO, "start", rw - 7 * mm)
    _txt(d, rx + rw / 2, top - 3 * 11 * mm - 1 * mm, "one row per user, numbers not text", 6.4, SLATE, "Helvetica-Oblique", "middle")
    return d


def alias_paths():
    """A builder with aliases: execute() reads the rows back, build() hands over SQL and params."""
    W, H = PAGE_W, 50 * mm
    d = Drawing(W, H)
    colour = PARTS[5][1]
    bw, bh = 46 * mm, 15 * mm
    by = H / 2 - bh / 2
    _box(d, 0, by, bw, bh, "#f1ebfb", "#7b4fc4", r=4, sw=1, shadow=True)
    _txt(d, bw / 2, by + bh - 5.4 * mm, "Query builder", 8.4, "#7b4fc4", "Helvetica-Bold", "middle")
    _txt(d, bw / 2, by + 3.4 * mm, ".selectSum('total', 'revenue')", 6.2, "#3e4c59", MONO, "middle", bw - 4)
    lanes = [
        ("execute() / get()", "runs it and reads the rows back", "{ userId: 7, revenue: 250.5 }", "camelCase keys, numbers, decrypted", "#ecfdf3", "#16a34a", H - 15 * mm),
        ("build()  ->  c.query(sql, params)", "in a TransactionBuilder operation", "{ user_id: 7, revenue: '250.50' }", "the driver's raw rows", "#fff7ed", "#d97706", 7 * mm),
    ]
    for label, sub, row, note, fill, stroke, y in lanes:
        x2 = bw + 52 * mm
        _arrow(d, bw + 1.5, by + bh / 2, x2 - 1.5, y + 4.5 * mm, stroke, 1.2)
        _txt(d, x2, y + 11.2 * mm, label, 7.2, stroke, MONO, "start")
        rw = W - x2
        _box(d, x2, y, rw, 9 * mm, fill, stroke, r=3, sw=0.9)
        _txt(d, x2 + rw / 2, y + 5 * mm, row, 7.2, stroke, MONO, "middle", rw - 6)
        _txt(d, x2 + rw / 2, y + 1.6 * mm, note, 6, SLATE, "Helvetica", "middle")
        _txt(d, x2 + rw / 2, y - 3.4 * mm, sub, 6.3, SLATE, "Helvetica-Oblique", "middle")
    return d


# --- part 1: the ways to use a table ----------------------------------------------------------
def table_ways():
    """A model class with its interface, an interface alone, or nothing: three starts, one query builder."""
    W, H = PAGE_W, 80 * mm
    d = Drawing(W, H)
    gap = 6 * mm
    cw = (W - 2 * gap) / 3
    ways = [
        ("Model + interface", PARTS[2][1], PARTS[2][2],
         ["interface User { ... }", "class UserTable", "  extends BaseModel<User>"],
         "userTable.where('email', e)", "Model queries (Part 2)", "builders (Part 3)", "typed, relations, settings in the class"),
        ("Interface only", PARTS[4][1], PARTS[4][2],
         ["interface Log { ... }", "", "// no class to write"],
         "DB.table<Log>('logs').where(...)", "DB queries (Part 4)", "", "typed, settings passed as options"),
        ("No interface", "#64748b", "#f1f5f9",
         ["// nothing to write", "", ""],
         "DB.table('logs').where(...)", "DB queries (Part 4)", "", "any column, rows are Record<string, any>"),
    ]
    top = H - 1 * mm
    for i, (title_text, colour, light, code, query, tag1, tag2, note) in enumerate(ways):
        x = i * (cw + gap)
        # title pill
        _box(d, x, top - 7 * mm, cw, 7 * mm, colour, None, r=3.5)
        _txt(d, x + cw / 2, top - 4.6 * mm, title_text, 8.4, "#ffffff", "Helvetica-Bold", "middle")
        # what you write
        _txt(d, x, top - 11.6 * mm, "YOU WRITE", 6.2, SLATE, "Helvetica-Bold")
        cy = top - 31 * mm
        _box(d, x, cy, cw, 17.5 * mm, "#1e2430", None, r=3)
        for k, line in enumerate(code):
            col = "#7f848e" if line.startswith("//") else "#e5c07b"
            _txt(d, x + 3 * mm, cy + 12.6 * mm - k * 4.4 * mm, line, 7, col, MONO, "start", cw - 6 * mm)
        _arrow(d, x + cw / 2, cy - 1, x + cw / 2, cy - 5 * mm, colour, 1.1)
        # how you query
        qy = cy - 14 * mm
        _box(d, x, qy, cw, 8.5 * mm, light, colour, r=3, sw=0.9, shadow=True)
        _txt(d, x + cw / 2, qy + 3 * mm, query, 6.9, colour, MONO, "middle", cw - 4)
        _txt(d, x + cw / 2, qy - 4 * mm, tag1 + ("  ·  " + tag2 if tag2 else ""), 6.6, colour, "Helvetica-Bold", "middle", cw)
        _txt(d, x + cw / 2, qy - 7.6 * mm, note, 6.2, SLATE, "Helvetica-Oblique", "middle", cw)
        _arrow(d, x + cw / 2, qy - 9.6 * mm, x + cw / 2, 9.2 * mm, "#94a3b8", 1, [2, 1.6])
    # the common end
    _box(d, 0, 1 * mm, W, 8 * mm, "#f8fafc", "#cbd5e1", r=3, sw=0.7)
    _txt(d, W / 2, 3.8 * mm, "the same query builder  ->  SQL & params  ->  PostgreSQL", 7.4, INK, "Helvetica-Bold", "middle")
    return d


# --- cover, contents and the page template ---------------------------------------------------
def draw_cover(canvas, doc):
    c = canvas
    W, H = A4
    c.saveState()
    c.setFillColor(NAVY); c.rect(0, 0, W, H, fill=1, stroke=0)
    for x, y, r, colour, a in [(W * 0.92, H * 0.86, 95 * mm, "#2563eb", 0.22), (W * 0.05, H * 0.47, 70 * mm, "#7c3aed", 0.16),
                               (W * 1.02, H * 0.36, 55 * mm, "#0d9488", 0.16)]:
        c.setFillColor(C(colour)); c.setFillAlpha(a); c.circle(x, y, r, fill=1, stroke=0)
    # the lake: waves in the colours of the five parts, back to front
    for i, (colour, a) in enumerate([("#db2777", 0.45), ("#d97706", 0.5), ("#7c3aed", 0.6), ("#0d9488", 0.75),
                                     ("#2563eb", 0.95)]):
        base = 64 * mm - i * 10 * mm
        amp = 5 * mm + i * 0.6 * mm
        phase = i * W / 9
        p = c.beginPath()
        p.moveTo(0, 0); p.lineTo(0, base)
        x = -phase
        p.lineTo(0, base)
        while x < W:
            p.curveTo(x + W / 12, base + amp, x + W / 6, base - amp, x + W / 4, base)
            x += W / 4
        p.lineTo(W, 0); p.close()
        c.setFillColor(C(colour)); c.setFillAlpha(a); c.drawPath(p, fill=1, stroke=0)
    c.setFillAlpha(1)

    left = 22 * mm
    # logo
    c.setFillColor(C("#2563eb")); c.roundRect(left, H - 38 * mm, 12 * mm, 12 * mm, 3 * mm, fill=1, stroke=0)
    c.setStrokeColor(colors.white); c.setLineWidth(1.6)
    for k in range(3):
        y = H - 34.5 * mm + k * 2.6 * mm
        p = c.beginPath(); p.moveTo(left + 2.6 * mm, y)
        p.curveTo(left + 4.6 * mm, y + 1.4 * mm, left + 7.2 * mm, y - 1.4 * mm, left + 9.4 * mm, y)
        c.drawPath(p, fill=0, stroke=1)
    c.setFillColor(colors.white); c.setFont("Helvetica-Bold", 12)
    c.drawString(left + 16 * mm, H - 33.6 * mm, "LakesORM")
    c.setFillColor(C("#93b4ff")); c.setFont(MONO, 8.5)
    c.drawString(left + 16 * mm, H - 37.6 * mm, "lakesorm")

    # title
    c.setFillColor(C("#93b4ff")); c.setFont("Helvetica-Bold", 9.5)
    c.drawString(left, H - 78 * mm, "DOCUMENTATION")
    c.setFillColor(colors.white); c.setFont("Helvetica-Bold", 44)
    size = 44
    while stringWidth("for PostgreSQL & SQLite.", "Helvetica-Bold", size) > W - 2 * left:
        size -= 1
    c.setFont("Helvetica-Bold", size)
    c.drawString(left, H - 96 * mm, "The TypeScript ORM")
    c.drawString(left, H - 113 * mm, "for PostgreSQL")
    c.setFillColor(C("#93b4ff"))
    c.drawString(left + stringWidth("for PostgreSQL ", "Helvetica-Bold", size), H - 113 * mm, "& SQLite.")
    c.setFillColor(C("#cbd5e1")); c.setFont("Helvetica", 13)
    c.drawString(left, H - 126 * mm, "Typed models, migrations, query builders, transactions and encryption,")
    c.drawString(left, H - 132.5 * mm, "for Bun projects.")

    # version and runtime pills
    x = left
    for text, fill, ink in [(f"v{VERSION}", "#2563eb", "#ffffff"), ("Bun", "#1e293b", "#e2e8f0"),
                            ("PostgreSQL", "#1e293b", "#e2e8f0"), ("SQLite", "#1e293b", "#e2e8f0"),
                            ("TypeScript", "#1e293b", "#e2e8f0")]:
        w = stringWidth(text, "Helvetica-Bold", 8.5) + 9 * mm
        c.setFillColor(C(fill)); c.roundRect(x, H - 147 * mm, w, 7.5 * mm, 3.75 * mm, fill=1, stroke=0)
        c.setFillColor(C(ink)); c.setFont("Helvetica-Bold", 8.5)
        c.drawCentredString(x + w / 2, H - 144.4 * mm, text)
        x += w + 3 * mm

    # a code card
    cx, cy, cw, ch = left, H - 207 * mm, W - 2 * left, 48 * mm
    c.setFillColor(colors.black); c.setFillAlpha(0.35); c.roundRect(cx + 1.5, cy - 2.5, cw, ch, 6, fill=1, stroke=0)
    c.setFillAlpha(1); c.setFillColor(C("#111827")); c.setStrokeColor(C("#334155")); c.setLineWidth(0.7)
    c.roundRect(cx, cy, cw, ch, 6, fill=1, stroke=1)
    c.setFillColor(C("#1f2937")); c.roundRect(cx, cy + ch - 8 * mm, cw, 8 * mm, 6, fill=1, stroke=0)
    c.rect(cx, cy + ch - 8 * mm, cw, 3 * mm, fill=1, stroke=0)
    for i, dot in enumerate(("#ff5f57", "#febc2e", "#28c840")):
        c.setFillColor(C(dot)); c.circle(cx + 6 * mm + i * 4.4 * mm, cy + ch - 4 * mm, 1.3 * mm, fill=1, stroke=0)
    c.setFillColor(C("#94a3b8")); c.setFont(MONO, 7.5)
    c.drawString(cx + 22 * mm, cy + ch - 5.1 * mm, "src/orders.ts")
    code = '''const paidOrders = await orderTable
  .where('status', 'paid')
  .where('price', '>=', 100)
  .latest()
  .limit(10)
  .get();
// SELECT * FROM orders WHERE status = $1 AND price >= $2 ORDER BY created_at DESC LIMIT 10
// params: ['paid', 100]'''
    block = XPreformatted("\n".join(highlight(code)), ParagraphStyle("cc", parent=code_line, fontSize=8.6, leading=12.2))
    _, bh = block.wrap(cw - 12 * mm, ch)
    block.drawOn(c, cx + 6 * mm, cy + ch - 12 * mm - bh)

    c.setFillColor(colors.white); c.setFont("Helvetica", 8)
    c.drawString(left, 12 * mm, "Models, queries, migrations and tools")
    c.drawRightString(W - left, 12 * mm, f"lakesorm  ·  version {VERSION}")
    c.restoreState()


def contents_page():
    toc = TableOfContents()
    toc.dotsMinLevel = 1
    toc.levelStyles = [
        ParagraphStyle("toc0", fontName="Helvetica-Bold", fontSize=10.5, leading=15, textColor=INK,
                       spaceBefore=11, spaceAfter=2, leftIndent=0, firstLineIndent=0),
        ParagraphStyle("toc1", fontName="Helvetica", fontSize=9.4, leading=15.5, textColor=colors.HexColor("#334155"),
                       leftIndent=16, firstLineIndent=0),
    ]
    head = Table([[Paragraph("CONTENTS", ParagraphStyle("ce", fontName="Helvetica-Bold", fontSize=8.5, leading=11,
                                                        textColor=pc(1)))],
                  [Paragraph("What is inside", ParagraphStyle("ct", fontName="Helvetica-Bold", fontSize=26, leading=31,
                                                              textColor=INK))]],
                 colWidths=[PAGE_W])
    head.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
    rule = Drawing(PAGE_W, 3)
    rule.add(Rect(0, 1, PAGE_W, 0.7, fillColor=LINE, strokeColor=None))
    rule.add(Rect(0, 0.35, 24 * mm, 2, rx=1, ry=1, fillColor=pc(1), strokeColor=None))
    return [Marker(None, "", 0, "Contents", toc=False), head, Spacer(1, 6), rule, Spacer(1, 6), toc]


def overview_heading():
    head = Table([[Paragraph("OVERVIEW", ParagraphStyle("oe", fontName="Helvetica-Bold", fontSize=8.5, leading=11,
                                                        textColor=pc(1)))],
                  [Paragraph("How LakesORM fits together", ParagraphStyle("ot", fontName="Helvetica-Bold", fontSize=22,
                                                                          leading=27, textColor=INK))]],
                 colWidths=[PAGE_W])
    head.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 1)]))
    rule = Drawing(PAGE_W, 3)
    rule.add(Rect(0, 1, PAGE_W, 0.7, fillColor=LINE, strokeColor=None))
    rule.add(Rect(0, 0.35, 24 * mm, 2, rx=1, ry=1, fillColor=pc(1), strokeColor=None))
    return Heading([Marker(0, "Overview", 0, "Overview"), head, Spacer(1, 6), rule, Spacer(1, 10)])


def cover_and_contents():
    return [Spacer(1, 1), NextPageTemplate("body"), PageBreak(), *contents_page(), PageBreak()]


class LakesDoc(BaseDocTemplate):
    def __init__(self, filename, **kw):
        super().__init__(filename, **kw)
        frame = Frame(self.leftMargin, self.bottomMargin, self.width, self.height, id="f",
                      leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        full = Frame(0, 0, A4[0], A4[1], id="full", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        self.addPageTemplates([
            PageTemplate(id="cover", frames=[full], onPage=draw_cover),
            PageTemplate(id="body", frames=[frame], onPage=self.start_page, onPageEnd=self.draw_page),
        ])
        self._part, self._section, self._entries = 0, "", 0

    def beforeDocument(self):
        self._part, self._section, self._entries = 0, "", 0

    def start_page(self, canvas, doc):
        self._page_section = None

    def afterFlowable(self, flowable):
        if not isinstance(flowable, Marker):
            return
        if flowable.level == 0 or flowable.level is None:
            self._part = flowable.part
            self._section = flowable.section
        if flowable.level == 1:
            self._section = flowable.section
            self._part = flowable.part
        if not flowable.toc:
            return
        self._entries += 1
        key = f"m{self._entries}"
        self.canv.bookmarkPage(key)
        self.canv.addOutlineEntry(flowable.text.replace("  ", " "), key, level=flowable.level, closed=flowable.level == 0)
        self.notify("TOCEntry", (flowable.level, flowable.text, self.page, key))

    def draw_page(self, canvas, doc):
        W, H = A4
        n = self._part
        colour = pc(n)
        canvas.saveState()
        canvas.setFillColor(colour); canvas.rect(0, H - 2.4, W, 2.4, fill=1, stroke=0)
        y = H - 10 * mm
        canvas.setFillColor(INK); canvas.setFont("Helvetica-Bold", 8)
        canvas.drawString(18 * mm, y, "LakesORM")
        if n:
            canvas.setFillColor(colour); canvas.circle(18 * mm + stringWidth("LakesORM", "Helvetica-Bold", 8) + 4 * mm,
                                                      y + 1.05 * mm, 1.1 * mm, fill=1, stroke=0)
            canvas.setFillColor(SLATE); canvas.setFont("Helvetica", 8)
            canvas.drawString(18 * mm + stringWidth("LakesORM", "Helvetica-Bold", 8) + 7 * mm, y,
                              f"Part {n} · {PARTS[n][0]}")
        if self._section:
            canvas.setFillColor(SLATE); canvas.setFont("Helvetica", 8)
            canvas.drawRightString(W - 18 * mm, y, self._section.split(":")[0])
        canvas.setStrokeColor(LINE); canvas.setLineWidth(0.6)
        canvas.line(18 * mm, H - 12.5 * mm, W - 18 * mm, H - 12.5 * mm)
        canvas.line(18 * mm, 14 * mm, W - 18 * mm, 14 * mm)
        canvas.setFillColor(C("#94a3b8")); canvas.setFont("Helvetica", 7.6)
        canvas.drawString(18 * mm, 8.8 * mm, f"LakesORM documentation  ·  lakesorm {VERSION}")
        label = str(doc.page)
        w = stringWidth(label, "Helvetica-Bold", 8) + 6 * mm
        canvas.setFillColor(colour); canvas.roundRect(W - 18 * mm - w, 7.2 * mm, w, 5 * mm, 2.5 * mm, fill=1, stroke=0)
        canvas.setFillColor(colors.white); canvas.setFont("Helvetica-Bold", 8)
        canvas.drawCentredString(W - 18 * mm - w / 2, 8.9 * mm, label)
        canvas.restoreState()


def banner():
    t = Table([[Paragraph("LakesORM", ParagraphStyle("k", fontName="Helvetica-Bold", fontSize=9, leading=11,
                                                     textColor=colors.HexColor("#7fa7ff")))],
               [Paragraph("Models, queries and relationships", title)],
               [Paragraph("Examples for a Bun project that uses <font face='%s' color='#ffd479'>lakesorm</font> "
                          "with a <b>users</b> and an <b>orders</b> table." % MONO, subtitle)]],
              colWidths=[PAGE_W], cornerRadii=[8, 8, 8, 8])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), BANNER),
        ("LEFTPADDING", (0, 0), (-1, -1), 16), ("RIGHTPADDING", (0, 0), (-1, -1), 16),
        ("TOPPADDING", (0, 0), (-1, 0), 16), ("BOTTOMPADDING", (0, -1), (-1, -1), 16),
        ("TOPPADDING", (0, 1), (-1, -1), 2),
    ]))
    return [t, Spacer(1, 12)]


_story = [
    *cover_and_contents(),
    overview_heading(),
    p("Install the package with <font face='Courier'>bun add lakesorm</font>. Rows come back as plain objects "
      "with camelCase keys. The comments next to each call show the SQL it sends. In every example, "
      "<font face='Courier'>userTable</font> and <font face='Courier'>orderTable</font> are the table models of section 5: "
      "<font face='Courier'>const userTable = new UserTable()</font>."),
    p("<b>The pieces.</b> Your code calls a model, <font face='Courier'>DB</font> or a builder. The query layer turns the "
      "typed call into SQL with its values as parameters; the runtime maps names, encrypts and decrypts, and runs the "
      "query on a pooled connection."),
    figure(architecture(), "From your code to the database and back: queries go down, rows come back camelCased and decrypted. "
           "DB_DRIVER picks the database: PostgreSQL or SQLite."),
    p("<b>Three ways to reach the database.</b> Every query ends as SQL text and its params; what differs is where it "
      "starts. Parts 2 to 4 follow these three paths."),
    figure(entry_points()),
    p("<b>What it does.</b>"),
    feature_grid(),
    *part('Part 1', 'Getting started', 'Install, configure, generate the table models (or import them from an existing database), write migrations and seeds.', first=True),
    h("1. Setup"),
    p("LakesORM runs on <b>Bun</b> (it uses Bun's file APIs) and works with two databases, chosen by "
      "<font face='Courier'>DB_DRIVER</font>: <b>PostgreSQL</b> (<font face='Courier'>pgsql</font>), through the "
      "<font face='Courier'>pg</font> driver, which comes bundled, and <b>SQLite</b> (<font face='Courier'>sqlite</font>), through "
      "Bun's built-in <font face='Courier'>bun:sqlite</font>, with no server and nothing to install (section 3). "
      "Generated columns need PostgreSQL 18 or later."),
    c('''
# from the private registry (Verdaccio)
bun add lakesorm --registry http://localhost:4873
''', 'sh'),
    p("Models use decorators, so the project's <font face='Courier'>tsconfig.json</font> needs:"),
    c('''
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
'''),
    p("The CLI is a file in your project. Create it, and add the <font face='Courier'>lakes</font> script:"),
    c('''
// src/database/lakes/ctl.ts
import { LakesCtlService, LakesServiceProvider, lakesOrmCtl } from 'lakesorm';

const lakesCtl: LakesCtlService = new LakesServiceProvider().getLakesCtlOf();
lakesOrmCtl(lakesCtl);
'''),
    c('''
// package.json
{
  "scripts": {
    "lakes": "bun run ./src/database/lakes/ctl.ts"
  }
}
'''),
    p("<b>Environment.</b> Set up the environment with the CLI: once the <font face='Courier'>lakes</font> script is in place, run this "
      "command from the project root."),
    c('''
bun run lakes database --config         # each database given by host, port, username, password, database
bun run lakes database --config --url   # or: each database given by its URL
''', 'sh'),
    p("It writes <font face='Courier'>src/database/lakes/database-config.ts</font>, the database configuration that "
      "<font face='Courier'>LakesPool</font> loads by itself (section 2), and adds every variable that file reads to "
      "<font face='Courier'>.env</font> (it creates the file if there is none). A variable already set is never changed. "
      "When <font face='Courier'>DATABASE_URL</font> is set, the write database is filled from it. Then fill what is left empty; "
      "Bun reads <font face='Courier'>.env</font> by itself:"),
    c('''
# .env, after bun run lakes database --config
DB_DRIVER=pgsql
APP_KEY=                    # optional: fill it with bun run lakes key -g
CONNECTION_LIMIT=15
CONNECTION_WAIT_TIME=infinite
SSL_MODE=false              # true: SSL/TLS, the server's certificate verified
SSL_PATH=                   # optional: the CA certificate, .pem or .crt

# the write database: required
DB_HOST=127.0.0.1
DB_PORT=5432
DB_USERNAME=postgres
DB_PASSWORD=secret
DB_DATABASE=my_app

# the read replica: optional; while it is empty, every query goes to the write database
DB_READ_HOST=
DB_READ_PORT=5432
DB_READ_USERNAME=
DB_READ_PASSWORD=
DB_READ_DATABASE=
''', 'sh'),
    ref_table(["Variable", "Required", "What it is"], [
        ["DB_DRIVER", "yes", "The database: <font face='Courier'>pgsql</font> (PostgreSQL) or <font face='Courier'>sqlite</font> (SQLite, section 3). "
         "<font face='Courier'>mysql</font> is not supported yet. Any other value is a <font face='Courier'>ConfigurationError</font> at the first query."],
        ["DB_HOST, DB_PORT,<br/>DB_USERNAME,<br/>DB_PASSWORD,<br/>DB_DATABASE", "yes", "The write database, where every change goes. "
         "<font face='Courier'>DB_PORT</font> is 5432 when empty and <font face='Courier'>DB_PASSWORD</font> can be empty. Without them, every query fails with a "
         "<font face='Courier'>ConfigurationError</font> that says what to set, and the command warns when it leaves them empty. "
         "With <font face='Courier'>--url</font>: <font face='Courier'>DATABASE_URL</font>."],
        ["DB_READ_HOST, DB_READ_PORT,<br/>DB_READ_USERNAME,<br/>DB_READ_PASSWORD,<br/>DB_READ_DATABASE", "no", "The read replica, where SELECT queries go first (the write database takes them when every replica is busy). "
         "While they are empty, every query goes to the write database. With <font face='Courier'>--url</font>: <font face='Courier'>DATABASE_READ_URL</font>."],
        ["APP_KEY", "no", "The key for encrypted columns and ids: 32 random bytes, base64-encoded (section 21); <font face='Courier'>bun run lakes key -g</font> writes one in .env. Only a project with encrypted columns or ids needs it; there is no built-in key."],
        ["CONNECTION_LIMIT", "no", "How many connections each pool keeps open and reuses at most; 15 when it is not set."],
        ["CONNECTION_WAIT_TIME", "no", "How long a query waits for a connection before it fails, in seconds (30, 2.5), or <font face='Courier'>infinite</font>; no limit when it is not set. "
         "With SQLite: how long a write waits for another one's transaction to end, 5 seconds when it is not set."],
        ["SSL_MODE", "no", "<font face='Courier'>true</font>: connections use SSL/TLS and the server's certificate is verified; <font face='Courier'>false</font>: no SSL. Not set: no SSL, unless <font face='Courier'>SSL_PATH</font> is set (see <i>SSL/TLS</i> below)."],
        ["SSL_PATH", "no", "The CA certificate the server's certificate is verified against: a <font face='Courier'>.pem</font> or <font face='Courier'>.crt</font> file, PEM or DER, relative to the project's folder. Setting it turns SSL on."],
        ["LAKES_ENV", "no", "<font face='Courier'>production</font>: <font face='Courier'>seed -r</font> runs only the seeds marked <font face='Courier'>production = true</font> (section 7)."],
    ], [0.27, 0.13, 0.6], mono=(0,)),
    callout("note", "<b>After changing .env, restart the application:</b> <font face='Courier'>database-config.ts</font> is loaded once per process. "
      "A project without that file still works with <font face='Courier'>.env</font> alone: <font face='Courier'>DATABASE_URL</font> and "
      "<font face='Courier'>DB_DRIVER</font> must then be set there, and every query runs on <font face='Courier'>DATABASE_URL</font>."),
    p("<b>Connection.</b> <font face='Courier'>LakesPool</font> is the ORM's pool, whatever the database: one per "
      "<font face='Courier'>DATABASE_URL</font> (or per database of <font face='Courier'>database-config.ts</font>). All queries share it; "
      "models and builders are never given a pool. It does the same things on every database (pool size, wait time, read routing, "
      "transactions, errors), and runs its connections on the pool of <font face='Courier'>DB_DRIVER</font>, which knows that database: "
      "<font face='Courier'>PostgresPool</font>, pg's pool, or <font face='Courier'>SqlitePool</font>, built on <font face='Courier'>bun:sqlite</font>. "
      "You never use those directly."),
    figure(driver_pools(), "One ORM pool, one driver pool per database: DB_DRIVER picks it. MySQL has its place but is not supported yet."),
    figure(pool_diagram(), "Queries borrow an open connection and give it back; when all are busy, the next ones wait."),
    ref_table(["What", "How"], [
        ["Pool size", "Up to <font face='Courier'>CONNECTION_LIMIT</font> connections open at once (15 when it is not set); a query made while they are all busy waits for one to be free."],
        ["Wait time", "How long a query waits for a connection (one to be free, or the server to accept a new one) before it fails with a <font face='Courier'>ConnectionError</font>: <font face='Courier'>CONNECTION_WAIT_TIME</font>, in seconds; no limit (<font face='Courier'>infinite</font>) by default for PostgreSQL, 5 seconds for SQLite (where it is how long a write waits for a transaction to end)."],
        ["Reuse", "A query borrows an open connection and gives it back as soon as it is done."],
        ["Staying open", "Idle connections are never closed for being idle, and use TCP keep-alive; they don't keep a script running once its work is done."],
        ["Giving back", "A transaction's connection goes back open when it commits or rolls back; one whose ROLLBACK or COMMIT failed is closed, since it may still be inside the transaction."],
    ], [0.2, 0.8], mono=()),
    p("Read them from the <font face='Courier'>LakesPool</font> class, for every driver. Its static methods read <font face='Courier'>DATABASE_URL</font> and "
      "<font face='Courier'>DB_DRIVER</font> from .env and never open a pool: before the first query, or with a driver that has no pool open, "
      "they give the settings the pool will get and 0 connections. Without <font face='Courier'>DATABASE_URL</font> or "
      "<font face='Courier'>DB_DRIVER</font>, both throw a <font face='Courier'>ConfigurationError</font>."),
    c('''
import { LakesPool } from 'lakesorm';

LakesPool.settings();   // { connectionString, driver: 'pgsql', size: 15, waitTime: 'infinite',
                        //   stayOpen: true, keepAlive: true, exitWhenIdle: true }
LakesPool.stats();      // { size: 15, waitTime: 'infinite', open: 3, idle: 2, waiting: 0 }

// DB_DRIVER=sqlite, DATABASE_URL=./src/database/data/database.sqlite
LakesPool.settings();   // { connectionString: './src/...', driver: 'sqlite', size: 15, waitTime: 5, ... }
LakesPool.stats();      // { size: 15, waitTime: 5, open: 1, idle: 1, waiting: 0 }
'''),
    bullets([
        "<font face='Courier'>DATABASE_URL</font> is read each time a query is built, so it only has to be set before the first query, not before the models are created.",
        "A query builder's <font face='Courier'>execute()</font>, a model query, <font face='Courier'>DB.rawQuery()</font> and <font face='Courier'>DB.table()</font> "
        "each borrow a connection for one query; a transaction (<font face='Courier'>DB.transaction()</font>, <font face='Courier'>DB.beginTransaction()</font>, "
        "<font face='Courier'>TransactionBuilder</font>, a migration) keeps one for all its queries.",
        "The CLI closes the pool when a command finishes, and exits with code 1 when a command fails.",
    ]),

    p("<b>The shared pool.</b> Every query of an application goes through one connection pool per <font face='Courier'>DATABASE_URL</font>: the shared pool. "
      "<font face='Courier'>LakesPool</font> creates it once and keeps it; models, query builders, <font face='Courier'>DB.table()</font>, <font face='Courier'>DB.rawQuery()</font> and transactions all use it, "
      "and none of them is ever given a pool or creates one."),
    p("<b>How the shared pool is created.</b> Importing a model, or creating a model or a builder, opens nothing. The first query asks its "
      "<font face='Courier'>LakesPool</font> connection where to run; outside a transaction the answer is <font face='Courier'>LakesPool.pool(DATABASE_URL)</font>. There is no pool for that URL "
      "yet, so <font face='Courier'>LakesPool.open()</font> creates it: it reads <font face='Courier'>CONNECTION_LIMIT</font> and <font face='Courier'>CONNECTION_WAIT_TIME</font>, and asks the pool of "
      "<font face='Courier'>DB_DRIVER</font> to check <font face='Courier'>DATABASE_URL</font> and open its connections with them "
      "(a SQLite file such as <font face='Courier'>./database.db</font> with <font face='Courier'>DB_DRIVER=pgsql</font>, or a URL with <font face='Courier'>sqlite</font>, is a <font face='Courier'>ConfigurationError</font>). The pool is kept by its <font face='Courier'>DATABASE_URL</font>, and every later query finds it there. It opens its connections as queries need them, up to "
      "<font face='Courier'>CONNECTION_LIMIT</font>, and keeps them open. <font face='Courier'>DB.disconnect()</font> ends it; the next query creates a new one the same way."),
    figure(pool_creation(), "The first query creates the shared pool; every later query finds it and uses the same one."),
    p("<b>Models.</b> A model query (<font face='Courier'>userTable.where(...)</font>, <font face='Courier'>userTable.create(...)</font>, <font face='Courier'>DB.table('logs')</font>...) makes a query builder, which sends the SQL "
      "on the shared pool. The pool lends the query one open connection and takes it back as soon as the query is done. The rows come back with "
      "camelCase keys, encrypted columns decrypted."),
    flow([('model', 'Model', 'userTable.where(...).get()'), ('builder', 'Query builder', 'its LakesPool connection'),
          ('tx', 'Shared pool', 'lends one connection'), ('db', 'Database', 'PostgreSQL or SQLite')],
         'connection given back; rows camelCase, decrypted'),
    p("<b>Query builders.</b> A builder made with <font face='Courier'>createQuery()</font>, <font face='Courier'>selectQuery()</font>, <font face='Courier'>updateQuery()</font>... uses the pool only when it runs. "
      "<font face='Courier'>build()</font> gives the SQL and its params without touching the pool; <font face='Courier'>execute()</font> (or <font face='Courier'>get()</font> / <font face='Courier'>first()</font>) sends them on the shared pool, "
      "on one borrowed connection, like a model query."),
    flow([('builder', 'Query builder', 'createQuery().values(...)'), ('sql', 'SQL & params', 'build(): no connection'),
          ('tx', 'Shared pool', 'execute(): lends one connection'), ('db', 'Database', 'PostgreSQL or SQLite')],
         'connection given back; typed rows'),
    p("<b>Raw queries.</b> <font face='Courier'>DB.rawQuery(sql, params)</font> sends the SQL and its params on the shared pool, on one borrowed connection, exactly like a builder. "
      "The rows get camelCase keys; nothing is decrypted, since raw SQL has no model to say which columns are encrypted."),
    flow([('sql', 'DB.rawQuery()', 'sql, params'), ('builder', 'RawQueryBuilder', 'its LakesPool connection'),
          ('tx', 'Shared pool', 'lends one connection'), ('db', 'Database', 'PostgreSQL or SQLite')],
         'connection given back; rows camelCase, not decrypted'),
    p("<b>Transactions.</b> A transaction can't borrow a connection query by query: <font face='Courier'>BEGIN</font>, its queries and <font face='Courier'>COMMIT</font> must run on the same connection. "
      "<font face='Courier'>DB.transaction()</font> (or <font face='Courier'>DB.beginTransaction()</font>) takes one connection from the shared pool and sends <font face='Courier'>BEGIN</font>. Every query made inside it "
      "(models, builders, <font face='Courier'>DB.table()</font>, <font face='Courier'>DB.rawQuery()</font>), however deep the calls go, runs on that connection; a nested <font face='Courier'>DB.transaction()</font> is a "
      "savepoint on it. Then <font face='Courier'>COMMIT</font>, or <font face='Courier'>ROLLBACK</font> when the work throws, and the connection goes back to the pool, open. If <font face='Courier'>COMMIT</font> or "
      "<font face='Courier'>ROLLBACK</font> itself failed, the connection may still be inside the transaction, so it is closed instead. <font face='Courier'>TransactionBuilder</font> and each migration "
      "work the same way."),
    figure(tx_pool(), "The transaction keeps one connection from BEGIN to COMMIT; the other queries keep using the rest of the pool."),


    h("2. Database configuration"),
    p("Without configuration, every query runs on " + M("DATABASE_URL") + ". A project can instead describe its databases in "
      + M("src/database/lakes/database-config.ts") + ", next to " + M("ctl.ts") + ": the <b>write database</b> (" + M("writes")
      + "), where every change goes, which is required; the <b>read replicas</b> (" + M("replicas") + "), where SELECT queries go first; "
      "the settings that otherwise come from .env (" + M("driver") + ", " + M("appKey") + ", " + M("connectionLimit") + ", "
      + M("connectionWaitTime") + "); and <b>sticky reads</b>: LakesPool sends the reads that follow a write to the write database, by itself."),
    p(M("LakesPool") + " loads the file by itself, from the project's working directory, the first time it needs a setting: the driver, "
      + M("APP_KEY") + ", the pool size or a database. So even an encryption made before any query has its key. The file is loaded once per "
      "process: restart the application after changing .env. Delete it to go back to .env alone."),
    flow([('model', 'Your code', 'userTable.where(...)'), ('builder', 'LakesPool', 'database-config.ts'),
          ('tx', 'Write database', 'changes, transactions'), ('db', 'Read replicas', 'SELECT, first')],
         'a read that follows a write, or usePrimary(): the write database'),
    p("<b>Creating it.</b> " + M("bun run lakes database --config") + " writes the file (it refuses to replace one that is there, "
      "unless " + M("--force") + " is given) and adds the variables it reads to .env. By default each database is given by its parts; "
      "with " + M("--url") + ", the write database and the read replica are both given by URL."),
    c('''
bun run lakes database --config           # -c: host, port, username, password, database
bun run lakes database --config --url     # -c -u: the write database and the read replica by URL
bun run lakes database --config --force   # replaces a database-config.ts that is already there
bun run lakes database --config --remove-replicas   # -c -r: removes the read replicas (see below)
''', 'sh'),
    c('''
// src/database/lakes/database-config.ts
import { defineDatabaseConfig } from "lakesorm";

export default defineDatabaseConfig({
  driver: process.env.DB_DRIVER,                         // pgsql
  appKey: process.env.APP_KEY,                           // bun run lakes key -g writes it in .env
  connectionLimit: process.env.CONNECTION_LIMIT,         // 15 when not set
  connectionWaitTime: process.env.CONNECTION_WAIT_TIME,  // seconds, or 'infinite' (when not set)
  sslMode: process.env.SSL_MODE,                         // true: SSL/TLS, certificate verified
  sslPath: process.env.SSL_PATH,                         // the CA certificate (.pem or .crt)

  // the write database: required
  writes: [
    {
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,          // 5432 when it is not set
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_DATABASE,
    },
  ],

  // the read replicas: left out while their variables are empty
  replicas: [
    {
      host: process.env.DB_READ_HOST,
      port: process.env.DB_READ_PORT,
      username: process.env.DB_READ_USERNAME,
      password: process.env.DB_READ_PASSWORD,
      database: process.env.DB_READ_DATABASE,
    },
  ],

  sticky: true,
  stickySeconds: 10,
});
'''),
    c('''
// with --url
writes:   [{ url: process.env.DATABASE_URL }],
replicas: [{ url: process.env.DATABASE_READ_URL }],
'''),
    p("<b>What the command adds to .env.</b> A variable that .env already sets is never changed, and no value is printed. "
      "Values are written so that Bun reads them back unchanged ($, #, quotes and spaces included)."),
    ref_table(["Variables", "Added as"], [
        ["DB_DRIVER, APP_KEY,<br/>CONNECTION_LIMIT,<br/>CONNECTION_WAIT_TIME,<br/>SSL_MODE, SSL_PATH", M("pgsql") + ", empty (fill it with " + M("bun run lakes key -g") + "), " + M("15") + ", " + M("infinite") + ", " + M("false") + ", empty"],
        ["DB_HOST, DB_PORT,<br/>DB_USERNAME, DB_PASSWORD,<br/>DB_DATABASE", "Filled from " + M("DATABASE_URL") + " when it is set (user name and password decoded), so the project keeps the same database; empty otherwise."],
        ["DB_READ_HOST, DB_READ_PORT,<br/>DB_READ_USERNAME,<br/>DB_READ_PASSWORD,<br/>DB_READ_DATABASE", "Empty (" + M("DB_READ_PORT=5432") + "): while they are empty, every query goes to the write database."],
        ["With --url: DATABASE_URL,<br/>DATABASE_READ_URL", M("DATABASE_URL") + " only when it is not set; " + M("DATABASE_READ_URL") + " empty."],
    ], [0.36, 0.64], mono=(0,)),
    p("<b>The settings.</b> A setting left out or empty falls back to its .env variable, then to its default. The values are checked as the "
      "variables are: " + M("connectionLimit: 'ten'") + " is a " + M("ConfigurationError") + "."),
    ref_table(["Setting", "Instead of", "When it is left out or empty"], [
        ["driver", "DB_DRIVER", "DB_DRIVER of .env; with neither, a ConfigurationError at the first query."],
        ["appKey", "APP_KEY", "APP_KEY of .env; with neither, encrypting is a ConfigurationError (a project without encryption needs none)."],
        ["connectionLimit", "CONNECTION_LIMIT", "CONNECTION_LIMIT of .env, else 15."],
        ["connectionWaitTime", "CONNECTION_WAIT_TIME", "CONNECTION_WAIT_TIME of .env, else 'infinite'."],
        ["sslMode", "SSL_MODE", "SSL_MODE of .env, else no SSL (SSL on when sslPath is set)."],
        ["sslPath", "SSL_PATH", "SSL_PATH of .env, else no CA certificate of its own (the system's CAs)."],
    ], [0.22, 0.27, 0.51], mono=(0, 1)),
    callout("warn", "<b>The write database is required.</b> With a " + M("database-config.ts") + ", " + M("writes") + " must give a database: "
      + M("DATABASE_URL") + " is not used in its place. If " + M("writes") + " is empty, or the variables of its databases are not set, "
      "every query fails with a " + M("ConfigurationError") + " that says what to set (" + M("DB_HOST") + ", " + M("DB_USERNAME") + ", "
      + M("DB_PASSWORD") + ", " + M("DB_DATABASE") + ", or " + M("DATABASE_URL") + " with " + M("--url") + "). " + M("database --config")
      + " already warns when it leaves them empty in .env."),
    p("<b>LakesPool and the write database.</b> Every query that may write goes to " + M("LakesPool.writeUrl()") + ": the first database of "
      + M("writes") + " still reachable, through a pool of its own. The next write databases are standbys: their pool opens only after a failover."),
    figure(write_db_diagram(), "Writes go to the pool of the first write database; when it can't be reached or turns read-only, the next queries go to the next one."),
    bullets([
        "Every change runs on the <b>first</b> write database. When it can't be reached (connection refused, unknown host, server shutting down) "
        "or has turned read-only (a primary demoted to standby), the query fails and the next queries go to the next write database: list a "
        "standby there. The failed query is not sent again. A wrong password or a busy pool does not move the writes.",
        "A write database set only in part (a host but no username), or with a port that is not a number, is a " + M("ConfigurationError") + " that names it.",
    ]),
    p("<b>LakesPool and the reads.</b> Every read goes to " + M("replicaConnection()") + ", which checks three things in order: inside a "
      "transaction, the read uses the transaction's connection; with " + M("usePrimary()") + ", or within " + M("stickySeconds") + " of a write, "
      "the pool of the write database; otherwise each replica in turn (round-robin), skipping a busy one, each through a pool of its own. A replica is busy when its connections in use plus the queries queued for one reach 60% of its connections (9 of 15). "
      "When every replica is busy, the read goes to the write database, where it waits for a read slot if they are all taken."),
    figure(read_db_diagram(), "Reads go to the replicas first, in turn; to the write database only when every replica is busy, and never on more than half of its connections."),
    bullets([
        "<b>Replicas first.</b> SELECT queries go to each replica in turn, skipping a busy one: connections in use plus queries queued at 60% of its connections or more (" + M("LakesPool.REPLICA_BUSY") + "). The write database takes a read "
        "only when every replica is busy; the standby write databases take none. A replica whose variables are all empty is left out; one set only in part, or with "
        "a wrong port or URL, is left out with a warning that never shows the password. With no replica left, every query goes to the write database.",
        "<b>The write database keeps its connections for writes.</b> Reads never use more than half of its pool (" + M("CONNECTION_LIMIT") + " 15: "
        "7 reads at once, the other 8 always free for writes). The limit covers every read that runs there: overflow from busy replicas, sticky reads, "
        + M("usePrimary()") + ", and all reads when there is no replica (then at least 1). A read over the limit waits for one of those connections, "
        "up to " + M("CONNECTION_WAIT_TIME") + ", then fails with a " + M("ConnectionError") + "; a write never waits behind reads. "
        "With replicas and " + M("CONNECTION_LIMIT") + " 1, the write database lends no connection: a read then waits on the least busy replica.",
        "Each database gets a pool of its own, with the same settings; " + M("DB.disconnect()") + " ends them all. "
        + M("LakesPool.settings()") + " and " + M("LakesPool.stats()") + " are those of the write database.",
    ]),
    p("<b>SSL/TLS.</b> Two settings decide how every pool connects, the write databases and the replicas alike: " + M("SSL_MODE")
      + " (" + M("true") + " or " + M("false") + ") and " + M("SSL_PATH") + " (the CA certificate, a " + M(".pem") + " or " + M(".crt")
      + " file). In " + M("database-config.ts") + ", " + M("sslMode") + " and " + M("sslPath") + " come before them. Each time it opens a pool, "
      + M("LakesPool.open()") + " turns them into the driver's " + M("ssl") + " option:"),
    figure(ssl_settings_diagram(), "SSL_PATH turns SSL on and gives the CA to verify the server with; SSL_MODE alone uses the system's CAs; an sslmode in the URL comes before both."),
    c('''
# a server whose certificate is signed by a known authority
SSL_MODE=true

# a cloud provider's CA bundle, or the CA of a self-signed certificate
SSL_MODE=true
SSL_PATH=./certs/ca.crt     # .pem or .crt; PEM or DER (turned into PEM)
''', 'sh'),
    p("When a connection opens with SSL on, the driver checks the server's certificate before it sends the user name and password: "
      "a certificate it can't verify ends the connection there, with a " + M("ConnectionError") + " that says what to fix."),
    figure(ssl_handshake_diagram(), "The certificate is checked first; the password and the queries only travel over the encrypted connection."),
    ref_table(["What goes wrong", "Error"], [
        ["SSL_MODE is not true or false; SSL_PATH with SSL_MODE=false; SSL_PATH not .pem or .crt, unreadable, or holding no certificate", "ConfigurationError, when the pool opens (the first query)"],
        ["The certificate isn't signed by a CA the pool trusts (self-signed, a private CA)", "ConnectionError: set SSL_PATH to the CA certificate that signed it"],
        ["The certificate is for another host name", "ConnectionError: connect with a host name the certificate names"],
        ["The certificate has expired, or isn't valid yet", "ConnectionError: the server needs a new certificate"],
        ["The server doesn't accept SSL", "ConnectionError: turn SSL on in PostgreSQL, or set SSL_MODE=false"],
        ["The server only accepts SSL (pg_hba.conf: no encryption)", "ConnectionError: set SSL_MODE=true"],
    ], [0.56, 0.44]),
    p("<b>Checking the databases.</b> " + M("bun run lakes database -k") + " (" + M("--check") + ") reads the settings LakesORM gets "
      "and connects once to every write database and replica, then prints one line per item. Every step goes through " + M("LakesPool") + ", "
      "as the application's queries do: the settings are the ones it reads, and each connection is made by a pool opened with "
      + M("LakesPool.open()") + " (the same " + M("CONNECTION_LIMIT") + ", keep-alive and URL check), which waits at most 5 seconds and is "
      "ended after. It writes nothing and never prints a password."),
    figure(check_diagram(), "LakesPoolCheckCtl reads the settings and the databases through LakesPool, then connects to each database through a LakesPool of its own."),
    c('''
$ bun run lakes database -k
✅ SUCCESS  ./src/database/lakes/database-config.ts: loaded: 1 write database(s),
            2 replica(s) listed
✅ SUCCESS  DB_DRIVER: pgsql
✅ SUCCESS  CONNECTION_LIMIT: 15 connections per pool
✅ SUCCESS  SSL_MODE: on: connections use SSL/TLS, the certificate is verified
✅ SUCCESS  SSL_PATH: the server's certificate is verified with
            /app/certs/ca.crt
⚠️ WARN   APP_KEY: not set: only needed for encrypted columns and ids
✅ SUCCESS  write database 1 (db.example.com:5432/shop): connected as app to shop,
            PostgreSQL 17.2, 12 ms; takes the writes
❌ FAIL   replica 1 (replica-1.example.com:5432/shop): could not connect to
            PostgreSQL at replica-1.example.com:5432/shop: the user name or
            password is wrong
⚠️ WARN   replica 2: not set (the variables it reads are empty): left out

✅ 7 success, ⚠️  2 warning(s), ❌ 1 problem(s)
''', 'sh'),
    ref_table(["Found", "Result"], [
        ["DB_DRIVER missing or not pgsql; a bad CONNECTION_LIMIT, CONNECTION_WAIT_TIME, SSL_MODE, stickySeconds or APP_KEY; an SSL_PATH that can't be read or holds no certificate", "FAIL"],
        ["APP_KEY not set", "WARN: only encrypted columns and ids need it"],
        ["No write database; a write database set in part, with a bad port or URL", "FAIL"],
        ["A database that can't be reached (no answer within 5 s, refused), a wrong user name or password, no such database", "FAIL"],
        ["A write database that is read-only (a standby in recovery)", "FAIL"],
        ["A replica set in part; a replica that accepts writes; two entries for the same database; max_connections below CONNECTION_LIMIT", "WARN"],
    ], [0.62, 0.38]),
    p("Without database-config.ts it checks DATABASE_URL and connects to it. Any FAIL line makes the command exit with code 1, "
      "so it can run in a deploy script before the application starts."),
    p("<b>Removing the replicas.</b> " + M("bun run lakes database --config --remove-replicas") + " (" + M("-c -r") + ") takes the read "
      "replicas out of the configuration and out of .env. From then on, every query goes to the write database: restart the application to load it."),
    c('''
bun run lakes database --config --remove-replicas
# ./src/database/lakes/database-config.ts updated: replicas removed,
#   every query goes to the write database
# ./.env updated: removed DB_READ_HOST, DB_READ_PORT, DB_READ_USERNAME,
#   DB_READ_PASSWORD, DB_READ_DATABASE. Restart the application to use the new configuration
''', 'sh'),
    bullets([
        "<b>A database-config.ts that is there</b>: its list becomes " + M("replicas: []") + ". The rest of the file (your settings, your write "
        "databases, your comments) is kept as it is, and " + M("--force") + " is not needed. A " + M("replicas") + " that is not a list written "
        "in the file (" + M("replicas: myReplicas") + ") is refused: set it to " + M("[]") + " by hand.",
        "<b>No file, or with " + M("--force") + "</b> (which replaces it): the file is written as " + M("--config") + " writes it, with "
        + M("replicas: []") + ", and .env gets the same variables minus the replica ones.",
        "<b>.env</b>: " + M("DB_READ_*") + ", " + M("DATABASE_READ_URL") + ", " + M("DATABASE_READ_URL_2") + "... are removed, and any other "
        "variable the removed replicas read (" + M("process.env.MY_REPLICA") + "). A variable that database-config.ts still reads elsewhere is "
        "kept. Every other line stays as it is, and no value is printed.",
    ]),
    p("<b>Where each query runs</b>"),
    ref_table(["Query", "Runs on"], [
        ["execute(), get(), first(), count(), exists(), pluck(), paginate(), withOnly() and its relations", "A read replica, in turn; the write database when every replica is 60% busy (at most half its connections)"],
        ["create(), insert(), update(), delete(), upserts, insertUsing()", "The write database"],
        ["DB.rawQuery() (it may write), schema builders, migrations, TransactionBuilder", "The write database"],
        ["Every query inside DB.transaction() or after DB.beginTransaction(), reads included", "The transaction's connection, on the write database"],
        ["A SELECT made within stickySeconds of a write (sticky reads), or with usePrimary()", "The write database"],
    ], [0.66, 0.34], mono=()),
    p("<b>Sticky reads.</b> A replica receives the writes a little later (replication lag), so a read made right after a write could miss it. "
      "With " + M("sticky: true") + " (the default), LakesPool sends every read made within " + M("stickySeconds") + " (10 by default) of a write "
      "to the write database, then the replicas again. It does this by itself: there is nothing to call or wrap in the application. "
      "Every query but a read counts as a write (an insert, update, delete, upsert, " + M("DB.rawQuery()") + ", a transaction, a migration); "
      "the window follows the last write of the whole process, not of one request. Reads, and " + M("usePrimary()") + " reads, are not writes. "
      + M("sticky: false") + " sends every read to the replicas first."),
    c('''
await userTable.create({ email, role: 'vip' });                  // write database
const user = await userTable.where('email', email).first();      // write database (sticky)
// ... stickySeconds later
const vips = await userTable.where('role', 'vip').get();         // a replica

// one read on the write database, whenever it runs
const fresh = await userTable.selectQuery().usePrimary().where('email', email).first();
'''),
    p("<b>Errors and warnings</b>"),
    ref_table(["When", "What you get"], [
        ["writes empty, or its variables not set", "A ConfigurationError at every query: ... has no write database ..."],
        ["A write database set only in part, or a bad port or URL", "A ConfigurationError that names it"],
        ["A replica set only in part, or a bad port or URL", "A warning, once; reads leave it out"],
        ["A database that can't be reached", "A ConnectionError that names its host (never the password)"],
        ["database-config.ts can't be loaded, or has no default export", "A ConfigurationError that names the file"],
        ["database --config with a database-config.ts already there", "Refused (exit code 1); add --force"],
        ["database --config leaving the write variables empty", "A warning that names the variables to set"],
        ["database --config --remove-replicas on a replicas that is not a list (replicas: myReplicas)", "Refused (exit code 1): set it to [] by hand and remove its variables from .env"],
    ], [0.5, 0.5], mono=()),

    h("3. SQLite"),
    p("With <font face='Courier'>DB_DRIVER=sqlite</font>, LakesORM runs on a SQLite file through Bun's built-in <font face='Courier'>bun:sqlite</font>: "
      "no server, no dependency to install. Models, queries, transactions, migrations and the CLI are the same as with PostgreSQL; "
      "the SQL that differs comes from the SQLite dialect, and rows come back with the same JavaScript types."),
    c('''
# .env
DB_DRIVER=sqlite
DATABASE_URL=./src/database/data/database.sqlite          # the file, from the project's folder
# DATABASE_URL=:memory:                                   # in memory: gone when the process ends
''', 'sh'),
    p("<b>Setting it up with the CLI.</b> " + M("bun run lakes database -c --sqlite") + " (" + M("-s") + ") writes a " + M("database-config.ts")
      + " whose one database is " + M("DATABASE_URL") + ", adds " + M("DB_DRIVER=sqlite") + " and " + M("DATABASE_URL=./src/database/data/database.sqlite")
      + " to .env (a " + M("DATABASE_URL") + " already set is kept; a URL such as " + M("postgres://...") + " is a warning), and makes the file's folder. " + M("--sqlite")
      + " is picked by itself when .env already has " + M("DB_DRIVER=sqlite") + " or a " + M("DATABASE_URL") + " that is a " + M(".db") + "/" + M(".sqlite") + " file"
      + ". The first migration creates the file."),
    flow([('model', '.env', 'DB_DRIVER=sqlite'), ('builder', 'database -c -s', 'writes the config'),
          ('sql', 'database-config.ts', 'writes: [{ url }]'), ('db', 'migrate -u', 'creates the file')], None),
    c('''
bun run lakes database -c --sqlite
# ./src/database/lakes/database-config.ts created: every query goes to the SQLite file of DATABASE_URL
# ./.env updated: added DB_DRIVER, APP_KEY, CONNECTION_LIMIT, CONNECTION_WAIT_TIME, DATABASE_URL
''', 'sh'),
    c('''
// src/database/lakes/database-config.ts
import { defineDatabaseConfig } from "lakesorm";

export default defineDatabaseConfig({
  driver: process.env.DB_DRIVER,                         // sqlite
  appKey: process.env.APP_KEY,
  connectionLimit: process.env.CONNECTION_LIMIT,         // connections kept open: 15
  connectionWaitTime: process.env.CONNECTION_WAIT_TIME,  // a write waits for a transaction: 5 s

  // The SQLite database: DATABASE_URL=<file>, relative to the project's folder
  writes: [
    { url: process.env.DATABASE_URL },                   // ./src/database/data/database.sqlite
  ],
});
'''),
    bullets([
        "<b>One database.</b> A SQLite database is one local file: no replicas, one entry in " + M("writes") + ", and no SSL. "
        "Replicas, several writes, " + M("SSL_MODE") + " or " + M("SSL_PATH") + " are a " + M("ConfigurationError") + " that says what to remove. "
        + M("--url") + " and " + M("--remove-replicas") + " are refused with " + M("--sqlite") + ".",
        "<b>The file.</b> Its folder must exist (the CLI makes it); the file is opened in WAL mode, with foreign keys on. "
        + M("DATABASE_URL") + " is the file's path, never a URL: a " + M("sqlite:") + " prefix is a " + M("ConfigurationError")
        + " that gives the path to write. A " + M(".db") + " file with " + M("DB_DRIVER=pgsql") + ", or a " + M("postgres://") + " URL with "
        + M("sqlite") + ", is one too.",
    ]),

    p("<b>One writer at a time.</b> SQLite lets one connection write at a time, and " + M("bun:sqlite") + " is synchronous: a write that waited "
      "inside SQLite for the lock would block the whole process, and the transaction holding the lock could never commit. So "
      + M("SqlitePool") + " makes writers take turns in JavaScript. A transaction holds the turn from its " + M("BEGIN") + " (sent as "
      + M("BEGIN IMMEDIATE") + ") to its " + M("COMMIT") + " or " + M("ROLLBACK") + "; a write outside a transaction holds it for its one "
      "statement, and never runs inside another request's transaction. A " + M("SELECT") + " outside a transaction runs at once and sees "
      "committed rows only."),
    figure(sqlite_turn(), "Writers queue for the turn of writing; reads outside a transaction never wait."),
    ref_table(["What", "With SQLite"], [
        ["Wait time", M("CONNECTION_WAIT_TIME") + ": how long a write waits for the turn, 5 seconds when not set; then a " + M("ConnectionError") + "."],
        ["Connections", "Each transaction runs on a connection of its own; up to " + M("CONNECTION_LIMIT") + " are kept open for the next ones. "
         "Queries outside a transaction share one connection."],
        ["In memory", M(":memory:") + " is one connection: everything waits while a transaction runs, and each process starts with an empty database."],
        ["Another process", "A lock held by another process (a migration in another terminal) is waited for up to 5 seconds, then a " + M("ConnectionError") + "."],
    ], [0.2, 0.8], mono=()),

    p("<b>Values come back typed.</b> SQLite stores booleans as 1 and 0, dates as text and JSON as text. " + M("SqlitePool") + " reads each value "
      "back by its column's declared type, as pg does for PostgreSQL, so a row has the same JavaScript types on both databases. Dates are "
      "sent and written as ISO 8601 in UTC."),
    figure(sqlite_values(), "From JavaScript to SQLite and back: by the type the column was declared with."),

    p("<b>The SQL of each database.</b> Builders never write SQL that differs between databases: they ask their dialect, the one of "
      + M("DB_DRIVER") + ". " + M("PgDialect") + " writes PostgreSQL's SQL, " + M("SqliteDialect") + " SQLite's. Placeholders stay "
      + M("$1, $2") + " in every builder; " + M("SqlitePool") + " sends them as " + M("?1, ?2") + "."),
    figure(dialect_diagram(), "The same call, the SQL of each database: only what differs comes from the dialect."),
    ref_table(["", "PostgreSQL", "SQLite"], [
        ["SERIAL, BIGSERIAL", "SERIAL", "INTEGER (the rowid)"],
        ["BYTEA", "BYTEA", "BLOB"],
        ["NOW(), defaultFn: 'NOW()'", "NOW()", "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"],
        ["where(c, 'ilike', v)", "ILIKE", "LIKE (case ignored for ASCII letters only)"],
        ["update() returns", "RETURNING users.*", "RETURNING *"],
        ["alterTable()", "one ALTER TABLE", "one ALTER TABLE per column"],
        ["dropTable()", "DROP TABLE ... CASCADE", "DROP TABLE ..."],
        ["insert() of rows with different columns", "one INSERT, DEFAULT for a column left out", "one INSERT per run of rows with the same columns, in one transaction"],
        ["upsertQuery() of rows with different columns", "DEFAULT for a column left out", "refused: give every row the same columns"],
        ["whereJsonEquals()", "->> $1::text", "CAST(... ->> ?1 AS TEXT)"],
        ["lockForUpdate(), sharedLock() (section 18)", "FOR UPDATE / FOR SHARE", "nothing added: the transaction holds the database"],
        ["Other column types", "as written", "kept: SQLite takes PostgreSQL's names"],
    ], [0.3, 0.3, 0.4], mono=(0, 1, 2)),
    callout("warn", "<b>Not available on SQLite</b>, each a " + M("LakesError") + " that says what to use instead: " + M("INTERVAL") + ", "
      + M("MONEY") + ", " + M("INET") + ", " + M("CIDR") + ", " + M("MACADDR") + ", " + M("XML") + " and " + M("TSVECTOR") + " columns; "
      + M("uuidv7()") + " and " + M("gen_random_uuid()") + " defaults (give the id from JavaScript with " + M("uuidv7()") + ", section 22); "
      "adding a primary key with " + M("alterTable()") + "; " + M("whereJsonContains()") + " (" + M("@>") + "); and "
      + M("database -i") + " (import), which reads PostgreSQL's catalog."),
    p("<b>Checking it.</b> " + M("bun run lakes database -k") + " opens the file read-only: it never creates or changes it. A file that is not "
      "there yet passes (the first migration makes it); a missing folder, a file or folder that can't be written, or a file that is not a "
      "SQLite database fails; " + M(":memory:") + " is a warning."),
    c('''
$ bun run lakes database -k
Checking the database settings and connections

✅ SUCCESS  ./src/database/lakes/database-config.ts: loaded: 1 write database(s), 0 replica(s) listed
✅ SUCCESS  DB_DRIVER: sqlite (SQLite, through Bun)
✅ SUCCESS  CONNECTION_LIMIT: 15 transaction connections kept open at most
✅ SUCCESS  CONNECTION_WAIT_TIME: a write waits at most 5 s for a running transaction
⚠️ WARN   APP_KEY: not set: only needed for encrypted columns and ids (bun run lakes key -g writes one)
✅ SUCCESS  write database 1 (the SQLite database ./src/database/data/database.sqlite):
            SQLite 3.54.0, wal journal, 3 ms; takes the reads and the writes

✅ 5 success, ⚠️  1 warning(s), ❌ 0 problem(s)
''', 'sh'),
    p("<b>Errors.</b> SQLite's failures become the same classes as PostgreSQL's: a locked or busy database, a file that can't be opened, "
      "is not a database or is read-only is a " + M("ConnectionError") + "; a broken constraint is a " + M("QueryError") + " that names the "
      "table and column (never the value)."),


    h("4. The CLI"),
    figure(steps_diagram([
        ("Generate", "bun run lakes\ntable -c Order", "model, interface, migration"),
        ("Describe", "tables/order.ts\nand its migration", "columns in the interface and up()"),
        ("Migrate", "bun run lakes\nmigrate -u", "runs the pending migrations"),
        ("Query", "orderTable\n.where(...)", "typed by the Order interface"),
        ("Roll back", "bun run lakes\nmigrate -d", "undoes the last migration"),
    ], 1)),
    p("Run it from the project root: it reads and writes files under <font face='Courier'>./src/database</font>."),
    c('''
bun run lakes --help

bun run lakes table -c User      # --create: model + interface, and its create migration
bun run lakes table -c -s User   # --seed: also a seed (user) that imports UserTable
bun run lakes table -a User      # --alter: a new migration that changes the table with alterTable()
bun run lakes table -d User      # --delete: removes the model and all its migrations
bun run lakes table -d -a User   # removes only the alter migrations of the table

bun run lakes migrate -i         # --init: creates the tracking tables (the other commands do too)
bun run lakes migrate -u         # --up: runs every pending migration, oldest first
bun run lakes migrate -s         # --status: executed and pending migrations
bun run lakes migrate -d         # --down: rolls back the most recent migration

bun run lakes seed -c roles      # --create: a seed file (-t orderItem: inserts with that model)
bun run lakes seed -r            # --run: the seeds not run yet (-r roles: that one; --again: those run too)
bun run lakes seed -s            # --status: run, pending, changed since it ran
bun run lakes seed -d roles      # --delete: removes the seed file (section 7)
bun run lakes seed -e            # --export: a seed per table with its rows (users,orders; -l 100: at most 100 each)

bun run lakes key -g             # --generate: writes a new APP_KEY in .env
bun run lakes key -g --force     # replaces an APP_KEY that is already set
bun run lakes key -s             # --show: prints a new key, writes nothing

bun run lakes database -c        # --config: writes database-config.ts and its .env variables
bun run lakes database -c -u     # --url: the databases given by URL
bun run lakes database -c -f     # --force: replaces a database-config.ts that is already there
bun run lakes database -c -r     # --remove-replicas: removes the replicas from the file and .env
bun run lakes database -c -s     # --sqlite: one SQLite file (section 3)

bun run lakes database -i        # --import: models and migrations of the tables already in the database
bun run lakes database -i -t users,orders   # --tables: only these tables

bun run lakes database -k        # --check: checks the settings, connects to every database
''', 'sh'),
    p("<font face='Courier'>key -g</font> fills <font face='Courier'>APP_KEY</font> in <font face='Courier'>.env</font> (it adds the line, or creates "
      "the file) and does not print the key. It refuses to replace a key that is already set, since everything encrypted with it would "
      "become unreadable: add <font face='Courier'>--force</font> only for a key that has never encrypted real data."),
    p("<font face='Courier'>database -c</font> writes <font face='Courier'>src/database/lakes/database-config.ts</font> and adds the variables it reads to "
      "<font face='Courier'>.env</font>, never changing one that is set; it warns when the write database's variables are left empty (section 2). "
      "With <font face='Courier'>-r</font> (<font face='Courier'>--remove-replicas</font>) it empties the replicas of the file instead, keeping the rest "
      "of it, and removes the replica variables from <font face='Courier'>.env</font>. With <font face='Courier'>-s</font> "
      "(<font face='Courier'>--sqlite</font>, or by itself when <font face='Courier'>.env</font> has <font face='Courier'>DB_DRIVER=sqlite</font>) "
      "it writes the configuration of one SQLite file (section 3)."),
    p("<font face='Courier'>database -i</font> reads the tables of a database that already exists and writes, for each one, what "
      "<font face='Courier'>table -c</font> writes with the columns filled in, then records the new migrations as run (section 6, "
      "<i>Importing an existing database</i>)."),
    p("<font face='Courier'>database -k</font> checks the settings and connects once to every database (section 2, "
      "<i>Checking the databases</i>). It writes nothing; any FAIL line makes it exit with code 1."),
    p("<b>What </b><font face='Courier'>table -c User</font><b> writes</b>"),
    ref_table(["File", "Content"], [
        ["src/database/lakes/tables/user.ts", "The <font face='Courier'>User</font> interface (<font face='Courier'>id</font>, <font face='Courier'>createdAt</font>, <font face='Courier'>updatedAt</font>) and the <font face='Courier'>UserTable</font> model, on table <font face='Courier'>users</font>. Add your columns to both the interface and the migration."],
        ["src/database/lakes/migration/<br/>2026_12_21_100000_create_user.ts", "A migration that creates the table with <font face='Courier'>id SERIAL</font>, <font face='Courier'>created_at</font> and <font face='Courier'>updated_at</font>, and drops it on rollback."],
        ["src/database/lakes/interfaces/schema.ts", "Regenerated: <font face='Courier'>DatabaseSchema</font> (one key per table: <font face='Courier'>user</font>, <font face='Courier'>order</font>...) and <font face='Courier'>ColumnNames&lt;T&gt;</font>. Don't edit it by hand."],
        ["With -s: src/database/lakes/seed/<br/>2026_12_21_100000_user.ts", "A seed named <font face='Courier'>user</font> that imports <font face='Courier'>UserTable</font> and inserts into it (section 7). A seed of that name already there stops the command before any file is written."],
    ], [0.42, 0.58], mono=(0,)),
    p("<b>What </b>"+CF("table -a User")+"<b> writes.</b> "+CF("src/database/lakes/migration/2026_12_22_090000_alter_user.ts")+": a migration with its own "
      +CF("name")+" ("+CF("alter_users_20261222090000")+") and a later "+CF("timestamp")+", whose "+CF("up()")+" and "+CF("down()")+" call "
      +CF("alterTable&lt;DatabaseSchema&gt;()")+" with commented examples to fill in (section 6). The table must have been made with "+CF("table -c")
      +"; run it as often as needed, each run writes a new file. Left as generated, the migration changes nothing but is still recorded as run. "
      +CF("table -d -a User")+" deletes those alter migrations only (found by their file names): the model and its create migration stay."),
    bullets([
        "<b>Names.</b> They follow the naming strategy: the key is camelCase and singular, the files kebab-case, the SQL table snake_case and plural. "
        "<font face='Courier'>table -c User</font> gives table <font face='Courier'>users</font>; <font face='Courier'>table -c OrderItem</font> "
        "(or <font face='Courier'>orderItem</font>, <font face='Courier'>order_item</font>) gives file <font face='Courier'>order-item.ts</font>, model "
        "<font face='Courier'>OrderItemTable</font> and table <font face='Courier'>order_items</font>. A plural name is read as its singular: "
        "<font face='Courier'>table -c OrderItems</font> gives the same, never <font face='Courier'>order_itemss</font>.",
        "<b>Plurals.</b> The table gets <font face='Courier'>s</font> (<font face='Courier'>users</font>), <font face='Courier'>es</font> after "
        "s, x, z, ch or sh (<font face='Courier'>statuses</font>, <font face='Courier'>boxes</font>, <font face='Courier'>branches</font>) and "
        "<font face='Courier'>ies</font> after a consonant and y (<font face='Courier'>category</font> → <font face='Courier'>categories</font>). "
        "Irregular plurals are not known (<font face='Courier'>person</font> → <font face='Courier'>persons</font>): set "
        "<font face='Courier'>tableName</font> in the model for those.",
        "Foreign keys and joins name the table by its key (<font face='Courier'>foreignKey: { table: 'orderItem' }</font> references <font face='Courier'>order_items</font>, "
        "<font face='Courier'>'category'</font> references <font face='Courier'>categories</font>). "
        "The name must be a key of <font face='Courier'>DatabaseSchema</font> (section 6).",
        "<font face='Courier'>table -c -s User</font> also writes a seed (<font face='Courier'>user</font>) that imports <font face='Courier'>UserTable</font> (section 7). "
        "The name comes after <font face='Courier'>-s</font>: <font face='Courier'>table -c User -s</font> is refused. A seed of that name already there stops the command "
        "before any file is written; <font face='Courier'>table -d</font> leaves the seed, which <font face='Courier'>seed -d user</font> deletes.",
        "<b>No list of tables.</b> Like the seeds, the tables are read from their files: a table is its model file <font face='Courier'>tables/&lt;name&gt;.ts</font> "
        "(whose class extends <font face='Courier'>BaseModel&lt;Interface&gt;</font>), with its <font face='Courier'>_create_&lt;name&gt;</font> and "
        "<font face='Courier'>_alter_&lt;name&gt;</font> migrations, and <font face='Courier'>schema.ts</font> lists the model files. Every new migration takes a time no migration file has.",
        "<font face='Courier'>table -c</font> refuses a name whose model file or create migration is already there, so no file is written twice. <font face='Courier'>table -d</font> deletes only the files (the model, its create migration and the ones "
        "<font face='Courier'>table -a</font> made): the table stays in the "
        "database until a migration drops it, so roll back first. The same goes for <font face='Courier'>table -d -a</font>: "
        "roll back the alter migrations that ran before deleting their files.",
    ]),
    figure(table_files(), "No list of tables: a table is its model file and its migrations, found by name; schema.ts and every table command read them."),
    p("<b>How migrations run</b>"),
    c('''
$ bun run lakes migrate -u
Running migration: users
Completed: users (14ms)
Running migration: orders
Completed: orders (9ms)

Migration summary:
  OK users (14ms)
  OK orders (9ms)

$ bun run lakes migrate -s
Executed migrations:
  [x] users
  [x] orders

Pending migrations:
''', 'sh'),
    bullets([
        "Every <font face='Courier'>.ts</font> file in <font face='Courier'>src/database/lakes/migration/</font> is a migration. It exports a class named "
        "<font face='Courier'>Migration</font> with <font face='Courier'>up()</font> and <font face='Courier'>down()</font>, a <font face='Courier'>name</font> and a "
        "<font face='Courier'>timestamp</font>. Migrations run in <font face='Courier'>timestamp</font> order.",
        "What ran is recorded by <font face='Courier'>name</font> in the <font face='Courier'>schema_migrations</font> table, so every migration needs its own name: "
        "two with the same name stop the run (<font face='Courier'>Duplicate migration name</font>).",
        "<font face='Courier'>-d</font> rolls back one migration, the last one that ran. Run it again to go further back. If that migration's file is gone, the rollback is refused (restore the file first).",
        "One run at a time: a lock in <font face='Courier'>schema_migrations_lock</font> makes a second run fail with <font face='Courier'>could not acquire the migration lock</font>. "
        "A lock left by a crashed run expires after 10 minutes.",
        "Each migration runs in its own transaction: everything its <font face='Courier'>up()</font> or <font face='Courier'>down()</font> does "
        "(<font face='Courier'>createTable().execute()</font>, <font face='Courier'>alterTable()</font>, <font face='Courier'>DB.rawQuery()</font>, model calls) runs inside it. "
        "A failing migration is rolled back whole and not recorded, and the run stops there; the ones before it stay applied. "
        "Fix the file and run <font face='Courier'>-u</font> again.",
        "Statements PostgreSQL refuses inside a transaction, such as <font face='Courier'>CREATE INDEX CONCURRENTLY</font>, cannot be used in a migration.",
        "On SQLite the migrations are the same files: the schema builders write SQLite's SQL (section 3), and the first migration creates the database file.",
    ]),

    h("5. The table models"),
    p("The examples use two tables: <font face='Courier'>users</font> and <font face='Courier'>orders</font>, linked by "
      "<font face='Courier'>orders.user_id</font>. Each table has a model class and an interface for its rows."),
    figure(er_diagram(), "users and orders, with the columns their migrations create (section 6)."),
    p("<b>Two ways to use a table.</b> Each table of the database has an interface: the TypeScript type of one row. "
      "With it, a table is used in one of two ways, and both send their queries through the same query builder:"),
    bullets([
        "<b>A model and its interface</b>, as <font face='Courier'>UserTable</font> and <font face='Courier'>User</font> below: a class that extends <font face='Courier'>BaseModel&lt;User&gt;</font> "
        "holds the table's settings and relations, and you query it from Part 2 (<font face='Courier'>userTable.where(...)</font>).",
        "<b>The interface only</b>, with no class: <font face='Courier'>DB.table&lt;Log&gt;('logs')</font> queries the table from Part 4 (DB queries), "
        "typed by the interface, with its settings passed as options.",
    ]),
    figure(table_ways(), "The model, the interface alone, or nothing: three starting points, one query builder."),
    KeepTogether(ref_table(["", "Model + interface", "Interface only", "No interface"], [
        ["What you write", "<font face='Courier'>interface Log</font> and a class <font face='Courier'>extends BaseModel&lt;T&gt;</font>", "<font face='Courier'>interface Log</font>", "Nothing"],
        ["How a query starts", "<font face='Courier'>userTable</font>", "<font face='Courier'>DB.table&lt;Log&gt;('logs')</font>", "<font face='Courier'>DB.table('logs')</font>"],
        ["Column names and values", "Checked by the compiler", "Checked by the compiler", "Any name; rows are <font face='Courier'>Record&lt;string, any&gt;</font>"],
        ["Relations, <font face='Courier'>with()</font>", "Yes: <font face='Courier'>hasMany()</font>, <font face='Courier'>belongsTo()</font> in the class", "No", "No"],
        ["Encrypted columns and ids", "Class fields <font face='Courier'>encryptedColumns</font>, <font face='Courier'>encryptedIds</font>", "Options: <font face='Courier'>{ encryptedColumns, encryptedIds }</font>", "Options, as for an interface"],
        ["Hidden columns", "Class field <font face='Courier'>hidden</font>", "Option: <font face='Courier'>{ hidden }</font>", "Option, as for an interface"],
        ["<font face='Courier'>updated_at</font> on update", "Always set", "Only with <font face='Courier'>{ timestamps: true }</font>", "Only with <font face='Courier'>{ timestamps: true }</font>"],
        ["Generated by <font face='Courier'>table -c</font>", "Yes: the model, its interface and a migration", "No: write the interface yourself", "-"],
        ["Documented in", "Part 2 (model queries), Part 3 (builders)", "Part 4 (DB queries)", "Part 4 (DB queries)"],
    ], [0.20, 0.30, 0.27, 0.23])),
    p("<b>An interface only.</b> Write the interface in any file of your project, and give it to <font face='Courier'>DB.table&lt;Log&gt;()</font>. Every model query "
      "works there: <font face='Courier'>where()</font>, <font face='Courier'>find()</font>, <font face='Courier'>create()</font>, <font face='Courier'>join()</font>, <font face='Courier'>paginate()</font>, aliases (Part 5)."),
    c('''
// src/database/lakes/interfaces/log.ts: an interface, no model class
export interface Log {
  readonly id?: number;
  level: string;
  message: string;
  createdAt?: Date;
}

// anywhere in the application
import { DB } from 'lakesorm';
import type { Log } from '../database/lakes/interfaces/log';

const logs = DB.table<Log>('logs');                  // typed by Log
await logs.create({ level: 'error', message: 'disk full' });
const errors = await logs.where('level', 'error').latest().limit(50).get();
// SELECT * FROM logs WHERE level = $1 ORDER BY created_at DESC LIMIT 50

logs.where('lvl', 'error');                          // compile error: lvl is not a column of Log

// the interface of a model works too: DB.table<User>('users') queries users without UserTable
const john = await DB.table<User>('users').firstWhere('email', 'john@doe.com');
'''),
    bullets([
        "<b>Choose a model</b> for the tables your application works with every day: relations (<font face='Courier'>with()</font>), "
        "settings kept in one place, and the CLI writes it for you.",
        "<b>Choose an interface only</b> for tables you only read or write a little (logs, sessions, a table of another "
        "application): no class to keep, and the columns are still checked.",
        "<b>The table itself</b> is created by a migration either way (section 6). <font face='Courier'>bun lakes table -c Log</font> writes the migration with the model; "
        "for an interface-only table, write the migration by hand, or keep only the interface of what the CLI wrote.",
    ]),
    p("<b>A model and its interface.</b> The CLI writes one file per table, with the interface and the model class:"),
    c('''
// src/database/lakes/tables/user.ts
import { BaseModel, Injectable, Singleton, type Relation } from "lakesorm";
import type { ColumnNames } from "../interfaces/schema";
import { OrderTable, type Order } from "./order";

export interface User {
  readonly id?: number;
  firstName: string;
  lastName: string;
  email: string;
  telephone?: string | null;                    // added by the migration in section 6
  settings?: Record<string, unknown> | null;    // JSONB, added in section 6
  deletedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

@Singleton
@Injectable()
export class UserTable extends BaseModel<User> {

  protected override tableName = 'users';
  // 'id' is already the default; set this only for another key column
  protected override primaryKey: ColumnNames<User> = 'id';
  protected override encryptedColumns: ColumnNames<User>[] = [];
  // never in the rows a query returns (section 5, Hidden columns)
  protected override hidden: ColumnNames<User>[] = [];
  protected override encryptedIds: ColumnNames<User>[] = [];

  constructor() {
    super('users');
  }

  // a user has many orders: orders.user_id = users.id
  // Relation<User, Order>: declared on User, pointing at Order
  orders(): Relation<User, Order> {
    return this.hasMany(OrderTable, 'userId');
  }
}
'''),
    c('''
// src/database/lakes/tables/order.ts
import { BaseModel, Injectable, Singleton, type Relation } from "lakesorm";
import type { ColumnNames } from "../interfaces/schema";
import { UserTable, type User } from "./user";

export interface Order {
  readonly id?: number;
  userId: number;
  quantity: number;
  price: number;
  status: string;
  readonly total?: number;        // generated by the database: never written
  createdAt?: Date;
  updatedAt?: Date;
}

@Singleton
@Injectable()
export class OrderTable extends BaseModel<Order> {

  protected override tableName = 'orders';
  protected override encryptedColumns: ColumnNames<Order>[] = [];
  protected override hidden: ColumnNames<Order>[] = [];
  protected override encryptedIds: ColumnNames<Order>[] = [];

  constructor() {
    super('orders');
  }

  // an order belongs to one user: orders.user_id = users.id
  user(): Relation<Order, User> {
    return this.belongsTo(UserTable, 'userId');
  }
}
'''),
    p("The two files import each other, which is fine: the imported class is only used when a relationship "
      "method runs. Because the classes are <font face='Courier'>@Singleton</font>, "
      "<font face='Courier'>new UserTable()</font> always returns the same instance."),
    p("<b>Hidden columns.</b> The columns listed in "+CF("hidden")+" never come out of a query: the hydrator leaves them out of every row, "
      "whatever returned it. "+CF("makeVisible()")+" brings them back for one query, for the one place that needs them, such as checking a password:"),
    c('''
protected override hidden: ColumnNames<User>[] = ['password', 'rememberToken'];

await userTable.find(1);                      // { id: 1, email: 'ann@example.com', ... }: no password
await userTable.select('email', 'password').get();      // [{ email: ... }]: named, still left out

const user = await userTable.where('email', email).makeVisible('password').first();
user?.password;                               // the hash, for this query only
'''),
    ref_table(["Where", "What is left out"], [
        ["Selects", CF("find()")+", "+CF("all()")+", "+CF("first()")+", "+CF("get()")+", "+CF("paginate()")+", and a hidden column named in "+CF("select()")+"."],
        ["Joins", "The hidden columns of both models. A join on a model ("+CF("join(userTable, ...)")+") always knows them; a join by table name ("
         +CF("leftJoin('user', ...)")+") uses the "+CF("hidden")+" of that table's model class once it has been made ("+CF("new UserTable()")+" or injected)."],
        ["Relations", "The hidden columns of the parent and the related rows. A hidden key ("+CF("id")+", "+CF("userId")+") is still used to match them, then removed."],
        ["Aliases", CF("select('users.password as pw')")+", "+CF("selectMin()")+" / "+CF("selectMax()")+" of a hidden column: the alias carries its value, so it is left out too."],
        ["Writes", "The rows "+CF("create()")+", "+CF("insert()")+", "+CF("update()")+" and "+CF("upsert()")+" return."],
    ], [0.16, 0.84]),
    bullets([
        CF("pluck('password')")+" of a hidden column throws "+CF("add makeVisible('password') to read it")+", rather than return values without their key.",
        "The row type still has the key (optional): only the value is removed. "+CF("DB.rawQuery()")+" returns what its SQL selects.",
        "A key with a hidden column's name inside a JSON value stays: only columns of the row are hidden.",
    ]),

    p("<b>Models, dependency injection and the connection.</b> A model is a <font face='Courier'>@Singleton</font> and "
      "<font face='Courier'>@Injectable()</font> class: the process has one <font face='Courier'>UserTable</font>, which the "
      "container injects into your services, and which <font face='Courier'>new UserTable()</font> also returns. The model "
      "holds only the table's settings. Each query you start on it makes a new builder, and the builder asks "
      "<font face='Courier'>LakesPool</font> for a connection only when it runs."),
    figure(di_diagram(), "Services get the one model instance; each query gets a new builder; LakesPool picks the transaction, "
           "the write database or a replica when the query runs, from one shared pool per database."),
    c('''
import { Container, DB, Injectable } from 'lakesorm';
import { UserTable } from '../database/lakes/tables/user';
import { OrderTable } from '../database/lakes/tables/order';

@Injectable()
export class UserService {
  constructor(private readonly users: UserTable, private readonly orders: OrderTable) {}

  async signUp(email: string, firstName: string) {
    // both models join the transaction: nothing is passed to them
    return DB.transaction(async () => {
      const user = await this.users.create({ email, firstName });
      await this.orders.create({ userId: user!.id!, total: 0 });
      return user;
    });
  }

  latest() {
    return this.users.latest().limit(10).get();    // a read: a replica, or the write database
  }
}

const container = new Container().register([UserService]);   // builds UserTable and OrderTable once
const users = container.get(UserService);

new UserTable() === container.get(UserTable);    // true: the same instance everywhere
'''),
    ref_table(["Benefit", "Why"], [
        ["One instance, injected anywhere", "Services, controllers, jobs and migrations share one <font face='Courier'>UserTable</font>: "
         "no factory to write, and <font face='Courier'>new UserTable()</font> costs nothing."],
        ["No connection in the model", "Making or injecting a model opens nothing: the pool opens at the first query, and a test can build "
         "models and services with no database."],
        ["Bounded connections", "Every model and builder uses the same pool per database, so the number of connections stays under "
         "<font face='Courier'>CONNECTION_LIMIT</font> however many models and services you have."],
        ["Transactions follow the code", "Inside <font face='Courier'>DB.transaction()</font>, any injected model joins the transaction: "
         "no client or transaction object passed through constructors."],
        ["Reads and writes routed for you", "Each query is sent where it belongs when it runs: writes to the write database, reads to a "
         "replica first (section 2), a read after a write to the write database."],
        ["Safe under concurrency", "The model is shared but holds no query state: each <font face='Courier'>where()</font> starts a new builder, "
         "so two requests never mix their conditions."],
        ["Settings read when the query runs", "<font face='Courier'>database-config.ts</font> and <font face='Courier'>.env</font> are read at the first "
         "query, not when the model is made: a model can be imported before the configuration is loaded."],
    ], [0.30, 0.70]),
    bullets([
        "Keep the two decorators on every model, in this order: <font face='Courier'>@Singleton</font> then <font face='Courier'>@Injectable()</font>. "
        "The CLI writes them; <font face='Courier'>@Singleton</font> keeps the class name, which the container uses as the key.",
        "A constructor parameter must be an <font face='Courier'>@Injectable()</font> class: an interface or a primitive (<font face='Courier'>string</font>) "
        "can't be built and throws, with the class and the parameter's position.",
        "Your <font face='Courier'>tsconfig.json</font> needs <font face='Courier'>experimentalDecorators</font> and <font face='Courier'>emitDecoratorMetadata</font>.",
    ]),

    h("6. Table migrations"),
    flow([('model', 'Migration', 'up() / down()'), ('builder', 'Schema builder', 'createTable(), alterTable()'), ('sql', 'SQL', 'CREATE TABLE ...'), ('db', 'Database', 'PostgreSQL or SQLite')], None),
    p("The model also builds the table itself: <font face='Courier'>createTable()</font>, <font face='Courier'>alterTable()</font> and <font face='Courier'>dropTable()</font>. "
      "Migrations use them in <font face='Courier'>up()</font> and <font face='Courier'>down()</font>. Column names are checked against the model's interface, "
      "so <font face='Courier'>addColumn('firstName', ...)</font> only compiles when <font face='Courier'>User</font> has a <font face='Courier'>firstName</font>. "
      "In the same way, the table of a foreign key is checked against your <font face='Courier'>DatabaseSchema</font>: generated migrations import it from "
      "<font face='Courier'>../interfaces/schema</font> and pass it to <font face='Courier'>createTable&lt;DatabaseSchema&gt;()</font> and <font face='Courier'>alterTable&lt;DatabaseSchema&gt;()</font>."),
    c('''
# create the model and its migration file, then run the pending migrations
bun run lakes table -c User          # src/database/lakes/tables/user.ts + migration/..._create_user.ts
bun run lakes table -c Order
bun run lakes table -a User          # later: migration/..._alter_user.ts, to change the table
bun run lakes migrate -i             # once: creates the table that tracks migrations
bun run lakes migrate -u             # run every pending migration
bun run lakes migrate -s             # which migrations ran
bun run lakes migrate -d             # roll back the last one
''', 'sh'),
    c('''
// src/database/lakes/migration/2026_12_21_100000_create_user.ts
import { AbstractMigration } from "lakesorm";
import { UserTable, type User } from "../tables/user";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<User> {

  protected name: string = 'users';
  protected timestamp: number = 20261221100000;

  // Run your schema changes here
  public async up(): Promise<User | null> {
    return new UserTable().createTable<DatabaseSchema>()
      .addColumn('id', 'SERIAL', { primaryKey: true })
      .addColumn('firstName', 'TEXT', { nullable: false })
      .addColumn('lastName', 'TEXT', { nullable: false })
      .addColumn('email', 'VARCHAR(255)', { nullable: false, unique: true })
      .addColumn('deletedAt', 'TIMESTAMP WITH TIME ZONE')
      .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })
      .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })
      .addIndex('users_last_name_idx', ['lastName'])
      .execute();
  }

  // Reverse your schema changes here (Rollback)
  public async down(): Promise<User | null> {
    return new UserTable().dropTable().execute();       // DROP TABLE IF EXISTS users CASCADE
  }
}

// CREATE TABLE "users" (
//   "id" SERIAL PRIMARY KEY,
//   "first_name" TEXT NOT NULL,
//   "last_name" TEXT NOT NULL,
//   "email" VARCHAR(255) NOT NULL UNIQUE,
//   "deleted_at" TIMESTAMP WITH TIME ZONE,
//   "created_at" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
//   "updated_at" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
// );
// CREATE INDEX IF NOT EXISTS "users_last_name_idx" ON "users" ("last_name");
'''),
    p("A foreign key, a default value and a generated column:"),
    c('''
// src/database/lakes/migration/2026_12_21_100500_create_order.ts
import { AbstractMigration } from "lakesorm";
import { OrderTable, type Order } from "../tables/order";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<Order> {

  protected name: string = 'orders';
  protected timestamp: number = 20261221100500;

  public async up(): Promise<Order | null> {
    return new OrderTable().createTable<DatabaseSchema>()
      .addColumn('id', 'SERIAL', { primaryKey: true })
      .addColumn('userId', 'INT', {
        nullable: false,
        foreignKey: { table: 'user', column: 'id', onDelete: 'CASCADE' },   // 'user': a key of DatabaseSchema
      })
      .addColumn('quantity', 'INT', { nullable: false })
      .addColumn('price', 'INT', { nullable: false })
      .addColumn('status', 'VARCHAR(255)', { nullable: false, default: "'pending'" })
      .addGeneratedColumn('total', 'INT', ['quantity', 'price'], 'quantity * price')
      .addColumn('createdAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })
      .addColumn('updatedAt', 'TIMESTAMP WITH TIME ZONE', { defaultFn: 'NOW()' })
      .addIndex('orders_user_id_idx', ['userId'])
      .execute();
  }

  public async down(): Promise<Order | null> {
    return new OrderTable().dropTable().execute();
  }
}

// CREATE TABLE "orders" (
//   "id" SERIAL PRIMARY KEY,
//   "user_id" INT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
//   "quantity" INT NOT NULL,
//   "price" INT NOT NULL,
//   "status" VARCHAR(255) NOT NULL DEFAULT 'pending',
//   "total" INT NOT NULL GENERATED ALWAYS AS (quantity * price),
//   "created_at" TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
//   "updated_at" TIMESTAMP WITH TIME ZONE DEFAULT NOW()
// );
// CREATE INDEX IF NOT EXISTS "orders_user_id_idx" ON "orders" ("user_id");
'''),
    p("To change a table later, <font face='Courier'>bun run lakes table -a User</font> writes a migration with <font face='Courier'>alterTable()</font>, its own "
      "<font face='Courier'>name</font> and a later <font face='Courier'>timestamp</font> (migrations are tracked by name, so a second one named "
      "<font face='Courier'>'users'</font> would count as already run). Fill in its <font face='Courier'>up()</font> and <font face='Courier'>down()</font>, "
      "and add the new columns to the interface:"),
    c('''
// src/database/lakes/migration/2026_12_22_090000_alter_user.ts (bun run lakes table -a User)
import { AbstractMigration } from "lakesorm";
import { UserTable, type User } from "../tables/user";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<User> {

  protected name: string = 'alter_users_20261222090000';
  protected timestamp: number = 20261222090000;

  public async up(): Promise<User | null> {
    return new UserTable().alterTable<DatabaseSchema>()
      .addColumn('telephone', 'TEXT')
      .addColumn('settings', 'JSONB')
      .addIndex('users_deleted_at_idx', ['deletedAt'])
      .execute();
    // ALTER TABLE users ADD COLUMN "telephone" TEXT, ADD COLUMN "settings" JSONB;
    // CREATE INDEX IF NOT EXISTS "users_deleted_at_idx" ON "users" ("deleted_at");
  }

  public async down(): Promise<User | null> {
    return new UserTable().alterTable<DatabaseSchema>()
      .dropColumn('telephone')
      .dropColumn('settings')
      .execute();
    // ALTER TABLE users DROP COLUMN "telephone", DROP COLUMN "settings";
  }
}
'''),
    p("<b>A primary key of several columns.</b> " + "<font face='Courier'>primaryKey: true</font>" + " is for a single column. A key made of several columns (a composite key) "
      "is declared once, after the columns, with " + "<font face='Courier'>addPrimaryKeys(...columns)</font>" + ": it writes " + "<font face='Courier'>PRIMARY KEY (\"order_id\", \"product_id\")</font>" + " after the columns "
      "(in " + "<font face='Courier'>alterTable()</font>" + ", " + "<font face='Courier'>ADD PRIMARY KEY (...)</font>" + ", which may also name columns the table already has)."),
    c('''
// src/database/lakes/migration/2026_12_25_100000_create_order-item.ts
public async up(): Promise<OrderItem | null> {
  return new OrderItemTable().createTable<DatabaseSchema>()
    .addColumn('orderId', 'INT', { foreignKey: { table: 'order', column: 'id', onDelete: 'CASCADE' } })
    .addColumn('productId', 'INT')
    .addColumn('quantity', 'INT', { nullable: false })
    .addPrimaryKeys('orderId', 'productId')
    .execute();
  // CREATE TABLE "order_items" (
  //   "order_id" INT REFERENCES orders ("id") ON DELETE CASCADE,
  //   "product_id" INT,
  //   "quantity" INT NOT NULL,
  //   PRIMARY KEY ("order_id", "product_id")
  // );
}
'''),
    callout("warn", "<b>A table has one primary key.</b> " + "<font face='Courier'>primaryKey: true</font>" + " on several columns, or together with " + "<font face='Courier'>addPrimaryKeys()</font>" + ", "
      "is a " + "<font face='Courier'>LakesError</font>" + " when the migration is built, before anything is sent to the database; its message names the call to write instead "
      "(" + "<font face='Courier'>.addPrimaryKeys('orderId', 'productId')</font>" + "). " + "<font face='Courier'>addPrimaryKeys()</font>" + " also needs at least two different columns, in one call, and in " + "<font face='Courier'>createTable()</font>" + " they must be added with " + "<font face='Courier'>addColumn()</font>" + "."),
    p("List a new column in the interface first (the <font face='Courier'>User</font> interface of section 5 already has "
      "<font face='Courier'>telephone</font> and <font face='Courier'>settings</font>): <font face='Courier'>addColumn()</font> and <font face='Courier'>addIndex()</font> only accept the interface's attributes. "
      "<font face='Courier'>dropColumn()</font> takes any name, so a column already removed from the interface can still be dropped."),
    p("<b>Builder methods</b>"),
    *ref_table(["Method", "On", "What it does"], [
        ["<font face='Courier'>addColumn(name, type, options?)</font>", "create, alter", "Adds a column. The name is camelCase and becomes snake_case."],
        ["<font face='Courier'>addGeneratedColumn(name, type, dependsOn, expression)</font>", "create, alter",
         "Adds a column computed by the database: <font face='Courier'>GENERATED ALWAYS AS (expression)</font>, always NOT NULL."],
        ["<font face='Courier'>addIndex(name, columns)</font>", "create, alter", "<font face='Courier'>CREATE INDEX IF NOT EXISTS</font> on the columns."],
        ["<font face='Courier'>addPrimaryKeys(...columns)</font>", "create, alter",
         "A primary key of several columns: <font face='Courier'>PRIMARY KEY (...)</font> after the columns (<font face='Courier'>ADD PRIMARY KEY</font> on alter)."],
        ["<font face='Courier'>dropColumn(name)</font>", "alter", "Drops a column."],
        ["<font face='Courier'>execute()</font>", "all", "Runs the statement. <font face='Courier'>build()</font> returns the SQL without running it."],
        ["<font face='Courier'>dropTable().execute()</font>", "model", "<font face='Courier'>DROP TABLE IF EXISTS ... CASCADE</font>."],
    ], [0.37, 0.13, 0.50]),
    p("<b>addColumn options</b>"),
    *ref_table(["Option", "Default", "SQL"], [
        ["<font face='Courier'>nullable</font>", "true", "<font face='Courier'>false</font> adds <font face='Courier'>NOT NULL</font>."],
        ["<font face='Courier'>primaryKey</font>", "false", "<font face='Courier'>PRIMARY KEY</font>, on one column only: for several, use <font face='Courier'>addPrimaryKeys()</font>."],
        ["<font face='Courier'>unique</font>", "false", "<font face='Courier'>UNIQUE</font>."],
        ["<font face='Courier'>default</font>", "none", "<font face='Courier'>DEFAULT value</font>, written into the SQL as is: quote strings yourself, as in <font face='Courier'>\"'pending'\"</font>."],
        ["<font face='Courier'>defaultFn</font>", "none", "<font face='Courier'>'NOW()'</font>, <font face='Courier'>'CURRENT_DATE'</font>, <font face='Courier'>'gen_random_uuid()'</font> or <font face='Courier'>'uuidv7()'</font>."],
        ["<font face='Courier'>foreignKey</font>", "none", "<font face='Courier'>{ table, column, onDelete?, onUpdate? }</font>: <font face='Courier'>table</font> is the schema's table key "
         "(<font face='Courier'>'user'</font>), the ORM adds the s (<font face='Courier'>REFERENCES users</font>); with <font face='Courier'>createTable&lt;DatabaseSchema&gt;()</font>, "
         "a name that is not a key of it does not compile. Actions: <font face='Courier'>NO ACTION</font>, <font face='Courier'>RESTRICT</font>, "
         "<font face='Courier'>CASCADE</font>, <font face='Courier'>SET NULL</font>, <font face='Courier'>SET DEFAULT</font>."],
    ], [0.17, 0.11, 0.72]),
    p("<b>Column types</b> (the <font face='Courier'>DataType</font> type, exported):"),
    *ref_table(["Kind", "Types"], [
        ["Numbers", "<font face='Courier'>INT</font>, <font face='Courier'>SMALLINT</font>, <font face='Courier'>BIGINT</font>, <font face='Courier'>SERIAL</font>, <font face='Courier'>SMALLSERIAL</font>, "
         "<font face='Courier'>BIGSERIAL</font>, <font face='Courier'>REAL</font>, <font face='Courier'>DOUBLE PRECISION</font>, <font face='Courier'>NUMERIC</font>, "
         "<font face='Courier'>NUMERIC(10)</font>, <font face='Courier'>NUMERIC(10, 2)</font>, <font face='Courier'>MONEY</font>"],
        ["Text", "<font face='Courier'>TEXT</font>, <font face='Courier'>VARCHAR</font>, <font face='Courier'>VARCHAR(n)</font> (any length: <font face='Courier'>VARCHAR(255)</font>, "
         "<font face='Courier'>VARCHAR(50)</font>...), <font face='Courier'>CHAR</font>, <font face='Courier'>CHAR(n)</font>, <font face='Courier'>UUID</font>"],
        ["Dates", "<font face='Courier'>DATE</font>, <font face='Courier'>TIME</font>, <font face='Courier'>TIME WITH TIME ZONE</font>, <font face='Courier'>TIMESTAMP</font>, "
         "<font face='Courier'>TIMESTAMP WITH TIME ZONE</font>, <font face='Courier'>INTERVAL</font>"],
        ["Other", "<font face='Courier'>BOOLEAN</font>, <font face='Courier'>JSON</font>, <font face='Courier'>JSONB</font>, <font face='Courier'>BYTEA</font>, <font face='Courier'>INET</font>, "
         "<font face='Courier'>CIDR</font>, <font face='Courier'>MACADDR</font>, <font face='Courier'>XML</font>, <font face='Courier'>TSVECTOR</font>"],
    ], [0.15, 0.85]),
    p("Any other type (an enum or a domain of your database, an extension's type, an array) is given with "
      "<font face='Courier'>sqlType()</font>. Its text goes into the SQL as it is, so it only takes a type name (letters, digits, "
      "<font face='Courier'>_</font>, spaces, quotes, dots, parentheses, commas and <font face='Courier'>[]</font>); anything else, such as "
      "<font face='Courier'>;</font> or <font face='Courier'>--</font>, is a <font face='Courier'>LakesError</font>."),
    c('''
import { sqlType } from 'lakesorm';

new UserTable().alterTable<DatabaseSchema>()
  // user_mood: an enum created by an earlier migration
  .addColumn('mood', sqlType('user_mood'), { nullable: false })
  .addColumn('tags', sqlType('text[]'))
  .execute();
// ALTER TABLE users ADD COLUMN "mood" user_mood NOT NULL, ADD COLUMN "tags" text[];
'''),
    bullets([
        "<b>Generated columns need PostgreSQL 18 or later.</b> The builder writes <font face='Courier'>GENERATED ALWAYS AS (...)</font> "
        "without <font face='Courier'>STORED</font>, which PostgreSQL 18 makes a virtual column; versions 17 and earlier reject it.",
        "<b>Mark generated columns readonly</b> in the interface (<font face='Courier'>readonly total?: number</font>): "
        "<font face='Courier'>create()</font> then doesn't ask for them and <font face='Courier'>update()</font> refuses them.",
    ]),
    p("<b>Importing an existing database</b>"),
    p("For a database that already has its tables, <font face='Courier'>bun run lakes database -i</font> reads them from PostgreSQL's catalog "
      "(the <font face='Courier'>public</font> schema, on the write database) and writes, for each table the project "
      "doesn't have yet (no model file of that name), the model with its interface and a create migration that builds the table as it is. "
      "<font face='Courier'>-t users,orders</font> (<font face='Courier'>--tables</font>) imports only the tables named."),
    figure(steps_diagram([
        ("Read", "bun run lakes\ndatabase -i", "columns, keys, indexes, enums"),
        ("Order", "by foreign key", "a table after the ones it references"),
        ("Write", "tables/ and\nmigration/", "models and create migrations"),
        ("Record", "schema_migrations", "marked as run: the tables exist"),
        ("Rebuild", "bun run lakes\nmigrate -u", "on a new database, from nothing"),
    ], 1)),
    c('''
$ bun run lakes database -i
 ++ table person: model PersonTable and its migration created
 ++ table users: model UserTable and its migration created
 ++ table orders: model OrderTable and its migration created
 ++ table order_items: model OrderItemTable and its migration created
 - schema_migrations left out: LakesORM's migration table

4 table(s) imported; 4 migration(s) recorded as run in this database
(on a new database, bun lakes migrate -u creates the tables)
''', 'sh'),
    p("The migration of a table uses <font face='Courier'>createTable()</font> for what it can write, and "
      "<font face='Courier'>DB.rawQuery()</font> for the rest, in the same transaction:"),
    c('''
// src/database/lakes/migration/2026_12_27_161816_create_order.ts (bun run lakes database -i)
import { AbstractMigration, DB, sqlType } from "lakesorm";
import { OrderTable, type Order } from "../tables/order";
import type { DatabaseSchema } from "../interfaces/schema";

export class Migration implements AbstractMigration<Order> {

  protected name: string = 'orders';
  protected timestamp: number = 20261227161816;

  // Creates the table orders as it was in the database (lakes database --import)
  public async up(): Promise<Order | null> {
    await new OrderTable().createTable<DatabaseSchema>()
      .addColumn('id', 'BIGSERIAL', { primaryKey: true })
      .addColumn('userId', 'INT', {
        nullable: false, foreignKey: { table: 'user', column: 'id', onDelete: 'CASCADE' },
      })
      .addColumn('personCode', 'VARCHAR(20)')
      .addColumn('total', 'NUMERIC(10, 2)', { default: 0 })
      .addColumn('tags', sqlType("text[]"))
      .addColumn('uid', 'UUID', { defaultFn: 'gen_random_uuid()' })
      .addIndex('orders_total_idx', ['total'])
      .execute();
    // person has no s: createTable() would write REFERENCES persons, so this key goes in as SQL
    // (the generated file has each statement on one line)
    await DB.rawQuery("ALTER TABLE \\"orders\\" ADD CONSTRAINT \\"orders_person_code_fkey\\" "
      + "FOREIGN KEY (person_code) REFERENCES person(code)");
    await DB.rawQuery("ALTER TABLE \\"orders\\" ADD CONSTRAINT \\"orders_user_id_uid_key\\" "
      + "UNIQUE (user_id, uid)");
    await DB.rawQuery("CREATE INDEX orders_lower_idx ON public.orders "
      + "USING btree (lower((person_code)::text))");
    return null;
  }

  // Reverse your schema changes here (Rollback)
  public async down(): Promise<Order | null> {
    return new OrderTable().dropTable().execute();
  }
}
'''),
    p("And the model, with the types <font face='Courier'>pg</font> gives back:"),
    c('''
// src/database/lakes/tables/order.ts
export interface Order {
  readonly id?: string;          // BIGSERIAL: pg returns bigint and numeric as strings
  userId: number;
  personCode?: string | null;    // nullable: optional, and null in rows
  total?: string | null;
  tags?: string[] | null;
  uid?: string | null;
}

@Singleton
@Injectable()
export class OrderTable extends BaseModel<Order>{
  protected override tableName = 'orders';
  // the table has no updated_at column: updates don't set it
  protected override timestamps = false;
  ...
}
'''),
    *ref_table(["What the database has", "What the import writes"], [
        ["Table <font face='Courier'>users</font>, <font face='Courier'>order_items</font>", "Named as <font face='Courier'>table -c</font> names them: "
         "<font face='Courier'>user</font> / <font face='Courier'>UserTable</font>, <font face='Courier'>orderItem</font> / <font face='Courier'>OrderItemTable</font> (file <font face='Courier'>order-item.ts</font>). "
         "A table without an s (<font face='Courier'>person</font>) keeps its name: <font face='Courier'>tableName = 'person'</font>."],
        ["Columns", "camelCase in the interface; nullable ones as <font face='Courier'>?: T | null</font>; serial, identity and generated ones "
         "<font face='Courier'>readonly</font>. <font face='Courier'>bigint</font> and <font face='Courier'>numeric</font> are <font face='Courier'>string</font>, "
         "an enum is the union of its labels (<font face='Courier'>'active' | 'off'</font>)."],
        ["Primary key", "<font face='Courier'>primaryKey: true</font>, or <font face='Courier'>addPrimaryKeys()</font> for several columns; "
         "the model sets <font face='Courier'>primaryKey</font> when the key isn't <font face='Courier'>id</font>."],
        ["No <font face='Courier'>updated_at</font>", "<font face='Courier'>timestamps = false</font> in the model."],
        ["Defaults, unique columns, plain indexes", "<font face='Courier'>default</font> / <font face='Courier'>defaultFn</font>, <font face='Courier'>unique: true</font>, "
         "<font face='Courier'>addIndex()</font>."],
        ["Foreign keys", "<font face='Courier'>foreignKey</font> when the referenced table is created before and its name ends in s; otherwise SQL, "
         "in the migration of the later of the two tables (a key to a table without an s, a cycle of keys, a key of several columns)."],
        ["Enum types", "<font face='Courier'>CREATE TYPE ... AS ENUM</font> before the first table that uses it, "
         "<font face='Courier'>DROP TYPE</font> after it in <font face='Courier'>down()</font>; the column uses <font face='Courier'>sqlType()</font>."],
        ["Checks, unique keys of several columns, other indexes, generated columns", "SQL after <font face='Courier'>createTable()</font>, exactly as the "
         "database describes them (a generated column is added <font face='Courier'>STORED</font>, as it was, so it works before PostgreSQL 18 too)."],
        ["Identity column", "<font face='Courier'>SERIAL</font> / <font face='Courier'>BIGSERIAL</font>: <font face='Courier'>DataType</font> has no identity type."],
    ], [0.30, 0.70]),
    bullets([
        "<b>Recorded as run.</b> The new migrations are added to this database's <font face='Courier'>schema_migrations</font> "
        "(<font face='Courier'>migrate -i</font> is done for you), so <font face='Courier'>migrate -u</font> doesn't create the tables again. "
        "On another, empty database, <font face='Courier'>migrate -u</font> builds them, in foreign-key order, and <font face='Courier'>migrate -d</font> drops them.",
        "<b>Left out, with the reason:</b> tables already in the project (their model file is there: never overwritten), LakesORM's own "
        "<font face='Courier'>schema_migrations</font>, and a table or column "
        "whose name isn't lowercase letters, digits and <font face='Courier'>_</font>. Running the import again changes nothing.",
        "<b>Warnings:</b> a column whose name doesn't map back to itself (<font face='Courier'>startedAt</font> would be queried as "
        "<font face='Courier'>started_at</font>), a type the migration doesn't create (a domain, a type of another schema), "
        "and a foreign key to a table no migration creates.",
        "After the import, the tables are like any other: <font face='Courier'>table -a</font> changes them, <font face='Courier'>table -d</font> deletes their files.",
    ]),


    h("7. Seeds"),
    figure(seed_run(), "seed -r: one run at a time, migrations first, then each seed once, in a transaction of its own."),
    p("A seed puts rows in the database: the data every environment needs (roles, countries, plans), or sample data for development, "
      "tests and previews. Each seed is a file in <font face='Courier'>src/database/lakes/seed/</font>, run once by <font face='Courier'>seed -r</font> "
      "and recorded in the <font face='Courier'>schema_seeds</font> table, as migrations are in <font face='Courier'>schema_migrations</font>. "
      "Write a seed with <font face='Courier'>seed -c</font>, or make seeds of the rows your tables already hold with <font face='Courier'>seed -e</font> (at the end of this section)."),
    c('''
bun run lakes seed -c roles                # src/database/lakes/seed/2026_12_31_101500_roles.ts
bun run lakes seed -c items -t orderItem   # ... whose run() inserts with the OrderItem model
bun run lakes table -c -s OrderItem        # a new table and its seed at once (order-item)
bun run lakes seed -r                      # run the seeds not run yet, oldest first
bun run lakes seed -r roles                # only that one
bun run lakes seed -r --again              # run them again, those already run too
bun run lakes seed -s                      # run, pending, changed since it ran, file gone
bun run lakes seed -d roles                # delete the file (the rows it wrote stay)
bun run lakes seed -e                      # a seed per table with the rows it has now (users-data, ...)
bun run lakes seed -e users,orders -l 100  # only those tables, at most 100 rows each
''', 'sh'),
    figure(seed_states(), "Where a seed stands, as seed -s shows it: schema_seeds keeps one row per seed that ran, with the checksum of its run()."),
    p("<font face='Courier'>seed -c &lt;name&gt; -t &lt;table&gt;</font> writes a seed for a table that already exists; "
      "<font face='Courier'>table -c -s &lt;name&gt;</font> makes a new table and its seed together (the name after <font face='Courier'>-s</font>)."),
    p("Fill in <font face='Courier'>run()</font> with your models (encrypted columns, ids and timestamps are handled as in the app), "
      "<font face='Courier'>DB.table()</font>, or <font face='Courier'>ctx.query(sql, params)</font>:"),
    c('''
// src/database/lakes/seed/2026_12_31_101500_roles.ts
import { AbstractSeed, LakesCrypto } from "lakesorm";
import { RoleTable } from "../tables/role";
import { UserTable } from "../tables/user";

export class Seed extends AbstractSeed {
  protected override name = 'roles';
  protected override timestamp = 20261231101500;
  // true: it also runs where LAKES_ENV=production (data every environment needs)
  public override production = true;

  public async run(): Promise<void> {
    await new RoleTable().insert([{ name: 'admin' }, { name: 'member' }]);
    const password = await LakesCrypto.hash('change-me');
    await new UserTable().insert([{ email: 'admin@example.com', password }]);
  }
}
'''),
    c('''
$ bun run lakes seed -r
Seeding: roles
Seeded: roles (4ms)
Seeding: demo-users
Seeded: demo-users (31ms)

Seed summary:
  OK roles (4 ms)
  OK demo-users (31 ms)

$ LAKES_ENV=production bun run lakes seed -r     # a new database
Seed summary:
LAKES_ENV is production: only the seeds with production = true run
  OK roles (5 ms)
  SKIP demo-users (not for production)
''', 'sh'),
    p("Many rows go in with <font face='Courier'>insertInChunks()</font>: 500 per INSERT, fewer when rows have many columns, so that no query passes "
      "the databases' limit of placeholders (65,535 in PostgreSQL, 32,766 in SQLite). Every chunk is in the seed's transaction. "
      "It cuts the rows as the insert builder's <font face='Courier'>insertInChunks()</font> does (section 13): "
      "<font face='Courier'>userTable.insertQuery().values(rows).insertInChunks().execute()</font> works in a seed too."),
    figure(seed_chunks(), "insertInChunks(): the INSERTs get smaller as the rows get wider; one transaction holds them all."),
    c('''
public async run(): Promise<void> {
  const users = Array.from({ length: 10_000 }, (_, i) => ({ email: `user${i}@example.com` }));
  await this.insertInChunks(new UserTable(), users);          // 20 INSERTs of 500 rows
  await this.insertInChunks(DB.table('tags'), tags, 1000);    // DB.table() works too; 1000 rows each
}
'''),
    bullets([
        "<b>Once each.</b> A seed that ran is skipped by the next <font face='Courier'>seed -r</font>, so after adding seeds only the new ones run. "
        "<font face='Courier'>--again</font> runs seeds that already ran (a database that was emptied). A seed whose file changed since it ran is not run again "
        "on its own: <font face='Courier'>seed -r</font> and <font face='Courier'>seed -s</font> say so.",
        "<b>One transaction per seed.</b> A seed that throws is rolled back, not recorded, and stops the run; the seeds before it stay. "
        "The error names the seed, never the values.",
        "<b>Migrations first.</b> While a migration is pending, <font face='Courier'>seed -r</font> runs no seed: <font face='Courier'>migrate -u</font> first.",
        "<b>Production.</b> Where <font face='Courier'>LAKES_ENV=production</font>, only the seeds with <font face='Courier'>production = true</font> run; "
        "the others are skipped and not recorded, so they run in another environment.",
        "<b>One run at a time.</b> Seeds take the migrations' lock row, so a seed run and a migration run never overlap. Each seed and each migration renews it, so a long run keeps it; a lock left by a crashed run expires after 10 minutes.",
        "A new seed inserts nothing until it is filled in: run as <font face='Courier'>seed -c</font> wrote it, it fails "
        "(<font face='Courier'>insertQuery() needs at least one row</font>) and is rolled back.",
    ]),
    p("With <font face='Courier'>-t</font>, the file imports the table's model, found by its file in <font face='Courier'>tables/</font> "
      "(<font face='Courier'>OrderItem</font>, <font face='Courier'>orderItem</font> and <font face='Courier'>order_item</font> are the same table); "
      "without it, <font face='Courier'>run()</font> has two commented examples, a model and <font face='Courier'>DB.table()</font>:"),
    c('''
// bun run lakes seed -c items -t orderItem  →  src/database/lakes/seed/2026_12_31_102000_items.ts
import { AbstractSeed } from "lakesorm";
import { OrderItemTable } from "../tables/order-item";

export class Seed extends AbstractSeed {

  protected override name = 'items';

  protected override timestamp = 20261231102000;

  // true: it also runs where LAKES_ENV=production (data every environment needs); false: sample data
  public override production = false;

  public async run(): Promise<void> {
    await new OrderItemTable().insert([
      // { ... },
    ]);
  }
}
'''),
    c('''
$ bun run lakes seed -s

Seeds run:
  [x] roles
  [x] demo-users (changed since it ran: seed -r --again runs it again)

Pending seeds:
  [ ] items

Run, but their file is gone:
  [?] old-plans
''', 'sh'),
    *ref_table(["", "Migrations", "Seeds"], [
        ["Folder", "<font face='Courier'>src/database/lakes/migration/</font>", "<font face='Courier'>src/database/lakes/seed/</font>"],
        ["A file exports", "<font face='Courier'>class Migration</font>: <font face='Courier'>up()</font> and <font face='Courier'>down()</font>",
         "<font face='Courier'>class Seed extends AbstractSeed</font>: <font face='Courier'>run()</font>"],
        ["Recorded in", "<font face='Courier'>schema_migrations</font>", "<font face='Courier'>schema_seeds</font> (made by the first <font face='Courier'>seed -r</font> or <font face='Courier'>seed -s</font>)"],
        ["Runs", "once; <font face='Courier'>migrate -d</font> rolls the last one back", "once; <font face='Courier'>--again</font> runs it again; no rollback (the rows stay)"],
        ["Order", "the timestamp in the file", "the timestamp in the file"],
        ["Transaction", "one per migration", "one per seed"],
        ["Production", "always", "only <font face='Courier'>production = true</font>"],
        ["Lock", "<font face='Courier'>schema_migrations_lock</font>", "the same row: never at the same time as a migration"],
    ], [0.18, 0.41, 0.41]),
    *ref_table(["Message", "What to do"], [
        ["<font face='Courier'>2 migration(s) not run yet (plans, tags): run bun lakes migrate -u first, then the seeds</font>", "Run the migrations, then <font face='Courier'>seed -r</font>."],
        ["<font face='Courier'>seed demo-users failed and was rolled back: ...</font>", "Fix the seed; nothing it wrote stayed, and <font face='Courier'>seed -r</font> runs it next time."],
        ["<font face='Courier'>seed roles changed since it ran; it is not run again</font>", "A warning: <font face='Courier'>seed -r roles --again</font> to run the new version (its rows are inserted again)."],
        ["<font face='Courier'>could not acquire the migration lock</font>", "A migration or seed run is going on; a lock left by a crashed run expires after 10 minutes."],
        ["<font face='Courier'>a seed named roles is already there</font>", "Choose another name, or edit the file that is there."],
        ["<font face='Courier'>no seed named rols in ... (seeds: roles, items)</font>", "Use one of the names listed (<font face='Courier'>-r</font> and <font face='Courier'>-d</font>)."],
        ["<font face='Courier'>seed x.ts must export a class named Seed</font>", "The file must have <font face='Courier'>export class Seed extends AbstractSeed</font>."],
    ], [0.55, 0.45], mono=()),
    p("<b>Seeds of existing tables.</b> <font face='Courier'>seed -e</font> (<font face='Courier'>--export</font>) writes one seed per table, "
      "<font face='Courier'>&lt;table&gt;-data</font>, holding the rows the table has now: every table of the database (not LakesORM's own), or those named "
      "(<font face='Courier'>-e users,orders</font>: SQL names or keys), at most <font face='Courier'>--limit</font> rows each (<font face='Courier'>-l 100</font>). "
      "The files' times put a table after the tables its foreign keys point at, so <font face='Courier'>seed -r</font> inserts the parents first. "
      "A table without rows gets no seed; a seed of that name already there stops the export before any file is written."),
    figure(seed_export(), "seed -e: one seed per table, parents first; seed -r puts the same rows in another database."),
    c('''
$ bun run lakes seed -e
 - seed users-data created: ./src/database/lakes/seed/2026_12_31_154112_users-data.ts (2 rows)
 - seed posts-data created: ./src/database/lakes/seed/2026_12_31_154113_posts-data.ts (2 rows)

2 seeds written, run in this order by bun lakes seed -r:
  users-data (2 rows)
  posts-data (2 rows)
No rows, no seed: tags
Encrypted columns stay encrypted in the files: running them needs the same APP_KEY.
''', 'sh'),
    c('''
// src/database/lakes/seed/2026_12_31_154112_users-data.ts
import { AbstractSeed, DB } from "lakesorm";

export class Seed extends AbstractSeed {
  protected override name = 'users-data';
  protected override timestamp = 20261231154112;
  public override production = false;

  public async run(): Promise<void> {
    const rows: Record<string, unknown>[] = [
      { id: 1, email: "ann@example.com", secret: "v1:...", born: "1990-05-17" },
      { id: 2, email: "bob@example.com", secret: null, born: null },
    ];
    await this.insertInChunks(DB.table('users'), rows);
    // the next id the app inserts comes after these (PostgreSQL's sequence; nothing to do on SQLite)
    await this.syncIds('users');
  }
}
'''),
    bullets([
        "<b>As stored.</b> The rows are copied as the database holds them: an encrypted column stays encrypted (no plain text in the file; running the seed needs the same APP_KEY), a hashed password stays the hash, hidden columns are included. <font face='Courier'>DB.table()</font> inserts them without a model, so nothing is encrypted twice and <font face='Courier'>created_at</font>/<font face='Courier'>updated_at</font> keep their values.",
        "<b>Ids kept.</b> Rows keep their ids, so the foreign keys between the seeds still match. With an integer primary key the seed calls <font face='Courier'>this.syncIds(table)</font>, which moves PostgreSQL's id sequence past the largest id (on SQLite the next id already follows).",
        "<b>Links set after.</b> A foreign key to its own table (<font face='Courier'>categories.parent_id</font>), or one of a cycle between tables, is inserted as null and set with an UPDATE once the rows it points at are in (in the same seed, or the later seed of the cycle). It needs a primary key of one column; else a warning.",
        "<b>Columns left out</b>, named in the file's comment: generated columns, PostgreSQL's <font face='Courier'>GENERATED ALWAYS AS IDENTITY</font> columns (the rows get new values, with a warning), names that aren't snake_case (with a warning).",
        "<b>--limit</b> keeps the first rows of each table by primary key, plus the rows they point at in the other tables exported, so every foreign key finds its row.",
        "<b>Values.</b> A DATE as its day (<font face='Courier'>\"1990-05-17\"</font>, the same in any time zone), other dates as <font face='Courier'>new Date(\"...\")</font>, JSON columns as JSON text (<font face='Courier'>JSON.stringify([...])</font>), integers exactly (past 2^53 as <font face='Courier'>1234567890123456789n</font>), bytes as <font face='Courier'>Buffer.from(base64)</font>.",
        "<b>Rows inside run().</b> Editing them is a change <font face='Courier'>seed -s</font> and <font face='Courier'>seed -r</font> report. Two tables that would get the same seed name stop the export before any file is written.",
        "<b>Sample data, not a backup.</b> The rows are in the file: keep large tables to a <font face='Courier'>--limit</font>, and use the database's own dump for backups. The seeds are <font face='Courier'>production = false</font>: set it to <font face='Courier'>true</font> for data production needs.",
    ]),


    PageBreak(),
    *part('Part 2', 'Model queries', "Queries that start from a model such as <font face='Courier'>userTable</font>: reading, joining, paginating, writing and loading relationships."),
    h("8. Retrieving rows"),
    flow([('model', 'Model', 'userTable.where(...)'), ('builder', 'Query builder', 'QueryBuilder<User>'), ('sql', 'SQL & params', 'WHERE email = $1'), ('db', 'Database', 'LakesPool')], 'rows: camelCase keys, decrypted'),
    figure(query_anatomy(), "Each call of the chain writes one part of the SQL; the values go to params."),
    p("A query of rows runs with <font face='Courier'>get()</font>, which returns them camelCase and decrypted; <font face='Courier'>execute()</font> does the same. "
      "<font face='Courier'>first()</font> gives the first row, or null."),
    c('''
// src/controller/user-controller.ts
import { UserTable } from "../database/lakes/tables/user";
import { OrderTable } from "../database/lakes/tables/order";

const userTable = new UserTable();
const orderTable = new OrderTable();

// every row                         SELECT * FROM users
const users = await userTable.all();
const emails = await userTable.all(['id', 'email']);   // SELECT id, email FROM users

// by primary key, or null           SELECT * FROM users WHERE id = $1 LIMIT 1
const user = await userTable.find(1);
const slim = await userTable.find(1, ['id', 'firstName']);

// by any column                    SELECT * FROM users WHERE email = $1 LIMIT 1
const byEmail = await userTable.firstWhere('email', 'john@doe.com');

// by primary key, or throw
try {
  const john = await userTable.findOrFail(99);
} catch (error) {
  console.log((error as Error).message);   // "No query results for table [users] 99"
}

// several ids in one query          SELECT * FROM users WHERE id IN ($1, $2, $3)
const some = await userTable.findMany([1, 2, 3]);

// first row / first match
const firstUser = await userTable.first();             // SELECT * FROM users LIMIT 1
const jane = await userTable.firstWhere('email', 'jane@doe.com');
const bigOrder = await orderTable.firstWhere('price', '>', 1000);

// aggregates and one column
const total = await userTable.count();                 // SELECT COUNT(*) FROM users
const allEmails = await userTable.pluck('email');      // string[]: ['john@doe.com', ...]
'''),
    p("<b>By the content of a JSON column.</b> <font face='Courier'>whereJsonContains()</font> and <font face='Courier'>whereJsonEquals()</font> start a query "
      "from the model, like <font face='Courier'>where()</font>. Here <font face='Courier'>settings</font> is the JSONB column of <font face='Courier'>User</font> (section 5), holding "
      "<font face='Courier'>{ theme: 'dark', notifications: { email: 'weekly' } }</font>."),
    c('''
// the JSON value contains this object (@>)
const darkUsers = await userTable.whereJsonContains('settings', { theme: 'dark' }).get();
// SELECT * FROM users WHERE settings @> $1::jsonb
// params: ['{"theme":"dark"}']

// a nested key equals a value: settings -> 'notifications' ->> 'email'
const weekly = await userTable
  .whereJsonEquals('settings', ['notifications', 'email'], 'weekly')
  .get();
// SELECT * FROM users WHERE settings -> $1::text ->> $2::text = $3
// params: ['notifications', 'email', 'weekly']

// they chain like any query
const firstDark = await userTable.whereJsonContains('settings', { theme: 'dark' })
  .whereNull('deletedAt')
  .latest()
  .first();
// SELECT * FROM users WHERE deleted_at IS NULL AND settings @> $1::jsonb
//   ORDER BY created_at DESC LIMIT 1
const darkCount = await userTable.whereJsonContains('settings', { theme: 'dark' }).count();
'''),
    ref_table(["Method", "Matches"], [
        ["whereJsonContains(column, value)",
         "Rows whose JSON contains <font face='Courier'>value</font>: every key and value it lists, at any depth "
         "(<font face='Courier'>@></font>). The column must be <font face='Courier'>JSONB</font>."],
        ["whereJsonEquals(column, path, value)",
         "Rows where the key reached by <font face='Courier'>path</font> (<font face='Courier'>['notifications', 'email']</font>) equals "
         "<font face='Courier'>value</font>. The value at the end of the path is read as text, so <font face='Courier'>'5'</font> and <font face='Courier'>5</font> both match <font face='Courier'>5</font>."],
    ], [0.38, 0.62], mono=(0,)),
    bullets([
        "The key names and the value are sent as parameters, never written into the SQL, so they can come from user input.",
        "The column must be an attribute of the model's interface; the key names are not checked against it.",
        "Both work on <font face='Courier'>query()</font>, <font face='Courier'>selectQuery()</font>, <font face='Courier'>selectWithQuery()</font> and <font face='Courier'>DB.table()</font> queries too.",
    ]),

    p("<b>Building queries.</b> Each example sends one query when it is awaited. The comment under it is the SQL that runs, and "
      "<font face='Courier'>params</font> are the values sent with it: values never go into the SQL text."),
    c('''
// where(column, value) means "=", where(column, operator, value) for anything else
const paidOrders = await orderTable
  .where('status', 'paid')
  .where('price', '>=', 100)
  .latest()                                    // ORDER BY created_at DESC
  .limit(10)                                   // LIMIT 10
  .get();
// SELECT * FROM orders WHERE status = $1 AND price >= $2 ORDER BY created_at DESC LIMIT 10
// params: ['paid', 100]

const activeUsers = await userTable.whereNull('deletedAt').get();
// SELECT * FROM users WHERE deleted_at IS NULL

const deletedUsers = await userTable.whereNotNull('deletedAt').get();
// SELECT * FROM users WHERE deleted_at IS NOT NULL

const sentOrders = await orderTable.whereIn('status', ['paid', 'shipped']).get();
// SELECT * FROM orders WHERE status IN ($1, $2)
// params: ['paid', 'shipped']

const thirdTen = await userTable.orderBy('lastName', 'ASC').offset(20).limit(10).get();
// SELECT * FROM users ORDER BY last_name ASC LIMIT 10 OFFSET 20

const firstOrder = await orderTable.oldest().first();
// SELECT * FROM orders ORDER BY created_at ASC LIMIT 1

const pageThree = await orderTable.query().forPage(3, 25).get();
// SELECT * FROM orders LIMIT 25 OFFSET 50

const emails = await userTable.select('id', 'email').where('lastName', 'Doe').get();
// SELECT id, email FROM users WHERE last_name = $1
// params: ['Doe']
'''),
    c('''
// one row from a query
const pending = await orderTable.where('status', 'pending').first();      // or null
// SELECT * FROM orders WHERE status = $1 LIMIT 1
// params: ['pending']

const mustExist = await orderTable.where('userId', 1).firstOrFail();      // or throws
// SELECT * FROM orders WHERE user_id = $1 LIMIT 1
// params: [1]

// checks and values
const hasPending = await orderTable.where('status', 'pending').exists();  // true / false
// SELECT COUNT(*) FROM orders WHERE status = $1
// params: ['pending']

const pendingCount = await orderTable.where('status', 'pending').count(); // a number
// SELECT COUNT(*) FROM orders WHERE status = $1
// params: ['pending']

const pendingIds = await orderTable.where('status', 'pending').pluck('id');   // number[]
// SELECT id FROM orders WHERE status = $1
// params: ['pending']
'''),

    p("<font face='Courier'>limit()</font> and <font face='Courier'>offset()</font> set one page by hand:"),
    c('''
await userTable.query().orderBy('id').limit(10).offset(20).get();
// SELECT * FROM users ORDER BY id ASC LIMIT 10 OFFSET 20
'''),
    KeepTogether([p("<b>What where() accepts.</b>"),
    bullets([
      "Operators: <font face='Courier'>=, !=, &lt;&gt;, &lt;, &gt;, &lt;=, &gt;=, LIKE, ILIKE, @&gt;, IS NULL, IS NOT NULL</font>. Any other throws; for IN use <font face='Courier'>whereIn()</font>, for JSON keys <font face='Courier'>whereJsonEquals()</font>.",
      "<font face='Courier'>where('deletedAt', null)</font> is <font face='Courier'>IS NULL</font>, <font face='Courier'>where('deletedAt', '!=', null)</font> is <font face='Courier'>IS NOT NULL</font>; null with another operator throws.",
      "<font face='Courier'>undefined</font> throws: a filter whose value is missing never turns into \"no filter\".",
      "Column and table names must be plain identifiers; <font face='Courier'>orderBy()</font> takes ASC/DESC, <font face='Courier'>limit()</font>/<font face='Courier'>offset()</font> whole numbers of 0 or more.",
    ])]),

    h("9. Joins"),
    flow([('model', 'Model', 'orderTable.join(userTable, ...)'), ('builder', 'Query builder', 'JoinableQueryBuilder'), ('sql', 'SQL & params', 'INNER JOIN users ON ...'), ('db', 'Database', 'LakesPool')], 'rows with the columns of both tables'),
    figure(join_venn(), "orderTable.join(userTable, ...): which rows each join keeps."),
    p("<font face='Courier'>orderTable.join(userTable, 'orders.userId', '=', 'users.id')</font> gives "
      "<font face='Courier'>INNER JOIN users ON orders.user_id = users.id</font>. You pass the "
      "model to join (or its class), which types the joined columns. The first column belongs to the table being queried, the "
      "second to the joined one; bare names get their table in front, and without an operator it is <font face='Courier'>=</font>."),
    c('''
// src/controller/order-controller.ts
// INNER JOIN: orders that have a user, with the user's columns in the same row
const paid = await orderTable.join(userTable, 'orders.userId', '=', 'users.id')
  .where('status', 'paid')
  .get();
// SELECT *, orders.* FROM orders INNER JOIN users ON orders.user_id = users.id WHERE status = $1

console.log(paid[0]);
// { id: 1, userId: 1, quantity: 2, price: 200, status: 'paid', total: 400, ...,
//   firstName: 'John', lastName: 'Doe', email: 'john@doe.com' }

// the short form: bare columns, '=' by default, and the model's class
await orderTable.join(UserTable, 'userId', 'id').get();
// ... INNER JOIN users ON orders.user_id = users.id

// pick columns from both tables; a column both tables have is written with its table
const recent = await orderTable.join(userTable, 'userId', 'id')
  .select('orders.id', 'orders.total', 'users.email')
  .latest('orders.createdAt')
  .limit(10)
  .get();
// SELECT orders.id, orders.total, users.email FROM orders INNER JOIN users ON ...
//   ORDER BY orders.created_at DESC LIMIT 10

// LEFT JOIN: every user, with the order's columns or null; here, the users without any order
const noOrders = await userTable.leftJoin(orderTable, 'users.id', '=', 'orders.userId')
  .whereNull('orders.id')
  .get();
// SELECT *, users.* FROM users LEFT JOIN orders ON users.id = orders.user_id WHERE orders.id IS NULL

// RIGHT JOIN and CROSS JOIN
await orderTable.rightJoin(userTable, 'userId', 'id').get();
await orderTable.crossJoin(userTable).get();

// joins chain: the next one can start from a column of a table joined before
await orderTable.join(userTable, 'userId', 'id')
  .leftJoin(invoiceTable, 'users.id', 'userId')
  .get();
// ... INNER JOIN users ON orders.user_id = users.id LEFT JOIN invoices ON users.id = invoices.user_id

// count(), first(), exists(), pluck(), paginate() work on joins too
const paidCount = await orderTable.join(userTable, 'userId', 'id').where('status', 'paid').count();
const page = await orderTable.paginate(15, 1, orderTable.join(userTable, 'userId', 'id'));
'''),
    p("<b>Join methods</b>, on the model (<font face='Courier'>orderTable.join(...)</font>) and on a query that already joins, to chain:"),
    *ref_table(["Method", "SQL", "Row type"], [
        ["<font face='Courier'>join(model, first, operator, second)</font><br/><font face='Courier'>join(model, first, second)</font>",
         "<font face='Courier'>INNER JOIN users ON orders.user_id = users.id</font><br/>Only the rows that match on both sides.",
         "Both interfaces: <font face='Courier'>Order &amp; User</font>"],
        ["<font face='Courier'>leftJoin(model, first, operator, second)</font><br/><font face='Courier'>leftJoin(model, first, second)</font>",
         "<font face='Courier'>LEFT JOIN</font>: every row of the queried table, with the joined columns or null.",
         "<font face='Courier'>Order &amp; Nullable&lt;User&gt;</font>"],
        ["<font face='Courier'>rightJoin(model, first, operator, second)</font><br/><font face='Courier'>rightJoin(model, first, second)</font>",
         "<font face='Courier'>RIGHT JOIN</font>: every row of the joined table, with the queried table's columns or null.",
         "<font face='Courier'>Nullable&lt;Order&gt; &amp; User</font>"],
        ["<font face='Courier'>crossJoin(model)</font>",
         "<font face='Courier'>CROSS JOIN users</font>: every row with every joined row; no <font face='Courier'>ON</font>.",
         "<font face='Courier'>Order &amp; User</font>"],
        ["<font face='Courier'>selectJoinQuery&lt;DatabaseSchema&gt;()</font><br/><font face='Courier'>.innerJoin(key, left, right)</font><br/><font face='Courier'>.leftJoin(key, left, right)</font>",
         "The earlier form: the joined table by its schema key (<font face='Courier'>'user'</font> gives <font face='Courier'>users</font>), always <font face='Courier'>=</font>.",
         "As <font face='Courier'>join</font> / <font face='Courier'>leftJoin</font>"],
        ["<font face='Courier'>.update(values)</font><br/>after <font face='Courier'>join</font> / <font face='Courier'>crossJoin</font>",
         "<font face='Courier'>UPDATE orders SET ... FROM users WHERE ...</font>: writes the queried table's matching rows; throws after <font face='Courier'>leftJoin</font> / <font face='Courier'>rightJoin</font>. See section 11.",
         "Returns <font face='Courier'>Order[]</font>, the updated rows"],
    ], [0.40, 0.38, 0.22], mono=(0,)),
    *ref_table(["Argument", "What it is"], [
        ["<font face='Courier'>model</font>", "The model to join: an instance (<font face='Courier'>userTable</font>) or its class (<font face='Courier'>UserTable</font>). Its table name "
         "goes in the SQL, its interface types the joined columns."],
        ["<font face='Courier'>first</font>", "A column of the rows so far: the queried table, or a table joined before (<font face='Courier'>'users.id'</font>). "
         "A bare name (<font face='Courier'>'userId'</font>) gets the queried table in front: <font face='Courier'>orders.user_id</font>."],
        ["<font face='Courier'>operator</font>", "<font face='Courier'>=</font>, <font face='Courier'>!=</font>, <font face='Courier'>&lt;</font>, <font face='Courier'>&gt;</font>, <font face='Courier'>&lt;=</font> or <font face='Courier'>&gt;=</font>. Left out, it is <font face='Courier'>=</font>."],
        ["<font face='Courier'>second</font>", "A column of the joined model, with the same type as <font face='Courier'>first</font> (optional and null don't count). "
         "A bare name (<font face='Courier'>'id'</font>) gets the joined table in front: <font face='Courier'>users.id</font>."],
    ], [0.14, 0.86], mono=(0,)),
    p("The join is checked against both interfaces:"),
    c('''
// error: status is a string, id a number
orderTable.join(userTable, 'status', 'id');

// error: nickname is not a column of users
orderTable.join(userTable, 'userId', '=', 'users.nickname');

// error: the value is typed by the column after the dot, and id is a number
orderTable.join(userTable, 'userId', 'id').where('orders.id', '=', 'x');
'''),
    bullets([
        "<b>Columns both tables have</b> (<font face='Courier'>id</font>, <font face='Courier'>createdAt</font>, <font face='Courier'>updatedAt</font>) are ambiguous on a join: "
        "write them with their table, as <font face='Courier'>'orders.id'</font>, in <font face='Courier'>select</font>, <font face='Courier'>where</font>, <font face='Courier'>whereIn</font>, <font face='Courier'>whereNull</font>, "
        "<font face='Courier'>orderBy</font>, <font face='Courier'>latest</font>, <font face='Courier'>oldest</font> and <font face='Courier'>pluck</font>. The column is checked and types the value; the table "
        "part is not, so a misspelt table only fails in the database.",
        "<b>One row per match:</b> with <font face='Courier'>SELECT *</font> both tables' columns end up in one flat row; where both have a "
        "column, the queried table's value is kept. After a <font face='Courier'>leftJoin</font> the joined columns can be null "
        "(after a <font face='Courier'>rightJoin</font>, the queried table's).",
        "<b>Encrypted columns</b> of the joined table come back encrypted: only the queried table's are decrypted. "
        "Load such rows with <font face='Courier'>with()</font> instead, which uses the related model.",
        "<b>Join or with()?</b> A join gives flat rows you can filter and sort on both tables; <font face='Courier'>with()</font> keeps "
        "the related rows nested under their parent.",
    ]),

    p("<b>Aliases and aggregates</b> (<font face='Courier'>'users.email as contact'</font>, <font face='Courier'>selectSum()</font>, <font face='Courier'>groupBy()</font>) have their own part: Part 5."),

    h("10. Pagination"),
    flow([('model', 'Model', 'orderTable.paginate(15, 2)'), ('builder', 'Query builder', 'COUNT + LIMIT / OFFSET'), ('sql', 'SQL & params', '2 SELECTs'), ('db', 'Database', 'LakesPool')], '{ data, total, perPage, currentPage, lastPage }'),
    figure(pagination_diagram(), "paginate() counts the rows, then reads one page."),
    c('''
// page 2, 15 per page
const page = await orderTable.paginate(15, 2);
// SELECT COUNT(*) FROM orders
// SELECT * FROM orders LIMIT 15 OFFSET 15

// a filtered query
const paidPage = await orderTable.paginate(15, 1, orderTable.where('status', 'paid').latest());

console.log(page);
// { data: [...15 orders], total: 31, perPage: 15, currentPage: 2, lastPage: 3 }
'''),

    h("11. Insert, update, delete"),
    flow([('model', 'Model', 'userTable.create({ ... })'), ('builder', 'Query builder', 'Create / Update / Delete'), ('sql', 'SQL & params', 'INSERT ... RETURNING *'), ('db', 'Database', 'LakesPool')], 'the written rows, or the number deleted'),
    figure(write_guard(), "An update or delete without a condition would change every row, so it needs all()."),
    p("The attributes are typed by the model's interface: <font face='Courier'>create()</font> takes a whole "
      "<font face='Courier'>User</font> (every required attribute), <font face='Courier'>update()</font> takes any "
      "attribute except the <font face='Courier'>readonly</font> ones, and <font face='Courier'>firstOrCreate()</font> / "
      "<font face='Courier'>updateOrCreate()</font> take the search attributes, then the rest of a "
      "<font face='Courier'>User</font>, so a created row is always complete."),
    c('''
// insert one row and get it back
const newUser = await userTable.create({
  firstName: 'John',
  lastName: 'Doe',
  email: 'john@doe.com',
});
// INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING *

await orderTable.create({ userId: newUser!.id!, quantity: 2, price: 200, status: 'pending' });

// insert several rows in one statement, get them back
const orders = await orderTable.insert([
  { userId: newUser!.id!, quantity: 2, price: 200, status: 'pending' },
  { userId: newUser!.id!, quantity: 1, price: 50, status: 'pending' },
]);
// INSERT INTO orders (user_id, quantity, price, status)
//   VALUES ($1, $2, $3, $4), ($5, $6, $7, $8) RETURNING *

// update by primary key, get the updated row (or null when the id doesn't exist)
const updated = await orderTable.update(1, { status: 'paid' });
// UPDATE orders SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING orders.*

// delete by primary key, get the number of rows deleted
await orderTable.destroy(5);              // DELETE FROM orders WHERE id IN ($1)
await orderTable.destroy([6, 7, 8]);      // DELETE FROM orders WHERE id IN ($1, $2, $3)
await orderTable.destroy([]);             // 0, no query is sent

// find the match, or create it
const member = await userTable.firstOrCreate(
  { email: 'jane@doe.com' },                   // what to search on
  { firstName: 'Jane', lastName: 'Doe' },      // also set when the row is created
);
// SELECT * FROM users WHERE email = $1 LIMIT 1
// then, only if nothing matched:
// INSERT INTO users (email, first_name, last_name) VALUES ($1, $2, $3) RETURNING *

// update the match, or create it
const renamed = await userTable.updateOrCreate(
  { email: 'jane@doe.com' },
  { firstName: 'Janet', lastName: 'Doe' },
);
// SELECT ... LIMIT 1, then UPDATE users ... WHERE id = $1 (or INSERT when nothing matched)
'''),
    p("Calls that don't match the interface don't compile:"),
    c('''
await userTable.create({ email: 'john@doe.com' });       // error: firstName and lastName are missing
await userTable.update(1, { id: 2 });                    // error: id is readonly
await userTable.update(1, { nickname: 'J' });            // error: not an attribute of User
await userTable.firstOrCreate(
  { email: 'jane@doe.com' },
  { firstName: 'Jane' },                                 // error: lastName is missing
);
'''),
    p("<font face='Courier'>create()</font> and <font face='Courier'>update()</font> write every attribute you pass, "
      "so pick the fields out of request input yourself:"),
    c('''
const { firstName, lastName, email } = await req.json();
await userTable.create({ firstName, lastName, email });
'''),

    p("<b>From another table.</b> <font face='Courier'>insertUsing()</font> inserts the rows a query selects, and "
      "<font face='Courier'>update()</font> after a <font face='Courier'>join()</font> updates the matching rows. "
      "The query is any query of this ORM, and the columns are typed by the interfaces."),
    c('''
import { column } from 'lakesorm';

// a welcome order for every active user
const welcome = await orderTable.insertUsing(
  ['userId'],                                      // Order.userId <- User.id (both numbers)
  userTable.select('id').whereNull('deletedAt'),   // any query of this ORM
  { quantity: 1, price: 0, status: 'welcome' },    // optional: the same on every row
);
// INSERT INTO orders (user_id, quantity, price, status)
//   SELECT source.*, $1, $2, $3
//   FROM (SELECT id FROM users WHERE deleted_at IS NULL) AS source RETURNING *
// -> the inserted orders

// cancel the pending orders of deleted users, dated when the user was deleted
const cancelled = await orderTable.join(userTable, 'userId', 'id')
  .whereNotNull('users.deletedAt')
  .where('status', 'pending')
  .update({ status: 'cancelled', updatedAt: column('users.deletedAt') });
// UPDATE orders SET updated_at = users.deleted_at, status = $2
//   FROM users WHERE orders.user_id = users.id
//   AND users.deleted_at IS NOT NULL AND status = $1 RETURNING orders.*
// -> the updated orders
'''),
    c('''
// error: total is readonly
await orderTable.insertUsing(['total'], userTable.select('id'));
// error: email is not a column of orders
await orderTable.join(userTable, 'userId', 'id').update({ email: 'x' });
// error: users.email is a string, quantity a number
await orderTable.join(userTable, 'userId', 'id').update({ quantity: column('users.email') });
// error: the selected email is a string, userId a number
await orderTable.insertUsing(['userId'], userTable.select('email'));
// error: two columns, one selected
await orderTable.insertUsing(['userId', 'quantity'], userTable.select('id'));
// error: no select(), so the selected columns are unknown
await orderTable.insertUsing(['userId'], userTable.whereNull('deletedAt'));
'''),
    bullets([
      "<font face='Courier'>insertUsing(columns, query, values?)</font>: the query must <font face='Courier'>select()</font> as many columns as <font face='Courier'>columns</font> "
      "lists, each with the type of the column it goes into, in the same order: <font face='Courier'>['userId']</font> (number) takes "
      "<font face='Courier'>select('id')</font> (number) from <font face='Courier'>User</font>. A wrong count, a wrong type or a query without "
      "<font face='Courier'>select()</font> doesn't compile. Readonly columns, which the database fills, can't be listed.",
      "<font face='Courier'>update(values)</font> on a join sets columns of the queried table, each to a value of its type or to "
      "<font face='Courier'>column('table.column')</font> of the query with that type. <font face='Courier'>column()</font> takes a column name only, never raw SQL; "
      "a bare name is a column of the updated table.",
      "PostgreSQL writes it as <font face='Courier'>UPDATE ... FROM</font>: it works after <font face='Courier'>join()</font> and <font face='Courier'>crossJoin()</font>, "
      "and throws after <font face='Courier'>leftJoin()</font> / <font face='Courier'>rightJoin()</font>. <font face='Courier'>updated_at</font> is set to <font face='Courier'>NOW()</font> unless "
      "<font face='Courier'>updatedAt</font> is given.",
      "Both return the written rows. Copied columns are copied as stored: an encrypted "
      "value stays encrypted.",
    ]),

    h("12. Eager loading relationships"),
    flow([('model', 'Model', 'userTable.with(orders)'), ('builder', 'Query builder', 'QueryWithBuilder'), ('sql', 'SQL & params', '2 SELECTs: users, orders IN (...)'), ('db', 'Database', 'LakesPool')], 'users with their orders attached'),
    figure(eager_diagram(), "with() runs one more query per relation and attaches the rows it finds."),
    p("Pass a model's relationship method to <font face='Courier'>with()</font> or "
      "<font face='Courier'>withOnly()</font>. The relation can come from either side of the link: "
      "the query loads the other table's rows."),
    c('''
// an order with its user: the relation is declared on the user's side
const order = await orderTable.withOnly(userTable.orders()).where('id', 1).first();
// SELECT * FROM orders WHERE id = $1 LIMIT 1
// SELECT * FROM users WHERE id IN ($1)

console.log(order);
// {
//   id: 1, userId: 1, quantity: 2, price: 200, status: 'paid', ...,
//   user: { id: 1, firstName: 'John', lastName: 'Doe', email: 'john@doe.com', ... }
// }

// a user with their orders: the relation is declared on the order's side
const johnWithOrders = await userTable.with(orderTable.user()).where('id', 1).first();
// SELECT * FROM users WHERE id = $1 LIMIT 1
// SELECT * FROM orders WHERE user_id IN ($1)

console.log(johnWithOrders);
// {
//   id: 1, firstName: 'John', lastName: 'Doe', email: 'john@doe.com', ...,
//   orders: [
//     { id: 1, userId: 1, quantity: 2, price: 200, status: 'paid', ... },
//     { id: 2, userId: 1, quantity: 5, price: 600, status: 'pending', ... },
//   ]
// }

// every user with their orders (a user without orders gets orders: [])
const usersWithOrders = await userTable.with(orderTable.user()).execute();

// filter the orders, then load their users (the where applies to orders)
const paidOrders = await orderTable.withOnly(userTable.orders()).where('status', 'paid').execute();

// relations are typed by the two table interfaces
const ordersOfUser: Relation<User, Order> = userTable.orders();
const userOfOrder: Relation<Order, User> = orderTable.user();

orderTable.with(invoiceTable.user());   // compile error: Relation<Invoice, User> does not involve Order
'''),
    p("<b>Declaring relations.</b> A relationship is a method of the model that returns one of these. "
      "The keys are attributes of the interfaces, so a misspelt key doesn't compile."),
    *ref_table(["Method", "Meaning", "Loads"], [
        ["hasMany(Related, foreignKey, localKey?)",
         "The related table's <font face='Courier'>foreignKey</font> holds this row's <font face='Courier'>localKey</font> (the primary key by default): "
         "<font face='Courier'>orders() { return this.hasMany(OrderTable, 'userId'); }</font>",
         "A list: <font face='Courier'>orders: [...]</font>, empty when there is none."],
        ["hasOne(Related, foreignKey, localKey?)",
         "Like <font face='Courier'>hasMany()</font>, for at most one related row: "
         "<font face='Courier'>profile() { return this.hasOne(ProfileTable, 'userId'); }</font>",
         "One row, or nothing."],
        ["belongsTo(Related, foreignKey, ownerKey?)",
         "This row's <font face='Courier'>foreignKey</font> holds the related row's <font face='Courier'>ownerKey</font> (its primary key by default): "
         "<font face='Courier'>user() { return this.belongsTo(UserTable, 'userId'); }</font>",
         "One row, or nothing."],
    ], [0.34, 0.44, 0.22], mono=(0,)),
    p("<b>Return types.</b> Name both interfaces, <font face='Courier'>Relation&lt;Order, User&gt;</font> (recommended), or leave the "
      "return type out. <font face='Courier'>RelationOf&lt;Order&gt;</font> also compiles, but it names only one side: TypeScript "
      "forgets the other, so a wrong relation is caught only when the query runs."),
    c('''
// recommended: checked at compile time
user(): Relation<Order, User> {
  return this.belongsTo(UserTable, 'userId');
}
invoiceTable.with(orderTable.user());   // compile error: the relation doesn't involve Invoice

// allowed, but weaker
user(): RelationOf<Order> {
  return this.belongsTo(UserTable, 'userId');
}
invoiceTable.with(orderTable.user());   // compiles; throws when it runs
'''),
    bullets([
        "<b>Where rows go:</b> one related row is attached under the related model's name "
        "(<font face='Courier'>UserTable</font> gives <font face='Courier'>user</font>), several under its table name "
        "(<font face='Courier'>orders</font>).",
        "<b>Either side:</b> a relation from the model's own side loads as declared: "
        "<font face='Courier'>userTable.with(userTable.orders())</font> also gives each user their orders.",
        "<b>Several relations:</b> <font face='Courier'>with()</font> takes several, "
        "<font face='Courier'>withOnly()</font> exactly one.",
        "<b>Typed by the interfaces:</b> <font face='Courier'>userTable.orders()</font> is a "
        "<font face='Courier'>Relation&lt;User, Order&gt;</font> and <font face='Courier'>orderTable.user()</font> a "
        "<font face='Courier'>Relation&lt;Order, User&gt;</font>. A relation whose two interfaces don't include the "
        "queried table's interface doesn't compile.",
        "<b>Relation filters:</b> the related rows can't be filtered yet, so all of each user's orders are loaded.",
    ]),


    PageBreak(),
    *part('Part 3', 'Builder queries', "Builders that hold a query until you run it: <font face='Courier'>build()</font> shows the SQL, <font face='Courier'>execute()</font> runs it; and <font face='Courier'>TransactionBuilder</font>."),
    h("13. Query builders: build() and execute()"),
    flow([('builder', 'Query builder', 'userTable.createQuery()...'), ('sql', 'SQL & params', 'build()'), ('db', 'Database', 'execute()')], 'rows typed by the model'),
    figure(builder_fork(), "Every builder ends the same way: build() to see the SQL, execute() to run it."),
    p("Every builder has the same two methods: <font face='Courier'>build()</font> returns the SQL and its params without "
      "running anything (for logs, tests or <font face='Courier'>c.query()</font> in a <font face='Courier'>TransactionBuilder</font>), and "
      "<font face='Courier'>execute()</font> runs it. That covers the write builders below, the schema builders, and every query: on a SELECT, "
      "<font face='Courier'>execute()</font> returns the rows and <font face='Courier'>first()</font> the first one, or null. Values go through encryption like any other write. "
      "A SELECT also has <font face='Courier'>get()</font>, the same as <font face='Courier'>execute()</font>: this document reads rows with <font face='Courier'>get()</font>."),
    p("<font face='Courier'>build()</font> gives exactly what <font face='Courier'>execute()</font> sends:"),
    ref_table(["Builder", "build() returns"], [
        ["a SELECT, a write (<font face='Courier'>createQuery()</font>, <font face='Courier'>insertQuery()</font>, <font face='Courier'>updateQuery()</font>, <font face='Courier'>deleteQuery()</font>, <font face='Courier'>upsertQuery()</font>, <font face='Courier'>insertUsingQuery()</font>), a schema builder",
         "<font face='Courier'>{ sql, params }</font>"],
        ["<font face='Courier'>insertQuery()...insertInChunks()</font>",
         "<font face='Courier'>[{ sql, params }, ...]</font>: every INSERT, each with its own $1, $2... (a list of one when the rows fit in one)"],
        ["<font face='Courier'>selectWithQuery()</font>",
         "<font face='Courier'>[{ sql, params }]</font>: the parents' SELECT; the relations' queries depend on the parent rows, so <font face='Courier'>execute()</font> makes them"],
        ["<font face='Courier'>TransactionBuilder</font>", "prints the statements <font face='Courier'>commit()</font> would send (it is not a query builder)"],
    ], [0.45, 0.55]),
    p("<font face='Courier'>execute()</font> is typed by the model's interface: <font face='Courier'>userTable.createQuery()...execute()</font> is a "
      "<font face='Courier'>Promise&lt;User | null&gt;</font>, <font face='Courier'>orderTable.updateQuery()...execute()</font> a <font face='Courier'>Promise&lt;Order[]&gt;</font>. It takes no type argument. "
      "A <font face='Courier'>TransactionBuilder</font> is not a builder of queries: it runs its operations with <font face='Courier'>commit()</font>."),
    p("<b>Select: selectQuery(), selectWithQuery(), selectJoinQuery().</b> The three SELECT builders of a model: a plain SELECT, one that also loads relations, and one with joins. <font face='Courier'>execute()</font> (or <font face='Courier'>get()</font>) runs them; <font face='Courier'>build()</font> shows the SQL."),
    c('''
// selectQuery(): a SELECT on the model's table
const does = await userTable.selectQuery()
  .select('id', 'email')
  .where('lastName', 'Doe')
  .orderBy('createdAt', 'DESC')
  .limit(10)
  .execute();                                   // User[]
// SELECT id, email FROM users WHERE last_name = $1 ORDER BY created_at DESC LIMIT 10
// params: ['Doe']

// selectWithQuery(): a SELECT that also loads a relation, in a second query
const johnWithOrders = await userTable.selectWithQuery()
  .withOnly(userTable.orders())
  .selectAll()
  .where('id', 1)
  .execute();                                   // [{ ...john, orders: Order[] }]
// SELECT * FROM users WHERE id = $1
// SELECT * FROM orders WHERE user_id IN ($1)

// selectJoinQuery(): a SELECT with joins
const paid = await orderTable.selectJoinQuery()
  .join(userTable, 'orders.userId', 'users.id')
  .select('orders.id', 'orders.status', 'users.email')
  .where('orders.status', 'paid')
  .execute();
// SELECT orders.id, orders.status, users.email FROM orders
//   INNER JOIN users ON orders.user_id = users.id WHERE orders.status = $1
'''),
    p("<b>Insert.</b>"),
    c('''
const insert = userTable.createQuery()
  .values({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' })
  .build();
// insert.sql:    INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING *
// insert.params: ['John', 'Doe', 'john@doe.com']

const john = await userTable.createQuery()
  .values({ firstName: 'John', lastName: 'Doe' })
  .set('email', 'john@doe.com')            // one column at a time works too
  .execute();                              // User | null

const orders = await orderTable.insertQuery()
  .values([
    { userId: 1, quantity: 2, price: 10, status: 'pending' },
    { userId: 2, quantity: 1, price: 25, status: 'pending' },
  ])
  .execute();                              // Order[]
// INSERT INTO orders (user_id, quantity, price, status)
//   VALUES ($1, $2, $3, $4), ($5, $6, $7, $8) RETURNING *
'''),
    p("<b>Many rows.</b> <font face='Courier'>insertInChunks(size)</font> sends the rows in several INSERTs of "
      "<font face='Courier'>size</font> rows (500 by default; fewer when the rows have so many columns that one INSERT would pass 30,000 placeholders, "
      "under SQLite's 32,766 and PostgreSQL's 65,535). <font face='Courier'>execute()</font> runs them in one transaction and returns every new row; "
      "<font face='Courier'>build()</font> then gives every INSERT, as a list (one item when the rows fit in one); "
      "without <font face='Courier'>insertInChunks()</font> it gives the one INSERT, <font face='Courier'>{ sql, params }</font>."),
    p("<b>Rows with different columns.</b> On PostgreSQL a row that leaves a column out gets <font face='Courier'>DEFAULT</font> in the same INSERT. "
      "SQLite has no <font face='Courier'>DEFAULT</font> in <font face='Courier'>VALUES</font>, so there rows that set different columns go in INSERTs of their own, "
      "in their order and in one transaction, and keep their defaults: <font face='Courier'>execute()</font> does it, "
      "<font face='Courier'>insertInChunks().build()</font> lists those INSERTs, and <font face='Courier'>build()</font> alone says so when one statement isn't enough. "
      "An <font face='Courier'>upsertQuery()</font> on SQLite needs the same columns in every row."),
    figure(seed_chunks(False), "insertInChunks(): several INSERTs, each with its own $1, $2...; one transaction holds them all."),
    c('''
const users = Array.from({ length: 10_000 }, (_, i) => ({ email: `user${i}@example.com`, status: 'new' }));

// User[]: 20 INSERTs of 500 rows
await userTable.insertQuery().values(users).insertInChunks().execute();
await DB.table('tags').insertQuery().values(tags).insertInChunks(1000).execute();

userTable.insertQuery().values(users.slice(0, 3)).insertInChunks(2).build();
// [ { sql: 'INSERT INTO users (email, status) VALUES ($1, $2), ($3, $4) RETURNING *', params: [...] },
//   { sql: 'INSERT INTO users (email, status) VALUES ($1, $2) RETURNING *',            params: [...] } ]

await DB.transaction(async () => {
  // joins this transaction: a failure in the update below undoes the orders too
  await orderTable.insertQuery().values(orders).insertInChunks().execute();
  await stockTable.updateQuery().set(...).where(...).execute();
});
'''),
    p("<b>Update and delete.</b> <font face='Courier'>updateQuery()</font> and <font face='Courier'>deleteQuery()</font> take the same conditions as a SELECT: "
      "<font face='Courier'>where(column, value)</font>, <font face='Courier'>where(column, operator, value)</font>, <font face='Courier'>whereIn()</font>, <font face='Courier'>whereNull()</font> and "
      "<font face='Courier'>whereNotNull()</font>. <font face='Courier'>set()</font> takes one column and its value, or an object of columns."),
    c('''
await orderTable.updateQuery().set('status', 'paid').where('id', 3).execute();
// UPDATE orders SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING orders.*

await orderTable.updateQuery()
  .set({ status: 'shipped', price: 12 })
  .where('status', 'paid')
  .whereIn('userId', [1, 2])
  .execute();                              // Order[], the updated rows
// UPDATE orders SET status = $4, price = $5, updated_at = NOW()
//   WHERE status = $1 AND user_id IN ($2, $3) RETURNING orders.*

await orderTable.deleteQuery().where('status', 'cancelled').execute();   // the number deleted
// DELETE FROM orders WHERE status = $1
await orderTable.deleteQuery().where('price', '<', 1).whereNull('userId').execute();
// DELETE FROM orders WHERE price < $1 AND user_id IS NULL
'''),
    p("An update or a delete without a condition would change every row of the table, so <font face='Courier'>build()</font> and "
      "<font face='Courier'>execute()</font> throw instead. Call <font face='Courier'>all()</font> when that is what you mean. An empty "
      "<font face='Courier'>whereIn('id', [])</font> counts as a condition: it matches no row (<font face='Courier'>WHERE FALSE</font>)."),
    c('''
await sessionTable.deleteQuery().execute();
// Error: LakesORM: deleteQuery() without where() would change every row of sessions;
//        call all() if that is meant

await sessionTable.deleteQuery().all().execute();
// DELETE FROM sessions
'''),
    p("<b>Upsert: upsertQuery().</b> Without <font face='Courier'>doUpdateSet()</font>, every inserted column but <font face='Courier'>id</font> is updated; when nothing is left to update, it is <font face='Courier'>ON CONFLICT (...) DO NOTHING</font>."),
    c('''
// insert, or update the row that has the same email
const users = await userTable.upsertQuery()
  .values([{ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' }])
  .conflictOn('email')                  // needs a UNIQUE constraint on email
  .doUpdateSet('firstName', 'lastName')
  .execute();                           // User[]
// INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3)
//   ON CONFLICT (email) DO UPDATE SET first_name = EXCLUDED.first_name,
//   last_name = EXCLUDED.last_name, updated_at = NOW() RETURNING *
'''),
    figure(upsert_flow()),
    p("<b>Insert the rows of another query: insertUsingQuery().</b> <font face='Courier'>insertUsingQuery()</font> is the builder <font face='Courier'>insertUsing()</font> runs: "
      "<font face='Courier'>columns()</font> lists the columns the selected values go into, in order, <font face='Courier'>from()</font> takes the query, and "
      "<font face='Courier'>values()</font> sets the same constants on every row. <font face='Courier'>insertUsing()</font> also checks the selected types at compile "
      "time; prefer it in application code."),
    c('''
// a welcome order for every user without one yet
const created = await orderTable.insertUsingQuery()
  .columns(['userId'])
  .from(userTable.leftJoin(orderTable, 'id', 'userId').whereNull('orders.id').select('users.id'))
  .values({ quantity: 1, price: 0, status: 'welcome' })
  .execute();                              // Order[]
// INSERT INTO orders (user_id, quantity, price, status)
//   SELECT source.*, $1, $2, $3 FROM (
//     SELECT users.id FROM users LEFT JOIN orders ON users.id = orders.user_id
//     WHERE orders.id IS NULL
//   ) AS source RETURNING *
'''),
    p("<b>Any query.</b>"),
    c('''
// the SELECT, or the UPDATE / DELETE it would send
const select = userTable.where('email', 'john@doe.com').select('id', 'email').build();
// SELECT id, email FROM users WHERE email = $1
const rows = await userTable.where('email', 'john@doe.com').select('id', 'email').execute();
orderTable.where('status', 'pending').buildUpdate({ status: 'paid' });
// UPDATE orders SET status = $2, updated_at = NOW() WHERE status = $1 RETURNING orders.*
orderTable.where('status', 'cancelled').buildDelete();
// DELETE FROM orders WHERE status = $1
'''),
    ref_table(["Builder", "execute() returns"], [
        ["createQuery()", "The new row, or null."],
        ["insertQuery(), updateQuery(), upsertQuery(), insertUsingQuery()", "The rows written."],
        ["deleteQuery()", "The number of rows deleted."],
        ["createTable(), alterTable(), dropTable()", "null."],
        ["where(), query(), selectQuery(), selectWithQuery(), selectJoinQuery(), join()...", "The rows, with <font face='Courier'>execute()</font> or <font face='Courier'>get()</font> (the same); <font face='Courier'>first()</font> gives the first one, or null."],
    ], [0.45, 0.55], mono=(0,)),
    bullets([
        "<font face='Courier'>insertQuery()</font> and <font face='Courier'>upsertQuery()</font> write every column any row sets; a row that leaves one out gets the column's <font face='Courier'>DEFAULT</font>. An attribute set to <font face='Courier'>undefined</font> is left out.",
        "In an upsert, give every row the same columns: on conflict, a column a row left out is updated to its default.",
        "<font face='Courier'>updateQuery()</font> and <font face='Courier'>deleteQuery()</font> refuse to run without a condition; <font face='Courier'>all()</font> allows it.",
        "<font face='Courier'>createQuery()</font> with no values sends <font face='Courier'>INSERT INTO table DEFAULT VALUES</font>.",
        "<font face='Courier'>insertInChunks()</font> with rows that fit in one INSERT sends that one statement, with no transaction of its own; "
        "a size that isn't a whole number of 1 or more is a <font face='Courier'>LakesError</font> at once.",
    ]),

    h("14. TransactionBuilder"),
    flow([('builder', 'Query builder', 'createQuery()...build()'), ('sql', 'SQL & params', 'c.query(sql, params)'), ('tx', 'TransactionBuilder', 'BEGIN ... COMMIT'), ('db', 'Database', 'one connection')], '{ success, message }, or the error after ROLLBACK'),
    p("<font face='Courier'>TransactionBuilder</font> queues operations, each receiving the transaction's "
      "connection, and runs them all with <font face='Courier'>commit()</font>. Each query is built with "
      "<font face='Courier'>.build()</font> and sent with <font face='Courier'>c.query(sql, params)</font>. To call models directly "
      "inside a transaction, use <font face='Courier'>DB.transaction()</font> (section 17)."),
    c('''
import { TransactionBuilder } from 'lakesorm';

const tx = new TransactionBuilder();
await tx.begin();                       // commit() takes the connection

tx.addOperation(async (c) => {
  const q = userTable.createQuery()
    .values({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' })
    .build();
  // INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING *
  await c.query(q.sql, q.params);
});

tx.addOperation(async (c) => {
  const q = orderTable.insertQuery()
    .values([
      { userId: 1, quantity: 2, price: 200, status: 'pending' },
      { userId: 1, quantity: 5, price: 600, status: 'pending' },
    ])
    .build();
  await c.query(q.sql, q.params);
});

const result = await tx.commit();
// BEGIN, each operation in order, COMMIT
// result: { success: true, message: 'Transaction completed.' }
'''),
    figure(txbuilder_queue(), "commit() runs the queue on one connection; a savePoint() keeps the work before it."),
    p("<font face='Courier'>savePoint()</font> marks a point between the queued operations. If an operation after it fails, "
      "only what ran after the last point reached is undone, what ran before it is committed, and "
      "<font face='Courier'>commit()</font> still throws the error:"),
    c('''// savePoint(): if an operation after it fails, the work before it is still committed
const tx2 = new TransactionBuilder();
await tx2.begin();
tx2.addOperation(async (c) => {
    await c.query('INSERT INTO users (email) VALUES ($1)', ['jane@doe.com']);
  })
  .savePoint()
  .addOperation(async (c) => {
    await c.query('INSERT INTO audit (event) VALUES ($1)', ['signup']);
  });

// build(): prints the SQL commit() would send, line by line, without running anything
await tx2.build();
// BEGIN
// INSERT INTO users (email) VALUES ($1) -- params: ["jane@doe.com"]
// SAVEPOINT lakes_savepoint_1
// INSERT INTO audit (event) VALUES ($1) -- params: ["signup"]
// COMMIT

try {
  await tx2.commit();
} catch (error) {
  // the audit insert failed: ROLLBACK TO SAVEPOINT lakes_savepoint_1, then COMMIT
  // Jane is saved, the error is still thrown
}
'''),
    p("Inside <font face='Courier'>addOperation()</font>, every query goes through <font face='Courier'>c.query(sql, params)</font>: the SQL of a query builder's <font face='Courier'>build()</font>, or SQL written by hand. Any other query (a model call such as <font face='Courier'>userTable.create()</font>, a builder's <font face='Courier'>execute()</font> or <font face='Courier'>get()</font>, <font face='Courier'>DB.rawQuery()</font>, <font face='Courier'>DB.transaction()</font>, <font face='Courier'>DB.beginTransaction()</font>) would run outside the transaction, so it throws, and <font face='Courier'>commit()</font> rolls back."),
    c('''tx.addOperation(async (c) => {
  // allowed: a query builder's SQL from build(), or SQL written by hand, sent with c.query()
  const q = userTable.createQuery()
    .values({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' })
    .build();
  await c.query(q.sql, q.params);
  await c.query('INSERT INTO audit (event) VALUES ($1)', ['signup']);

  // insertInChunks(): build() gives a list, send each INSERT
  for (const insert of tagTable.insertQuery().values(tags).insertInChunks().build()) {
    await c.query(insert.sql, insert.params);
  }

  // refused: these would run outside the transaction, so they throw and commit() rolls back
  await userTable.create({ firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' });
  await orderTable.where('status', 'pending').get();
  await DB.rawQuery('SELECT 1');
});
'''),
    ref_table(["Method", "What it does"], [
      ["begin()", "Starts the transaction (commit() takes the connection from the pool). Call it before <font face='Courier'>addOperation()</font>, which throws otherwise."],
      ["addOperation(fn)", "Queues <font face='Courier'>async (c) =&gt; { ... }</font>; <font face='Courier'>c</font> is the transaction's connection. Returns the builder, so calls can be chained."],
      ["savePoint()", "Marks a point between the queued operations (a SAVEPOINT). Returns the builder."],
      ["build()", "Prints the statements <font face='Courier'>commit()</font> would send, one per line from BEGIN to COMMIT, with each statement's params after <font face='Courier'>-- params:</font>, without running anything. Returns the same lines as one string. Await it."],
      ["commit()", "Sends BEGIN, runs the operations one after another, then COMMIT. If one throws: ROLLBACK (or, after a <font face='Courier'>savePoint()</font>, ROLLBACK TO the last point reached and COMMIT), the error is thrown again, and the connection goes back to the pool."],
    ], [0.24, 0.76], mono=(0,)),
    bullets([
      "Operations only queue work: nothing is sent before <font face='Courier'>commit()</font>, so a value returned by one "
      "operation is not available while you build the next. Choose ids up front (for example with "
      "<font face='Courier'>uuidv7()</font>, section 22) when a later row needs them.",
"<font face='Courier'>build()</font> runs each operation against a stand-in connection that records its queries and returns no rows, so nothing reaches the database and the queue stays ready for <font face='Courier'>commit()</font>. An operation that uses a returned row (<font face='Courier'>rows[0].id</font>) sees no row there; if it throws, <font face='Courier'>build()</font> throws and names the operation.",
      "Rows returned by <font face='Courier'>c.query()</font> are raw: snake_case keys, and encrypted columns and ids are not decrypted.",
      "Only <font face='Courier'>c.query()</font> reaches the transaction: other ORM queries inside an operation throw (see above). "
      "To use models directly, use <font face='Courier'>DB.transaction()</font>.",
      "<font face='Courier'>commit()</font> reports its progress, and <font face='Courier'>build()</font> prints its lines, through the logger (section 24).",
      "<font face='Courier'>new TransactionBuilder()</font> takes no arguments: its connection comes from the pool of DATABASE_URL, "
      "and goes back to it when <font face='Courier'>commit()</font> ends.",
    ]),


    PageBreak(),
    *part('Part 4', 'DB queries', "Queries that start from <font face='Courier'>DB</font>: tables without a model, SQL written by hand, transactions, and row locks."),
    h("15. Queries without a model: DB.table()"),
    flow([('model', 'DB.table()', "DB.table<User>('users')"), ('builder', 'Query builder', 'QueryBuilder<User>'), ('sql', 'SQL & params', 'WHERE ... = $1'), ('db', 'Database', 'LakesPool')], 'rows: camelCase keys'),
    figure(table_vs_model()),
    p("<font face='Courier'>DB.table()</font> queries a table without writing a model class: the interface-only way of "
      "section 5. It has the same queries as a model (Part 2). Pass the row's interface to type the columns and values; "
      "without one, any column name is accepted and rows are <font face='Courier'>Record&lt;string, any&gt;</font>."),
    p("<b>With an interface or without.</b> <font face='Courier'>DB.table&lt;User&gt;('users')</font> checks every column and value against <font face='Courier'>User</font>; <font face='Courier'>DB.table('logs')</font> accepts any name, "
      "for a quick query on a table you have no type for."),
    c('''
import { DB } from 'lakesorm';
import type { User } from '../database/lakes/tables/user';

const users = DB.table<User>('users');

const does = await users.where('lastName', 'Doe').orderBy('firstName').execute();
// SELECT * FROM users WHERE last_name = $1 ORDER BY first_name ASC
// params: ['Doe']

const john = await users.find(1);                        // by primary key, or null
await users.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });

// update the rows a query matches, get them back
const renamed = await users.whereNull('deletedAt')
  .where('email', 'john@doe.com')
  .update({ lastName: 'Smith' });
// UPDATE users SET last_name = $2 WHERE deleted_at IS NULL AND email = $1 RETURNING users.*
// params: ['john@doe.com', 'Smith']

// delete the rows a query matches, get how many went
const removed = await DB.table('sessions').where('expiresAt', '<', new Date()).delete();
// DELETE FROM sessions WHERE expires_at < $1

// without an interface: any column, rows are Record<string, any>
const errors = await DB.table('logs').where('level', 'error').latest().limit(50).execute();
// SELECT * FROM logs WHERE level = $1 ORDER BY created_at DESC LIMIT 50

// a model can join a table it has no model for
await orderTable.join(DB.table<User>('users'), 'userId', 'id')
  .select('orders.id', 'users.email').execute();

// error: nickname is not a column of User
users.where('nickname', 'x');
// error: id is readonly
users.where('id', 1).update({ id: 2 });
'''),
    ref_table(["Option", "Default", "What it does"], [
        ["<font face='Courier'>primaryKey</font>", "<font face='Courier'>'id'</font>",
         "The column <font face='Courier'>find()</font>, <font face='Courier'>update(id, ...)</font> and <font face='Courier'>destroy()</font> use."],
        ["<font face='Courier'>encryptedColumns</font>", "<font face='Courier'>[]</font>", "Columns stored encrypted, as on a model."],
        ["<font face='Courier'>encryptedIds</font>", "<font face='Courier'>[]</font>", "Id columns stored encrypted (needs <font face='Courier'>APP_KEY</font>)."],
        ["<font face='Courier'>hidden</font>", "<font face='Courier'>[]</font>", "Columns left out of every row (section 5); <font face='Courier'>makeVisible()</font> brings them back."],
        ["<font face='Courier'>timestamps</font>", "<font face='Courier'>false</font>",
         "Whether updates set <font face='Courier'>updated_at = NOW()</font>. Off by default, since the table may have no such "
         "column; models always set it."],
    ], [0.22, 0.13, 0.65], mono=(0, 1)),
    p("<font face='Courier'>update()</font> and <font face='Courier'>delete()</font> also work on model queries, "
      "after <font face='Courier'>where()</font> or a <font face='Courier'>join()</font>:"),
    c('''
await orderTable.where('status', 'cancelled').update({ status: 'archived' });
// UPDATE orders SET status = $2, updated_at = NOW() WHERE status = $1 RETURNING orders.*

await orderTable.where('status', 'archived').delete();
// DELETE FROM orders WHERE status = $1

await orderTable.join(userTable, 'userId', 'id').whereNotNull('users.deletedAt').delete();
// DELETE FROM orders USING users
//   WHERE orders.user_id = users.id AND users.deleted_at IS NOT NULL
'''),
    bullets([
      "<font face='Courier'>update()</font> returns the updated rows, <font face='Courier'>delete()</font> the number of rows deleted.",
      "Without <font face='Courier'>where()</font>, they update or delete every row of the table, as the SQL would.",
      "Through a join they work after <font face='Courier'>join()</font> and <font face='Courier'>crossJoin()</font>, "
      "and throw after <font face='Courier'>leftJoin()</font> / <font face='Courier'>rightJoin()</font>.",
    ]),

    h("16. Raw SQL: DB.rawQuery()"),
    flow([('sql', 'SQL & params', 'DB.rawQuery(sql, params)'), ('db', 'Database', 'LakesPool')], 'rows: camelCase keys, not decrypted'),
    figure(raw_params(), "$1, $2 ... are filled from params, in order."),
    p("SQL written by hand runs with <font face='Courier'>DB.rawQuery(sql, params?)</font>, on the same connection as every other query. "
      "Use it for what the query builders don't cover: aggregates, window functions, CTEs, views. "
      "It returns the rows, with camelCase keys:"),
    c('''
const totals = await DB.rawQuery<{ userId: number; spent: string }>(
  'SELECT user_id, SUM(price) AS spent FROM orders WHERE status = $1 GROUP BY user_id',
  ['paid'],
);
// -> [{ userId: 1, spent: '300' }, ...]

await DB.rawQuery('REFRESH MATERIALIZED VIEW monthly_totals');   // no rows: []

const email = form.email;   // a value from a user

// never: a value written into the SQL can change what it does (SQL injection)
await DB.rawQuery(`SELECT * FROM users WHERE email = '${email}'`);
// instead: the value as a parameter
await DB.rawQuery('SELECT * FROM users WHERE email = $1', [email]);
'''),
    bullets([
      "Put values in <font face='Courier'>params</font> and refer to them as <font face='Courier'>$1</font>, <font face='Courier'>$2</font>, ... in the SQL; never build the SQL string from values.",
      "The type argument only types the result; it is not checked against the SQL. PostgreSQL returns "
      "<font face='Courier'>SUM</font>, <font face='Courier'>COUNT</font> and <font face='Courier'>numeric</font> columns as strings.",
      "A statement without <font face='Courier'>RETURNING</font> gives <font face='Courier'>[]</font>. Encrypted columns come back as stored, since no model says "
      "which are encrypted.",
    ]),
    p("<b>Closing the pools.</b> The pool keeps its connections open for the next queries. "
      "<font face='Courier'>DB.disconnect()</font> ends the pools themselves, for example at the end of a test suite or before a server shuts down:"),
    c('''await DB.disconnect();   // ends every pool; a later query opens a new one
'''),

    h("17. Transactions: DB.transaction(), DB.beginTransaction()"),
    flow([('model', 'Your queries', 'models, DB.table(), DB.rawQuery()'), ('sql', 'SQL & params', 'every query of the callback'), ('tx', 'Transaction', 'BEGIN ... COMMIT / ROLLBACK'), ('db', 'Database', 'one connection')], 'what the callback returns'),
    p("<font face='Courier'>DB.transaction(async () => { ... })</font> runs its callback in one transaction and returns what the callback "
      "returns. Every query made inside it, by models, <font face='Courier'>DB.table()</font> or <font face='Courier'>DB.rawQuery()</font>, however deep the calls "
      "go, runs on the transaction's connection. When the callback finishes, the transaction is committed; when it "
      "throws, everything is rolled back and the error is thrown again."),
    c('''
import { DB } from 'lakesorm';

// a user and their first order: both are saved, or neither
const order = await DB.transaction(async () => {
  const user = await userTable.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });
  return await orderTable.create({ userId: user!.id!, quantity: 2, price: 200, status: 'pending' });
});
// BEGIN
// INSERT INTO users (first_name, last_name, email) VALUES ($1, $2, $3) RETURNING *
// INSERT INTO orders (user_id, quantity, price, status) VALUES ($1, $2, $3, $4) RETURNING *
// COMMIT
'''),
    p("An error undoes everything the callback did:"),
    c('''
try {
  await DB.transaction(async () => {
    await orderTable.where('status', 'pending').update({ status: 'paid' });
    await DB.rawQuery('UPDATE stats SET paid = paid + 1');
    throw new Error('payment refused');
  });
} catch (error) {
  // ROLLBACK ran: no order is paid and stats are unchanged
}
'''),
    p("A transaction inside another is a savepoint: if it throws, only its own queries are undone."),
    figure(tx_timeline(), "The example below, step by step: the user is saved, the audit row is not."),
    c('''
await DB.transaction(async () => {
  await userTable.create({ firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' });

  await DB.transaction(async () => {
    await DB.rawQuery('INSERT INTO audit (event) VALUES ($1)', ['signup']);
  }).catch(() => {});   // the audit row is undone, the user is still saved
});
// BEGIN
// INSERT INTO users ...
// SAVEPOINT lakes_savepoint_1
// INSERT INTO audit (event) VALUES ($1)
// ROLLBACK TO SAVEPOINT lakes_savepoint_1
// COMMIT
'''),
    bullets([
      "<b>Await every query</b> inside the callback. A query started there but still running after the callback ends "
      "throws (<font face='Courier'>a query ran after its DB.transaction() ended</font>) instead of running outside the transaction.",
      "<font face='Courier'>Promise.all</font> inside the callback works: the queries share the transaction's connection and run one after "
      "another. Run nested <font face='Courier'>DB.transaction()</font> calls one at a time.",
      "A transaction holds one connection from the pool until it ends, so keep slow work (HTTP calls, file uploads) "
      "outside the callback.",
    ]),

    p("<b>Transactions by hand.</b> When a callback doesn't fit, start and end the transaction yourself with "
      "<font face='Courier'>DB.beginTransaction()</font>, <font face='Courier'>DB.commit()</font> and <font face='Courier'>DB.rollBack()</font>:"),
    c('''import { DB } from 'lakesorm';

await DB.beginTransaction();
try {
  const user = await userTable.create({ firstName: 'John', lastName: 'Doe', email: 'john@doe.com' });
  await orderTable.create({ userId: user!.id!, quantity: 2, price: 200, status: 'pending' });
  await DB.commit();
} catch (error) {
  await DB.rollBack();
  throw error;
}
// BEGIN, INSERT users, INSERT orders, COMMIT (or ROLLBACK)
'''),
    ref_table(["Call", "SQL"], [
      ['DB.beginTransaction()', 'BEGIN; inside an open transaction, SAVEPOINT (a nested level)'],
      ['DB.commit()', 'COMMIT, or RELEASE the savepoint of the innermost level'],
      ['DB.rollBack()', 'ROLLBACK, or undo only the innermost level'],
      ['DB.savePoint()', "SAVEPOINT; returns its name, e.g. 'lakes_savepoint_1'"],
      ['DB.rollBack(point)', 'ROLLBACK TO that savepoint; the transaction stays open'],
    ], [0.3, 0.7], mono=(0,)),
    c('''// a savepoint: undo part of the work and keep the rest
await DB.beginTransaction();
await userTable.create({ firstName: 'Jane', lastName: 'Doe', email: 'jane@doe.com' });

const point = await DB.savePoint();               // SAVEPOINT lakes_savepoint_1
try {
  await DB.rawQuery('INSERT INTO audit (event) VALUES ($1)', ['signup']);
} catch {
  await DB.rollBack(point);                       // ROLLBACK TO SAVEPOINT lakes_savepoint_1
}
await DB.commit();                                // the user is saved either way

// nested: a second beginTransaction() opens a level that the next commit() / rollBack() ends
await DB.beginTransaction();                      // BEGIN
await DB.beginTransaction();                      // SAVEPOINT lakes_savepoint_1
await DB.rawQuery('DELETE FROM sessions');
await DB.rollBack();                              // ROLLBACK TO SAVEPOINT ...: only the delete is undone
await DB.commit();                                // COMMIT
'''),
    figure(nesting_levels()),
    bullets([
      "Every query made after <font face='Courier'>DB.beginTransaction()</font> by the code that called it (models, <font face='Courier'>DB.table()</font>, <font face='Courier'>DB.rawQuery()</font>, however deep the calls go) runs in the transaction. Other requests served at the same time are not affected.",
      "Promises started afterwards by that code, such as the branches of a <font face='Courier'>Promise.all</font>, share it: call <font face='Courier'>DB.beginTransaction()</font> in the code path that owns the transaction; for concurrent work prefer <font face='Courier'>DB.transaction()</font>.",
      "The connection stays out of the pool until the transaction ends: make sure every path reaches <font face='Courier'>DB.commit()</font> or <font face='Courier'>DB.rollBack()</font> (use <font face='Courier'>try</font>/<font face='Courier'>catch</font> as above). When that is hard, prefer <font face='Courier'>DB.transaction()</font>, which always ends it.",
      "<font face='Courier'>DB.commit()</font>, <font face='Courier'>DB.rollBack()</font> and <font face='Courier'>DB.savePoint()</font> throw when no transaction is open.",
      "Inside a <font face='Courier'>DB.transaction()</font> callback, <font face='Courier'>DB.beginTransaction()</font> opens a level and <font face='Courier'>DB.savePoint()</font> works, but <font face='Courier'>DB.commit()</font> cannot end the callback's own transaction (it throws): the callback commits when it returns. A <font face='Courier'>DB.transaction()</font> after <font face='Courier'>DB.beginTransaction()</font> is a savepoint of it.",
    ]),


    h("18. Row locks: lockForUpdate(), sharedLock()"),
    p("Inside a transaction, a SELECT can lock the rows it reads until the transaction ends. "
      "<font face='Courier'>lockForUpdate()</font> adds <font face='Courier'>FOR UPDATE</font>: no other transaction can change, delete or lock "
      "those rows meanwhile, and one that tries waits for the COMMIT, then sees the new values. Use it to read a row, then "
      "write from what you read: taking stock, moving a balance, claiming a job."),
    c('''
await DB.transaction(async () => {
  const item = await stockTable.where('sku', 'A1').lockForUpdate().first();
  if (item!.quantity < 1) throw new LakesError('out of stock');
  await stockTable.where('sku', 'A1').update({ quantity: item!.quantity - 1 });
});
// BEGIN
// SELECT * FROM stocks WHERE sku = $1 LIMIT 1 FOR UPDATE
// UPDATE stocks SET quantity = $2 WHERE sku = $1 RETURNING stocks.*
// COMMIT
'''),
    figure(lock_lanes(), "Two requests sell the same item at once: B's SELECT waits for A's COMMIT, then reads 4, not 5, so no sale is lost."),
    p("<font face='Courier'>sharedLock()</font> adds <font face='Courier'>FOR SHARE</font>: others can still read the rows and share-lock them "
      "too, but nobody can change or delete them until you commit. Use it for rows a write depends on, such as the order a new line belongs to:"),
    c('''
await DB.transaction(async () => {
  const order = await orderTable.where('id', orderId).sharedLock().firstOrFail();
  if (order.status !== 'open') throw new LakesError('the order is closed');
  await orderItemTable.create({ orderId, sku: 'A1', quantity: 2 });   // the order can't close meanwhile
});
'''),
    ref_table(["Option", "SQL", "What it does"], [
      ["lockForUpdate()", "FOR UPDATE", "no other transaction changes, deletes or locks the rows"],
      ["sharedLock()", "FOR SHARE", "others read and share-lock them; nobody changes them"],
      ["{ noWait: true }", "NOWAIT", "fails at once (a QueryError) when another transaction holds a row"],
      ["{ skipLocked: true }", "SKIP LOCKED", "leaves out the rows another transaction holds"],
      ["{ of: ['orders'] }", "OF orders", "with joins: the tables whose rows are locked"],
      ["{ related: true }", "", "with() / selectWithQuery(): the relations' rows are locked too"],
    ], [0.27, 0.2, 0.53], mono=(0, 1)),
    p("<b>A job queue.</b> Each worker claims rows no other worker holds, without waiting:"),
    c('''
await DB.transaction(async () => {
  const jobs = await jobTable.where('status', 'pending').orderBy('id').limit(10)
    .lockForUpdate({ skipLocked: true }).get();
  // SELECT * FROM jobs WHERE status = $1 ORDER BY id ASC LIMIT 10 FOR UPDATE SKIP LOCKED
  for (const job of jobs) await jobTable.where('id', job.id).update({ status: 'running' });
});
'''),
    p("<b>Joins and relations.</b> With joins, only the query's own table is locked unless <font face='Courier'>of</font> names the tables "
      "(PostgreSQL refuses to lock the empty side of a LEFT JOIN). On <font face='Courier'>with()</font>, the lock covers the parent rows; "
      "<font face='Courier'>{ related: true }</font> locks each relation's rows too, in its own query:"),
    c('''
await DB.transaction(async () => {
  const user = await userTable.with(orderTable.user()).where('id', 1)
    .lockForUpdate({ related: true }).first();
  // SELECT * FROM users WHERE id = $1 LIMIT 1 FOR UPDATE
  // SELECT * FROM orders WHERE user_id IN ($1) FOR UPDATE

  const rows = await orderTable.join(userTable, 'userId', 'id')
    .lockForUpdate({ of: ['orders', 'users'] }).get();
  // ... INNER JOIN users ON orders.user_id = users.id FOR UPDATE OF orders, users
});
'''),
    bullets([
      "<b>Only inside a transaction</b> (<font face='Courier'>DB.transaction()</font>, after <font face='Courier'>DB.beginTransaction()</font>, a seed or a migration). "
      "Elsewhere the lock would end with the query, so the call is a <font face='Courier'>LakesError</font> before anything is sent. "
      "<font face='Courier'>build()</font> works anywhere, so a <font face='Courier'>TransactionBuilder</font> operation can send the SQL with <font face='Courier'>c.query()</font>.",
      "A locked read runs on the write database, in the transaction's connection, never on a read replica.",
      "Not with <font face='Courier'>groupBy()</font> or aggregates (<font face='Courier'>selectCount()</font>, <font face='Courier'>selectSum()</font>...): a lock is on rows. "
      "<font face='Courier'>noWait</font> and <font face='Courier'>skipLocked</font> don't go together.",
      "<font face='Courier'>count()</font> and <font face='Courier'>exists()</font> lock the matched rows in a subquery and count them outside it; "
      "<font face='Courier'>paginate()</font> with a locked query therefore locks every matched row, then reads its page.",
      "<b>SQLite</b> adds nothing to the SQL: a transaction already holds the whole database for writing from its BEGIN, which is more than both locks. "
      "No other writer can hold a row, so <font face='Courier'>skipLocked</font> leaves none out and <font face='Courier'>noWait</font> never waits.",
      "Keep locking transactions short: the rows stay locked, and the others wait, until COMMIT or ROLLBACK.",
    ]),


    PageBreak(),
    *part('Part 5', 'Aliases', "Give a selected column another name in the rows, and compute counts, sums and averages under a name: "
          "in model queries and in builder queries."),
    h("19. Aliases in model queries"),
    flow([('model', 'Model', "orderTable.select('userId')"), ('builder', 'Query builder', ".selectSum('total', 'revenue')"), ('sql', 'SQL & params', 'SUM(total) AS revenue'), ('db', 'Database', 'LakesPool')], 'rows with the aliases as keys, typed'),
    p("An alias is the name a selected column gets in the rows. Write it after the column with <font face='Courier'>as</font>: "
      "<font face='Courier'>select('users.email as contact')</font> sends <font face='Courier'>users.email AS contact</font>, and each row has a <font face='Courier'>contact</font> key. "
      "Write the alias in camelCase: it goes into the SQL in snake_case and comes back in camelCase, like any column."),
    figure(alias_anatomy(), "From the alias you write to the key of the row."),
    p("<b>Column aliases.</b> On a model, <font face='Courier'>select()</font> takes aliases like it takes columns. On a join, an alias keeps two columns "
      "with the same name apart, such as both tables' <font face='Courier'>id</font>."),
    c('''
// rename a column
const contacts = await userTable.select('id', 'email as contact').get();
// SELECT id, email AS contact FROM users
// rows: [{ id: 1, contact: 'john@doe.com' }]

// on a join: two ids in one row
const rows = await orderTable.join(userTable, 'userId', 'id')
  .select('orders.id', 'users.id as buyerId', 'users.email as contact')
  .get();
// SELECT orders.id, users.id AS buyer_id, users.email AS contact
//   FROM orders INNER JOIN users ON orders.user_id = users.id
// rows: [{ id: 1, buyerId: 7, contact: 'john@doe.com' }]

rows[0].contact;   // string: an alias has the type of the column it reads
'''),
    p("<b>Aggregates.</b> <font face='Courier'>selectCount()</font>, <font face='Courier'>selectSum()</font>, <font face='Courier'>selectAvg()</font>, <font face='Courier'>selectMin()</font> and <font face='Courier'>selectMax()</font> "
      "add a column computed over the rows, always under an alias. <font face='Courier'>groupBy()</font> computes it for each group instead of the whole table, "
      "and <font face='Courier'>orderBy()</font> can sort on the alias."),
    figure(group_by_diagram(), "GROUP BY turns the matching rows into one row per group, with the aggregates of each."),
    c('''
// each user's paid orders: their number, the total and the last one
const perUser = await orderTable.select('userId')
  .selectCount('orders')
  .selectSum('total', 'revenue')
  .selectMax('createdAt', 'lastOrder')
  .where('status', 'paid')
  .groupBy('userId')
  .orderBy('revenue', 'DESC')
  .get();
// SELECT user_id, COUNT(*) AS orders, SUM(total) AS revenue, MAX(created_at) AS last_order
//   FROM orders WHERE status = $1 GROUP BY user_id ORDER BY revenue DESC
// params: ['paid']
// rows: [{ userId: 7, orders: 3, revenue: 250.5, lastOrder: Date }]

// over the whole table: no groupBy(), one row
const totals = await orderTable.query().selectCount('orders').selectAvg('total', 'averageTotal').first();
// SELECT COUNT(*) AS orders, AVG(total) AS average_total FROM orders LIMIT 1
// { orders: 31, averageTotal: 96.8 }

// a grouped query pages by group: count() gives the number of groups
const byUser = orderTable.select('userId').selectSum('total', 'revenue').groupBy('userId');
const page = await orderTable.paginate(15, 1, byUser);
// SELECT COUNT(*) FROM (SELECT 1 FROM orders GROUP BY user_id) AS lakes_groups

// the same on a table without a model
const levels = await DB.table<{ level: string }>('logs').query()
  .select('level').selectCount('entries').groupBy('level').get();
// [{ level: 'error', entries: 12 }, { level: 'info', entries: 340 }]
'''),
    ref_table(["Method", "SQL", "Value in the row"], [
        ["select('column as alias')", "<font face='Courier'>column AS alias</font>", "the column's type"],
        ["selectCount(alias)<br/>selectCount(column, alias)", "<font face='Courier'>COUNT(*) AS alias</font>, or <font face='Courier'>COUNT(column) AS alias</font> (rows where the column is not null)", "<font face='Courier'>number</font>"],
        ["selectSum(column, alias)", "<font face='Courier'>SUM(column) AS alias</font>", "<font face='Courier'>number</font>, or <font face='Courier'>null</font> when no row has a value"],
        ["selectAvg(column, alias)", "<font face='Courier'>AVG(column) AS alias</font>", "<font face='Courier'>number</font>, or <font face='Courier'>null</font> when no row has a value"],
        ["selectMin(column, alias)", "<font face='Courier'>MIN(column) AS alias</font>", "the column's type, or <font face='Courier'>null</font>"],
        ["selectMax(column, alias)", "<font face='Courier'>MAX(column) AS alias</font>", "the column's type, or <font face='Courier'>null</font>"],
        ["groupBy(...columns)", "<font face='Courier'>GROUP BY columns</font>", "one row for each group"],
    ], [0.30, 0.40, 0.30], mono=(0,)),
    bullets([
        "<b>Typed:</b> the rows' type has the aliases: <font face='Courier'>rows[0].contact</font> is a <font face='Courier'>string</font>, <font face='Courier'>rows[0].revenue</font> a <font face='Courier'>number | null</font>. "
        "A misspelt column, or <font face='Courier'>orderBy()</font> on an alias the query doesn't have, is a compile error.",
        "<b>Numbers:</b> PostgreSQL sends COUNT, SUM and AVG as text (they can be larger than a JavaScript number); LakesORM turns them into numbers. SQLite sends numbers. "
        "A sum of <font face='Courier'>NUMERIC</font> money beyond about 15 digits loses precision: use <font face='Courier'>DB.rawQuery()</font> to keep the text.",
        "<b>Grouping:</b> with <font face='Courier'>groupBy()</font>, select only the grouped columns and aggregates: PostgreSQL refuses other columns.",
        "<b>Checked:</b> the column and the alias are checked at run time too: letters, digits and _ only. <font face='Courier'>*</font> can't have an alias.",
        "<b>Encryption:</b> an alias of an encrypted column or id is decrypted like the column. An alias can't be named after an encrypted column, "
        "and only <font face='Courier'>selectCount()</font> works on an encrypted column: the database only sees its encrypted value.",
    ]),

    h("20. Aliases in builder queries"),
    flow([('builder', 'Query builder', "orderTable.selectQuery()..."), ('sql', 'SQL & params', 'build()'), ('db', 'Database', 'execute()')], 'rows with the aliases as keys, typed'),
    p("The builders of <font face='Courier'>selectQuery()</font> and <font face='Courier'>selectJoinQuery()</font> take the same aliases and aggregates. Build the query once, "
      "look at its SQL with <font face='Courier'>build()</font>, and run it with <font face='Courier'>execute()</font> (or <font face='Courier'>get()</font>) when you need the rows."),
    c('''
const revenue = orderTable.selectQuery()
  .select('userId')
  .selectSum('total', 'revenue')
  .where('status', 'paid')
  .groupBy('userId');

revenue.build();
// { sql: 'SELECT user_id, SUM(total) AS revenue FROM orders WHERE status = $1 GROUP BY user_id',
//   params: ['paid'] }

const rows = await revenue.execute();
// [{ userId: 7, revenue: 250.5 }, { userId: 9, revenue: 100 }]
'''),
    p("<b>Join builders.</b> On <font face='Courier'>selectJoinQuery()</font>, aliases keep the columns of both tables apart, and the aggregates can group on a column "
      "of the joined table."),
    c('''
const buyers = orderTable.selectJoinQuery()
  .join(userTable, 'userId', 'id')
  .select('users.email as contact')
  .selectCount('orders')
  .groupBy('users.email');

buyers.build().sql;
// SELECT users.email AS contact, COUNT(*) AS orders
//   FROM orders INNER JOIN users ON orders.user_id = users.id GROUP BY users.email
await buyers.get();   // [{ contact: 'john@doe.com', orders: 3 }]
'''),
    figure(alias_paths(), "execute() reads the rows back for you; SQL from build() sent with c.query() gives the driver's raw rows."),
    p("<b>In a TransactionBuilder.</b> An operation runs SQL with <font face='Courier'>c.query(sql, params)</font>, so the rows are the driver's: the alias "
      "in snake_case, and COUNT, SUM and AVG as text. Turn them into numbers there if you need them."),
    c('''
const tx = new TransactionBuilder();
await tx.begin();

tx.addOperation(async (c) => {
  const { sql, params } = revenue.build();
  const { rows } = await c.query(sql, params);
  // rows: [{ user_id: 7, revenue: '250.50' }]
  const total = rows.reduce((sum, row) => sum + Number(row.revenue), 0);
  await c.query('INSERT INTO reports (revenue) VALUES ($1)', [total]);
});

await tx.commit();
'''),
    bullets([
        "<b>Where they work:</b> <font face='Courier'>selectQuery()</font>, <font face='Courier'>selectJoinQuery()</font>, <font face='Courier'>query()</font> and <font face='Courier'>DB.table()</font> queries. "
        "The eager-loading builder (<font face='Courier'>selectWithQuery()</font>) doesn't take aliases.",
        "<b>Not available:</b> <font face='Courier'>HAVING</font> (a filter on the groups) and expressions such as <font face='Courier'>price * quantity</font>: write those with <font face='Courier'>DB.rawQuery()</font>.",
        "<b>build() never runs anything:</b> it gives the SQL with the aliases and the params, so you can log it or test it.",
    ]),

    *part('Part 6', 'Tools', 'Encryption of columns and ids, password hashing, the UUID generators, the errors LakesORM throws, and where its messages go.'),
    h("21. Encryption and password hashing"),
    flow([('model', 'Model', 'create({ telephone })'), ('crypt', 'Encrypt', 'AES-256 with APP_KEY'), ('sql', 'SQL & params', 'encrypted values'), ('db', 'Database', 'stored encrypted')], 'decrypted when read through the model'),
    p("Encryption is set per model. Two lists decide what is stored encrypted: <font face='Courier'>encryptedColumns</font> for "
      "data, and <font face='Courier'>encryptedIds</font> for ids and the foreign keys that point at them. Your code always "
      "reads and writes plain values: the ORM encrypts on insert and update and decrypts the rows it returns."),
    figure(envelope_diagram(), "Columns get a random IV, so they can't be searched; ids are deterministic, so lookups and joins still work."),
    p("<b>The key.</b> <font face='Courier'>APP_KEY</font> in <font face='Courier'>.env</font> is optional: 32 random bytes, base64-encoded."),
    c('''
bun run lakes key -g     # writes APP_KEY="..." in .env

# or make one yourself
openssl rand -base64 32
''', lang='sh'),
    bullets([
      "There is no built-in key: without <font face='Courier'>APP_KEY</font>, writing or reading an encrypted column or id throws a "
      "<font face='Courier'>ConfigurationError</font>. A project without encrypted columns or ids does not need it.",
      "A key that is not 32 base64-encoded bytes throws. Keep it secret and keep a backup: data encrypted with a lost key cannot be read.",
    ]),
    p("<b>Encrypted columns.</b> List the columns in <font face='Courier'>encryptedColumns</font>. They are stored as "
      "<font face='Courier'>TEXT</font>, since the ciphertext is longer than the value."),
    c('''
// src/database/lakes/tables/user.ts
export interface User {
  readonly id?: number;
  firstName: string;
  lastName: string;
  email: string;
  telephone?: string | null;   // stored encrypted: a TEXT column
  // ...
}

export class UserTable extends BaseModel<User> {
  protected override encryptedColumns: ColumnNames<User>[] = ['telephone'];
  // ...
}

// migration: .addColumn('telephone', 'TEXT')

await userTable.create({
  firstName: 'John', lastName: 'Doe', email: 'john@doe.com', telephone: '+243 81 000 0000',
});
// INSERT INTO users (first_name, last_name, email, telephone) VALUES ($1, $2, $3, $4) RETURNING *
// $4 is the ciphertext, never the phone number

const john = await userTable.where('id', 1).first();
// john.telephone === '+243 81 000 0000': decrypted when read

await userTable.where('id', 1).update({ telephone: '+243 99 000 0000' });   // encrypted again
'''),
    bullets([
      "Each value is encrypted with AES-256-CBC and a random IV, then signed with HMAC-SHA256, so a value changed in the "
      "database is detected instead of read.",
      "Because the IV is random, the same value gives a different ciphertext every time. So you <b>cannot search</b> an "
      "encrypted column: <font face='Courier'>where('telephone', '+243...')</font> throws, and ordering by it is meaningless. "
      "Find rows by another column.",
      "An encrypted column takes a string: a number, a <font face='Courier'>Date</font> or an object throws.",
      "<font face='Courier'>null</font> and empty strings are stored as they are.",
    ]),
    p("<b>Encrypted ids.</b> List the id, and every foreign key that holds an encrypted id, in "
      "<font face='Courier'>encryptedIds</font>. These columns are <font face='Courier'>TEXT</font>; the ORM generates a UUID for each new row."),
    c('''
export interface Customer { readonly id?: string; name: string }
export interface Invoice { readonly id?: string; customerId: string; total: number }

export class CustomerTable extends BaseModel<Customer> {
  protected override encryptedIds: ColumnNames<Customer>[] = ['id'];
  // ...
}
export class InvoiceTable extends BaseModel<Invoice> {
  protected override encryptedIds: ColumnNames<Invoice>[] = ['id', 'customerId'];
  // ...
}

// migrations
// .addColumn('id', 'TEXT', { primaryKey: true })
// .addColumn('customerId', 'TEXT', { foreignKey: { table: 'customer', column: 'id' } })

const customer = await customerTable.create({ name: 'Acme' });   // customer.id: a plain UUID
await invoiceTable.create({ customerId: customer!.id!, total: 200 });

await customerTable.where('id', customer!.id!).first();
// SELECT * FROM customers WHERE id = $1          $1: the encrypted id
await invoiceTable.whereIn('customerId', [customer!.id!]).execute();
// SELECT * FROM invoices WHERE customer_id IN ($1)

customerTable.where('id', '>', customer!.id!);
// throws: an encrypted id only supports =, != and whereIn
'''),
    bullets([
      "Ids are encrypted deterministically: the same id always gives the same ciphertext. That is what keeps "
      "<font face='Courier'>where</font>, joins and foreign keys working. Someone reading the database sees which rows share an id, but not the id.",
      "Only <font face='Courier'>=</font>, <font face='Courier'>!=</font> and <font face='Courier'>whereIn</font> work on an encrypted id; order by "
      "<font face='Courier'>createdAt</font> instead.",
      "<font face='Courier'>APP_KEY</font> cannot be changed later without re-encrypting every id and every foreign key that holds one.",
      "It is meant for new tables: a table with numeric ids cannot simply be switched.",
      "Do not list a column in both <font face='Courier'>encryptedIds</font> and <font face='Courier'>encryptedColumns</font>.",
    ]),
    ref_table(["Read with", "Decrypted?"], [
      ["find, first, get, paginate, create, update on the model", "Yes"],
      ["DB.table() with <font face='Courier'>encryptedColumns</font> / <font face='Courier'>encryptedIds</font> options", "Yes"],
      ["DB.rawQuery(), c.query() in a TransactionBuilder", "No: the stored ciphertext is returned"],
    ], [0.62, 0.38], mono=(0,)),

    p("<b>Hashing passwords.</b> A password is never encrypted: it is hashed, one way, so nobody can read it back, "
      "not even with <font face='Courier'>APP_KEY</font>. <font face='Courier'>LakesCrypto.hash()</font> makes the hash to save; "
      "<font face='Courier'>LakesCrypto.checkHash()</font> tells whether a text matches it."),
    flow([('model', 'Password', "'s3cret pass'"), ('crypt', 'LakesCrypto.hash()', 'argon2id + random salt'),
          ('db', 'password_hash', '$argon2id$v=19$m=65536...')],
         'login: LakesCrypto.checkHash(password, user.passwordHash) gives true or false'),
    c('''
import { LakesCrypto } from 'lakesorm';

export interface User {
  readonly id?: number;
  email: string;
  passwordHash: string;   // VARCHAR(255): an argon2id hash is about 100 characters
}

export class UserTable extends BaseModel<User> {
  protected override hidden: ColumnNames<User>[] = ['passwordHash'];   // never in a row
  // ...
}

// sign-up: save the hash, never the password
const passwordHash = await LakesCrypto.hash(password);
await userTable.create({ email, passwordHash });

// login: find the row by email, then check the password against its hash
const user = await userTable.where('email', email).makeVisible('passwordHash').first();
if (!user || !await LakesCrypto.checkHash(password, user.passwordHash)) {
  throw new Error('wrong email or password');
}

// other settings: kept in the hash, so checkHash() needs none
await LakesCrypto.hash(password, { algorithm: 'bcrypt', cost: 12 });
await LakesCrypto.hash(password, { memoryCost: 65536, timeCost: 3 });   // argon2
'''),
    bullets([
      "Each hash has a random salt: the same password gives a different hash every time, so the column can't be searched. "
      "Find the row by another column and check the password against its hash.",
      "<font face='Courier'>checkHash()</font> takes the same time whether the password is right or wrong.",
      "<font face='Courier'>checkHash()</font> is <font face='Courier'>false</font> for an empty password or no saved hash "
      "(<font face='Courier'>null</font>, <font face='Courier'>undefined</font>, <font face='Courier'>''</font>). A saved value that "
      "isn't a hash, such as a password stored as plain text, throws a <font face='Courier'>LakesError</font>.",
      "<font face='Courier'>hash()</font> throws for an empty text, a value that isn't a string, or bad options; the text is never put in the message.",
      "Hashing doesn't use <font face='Courier'>APP_KEY</font>: changing the key never breaks saved passwords. Don't list a hash in "
      "<font face='Courier'>encryptedColumns</font>.",
    ]),
    ref_table(["Option (HashOptions)", "What it sets", "Default"], [
      ["algorithm", "argon2id, argon2i, argon2d, bcrypt", "argon2id"],
      ["memoryCost", "argon2: memory, in KiB", "65536 (64 MiB)"],
      ["timeCost", "argon2: passes", "2"],
      ["cost", "bcrypt: 4 to 31", "10"],
    ], [0.3, 0.45, 0.25], mono=(0,)),

    h("22. Generating ids: uuidv4() and uuidv7()"),
    p("LakesORM exports two id generators, so your code can choose an id before the row is written, for example "
      "to use the same id in several inserts or a <font face='Courier'>TransactionBuilder</font>."),
    figure(uuid_layout()),
    c('''import { uuidv4, uuidv7, uuidv7Date } from 'lakesorm';

uuidv4();   // 'f3ec177a-0c1f-4c2e-8e66-6ae4710fbb5d'  random
uuidv7();   // '01a29fad-6338-76f7-9313-ea898af206f3'  starts with the creation time

const id = uuidv7();
await paymentTable.create({ id, orderId: 3, amount: 400 });   // a model whose id column is UUID

uuidv7Date(id);   // the Date the id was made, to the millisecond
uuidv7Date(uuidv4());   // throws: not a UUIDv7
'''),
    ref_table(["Function", "Returns", "Use it for"], [
      ["uuidv4()", "A random UUID (RFC 9562, version 4)", "Ids that must not reveal anything"],
      ["uuidv7()", "A time-ordered UUID (version 7): 48-bit Unix milliseconds, then random bits", "Primary keys: new ids sort after older ones, so inserts stay at the end of the index"],
      ["uuidv7Date(id)", "The Date stored in a UUIDv7", "Reading when an id was created"],
    ], [0.2, 0.42, 0.38], mono=(0,)),
    bullets([
      "Ids made by one process always come out in increasing order, even several in the same millisecond or when the system clock goes back.",
      "The same functions are on <font face='Courier'>ToolLakesService</font>: <font face='Courier'>tools.uuidv4()</font>, <font face='Courier'>tools.uuidv7()</font>.",
      "To let PostgreSQL generate the id instead, use <font face='Courier'>defaultFn: 'gen_random_uuid()'</font> or "
      "<font face='Courier'>defaultFn: 'uuidv7()'</font> (PostgreSQL 18+) on a <font face='Courier'>UUID</font> column.",
      "A UUIDv7 shows when the row was created: use <font face='Courier'>uuidv4()</font> where that must stay hidden.",
    ]),

    h("23. Errors"),
    p("Every error LakesORM throws is a <font face='Courier'>LakesError</font>. Its message starts with "
      "<font face='Courier'>LakesORM: </font> and says what to fix; the original error (from pg, the network or the file system) "
      "is kept in <font face='Courier'>error.cause</font>."),
    c('''import { LakesError, QueryError, ConnectionError, ConfigurationError } from 'lakesorm';

try {
  await userTable.create({ email: 'jane@doe.com', firstName: 'Jane', lastName: 'Doe' });
} catch (error) {
  if (error instanceof QueryError && error.code === '23505') {
    // unique violation: the email is taken
    return Response.json({ error: 'email already used' }, { status: 409 });
  }
  if (error instanceof ConnectionError) {
    // PostgreSQL is down or refused the connection
    return Response.json({ error: 'database unavailable' }, { status: 503 });
  }
  throw error;
}
'''),
    ref_table(["Class", "Thrown when", "Extra fields"], [
      ["LakesError", "Base class; also misuse of the API: an update without where(), a query outside tx.addOperation(), a value that is not encrypted...", "cause"],
      ["ConfigurationError", "DATABASE_URL or DB_DRIVER is not set in .env, DB_DRIVER is not pgsql, APP_KEY is missing for encrypted columns or ids, or is not 32 bytes, CONNECTION_LIMIT is not a whole number of 1 or more, CONNECTION_WAIT_TIME is not infinite or a number of seconds above 0, SSL_MODE is not true or false, SSL_PATH is not a readable .pem or .crt certificate", "cause"],
      ["ConnectionError", "The database cannot be reached (SQLite: the file is locked, can't be opened, is not a database or is read-only), the user or password is wrong, the database does not exist, no connection came within CONNECTION_WAIT_TIME, the server's SSL certificate can't be verified (set SSL_PATH), the server refuses or requires SSL", "code (ECONNREFUSED, 28P01, 3D000...)"],
      ["QueryError", "The database rejected a query", "sql, code (SQLSTATE), detail, table, column, constraint"],
    ], [0.22, 0.48, 0.30], mono=(0,)),
    p("Examples of messages:"),
    c('''LakesORM: DATABASE_URL is not set. Add it to the project's .env,
  for example DATABASE_URL=postgres://user:password@localhost:5432/my_database
LakesORM: could not connect to PostgreSQL at localhost:5432/shop: the connection was refused
  (no server listening on that host and port). Check DATABASE_URL and that the server is running
LakesORM: query failed: a row with the same value already exists on users
  (constraint users_email_key): the column must be unique.
LakesORM: query failed: relation "orders" does not exist:
  create the table first (bun lakes migrate -u).
LakesORM: migration 3_create_orders failed and was rolled back: ...
'''),
    bullets([
      "Query parameters are never put in a message: they can hold personal data. <font face='Courier'>error.sql</font> holds the SQL "
      "with its <font face='Courier'>$1, $2</font> placeholders; <font face='Courier'>error.detail</font> is PostgreSQL's own text and can include values.",
      "The password in <font face='Courier'>DATABASE_URL</font> is never shown: connection messages give only host:port/database.",
      "The CLI (<font face='Courier'>bun lakes ...</font>) prints the message, the SQL and the cause, then exits with code 1. "
      "<font face='Courier'>bun run lakes database -k</font> checks every setting and database at once (section 2).",
    ]),

    h("24. Logging"),
    p("LakesORM writes a few messages: what the CLI and migrations are doing, what <font face='Courier'>tx.build()</font> prints, "
      "and warnings such as \"values encrypted with the previous APP_KEY can no longer be read\". They go to the console by default; send them to your own logger, or turn them off:"),
    c('''import { setLakesLogger, type LakesLogger } from 'lakesorm';

const logger: LakesLogger = {
  info: (message) => appLog.info(message),
  warn: (message, detail) => appLog.warn(message, detail),
  error: (message, detail) => appLog.error(message, detail),
};
setLakesLogger(logger);

setLakesLogger(null);   // silent, for example in tests
'''),
    p("Errors are not logged: they are thrown (section 23)."),

]

# group what must share a page: a sentence with the code block it introduces,
# and a section heading with whatever comes first after it
units = []   # (kind, flowables)
for item in _story:
    if isinstance(item, Heading):
        units.append(("heading", list(item)))
    elif isinstance(item, KeepTogether):
        code = list(item._content)
        if units and units[-1][0] == "paragraph":
            units[-1] = ("block", units[-1][1] + code)
        else:
            units.append(("block", code))
    elif isinstance(item, Paragraph):
        units.append(("paragraph", [item]))
    elif isinstance(item, list) and any(isinstance(f, Table) for f in item) and units and units[-1][0] == "paragraph":
        units[-1] = ("block", units[-1][1] + item)
    else:
        units.append(("other", item if isinstance(item, list) else [item]))

story = []
pending = []
for kind, flowables in units:
    if kind == "heading":
        pending += flowables
        continue
    if pending:
        if kind == "other":
            # a list or table: keep the heading with its first part
            story.append(KeepTogether(pending + flowables[:2]))
            story.extend(flowables[2:])
        else:
            story.append(KeepTogether(pending + flowables))
        pending = []
    elif kind == "block":
        story.append(KeepTogether(flowables))
    else:
        story.extend(flowables)
story.extend(pending)


doc = LakesDoc(OUT, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=19 * mm, bottomMargin=19 * mm,
               title="LakesORM documentation", author="LakesORM", subject="Models, queries, migrations and tools")
doc.multiBuild(story)
print("written", OUT, doc.page, "pages")

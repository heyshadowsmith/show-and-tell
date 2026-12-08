"""Small, dependency-free syntax highlighting for the Canvas code views (canvas_code.py, canvas_diff.py).

highlight_lines(lines, path) returns one HTML string per line, with spans whose
classes (hl-k, hl-s, hl-n, hl-c, …) are coloured by THEME_CSS in the app's own
palette: lime keywords on the dark background. It is line-based and carries state
across lines for block comments and for <style>/<script> inside HTML, which is
enough for reading code, not for parsing it.
"""
import html
import os
import re

THEME_CSS = """
/* Five loud colours, spread across every language so none goes mostly white:
   lime leads (keywords, calls, tags, properties), with orange, cyan, pink and violet around it. */
.hl-k  { color: #c4f141; font-weight: 600; }  /* keywords */
.hl-f  { color: #c4f141; }                    /* function and method calls */
.hl-t  { color: #c4f141; }                    /* HTML tag names */
.hl-pr { color: #c4f141; }                    /* CSS properties */
.hl-ob { color: #ffb238; }                    /* objects before a dot: document, todos, $ */
.hl-x  { color: #ffb238; }                    /* HTML attributes, CSS variables and at-rules */
.hl-m  { color: #2ee8ff; }                    /* properties after a dot: .value, .dataset */
.hl-n  { color: #2ee8ff; }                    /* numbers, constants, CSS selectors, HTML brackets */
.hl-s  { color: #ff6ad5; }                    /* strings and attribute values */
.hl-v  { color: #b58cff; }                    /* operators, arrows, CSS value keywords */
.hl-a  { color: #ffb238; }
.hl-o  { color: #b58cff; }
.hl-c  { color: #6b717c; font-style: italic; } /* comments stay quiet */
.hl-p  { color: #f4f6f8; }
"""

KEYWORDS = {
    "js": "break case catch class const continue debugger default delete do else export extends finally for from function "
          "if import in instanceof let new of return static super switch this throw try typeof var void while with yield "
          "async await true false null undefined NaN Infinity interface type enum implements as readonly",
    "py": "and as assert async await break class continue def del elif else except finally for from global if import in "
          "is lambda nonlocal not or pass raise return try while with yield True False None self",
    "swift": "let var func class struct enum protocol extension import return if else guard for in while switch case "
             "default break continue true false nil self Self static private public internal fileprivate final override "
             "init deinit throws throw try do catch as is where defer inout lazy weak some any",
    "sh": "if then else elif fi for in do done while until case esac function return local export set unset echo exit",
}
EXT = {".js": "js", ".jsx": "js", ".ts": "js", ".tsx": "js", ".mjs": "js", ".cjs": "js", ".json": "js",
       ".py": "py", ".css": "css", ".scss": "css", ".html": "html", ".htm": "html", ".vue": "html", ".svelte": "html",
       ".swift": "swift", ".sh": "sh", ".bash": "sh", ".zsh": "sh"}


def lang_for(path):
    return EXT.get(os.path.splitext(path)[1].lower(), "plain")


def _span(cls, text):
    return f"<span class='hl-{cls}'>{html.escape(text)}</span>"


def _code(line, lang):
    """One line of a C-like, Python, Swift or shell language."""
    kw = set(KEYWORDS.get(lang, KEYWORDS["js"]).split())
    comment = r"#.*" if lang in ("py", "sh") else r"//.*"
    pat = re.compile(
        rf"(?P<c>{comment})"
        r"|(?P<s>`(?:\\.|[^`\\])*`|\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*')"
        r"|(?P<n>\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?\b|\b0x[0-9a-fA-F]+\b)"
        r"|(?P<w>[A-Za-z_$][\w$]*)"
        r"|(?P<o>=>|===|!==|==|!=|<=|>=|&&|\|\||\?\?|[-+*/%=<>!&|^~?:])")
    out, pos = [], 0
    for m in pat.finditer(line):
        out.append(html.escape(line[pos:m.start()]))
        kind, text = m.lastgroup, m.group()
        if kind == "w":
            rest, before = line[m.end():], line[:m.start()]
            if text in kw:
                out.append(_span("k", text))
            elif rest.lstrip().startswith("(") or before.rstrip().endswith(("function", "def", "class", "func")):
                out.append(_span("f", text))
            elif before.endswith(".") or before.endswith("?."):
                out.append(_span("m", text))
            elif rest.startswith(".") or rest.startswith("?.") or text[:1].isupper() or text == "$":
                out.append(_span("ob", text))
            else:
                out.append(html.escape(text))
        else:
            out.append(_span(kind, text))
        pos = m.end()
    out.append(html.escape(line[pos:]))
    return "".join(out)


def _css(line):
    """One line of CSS: selectors (cyan), properties (lime), values (cyan numbers, violet keywords), at-rules."""
    brace = line.find("{")
    if brace > 0 and ":" not in line[:brace].split("[")[0].replace("::", "").replace(":hover", "").replace(":focus", "") \
            or (brace > 0 and re.match(r"^\s*[.#\w\[\]*>~+,:()=\"\s-]+$", line[:brace])):
        sel = line[:brace]
        lead = sel[:len(sel) - len(sel.lstrip())]
        return html.escape(lead) + _span("n", sel.strip()) + (" " if sel.endswith(" ") else "") + _css(line[brace:])
    pat = re.compile(r"(?P<c>/\*.*?\*/)|(?P<s>\"[^\"]*\"|'[^']*')|(?P<at>@[\w-]+)"
                     r"|(?P<prop>[\w-]+)(?=\s*:(?!:))|(?P<n>#[0-9a-fA-F]{3,8}\b|-?\d*\.?\d+(?:px|rem|em|%|s|ms|deg|vh|vw|fr)?\b)"
                     r"|(?P<var>var\(--[\w-]+\)|--[\w-]+)|(?P<word>[a-z][\w-]*)")
    out, pos = [], 0
    for m in pat.finditer(line):
        out.append(html.escape(line[pos:m.start()]))
        kind = {"at": "x", "prop": "pr", "var": "x", "word": "v"}.get(m.lastgroup, m.lastgroup)
        out.append(_span(kind, m.group()))
        pos = m.end()
    out.append(html.escape(line[pos:]))
    return "".join(out)


def _html(line):
    """One line of HTML markup: tags, attributes, values, comments."""
    out, pos = [], 0
    for m in re.finditer(r"<!--.*?-->|</?[\w-]+|/?>|([\w:@.-]+)(=)(\"[^\"]*\"|'[^']*')|\s([\w:@.-]+)(?=[\s>/])", line):
        out.append(html.escape(line[pos:m.start()]))
        t = m.group()
        if t.startswith("<!--"):
            out.append(_span("c", t))
        elif t.startswith("<"):
            b = "</" if t.startswith("</") else "<"
            out.append(_span("n", b) + _span("t", t[len(b):]))
        elif t.endswith(">"):
            out.append(_span("n", t))
        elif m.group(1):
            out.append(_span("x", m.group(1)) + _span("v", "=") + _span("s", m.group(3)))
        else:
            out.append(" " + _span("x", m.group(4)))
        pos = m.end()
    out.append(html.escape(line[pos:]))
    return "".join(out)


def highlight_lines(lines, path):
    lang = lang_for(path)
    if lang == "plain":
        return [html.escape(l) for l in lines]
    out = []
    mode = {"html": "html", "css": "css"}.get(lang, "code")
    in_block = False  # inside /* ... */
    for line in lines:
        if in_block:
            end = line.find("*/")
            if end < 0:
                out.append(_span("c", line))
                continue
            head, line = line[:end + 2], line[end + 2:]
            in_block = False
            prefix = _span("c", head)
        else:
            prefix = ""
        start = line.find("/*") if mode in ("css", "code") and lang != "py" else -1
        if start >= 0 and "*/" not in line[start:]:
            in_block = True
            body = (_css if mode == "css" else (lambda l: _code(l, lang if lang != "html" else "js")))(line[:start])
            out.append(prefix + body + _span("c", line[start:]))
            continue
        if mode == "html":
            body = _html(line)
            low = line.lower()
            if "<style" in low and "</style" not in low:
                mode = "css"
            elif "<script" in low and "</script" not in low and "src=" not in low:
                mode = "js"
        elif mode == "css":
            if "</style" in line.lower():
                body, mode = _html(line), ("html" if lang == "html" else "css")
            else:
                body = _css(line)
        else:
            if lang == "html" and "</script" in line.lower():
                body, mode = _html(line), "html"
            else:
                body = _code(line, "js" if lang == "html" else lang)
        out.append(prefix + body)
    return out


def highlight_line_guess(line, path):
    """One line out of context (a diff): pick CSS, markup or script for HTML files by how the line looks."""
    lang = lang_for(path)
    if lang == "plain":
        return html.escape(line)
    if lang != "html":
        return highlight_lines([line], path)[0]
    s = line.strip()
    if s.startswith("<") or s.endswith(">"):
        return _html(line)
    if re.match(r"^[.#@:\w\[\]*>,\s-]+\{", s) or re.match(r"^[\w-]+\s*:[^:].*;\s*(/\*.*)?$", s) or s == "}":
        return _css(line)
    return _code(line, "js")

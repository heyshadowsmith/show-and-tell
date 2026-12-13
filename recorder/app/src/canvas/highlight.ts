// Syntax highlighting for the OpenUI Code part: a TypeScript port of scripts/highlight.py, so code on
// the Canvas has the same colours as canvas_code.py and canvas_diff.py (lime keywords, calls and tags;
// orange objects and attributes; cyan members and numbers; pink strings; violet operators; grey
// comments). Line-based, carrying state for block comments and <style>/<script>; it returns tokens,
// never HTML, so code can't inject anything.
export type Tok = [cls: string, text: string];
export type Lang = 'js' | 'py' | 'css' | 'html' | 'swift' | 'sh' | 'plain';

const KEYWORDS: Record<string, string> = {
  js: 'break case catch class const continue debugger default delete do else export extends finally for from function '
    + 'if import in instanceof let new of return static super switch this throw try typeof var void while with yield '
    + 'async await true false null undefined NaN Infinity interface type enum implements as readonly',
  py: 'and as assert async await break class continue def del elif else except finally for from global if import in '
    + 'is lambda nonlocal not or pass raise return try while with yield True False None self',
  swift: 'let var func class struct enum protocol extension import return if else guard for in while switch case '
    + 'default break continue true false nil self Self static private public internal fileprivate final override '
    + 'init deinit throws throw try do catch as is where defer inout lazy weak some any',
  sh: 'if then else elif fi for in do done while until case esac function return local export set unset echo exit',
};
const KW: Record<string, Set<string>> = Object.fromEntries(Object.entries(KEYWORDS).map(([k, v]) => [k, new Set(v.split(' '))]));
const EXT: Record<string, Lang> = {
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', json: 'js', py: 'py', css: 'css', scss: 'css',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html', swift: 'swift', sh: 'sh', bash: 'sh', zsh: 'sh',
};
const ALIAS: Record<string, Lang> = { javascript: 'js', typescript: 'js', python: 'py', shell: 'sh', vue: 'html', markup: 'html' };

/** The language from an explicit name ("ts", "python") or a file name ("scripts/record.py"). */
export function langFor(lang?: string, file?: string, code = ''): Lang {
  const l = (lang || '').toLowerCase();
  if (l) return ALIAS[l] || EXT[l] || ((['js', 'py', 'css', 'html', 'swift', 'sh', 'plain'] as string[]).includes(l) ? l as Lang : 'plain');
  const m = /\.([a-z0-9]+)(?:\s|$|[:#)])/i.exec((file || '') + ' ');
  return (m && EXT[m[1].toLowerCase()]) || sniff(code);
}
/** No name to go on: guess from the code (markup, Python, CSS, shell), else C-like. */
function sniff(code: string): Lang {
  const s = code.trimStart();
  if (!s) return 'plain';
  if (/^</.test(s)) return 'html';
  if (/^\s*(def |class \w+.*:\s*$|from \w+ import|import \w+\s*$|elif |\s+self\.)/m.test(code) || /\bNone\b|\bTrue\b|:\s*$/m.test(code) && !/[{;]\s*$/m.test(code)) return 'py';
  if (/^[.#@:\w[\]*>,\s-]+\{\s*$/m.test(code) && /^\s*[\w-]+\s*:[^:].*;\s*$/m.test(code) && !/\b(const|let|function|return)\b/.test(code)) return 'css';
  if (/^\s*(\$ |npm |cd |echo |python3? |git )/m.test(code)) return 'sh';
  return 'js';
}

function code(line: string, lang: string): Tok[] {
  const kw = KW[lang] || KW.js;
  const comment = lang === 'py' || lang === 'sh' ? '#.*' : '//.*';
  const pat = new RegExp(
    `(?<c>${comment})`
    + '|(?<s>`(?:\\\\.|[^`\\\\])*`|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\')'
    + '|(?<n>\\b\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?\\b|\\b0x[0-9a-fA-F]+\\b)'
    + '|(?<w>[A-Za-z_$][\\w$]*)'
    + '|(?<o>=>|===|!==|==|!=|<=|>=|&&|\\|\\||\\?\\?|[-+*/%=<>!&|^~?:])', 'g');
  const out: Tok[] = [];
  let pos = 0;
  for (const m of line.matchAll(pat)) {
    const i = m.index!;
    if (i > pos) out.push(['', line.slice(pos, i)]);
    const g = m.groups!;
    const kind = Object.keys(g).find((k) => g[k] !== undefined)!;
    const text = m[0];
    if (kind === 'w') {
      const rest = line.slice(i + text.length), before = line.slice(0, i);
      if (kw.has(text)) out.push(['k', text]);
      else if (/^\s*\(/.test(rest) || /(function|def|class|func)\s*$/.test(before)) out.push(['f', text]);
      else if (before.endsWith('.') || before.endsWith('?.')) out.push(['m', text]);
      else if (rest.startsWith('.') || rest.startsWith('?.') || /^[A-Z]/.test(text) || text === '$') out.push(['ob', text]);
      else out.push(['', text]);
    } else out.push([kind, text]);
    pos = i + text.length;
  }
  if (pos < line.length) out.push(['', line.slice(pos)]);
  return out;
}

function css(line: string): Tok[] {
  const brace = line.indexOf('{');
  if (brace > 0 && /^\s*[.#\w[\]*>~+,:()="\s-]+$/.test(line.slice(0, brace)) && !/^\s*[\w-]+\s*:\s/.test(line.slice(0, brace))) {
    const sel = line.slice(0, brace), lead = sel.slice(0, sel.length - sel.trimStart().length);
    return [['', lead], ['n', sel.trim()], ['', sel.endsWith(' ') ? ' ' : ''], ...css(line.slice(brace))];
  }
  const pat = /(?<c>\/\*.*?\*\/)|(?<s>"[^"]*"|'[^']*')|(?<at>@[\w-]+)|(?<prop>[\w-]+)(?=\s*:(?!:))|(?<n>#[0-9a-fA-F]{3,8}\b|-?\d*\.?\d+(?:px|rem|em|%|s|ms|deg|vh|vw|fr)?\b)|(?<v2>var\(--[\w-]+\)|--[\w-]+)|(?<word>[a-z][\w-]*)/g;
  const map: Record<string, string> = { at: 'x', prop: 'pr', v2: 'x', word: 'v' };
  const out: Tok[] = [];
  let pos = 0;
  for (const m of line.matchAll(pat)) {
    if (m.index! > pos) out.push(['', line.slice(pos, m.index)]);
    const k = Object.keys(m.groups!).find((g) => m.groups![g] !== undefined)!;
    out.push([map[k] || k, m[0]]);
    pos = m.index! + m[0].length;
  }
  if (pos < line.length) out.push(['', line.slice(pos)]);
  return out;
}

function markup(line: string): Tok[] {
  const out: Tok[] = [];
  let pos = 0;
  for (const m of line.matchAll(/<!--.*?-->|<\/?[\w-]+|\/?>|([\w:@.-]+)(=)("[^"]*"|'[^']*')|\s([\w:@.-]+)(?=[\s>/])/g)) {
    if (m.index! > pos) out.push(['', line.slice(pos, m.index)]);
    const t = m[0];
    if (t.startsWith('<!--')) out.push(['c', t]);
    else if (t.startsWith('<')) { const b = t.startsWith('</') ? '</' : '<'; out.push(['n', b], ['t', t.slice(b.length)]); }
    else if (t.endsWith('>')) out.push(['n', t]);
    else if (m[1]) out.push(['x', m[1]], ['v', '='], ['s', m[3]]);
    else out.push(['', ' '], ['x', m[4]]);
    pos = m.index! + t.length;
  }
  if (pos < line.length) out.push(['', line.slice(pos)]);
  return out;
}

/** One line out of context, for a snippet from the middle of a .vue/.html file: markup, CSS or script by its look. */
function guess(line: string): Tok[] {
  const s = line.trim();
  if (s.startsWith('<') || s.endsWith('>')) return markup(line);
  if (/^[.#@:\w[\]*>,\s-]+\{/.test(s) || /^[\w-]+\s*:[^:].*;\s*(\/\*.*)?$/.test(s) || s === '}') return css(line);
  return code(line, 'js');
}

export function highlightLines(lines: string[], lang: Lang): Tok[][] {
  if (lang === 'plain') return lines.map((l) => [['', l]]);
  // A snippet from inside a .vue/.html file that doesn't open its own <script>/<style>: judge each line.
  if (lang === 'html' && !lines.some((l) => /<(script|style|template|!doctype|html)\b/i.test(l))
      && lines.some((l) => /^\s*(const|let|import|export|function|if|return|await)\b|=>|\);\s*$/.test(l))) {
    return lines.map(guess);
  }
  const out: Tok[][] = [];
  let mode: 'html' | 'css' | 'code' = lang === 'html' ? 'html' : lang === 'css' ? 'css' : 'code';
  let inBlock = false;
  const sub = lang === 'html' ? 'js' : lang;
  for (let line of lines) {
    const prefix: Tok[] = [];
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end < 0) { out.push([['c', line]]); continue; }
      prefix.push(['c', line.slice(0, end + 2)]);
      line = line.slice(end + 2);
      inBlock = false;
    }
    const start = (mode === 'css' || mode === 'code') && lang !== 'py' ? line.indexOf('/*') : -1;
    if (start >= 0 && !line.slice(start).includes('*/')) {
      inBlock = true;
      out.push([...prefix, ...(mode === 'css' ? css(line.slice(0, start)) : code(line.slice(0, start), sub)), ['c', line.slice(start)]]);
      continue;
    }
    let body: Tok[];
    const low = line.toLowerCase();
    if (mode === 'html') {
      body = markup(line);
      if (low.includes('<style') && !low.includes('</style')) mode = 'css';
      else if (low.includes('<script') && !low.includes('</script') && !low.includes('src=')) mode = 'code';
    } else if (mode === 'css') {
      if (low.includes('</style')) { body = markup(line); mode = lang === 'html' ? 'html' : 'css'; } else body = css(line);
    } else if (lang === 'html' && low.includes('</script')) { body = markup(line); mode = 'html'; } else body = code(line, sub);
    out.push([...prefix, ...body]);
  }
  return out;
}

/** Tailwind classes for each token kind, in the house palette (scripts/highlight.py THEME_CSS). */
export const TOK_CLASS: Record<string, string> = {
  k: 'text-[#c4f141] font-semibold', f: 'text-[#c4f141]', t: 'text-[#c4f141]', pr: 'text-[#c4f141]',
  ob: 'text-[#ffb238]', x: 'text-[#ffb238]', a: 'text-[#ffb238]', m: 'text-[#2ee8ff]', n: 'text-[#2ee8ff]',
  s: 'text-[#ff6ad5]', v: 'text-[#b58cff]', o: 'text-[#b58cff]', c: 'text-[#6b717c] italic', p: 'text-[#f4f6f8]',
};

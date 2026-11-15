import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();

export function minifyCss(source) {
  let out = '';
  const n = source.length;
  let i = 0;
  let pendingSpace = false;

  const isIdentLike = (ch) => /[A-Za-z0-9_%\-#.()[\]"'!*]/.test(ch);

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Comments
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      pendingSpace = true;
      continue;
    }

    // Quoted strings
    if (ch === '"' || ch === "'") {
      if (pendingSpace && out.length && !/[{}:;,>~+(]/.test(out[out.length - 1])) {
        out += ' ';
      }
      pendingSpace = false;
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === quote) { j++; break; }
        j++;
      }
      out += source.slice(i, j);
      i = j;
      continue;
    }

    // url(...) preserve inner content cleanly
    if ((ch === 'u' || ch === 'U') && source.slice(i, i + 4).toLowerCase() === 'url(') {
      if (pendingSpace && out.length && !/[{}:;,>~+(]/.test(out[out.length - 1])) {
        out += ' ';
      }
      pendingSpace = false;
      let j = i + 4;
      while (j < n && /\s/.test(source[j])) j++;
      if (source[j] === '"' || source[j] === "'") {
        const quote = source[j];
        let k = j + 1;
        while (k < n) {
          if (source[k] === '\\') { k += 2; continue; }
          if (source[k] === quote) { k++; break; }
          k++;
        }
        while (k < n && source[k] !== ')') k++;
        out += `url(${source.slice(j, k).trim()})`;
        i = k < n ? k + 1 : n;
      } else {
        let k = j;
        while (k < n && source[k] !== ')') k++;
        out += `url(${source.slice(j, k).trim()})`;
        i = k < n ? k + 1 : n;
      }
      continue;
    }

    // Whitespace
    if (/\s/.test(ch)) {
      pendingSpace = true;
      i++;
      continue;
    }

    // Structural delimiters (preserve space before pseudo-selectors like "div :where" and keep "+/-" spaces intact for calc())
    if (ch === '{' || ch === '}' || ch === ';' || ch === ',' || ch === '>') {
      if (ch === '}' && out.endsWith(';')) {
        out = out.slice(0, -1);
      }
      pendingSpace = false;
      out += ch;
      i++;
      continue;
    }

    if (ch === ':') {
      if (pendingSpace && out.length && !/[{}:;,>~+(]/.test(out[out.length - 1])) {
        // Space BEFORE colon can signify descendant pseudo-selector like ".parent :focus"
        out += ' ';
      }
      pendingSpace = false;
      out += ':';
      i++;
      continue;
    }

    if (pendingSpace && out.length) {
      const prev = out[out.length - 1];
      if (!/[{}:;,>~(]/.test(prev) && (isIdentLike(prev) || prev === ')' || prev === '+')) {
        // Keep space after closing ')' unless next is ',' ';' '}' '{'
        if (prev !== ')' || !/^[);} ,;>]/.test(ch)) {
          out += ' ';
        }
      }
    }
    pendingSpace = false;
    out += ch;
    i++;
  }

  return out.trim();
}

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'default', 'delete', 'void', 'typeof',
  'in', 'instanceof', 'new', 'yield', 'await', 'else', 'do'
]);

const REGEX_PREV_PUNCT = new Set([
  '(', '[', '{', ',', ';', ':', '?', '=', '+=', '-=', '*=', '/=', '%=', '**=',
  '&=', '|=', '^=', '<<=', '>>=', '>>>=', '&&=', '||=', '??=', '!', '~',
  '+', '-', '*', '/', '%', '**', '==', '!=', '===', '!==', '<', '<=', '>', '>=',
  '&', '|', '^', '&&', '||', '??', '<<', '>>', '>>>', '=>', '...'
]);

const WORD_CHAR_RE = /[A-Za-z0-9_$]/;
const THREE_CHAR_OPS = ['>>>=', '===', '!==', '&&=', '||=', '??=', '<<=', '>>=', '**=', '...'];
const TWO_CHAR_OPS = [
  '++', '--', '=>', '**', '&&', '||', '??', '==', '!=', '<=', '>=', '<<', '>>',
  '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '?.'
];

function tokenizeJs(source) {
  const tokens = [];
  const n = source.length;
  let i = 0;
  let sawSpace = false;
  let sawNewline = false;
  let canStartRegex = true;

  const templateBraceStack = [];

  const pushToken = (type, value) => {
    tokens.push({ type, value, sawSpace, sawNewline });
    sawSpace = false;
    sawNewline = false;
    if (type === 'keyword') {
      canStartRegex = REGEX_PREV_KEYWORDS.has(value);
    } else if (type === 'punct') {
      canStartRegex = REGEX_PREV_PUNCT.has(value);
    } else if (type === 'regex' || type === 'string' || type === 'number' || type === 'ident') {
      canStartRegex = false;
    } else if (type === 'template') {
      canStartRegex = value.endsWith('${');
    }
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\v' || ch === '\f') {
      sawSpace = true;
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      sawSpace = true;
      sawNewline = true;
      i++;
      continue;
    }

    // Comments
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n' && source[i] !== '\r') i++;
      sawSpace = true;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const comment = end === -1 ? source.slice(i) : source.slice(i, end + 2);
      if (comment.includes('\n')) sawNewline = true;
      sawSpace = true;
      i = end === -1 ? n : end + 2;
      continue;
    }

    // String literals
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === quote) { j++; break; }
        j++;
      }
      pushToken('string', source.slice(i, j));
      i = j;
      continue;
    }

    // Template literals (full start or resuming after '} ' matching templateBraceStack)
    if (ch === '`') {
      let j = i + 1;
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === '$' && source[j + 1] === '{') {
          j += 2;
          templateBraceStack.push(0);
          pushToken('template', source.slice(i, j));
          i = j;
          break;
        }
        if (source[j] === '`') {
          j++;
          pushToken('template', source.slice(i, j));
          i = j;
          break;
        }
        j++;
      }
      if (j >= n && i < n) {
        pushToken('template', source.slice(i));
        i = n;
      }
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === '[') { inClass = true; j++; continue; }
        if (source[j] === ']' && inClass) { inClass = false; j++; continue; }
        if (source[j] === '/' && !inClass) { j++; break; }
        j++;
      }
      while (j < n && /[a-z]/i.test(source[j])) j++;
      pushToken('regex', source.slice(i, j));
      i = j;
      continue;
    }

    // Track braces when inside a template ${ ... } expression
    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]++;
      } else if (ch === '}') {
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          templateBraceStack.pop();
          // Emit closing '}' then immediately consume remaining template string until next '${' or '`'
          let j = i + 1;
          while (j < n) {
            if (source[j] === '\\') { j += 2; continue; }
            if (source[j] === '$' && source[j + 1] === '{') {
              j += 2;
              templateBraceStack.push(0);
              pushToken('template', source.slice(i, j));
              i = j;
              break;
            }
            if (source[j] === '`') {
              j++;
              pushToken('template', source.slice(i, j));
              i = j;
              break;
            }
            j++;
          }
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1]--;
      }
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next || ''))) {
      let j = i;
      if (source[j] === '0' && (source[j + 1] === 'x' || source[j + 1] === 'X' || source[j + 1] === 'b' || source[j + 1] === 'o')) {
        j += 2;
        while (j < n && /[0-9a-fA-F_]/.test(source[j])) j++;
      } else {
        while (j < n && /[0-9._]/.test(source[j])) j++;
        if ((source[j] === 'e' || source[j] === 'E') && /[0-9+-]/.test(source[j + 1] || '')) {
          j++;
          if (source[j] === '+' || source[j] === '-') j++;
          while (j < n && /[0-9_]/.test(source[j])) j++;
        }
        if (source[j] === 'n') j++;
      }
      pushToken('number', source.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers & Keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && WORD_CHAR_RE.test(source[j])) j++;
      const word = source.slice(i, j);
      const isKeyword = REGEX_PREV_KEYWORDS.has(word) || word === 'if' || word === 'for' || word === 'while' || word === 'switch' || word === 'try' || word === 'catch' || word === 'finally' || word === 'export' || word === 'import' || word === 'const' || word === 'let' || word === 'var' || word === 'function' || word === 'class' || word === 'async' || word === 'extends';
      pushToken(isKeyword ? 'keyword' : 'ident', word);
      i = j;
      continue;
    }

    // Operators / Punctuation
    const slice4 = source.slice(i, i + 4);
    if (slice4 === '>>>=') {
      pushToken('punct', slice4);
      i += 4;
      continue;
    }
    const slice3 = source.slice(i, i + 3);
    if (THREE_CHAR_OPS.includes(slice3)) {
      pushToken('punct', slice3);
      i += 3;
      continue;
    }
    const slice2 = source.slice(i, i + 2);
    if (TWO_CHAR_OPS.includes(slice2)) {
      // Distinguish optional chaining "a?.3:4" vs property access "a?.b"
      if (slice2 === '?.' && /[0-9]/.test(source[i + 2] || '')) {
        pushToken('punct', '?');
        i += 1;
      } else {
        pushToken('punct', slice2);
        i += 2;
      }
      continue;
    }

    pushToken('punct', ch);
    i++;
  }

  return tokens;
}

const NO_ASI_BEFORE_NL = new Set(['(', '[', '{', ',', ';', ':', '?', '=>', '=', '+=', '-=', '*=', '/=', '%=', '&&', '||', '??', '.', '?.']);

export function minifyJs(source) {
  const tokens = tokenizeJs(source);
  if (tokens.length === 0) return '';

  let out = '';
  let prev = null;

  for (const tok of tokens) {
    if (prev) {
      const prevEnd = prev.value[prev.value.length - 1];
      const nextStart = tok.value[0];

      // Preserve line break where ASI might apply or before regex/template/keyword continuations
      if (tok.sawNewline && !NO_ASI_BEFORE_NL.has(prev.value) && !(prev.type === 'template' && prev.value.endsWith('${'))) {
        out += '\n';
      } else if (
        (WORD_CHAR_RE.test(prevEnd) && WORD_CHAR_RE.test(nextStart))
        || (prevEnd === '+' && nextStart === '+')
        || (prevEnd === '-' && nextStart === '-')
        || (prevEnd === '/' && nextStart === '/')
        || (prev.type === 'number' && !prev.value.includes('.') && prevEnd !== 'n' && nextStart === '.')
      ) {
        out += ' ';
      }
    }
    out += tok.value;
    prev = tok;
  }

  return out;
}

const JOBS = [
  { kind: 'css', src: 'styles/main.css', dest: 'styles/main.min.css' },
  { kind: 'js', src: 'scripts/bootstrap.js', dest: 'scripts/bootstrap.min.js' },
  { kind: 'js', src: 'scripts/admin-ui.js', dest: 'scripts/admin-ui.min.js' },
  { kind: 'js', src: 'scripts/app.js', dest: 'scripts/app.min.js' }
];

const isMainEntry = Boolean(process.argv[1]) && path.resolve(process.argv[1]).toLowerCase() === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).toLowerCase();

if (isMainEntry) {
  for (const job of JOBS) {
    const srcPath = path.resolve(ROOT, job.src);
    const destPath = path.resolve(ROOT, job.dest);
    const input = fs.readFileSync(srcPath, 'utf8');
    const output = job.kind === 'css' ? minifyCss(input) : minifyJs(input);
    fs.writeFileSync(destPath, output, 'utf8');
    if (job.kind === 'js') {
      execFileSync(process.execPath, ['--check', destPath], { stdio: 'inherit' });
    }
    const savedPct = (((input.length - output.length) / input.length) * 100).toFixed(1);
    console.log(`Built ${job.dest}: ${input.length}B -> ${output.length}B (-${savedPct}%)`);
  }
}

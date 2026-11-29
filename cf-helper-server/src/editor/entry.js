// CodeMirror 6 editor bundle entry — built by esbuild into public/editor.js.
// Exposes a global CFEditor with create(parent, opts) -> handle.
//
// opts: { language: 'cpp'|'python'|'java'|'javascript', dark: bool,
//         doc: string, onChange: (value) => void }
// handle: { getValue(), setValue(text), setLanguage(name), setDark(bool), focus() }
//
// Autocomplete: each language's keywords/snippets are attached to THAT
// language's language.data, so switching languages swaps the completion
// source too - python keywords can never appear in a C++ buffer.

import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { cpp, cppLanguage } from '@codemirror/lang-cpp';
import { python, pythonLanguage } from '@codemirror/lang-python';
import { java, javaLanguage } from '@codemirror/lang-java';
import { javascript, javascriptLanguage } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, indentUnit, indentOnInput } from '@codemirror/language';
import { closeBrackets, autocompletion, completeFromList, snippetCompletion, startCompletion } from '@codemirror/autocomplete';

const lightTheme = syntaxHighlighting(defaultHighlightStyle);

// ---------- smart Enter ----------
// Pure text logic, identical across languages:
//  - Enter copies the current line's leading whitespace
//  - lines ending in { ( [ or : (python) indent one unit deeper
//  - Enter between a matched pair like {|} expands into three lines
const INDENT = '    ';
const CLOSE_FOR = { '{': '}', '(': ')', '[': ']' };

function smartNewline(view) {
  const state = view.state;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);

  const beforeCursor = line.text.slice(0, pos - line.from);
  const baseIndent = (beforeCursor.match(/^[ \t]*/) || [''])[0];
  const charBefore = pos > 0 ? state.doc.sliceString(pos - 1, pos) : '';
  const charAfter = pos < state.doc.length ? state.doc.sliceString(pos, pos + 1) : '';

  // Case 3: {|} -> {\n<indent+unit>|\n<indent>}
  if (CLOSE_FOR[charBefore] === charAfter) {
    const inner = '\n' + baseIndent + INDENT;
    view.dispatch({
      changes: { from: pos, insert: inner + '\n' + baseIndent },
      selection: { anchor: pos + inner.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }

  // Cases 1-2: copy indent, +1 unit after an opener/colon
  const extra = /[{(\[:]\s*$/.test(beforeCursor) ? INDENT : '';
  const insert = '\n' + baseIndent + extra;
  view.dispatch({
    changes: { from: pos, insert },
    selection: { anchor: pos + insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

// ---------- per-language completion lists ----------

const kw = (words) => words.split(' ').map((label) => ({ label, type: 'keyword', section: 'Keywords' }));
const fn = (words) => words.split(' ').map((label) => ({ label, type: 'function', section: 'Common' }));

// Completes identifiers already present in the document (your variables,
// functions...). Language keywords are excluded so nothing appears twice.
// Frequent identifiers rank higher; single/double letters are ignored.
function makeIdentifierCompletion(keywordLabels) {
  const keywords = new Set(keywordLabels);
  return (context) => {
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*$/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    if (word.to - word.from < 2 && !context.explicit) return null;

    const counts = new Map();
    const re = /[A-Za-z_][A-Za-z0-9_]*/g;
    const text = context.state.doc.toString();
    let m;
    while ((m = re.exec(text))) {
      if (m[0].length >= 3 && !keywords.has(m[0])) {
        counts.set(m[0], (counts.get(m[0]) || 0) + 1);
      }
    }
    const options = [...counts.entries()].map(([label, count]) => ({
      label,
      type: 'variable',
      section: 'In this file',
      boost: Math.min(count, 5),
    }));
    if (!options.length) return null;
    return { from: word.from, options, validFor: /^[A-Za-z0-9_]*$/ };
  };
}

const CPP_KEYWORDS = kw(
  'alignas alignof asm auto bool break case catch char char8_t char16_t char32_t class concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while'
);
const CPP_COMMON = fn(
  'cin cout cerr endl string vector pair map set unordered_map unordered_set multimap multiset queue stack priority_queue deque bitset tuple make_pair make_tuple tie sort stable_sort reverse rotate min max minmax abs swap push_back emplace_back pop_back front back begin end size empty clear insert erase find count lower_bound upper_bound binary_search merge accumulate iota fill fill_n memset memcpy next_permutation prev_permutation __gcd lcm gcd clamp to_string stoi stol stoll stod getline stringstream fixed setprecision numeric_limits INT_MAX INT_MIN LLONG_MAX LLONG_MIN'
);
const CPP_SNIPPETS = [
  snippetCompletion('#include <bits/stdc++.h>', { label: 'include', detail: 'bits header', section: 'Snippets' }),
  snippetCompletion('int main() {\n\tios_base::sync_with_stdio(false);\n\tcin.tie(NULL);\n\t${}\n\treturn 0;\n}', { label: 'main', detail: 'fast io main', section: 'Snippets' }),
  snippetCompletion('int t;\ncin >> t;\nwhile (t--) {\n\t${}\n}', { label: 'tcases', detail: 'test-case loop', section: 'Snippets' }),
  snippetCompletion('for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${}\n}', { label: 'fori', detail: 'index loop', section: 'Snippets' }),
  snippetCompletion('for (auto& ${x} : ${v}) {\n\t${}\n}', { label: 'fore', detail: 'range loop', section: 'Snippets' }),
  snippetCompletion('ios_base::sync_with_stdio(false);\ncin.tie(NULL);', { label: 'fastio', detail: 'fast io', section: 'Snippets' }),
  snippetCompletion('using ll = long long;', { label: 'll', detail: 'long long alias', section: 'Snippets' }),
];

const PYTHON_KEYWORDS = kw(
  'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield True False None'
);
const PYTHON_COMMON = fn(
  'print len range int str float bool list dict set tuple frozenset input map filter zip enumerate sorted reversed sum min max abs round divmod pow any all next iter type isinstance issubclass open ord chr bin hex oct format repr id hash len join split strip lstrip rstrip replace append extend insert pop remove sort reverse index count keys values items get update setdefault lower upper startswith endswith find'
);
const PYTHON_SNIPPETS = [
  snippetCompletion('def ${main}():\n\t${}\n', { label: 'def', detail: 'function', section: 'Snippets' }),
  snippetCompletion('if __name__ == "__main__":\n\t${main}()', { label: 'ifmain', detail: 'entry point', section: 'Snippets' }),
  snippetCompletion('import sys\ninput = sys.stdin.readline', { label: 'fastio', detail: 'fast input', section: 'Snippets' }),
  snippetCompletion('for ${i} in range(${n}):\n\t${}', { label: 'fori', detail: 'range loop', section: 'Snippets' }),
  snippetCompletion('t = int(input())\nfor _ in range(t):\n\t${}', { label: 'tcases', detail: 'test-case loop', section: 'Snippets' }),
];

const JAVA_KEYWORDS = kw(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var record sealed permits yield'
);
const JAVA_COMMON = fn(
  'Scanner System String StringBuilder StringBuffer Math Integer Long Double Boolean Character Arrays Collections ArrayList LinkedList HashMap TreeMap HashSet TreeSet List Map Set Queue Deque PriorityQueue Stack Vector Optional Comparable Comparator Iterator println print printf nextInt nextLong nextDouble next nextLine hasNext sort min max abs add get remove put containsKey contains size isEmpty toString valueOf parseInt parseLong equals compareTo length charAt substring toCharArray'
);
const JAVA_SNIPPETS = [
  snippetCompletion('public static void main(String[] args) {\n\tScanner sc = new Scanner(System.in);\n\t${}\n}', { label: 'main', detail: 'main + scanner', section: 'Snippets' }),
  snippetCompletion('for (int ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${}\n}', { label: 'fori', detail: 'index loop', section: 'Snippets' }),
  snippetCompletion('System.out.println(${})', { label: 'sout', detail: 'println', section: 'Snippets' }),
  snippetCompletion('int t = sc.nextInt();\nwhile (t-- > 0) {\n\t${}\n}', { label: 'tcases', detail: 'test-case loop', section: 'Snippets' }),
];

const JS_KEYWORDS = kw(
  'async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static super switch this throw try typeof var void while with yield true false null undefined'
);
const JS_COMMON = fn(
  'require console process module JSON Math Number String Array Object Map Set Promise parseInt parseFloat isNaN isFinite log error readFileSync writeFileSync split join trim slice substring indexOf includes push pop shift unshift map filter reduce forEach find findIndex some every sort reverse keys values entries parse stringify max min abs floor ceil round toString'
);
const JS_SNIPPETS = [
  snippetCompletion('const ${lines} = require("fs").readFileSync(0, "utf8").split("\\n");', { label: 'readstdin', detail: 'read all stdin', section: 'Snippets' }),
  snippetCompletion('for (let ${i} = 0; ${i} < ${n}; ${i}++) {\n\t${}\n}', { label: 'fori', detail: 'index loop', section: 'Snippets' }),
  snippetCompletion('console.log(${})', { label: 'log', detail: 'console.log', section: 'Snippets' }),
  snippetCompletion('const t = parseInt(${next}());\nfor (let i = 0; i < t; i++) {\n\t${}\n}', { label: 'tcases', detail: 'test-case loop', section: 'Snippets' }),
];

// Language extension FACTORIES - each bundles its own completion sources.
// NOTE: each source needs its OWN data.of entry - an array value silently
// disables the whole "autocomplete" language-data key.
const languages = {
  cpp: () => [
    cpp(),
    cppLanguage.data.of({ autocomplete: completeFromList([...CPP_KEYWORDS, ...CPP_COMMON, ...CPP_SNIPPETS]) }),
    cppLanguage.data.of({ autocomplete: makeIdentifierCompletion(CPP_KEYWORDS.map((o) => o.label)) }),
  ],
  python: () => [
    python(),
    pythonLanguage.data.of({ autocomplete: completeFromList([...PYTHON_KEYWORDS, ...PYTHON_COMMON, ...PYTHON_SNIPPETS]) }),
    pythonLanguage.data.of({ autocomplete: makeIdentifierCompletion(PYTHON_KEYWORDS.map((o) => o.label)) }),
  ],
  java: () => [
    java(),
    javaLanguage.data.of({ autocomplete: completeFromList([...JAVA_KEYWORDS, ...JAVA_COMMON, ...JAVA_SNIPPETS]) }),
    javaLanguage.data.of({ autocomplete: makeIdentifierCompletion(JAVA_KEYWORDS.map((o) => o.label)) }),
  ],
  javascript: () => [
    javascript(),
    javascriptLanguage.data.of({ autocomplete: completeFromList([...JS_KEYWORDS, ...JS_COMMON, ...JS_SNIPPETS]) }),
    javascriptLanguage.data.of({ autocomplete: makeIdentifierCompletion(JS_KEYWORDS.map((o) => o.label)) }),
  ],
};

function create(parent, opts) {
  const langComp = new Compartment();
  const themeComp = new Compartment();

  const langExt = () => (languages[opts.language] || languages.cpp)();
  const themeExt = () => (opts.dark ? oneDark : lightTheme);

  const view = new EditorView({
    parent,
    doc: opts.doc || '',
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      drawSelection(),
      history(),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ icons: true, maxRenderedChunks: 50 }),
      EditorView.lineWrapping,
      indentUnit.of(INDENT), // 4 spaces everywhere: templates, Tab, auto-indent agree
      indentOnInput(), // typing } etc. snaps the line back out a level
      langComp.of(langExt()),
      themeComp.of(themeExt()),
      keymap.of([
        { key: 'Enter', run: smartNewline }, // before defaultKeymap: wins Enter
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && opts.onChange) opts.onChange(u.state.doc.toString());
      }),
      EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' } }),
    ],
  });

  return {
    getValue: () => view.state.doc.toString(),
    setValue: (text) => {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
    },
    setLanguage: (name) => {
      if (languages[name]) {
        opts.language = name;
        view.dispatch({ effects: langComp.reconfigure(languages[name]()) });
      }
    },
    setDark: (dark) => {
      opts.dark = dark;
      view.dispatch({ effects: themeComp.reconfigure(themeExt()) });
    },
    focus: () => view.focus(),
    view, // exposed for programmatic control (and tests)
  };
}

globalThis.CFEditor = { create, startCompletion, _smartNewline: smartNewline };

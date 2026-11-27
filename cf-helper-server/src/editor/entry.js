// CodeMirror 6 editor bundle entry — built by esbuild into public/editor.js.
// Exposes a global CFEditor with create(parent, opts) -> handle.
//
// opts: { language: 'cpp'|'python'|'java'|'javascript', dark: bool,
//         doc: string, onChange: (value) => void }
// handle: { getValue(), setLanguage(name), setDark(bool), focus() }

import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { python } from '@codemirror/lang-python';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching } from '@codemirror/language';
import { closeBrackets, autocompletion } from '@codemirror/autocomplete';

const languages = { cpp, python, java, javascript };
const lightTheme = syntaxHighlighting(defaultHighlightStyle);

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
      autocompletion(),
      EditorView.lineWrapping,
      langComp.of(langExt()),
      themeComp.of(themeExt()),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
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
  };
}

globalThis.CFEditor = { create };

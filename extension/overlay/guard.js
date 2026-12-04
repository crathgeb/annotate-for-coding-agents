// Loads before the page's own scripts (document_start), so its listeners run first: while you type in a
// Annotate for Coding Agents note box, the page's keyboard shortcuts never see your keys. The note box handles them
// (Enter sends, Esc closes); the letters still type, since nothing here prevents their default.
// A classic script in the same isolated world as overlay.js, which it reaches through globalThis.
(function () {
  if (globalThis.__vibeAnnotateGuard) return;
  globalThis.__vibeAnnotateGuard = true;
  for (const type of ['keydown', 'keypress', 'keyup']) {
    addEventListener(
      type,
      (e) => {
        const v = globalThis.__vibeAnnotate;
        if (!v || !v.typing || !v.typing()) return;
        v.onEditorKey(e);
        e.stopImmediatePropagation();
      },
      true,
    );
  }
})();

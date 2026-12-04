// Geometry for marks on a live page: a stable selector for an element, and anchoring a mark to the
// element under it so it follows the element when the page reflows or reloads.
//
// A classic script (content scripts can't be modules): it defines globalThis.VibeAnnotateGeometry. The
// tests load it in a vm context with a small DOM stand-in.
(function () {
  const MAX_DEPTH = 8;

  const cssEscape = (s) => (globalThis.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`));

  // Class names that change between builds (CSS modules, styled-components…) make poor selectors.
  const stableClass = (c) => c && !/^(css|sc|jsx|svelte|emotion)-/.test(c) && !/[0-9a-f]{5,}/i.test(c) && !/__[a-z0-9]{5,}$/i.test(c) && c.length < 40;

  /** A selector that finds this element again, as short as stays unique. */
  function selectorFor(el, root) {
    const doc = el.ownerDocument;
    const scope = root || doc;
    if (!el || el.nodeType !== 1) return '';
    const unique = (sel) => {
      try {
        return scope.querySelectorAll(sel).length === 1;
      } catch {
        return false;
      }
    };
    for (const attr of ['data-testid', 'data-test', 'data-cy', 'id']) {
      const v = el.getAttribute(attr);
      if (v && (attr !== 'id' || !/\d{3,}/.test(v))) {
        const sel = attr === 'id' ? `#${cssEscape(v)}` : `[${attr}="${v.replace(/"/g, '\\"')}"]`;
        if (unique(sel)) return sel;
      }
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== doc.documentElement && parts.length < MAX_DEPTH) {
      let part = node.localName;
      const id = node.getAttribute('id');
      if (id && !/\d{3,}/.test(id) && unique(`#${cssEscape(id)}`)) {
        parts.unshift(`#${cssEscape(id)}`);
        break;
      }
      const classes = [...(node.classList || [])].filter(stableClass).slice(0, 2);
      if (classes.length) part += classes.map((c) => `.${cssEscape(c)}`).join('');
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === node.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      const sel = parts.join(' > ');
      if (unique(sel)) return sel;
      node = parent;
    }
    return parts.join(' > ');
  }

  /** The element's visible text, trimmed to n characters. */
  function textOf(el, n = 120) {
    const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }

  /** The element's opening tag and a little of its contents, for the worker to search the code with. */
  function htmlOf(el, n = 600) {
    const h = (el.outerHTML || '').replace(/\s+/g, ' ');
    return h.length > n ? h.slice(0, n - 1) + '…' : h;
  }

  /** An element's box in document coordinates. */
  function docRect(el) {
    const r = el.getBoundingClientRect();
    const win = el.ownerDocument.defaultView;
    return { x: r.left + win.scrollX, y: r.top + win.scrollY, w: r.width, h: r.height };
  }

  /** The point a mark points at: a pin's point, a box's or ellipse's centre, an arrow's head. */
  function anchorPoint(mark) {
    if ((mark.shape === 'arrow' || mark.shape === 'pen') && mark.points?.length) {
      const p = mark.shape === 'arrow' ? mark.points[mark.points.length - 1] : mark.points[0];
      return { x: p[0], y: p[1] };
    }
    if (mark.shape === 'box' || mark.shape === 'ellipse') return { x: mark.x + mark.w / 2, y: mark.y + mark.h / 2 };
    return { x: mark.x, y: mark.y };
  }

  /**
   * Where the mark is relative to its target: how far its origin is from the target's top-left, as a
   * fraction of the target's size. Stored on the note as target.at so the mark can follow the element.
   */
  function relativeTo(mark, rect) {
    const fx = rect.w ? (mark.x - rect.x) / rect.w : 0;
    const fy = rect.h ? (mark.y - rect.y) / rect.h : 0;
    return { fx, fy, w: rect.w, h: rect.h };
  }

  /**
   * The mark moved so it sits where it did on its target, now that the target is at `rect`. A box or
   * ellipse scales with its target; points move with its origin. Returns a new mark.
   */
  function follow(mark, at, rect) {
    if (!at) return mark;
    const x = rect.x + at.fx * rect.w;
    const y = rect.y + at.fy * rect.h;
    const dx = x - mark.x;
    const dy = y - mark.y;
    const sx = at.w ? rect.w / at.w : 1;
    const sy = at.h ? rect.h / at.h : 1;
    const out = { ...mark, x, y };
    if (mark.shape === 'box' || mark.shape === 'ellipse') {
      out.w = mark.w * sx;
      out.h = mark.h * sy;
    }
    if (mark.points) out.points = mark.points.map(([px, py]) => [px + dx, py + dy]);
    return out;
  }

  /** The box around a list of points. */
  function bounds(points) {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  /** Drop points closer than `min` px to the last kept one, so a pen stroke stays small. */
  function simplify(points, min = 2) {
    const out = [];
    for (const p of points) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= min) out.push(p);
    }
    return out;
  }

  globalThis.VibeAnnotateGeometry = { selectorFor, textOf, htmlOf, docRect, anchorPoint, relativeTo, follow, bounds, simplify };
})();

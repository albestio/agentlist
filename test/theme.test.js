import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
const theme = await readFile(new URL("../public/theme.js", import.meta.url), "utf8");
const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");

test("the theme is applied before the stylesheet, from an external script", () => {
  const head = html.slice(0, html.indexOf("</head>"));
  const scriptAt = head.indexOf('<script src="/theme.js">');
  const styleAt = head.indexOf('href="/styles.css"');
  assert.ok(scriptAt > 0, "the head must load /theme.js");
  assert.ok(scriptAt < styleAt, "the theme script must run before the stylesheet paints");
  // The server sends a Content-Security-Policy without 'unsafe-inline', so an
  // inline script would be blocked and the page would flash the wrong theme.
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
  assert.deepEqual(inline.map((match) => match[0]), [], "no inline script may rely on CSP allowances");
});

test("dark is the default and only an explicit light choice overrides it", () => {
  assert.match(theme, /const KEY = "agentList\.theme"/, "the storage key must be the theme preference");
  assert.match(theme, /localStorage\.getItem\(KEY\)/);
  assert.match(theme, /stored === "light" \? "light" : "dark"/, "a missing or unknown value must fall back to dark");
  assert.match(theme, /document\.documentElement\.dataset\.theme =/);
  // Reading storage can throw in a private window; that must not leave the page unstyled.
  assert.match(theme, /catch\s*\{/);
});

test("the toggle is a real button with its state exposed", () => {
  assert.match(html, /<button[^>]*id="theme-toggle"[^>]*aria-pressed="true"/);
  // Icon-only controls need an accessible name; the glyphs themselves are decoration.
  assert.match(html, /<button[^>]*id="theme-toggle"[^>]*aria-label="Dark theme"/);
  const button = /<button[^>]*id="theme-toggle"[\s\S]*?<\/button>/.exec(html)[0];
  const icons = [...button.matchAll(/<svg[^>]*aria-hidden="true"[^>]*>/g)];
  assert.equal(icons.length, 2, "both theme glyphs are decoration and hidden from assistive tech");
  assert.equal(/<span\b|<p>|<div\b/.test(button), false, "the control carries no text, so it stays minimal");
  assert.match(app, /themeToggle\.setAttribute\("aria-pressed"/);
  assert.match(app, /localStorage\.setItem\("agentList\.theme", theme\)/);
  assert.match(app, /addEventListener\("click"/);
});

test("both themes are pinned through color-scheme, next to the token pairs", () => {
  assert.match(css, /:root\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark/);
  assert.match(css, /:root\[data-theme="light"\]\s*\{\s*color-scheme:\s*light/);
  // The pair declaration stays, so the tokens keep resolving through light-dark().
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*light dark/);
});

test("the theme control is styled as a secondary icon button", () => {
  const shared = /\.icon-button\s*\{([^}]*)\}/.exec(css);
  assert.ok(shared, "the icon button base rule must exist");
  assert.match(shared[1], /width:\s*2rem/, "a 2rem target stays comfortably tappable");
  assert.match(shared[1], /color:\s*var\(--fgColor-muted\)/, "muted by contrast, not by size or legibility");
  assert.match(shared[1], /background:\s*transparent/);
  const themeRule = /\.theme-toggle\s*\{([^}]*)\}/.exec(css);
  assert.match(themeRule[1], /align-self:\s*center/, "it sits in the header corner, optically centred with the fields");
  // The files toggle is the same kind of control, so it shares the base rule.
  assert.match(html, /<button[^>]*id="tree-toggle"[^>]*class="icon-button tree-toggle"/);
  assert.equal(/treeToggle\.textContent/.test(app), false, "the glyph must never be overwritten with a label");
  // Only the current theme's glyph is painted.
  assert.match(css, /:root\[data-theme="dark"\]\s+\.theme-icon-light\s*\{\s*display:\s*none/);
  assert.match(css, /:root\[data-theme="light"\]\s+\.theme-icon-dark\s*\{\s*display:\s*none/);
});

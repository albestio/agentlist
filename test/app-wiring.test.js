import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");

// app.js calls its own helpers by bare name. A helper that is renamed, dropped
// or never defined becomes a ReferenceError inside the handler, which is a
// silent failure: the view keeps showing the previous data and no error reaches
// the page. That is how the ecosystem selector kept listing Pi agents after
// switching to Claude.
//
// The check is derived from the source, not from a list of names to remember.
// Anything called by bare name must be declared at the top level, imported, or
// be a platform global named here. A new helper needs no maintenance; a typo or
// a deleted function fails without anyone updating a list.
//
// Scope: direct calls only. A helper passed by reference, as in
// window.addEventListener("ping", ghostHelper), or handed to a callback and
// looked up later, is invisible to this check; so is a helper invoked through
// an object it was stored on. Renaming those stays a job for the editor and for
// a human reading the handler, not for this test.
const PLATFORM = new Set([
  "Error",
  "Map",
  "Set",
  "String",
  "URLSearchParams",
  "encodeURIComponent",
  "fetch",
]);

// `name (` now counts as a call, so the words that introduce a parenthesised
// expression have to be taken back out: without this, `if (` declares a helper
// called `if`. These are the keywords app.js can put before a `(`.
const KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "function",
  "return",
  "typeof",
  "new",
  "void",
  "delete",
  "do",
  "else",
  "in",
  "of",
  "instanceof",
  "await",
  "async",
  "yield",
  "throw",
  "case",
  "try",
  "finally",
  "class",
  "super",
  "import",
  "export",
]);

// A definition must reach module scope. A nested `function` is not a helper the
// rest of the module can call, so it does not count: `^` means column 0.
function defined(source) {
  const names = new Set();
  for (const [, name] of source.matchAll(/^(?:async\s+)?function\s+([\w$]+)\s*\(/gm)) names.add(name);
  for (const [, name] of source.matchAll(/^(?:const|let|var)\s+([\w$]+)\s*=/gm)) names.add(name);
  for (const [, name] of source.matchAll(/^class\s+([\w$]+)\s*\{/gm)) names.add(name);
  return names;
}

function imported(source) {
  const names = new Set();
  for (const [, list] of source.matchAll(/^import\s*\{([^}]*)\}\s*from/gm)) {
    for (const part of list.split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
}

// Comments and literals carry prose, and prose has parentheses. Blank them out
// before looking for calls, so a comment that says "failed (" is not read as a
// call to a function named failed. Positions are preserved, which keeps the
// regex above able to anchor on column 0.
//
// Literals nest: a template literal can hold `${...}` code, and that code can
// hold comments, strings and another template. A stack of frames keeps track of
// where we are instead of guessing, so the backtick that closes a template
// after an interpolation is read as a closer and not as the opener of a new
// string that would swallow the rest of the file. Every character stays in
// place: comments and literal text become spaces, newlines survive, and the
// bodies of `${...}` are scanned as the code they are.
function stripCommentsAndLiterals(source) {
  const out = source.split("");
  const blank = (i) => {
    if (i < out.length && out[i] !== "\n") out[i] = " ";
  };
  // The bottom frame is module-level code, where braces are ordinary syntax.
  // An interpolation pushes a non-root code frame that counts its own braces so
  // a `}` only ends the interpolation when it closes the one that opened it.
  const stack = [{ type: "code", depth: 0, root: true }];
  let lastSignificant = "";
  for (let i = 0; i < source.length; i += 1) {
    const frame = stack[stack.length - 1];
    const char = source[i];
    const next = source[i + 1];

    if (frame.type === "line") {
      if (char === "\n") stack.pop();
      else blank(i);
      continue;
    }
    if (frame.type === "block") {
      if (char === "*" && next === "/") {
        blank(i);
        blank(i + 1);
        stack.pop();
        i += 1;
        continue;
      }
      blank(i);
      continue;
    }
    if (frame.type === "string" || frame.type === "template") {
      if (char === "\\") {
        blank(i);
        blank(i + 1);
        i += 1;
        continue;
      }
      if (frame.type === "template" && char === "$" && next === "{") {
        // The interpolation is code again, not literal text.
        blank(i);
        blank(i + 1);
        stack.push({ type: "code", depth: 0, root: false });
        i += 1;
        continue;
      }
      blank(i);
      if (char === frame.quote) stack.pop();
      lastSignificant = char;
      continue;
    }

    if (char === "/" && next === "/") {
      blank(i);
      blank(i + 1);
      stack.push({ type: "line" });
      i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blank(i);
      blank(i + 1);
      stack.push({ type: "block" });
      i += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      blank(i);
      stack.push({ type: "string", quote: char });
      continue;
    }
    if (char === "`") {
      blank(i);
      stack.push({ type: "template", quote: "`" });
      continue;
    }
    if (char === "/" && /[=(,:!&|?{};\[]/.test(lastSignificant)) {
      // A regular expression literal, e.g. /[\\/]+$/.
      let j = i + 1;
      let inClass = false;
      while (j < source.length) {
        if (source[j] === "\\") {
          j += 2;
          continue;
        }
        if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
        else if (source[j] === "/" && !inClass) break;
        j += 1;
      }
      for (let k = i; k <= j; k += 1) blank(k);
      i = j;
      lastSignificant = "/";
      continue;
    }
    if (!frame.root) {
      if (char === "{") {
        frame.depth += 1;
      } else if (char === "}") {
        if (frame.depth === 0) {
          // This `}` closes the interpolation: back to the template literal.
          blank(i);
          stack.pop();
          continue;
        }
        frame.depth -= 1;
      }
    }
    if (!/\s/.test(char)) lastSignificant = char;
  }
  return out.join("");
}

// `name(`, `name (` and `name?.(` are the same call: a space before the
// parentheses and optional chaining are both ways to write it, and a missed
// call is a helper nobody checks.
function bareCalls(source) {
  const code = stripCommentsAndLiterals(source);
  const names = new Set();
  for (const [, name] of code.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*(?:\?\.\s*)?\(/g)) names.add(name);
  return names;
}

function unresolved(source) {
  const known = new Set([...defined(source), ...imported(source), ...PLATFORM]);
  return [...bareCalls(source)].filter((name) => !known.has(name) && !KEYWORDS.has(name)).sort();
}

test("every helper app.js calls by name exists at module scope or is imported", () => {
  const missing = unresolved(app);
  assert.deepEqual(
    missing,
    [],
    "called but never defined at the top level, imported or a platform global: " + missing.join(", "),
  );
});

test("the wiring check sees a helper that was renamed away, not just a known list", () => {
  const broken = app.replace(/^function reloadActiveView\(\) \{/m, "function reloadActiveViewRenamed() {");
  assert.deepEqual(unresolved(broken), ["reloadActiveView"]);
  assert.deepEqual(unresolved(app), [], "the real file is clean, so the check above means something");
});

test("a definition nested inside another function does not count as a helper", () => {
  const nested = app.replace(/^function reloadActiveView\(\) \{/m, "  function reloadActiveView() {");
  assert.deepEqual(unresolved(nested), ["reloadActiveView"]);
});

test("comments and literals are not read as calls", () => {
  const prose = '// call failure(\nconst s = "Request failed (";\ntouch(1);\nfunction touch() {}\n';
  assert.deepEqual(unresolved(prose), []);
});

test("a template literal with an interpolation does not blind the rest of the file", () => {
  // The interpolation is code and its call has to be seen; the call after the
  // closing backtick has to be seen too, instead of being swallowed as if the
  // closing backtick opened a new string.
  const source = "const label = `rows ${ghostInside()} of ${total}`;\nghostHelper();\n";
  assert.deepEqual(unresolved(source), ["ghostHelper", "ghostInside"]);
});

test("a space before the parentheses, and optional chaining, are still calls", () => {
  const source = "ghostHelper ();\nrefreshTree?.();\n";
  assert.deepEqual(unresolved(source), ["ghostHelper", "refreshTree"]);
});

test("keywords in front of a parenthesis are not read as names", () => {
  const source = [
    "function guard(n) {",
    "  if (n) return (n);",
    "  for (let i = 0; i < n; i += 1) {}",
    "  switch (n) {}",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(unresolved(source), []);
});

test("the wider call pattern invents no name in the real file", () => {
  // A wider pattern can only be trusted if the file it runs on stays clean.
  assert.deepEqual(unresolved(app), [], "the real file reports no name the check cannot resolve");
});

test("the ecosystem selector reloads the active view instead of only updating state", () => {
  const handler = /el\("ecosystem"\)\.addEventListener\("change"[\s\S]*?\n\}\);/.exec(app);
  assert.ok(handler, "the ecosystem change handler must exist");
  assert.match(handler[0], /state\.ecosystem = event\.target\.value/);
  assert.match(handler[0], /reloadActiveView\(\)/);
  assert.match(handler[0], /storeEcosystem\(/);
});

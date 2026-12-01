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
// Scope, in both directions:
//
// Covered. Every name app.js calls with a `(` — `name(`, `name (` and
// `name?.(` — must be declared at module scope, imported, or a platform global;
// and every bare name app.js mentions must be bound somewhere, imported, a
// platform global or a language word. The second half is what catches a helper
// passed by reference, as in `addEventListener("click", clearFilters)`, where
// a rename leaves a ReferenceError the call check can never see.
//
// Not covered. A name reached through a container is invisible: a helper stored
// on an object and invoked later (`handlers[name]()`, `tree.cache.get(name)`), a
// name looked up from a string built at runtime, and a dynamic `import()`. A
// binding in the wrong scope also passes, because this check is textual: a
// local that shadows a module helper, or a helper declared inside another
// function and referenced from there, resolves. Those stay a job for the editor
// and for a human reading the handler, not for this test.
const PLATFORM = new Set([
  "Array",
  "Error",
  "Map",
  "Math",
  "Object",
  "Set",
  "String",
  "URLSearchParams",
  "document",
  "encodeURIComponent",
  "fetch",
  "globalThis",
  "history",
  "location",
  "undefined",
  "window",
]);

// `name (` counts as a call, so the words that introduce a parenthesised
// expression have to be taken back out: without this, `if (` declares a helper
// called `if`. Reading every bare name instead of only calls adds the rest: the
// declaration words and the literals are not names to resolve either. Reserved
// words only, so a helper called `get` or `set` is still checked.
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
  "const",
  "let",
  "var",
  "this",
  "true",
  "false",
  "null",
  "break",
  "continue",
  "default",
  "extends",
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

// A reference resolves through any binding, at any indentation: a function, a
// class, a variable declaration with a destructuring pattern, a parameter, a
// catch binding or a loop binding. This is deliberately wider than defined(),
// which only accepts module scope: a local is a fine answer to "does this name
// exist", and is no answer at all to "can the module call this helper".
function bound(source) {
  const names = new Set();
  const addPattern = (pattern) => {
    for (const [, name] of pattern.matchAll(/([A-Za-z_$][\w$]*)/g)) names.add(name);
  };
  for (const [, name, params] of source.matchAll(/\bfunction\s*\*?\s*([\w$]*)\s*\(([^()]*)\)/g)) {
    names.add(name);
    addPattern(params);
  }
  for (const [, name] of source.matchAll(/\bclass\s+([\w$]+)/g)) names.add(name);
  // Only name-ish characters, so a declaration without an `=` cannot reach the
  // `=` of a later statement and call its code a binding pattern.
  for (const [, pattern] of source.matchAll(/\b(?:const|let|var)\s+([\w$ \t{},[\]]*?)\s*=/g)) addPattern(pattern);
  for (const [, head] of source.matchAll(/\bfor\s*\(\s*(?:(?:const|let|var)\s+)?([^;)]*?)\s+(?:of|in)\b/g)) addPattern(head);
  for (const [, params] of source.matchAll(/\(([^()]*)\)\s*=>/g)) addPattern(params);
  for (const [, name] of source.matchAll(/([A-Za-z_$][\w$]*)\s*=>/g)) names.add(name);
  for (const [, name] of source.matchAll(/\bcatch\s*\(\s*([\w$]+)/g)) names.add(name);
  return names;
}

// An `import` clause is a declaration, not a use: blank it out before reading
// references, so `from` is not mistaken for a name and the imported names reach
// the known set through imported() only.
function withoutImports(code) {
  return code.replace(/^import\b[^;]*;/gm, (statement) => statement.replace(/[^\n]/g, " "));
}

// Every bare name in the source, minus the positions that are not references:
// property access (`state.q`, `state?.q`), object keys (`{ key: value }`) and
// label declarations (`outer:`), which break/continue reach through the known
// set instead. A spread (`...rest`) is a reference, so a dot preceded by another
// dot is not property access.
function unbound(source) {
  const code = withoutImports(stripCommentsAndLiterals(source));
  const known = new Set([...bound(source), ...imported(source), ...PLATFORM]);
  const labels = new Set();
  const missing = new Set();
  const adjacent = (from, step) => {
    let i = from;
    while (i >= 0 && i < code.length && /\s/.test(code[i])) i += step;
    return i >= 0 && i < code.length ? i : -1;
  };
  for (const match of code.matchAll(/(?:^|[^A-Za-z0-9_$])([A-Za-z_$][\w$]*)/g)) {
    const name = match[1];
    const start = match.index + match[0].length - name.length;
    const before = adjacent(start - 1, -1);
    const after = adjacent(start + name.length, 1);
    const previous = before < 0 ? "" : code[before];
    const next = after < 0 ? "" : code[after];
    if (previous === "." && code[before - 1] !== ".") continue;
    if (next === ":") {
      if (previous === "{" || previous === ",") continue;
      if (previous === ";" || previous === "}" || previous === "") {
        labels.add(name);
        continue;
      }
    }
    if (known.has(name) || labels.has(name) || KEYWORDS.has(name)) continue;
    missing.add(name);
  }
  return [...missing].sort();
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

test("a helper passed by reference must be declared, not only called", () => {
  // The hole this closes: `addEventListener("click", clearFilters)` never puts
  // clearFilters before a `(`, so the call check cannot see it. A helper renamed
  // away while only referenced this way stays a silent failure.
  const ghost = 'const el = (id) => id;\nel("go").addEventListener("click", ghostHelper);\n';
  assert.deepEqual(unbound(ghost), ["ghostHelper"]);
  assert.deepEqual(unbound(ghost + "function ghostHelper() {}\n"), []);
});

test("the reference check sees a handler whose definition was renamed away", () => {
  const renamed = app.replace(/^function clearFilters\(\) \{/m, "function clearFiltersRenamed() {");
  assert.deepEqual(unbound(renamed), ["clearFilters"]);
  assert.deepEqual(unbound(app), [], "the real file is clean, so the check above means something");
});

test("a local, a parameter and a catch binding resolve a reference", () => {
  const source = [
    "function touch(value) {",
    "  const label = value + 1;",
    "  try { return label; } catch (error) { return error; }",
    "}",
    "for (const item of [1]) touch(item);",
    "",
  ].join("\n");
  assert.deepEqual(unbound(source), []);
});

test("object keys, labels and property access are not references", () => {
  const source = [
    'const state = { count: 0, other: 1 };',
    'state.count = state["other"];',
    "outer: for (;;) break outer;",
  ].join("\n");
  assert.deepEqual(unbound(source), []);
});

test("the ecosystem selector reloads the active view instead of only updating state", () => {
  const handler = /el\("ecosystem"\)\.addEventListener\("change"[\s\S]*?\n\}\);/.exec(app);
  assert.ok(handler, "the ecosystem change handler must exist");
  assert.match(handler[0], /state\.ecosystem = event\.target\.value/);
  assert.match(handler[0], /reloadActiveView\(\)/);
  assert.match(handler[0], /storeEcosystem\(/);
});

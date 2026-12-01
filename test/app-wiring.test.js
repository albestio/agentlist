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
const PLATFORM = new Set([
  "Error",
  "Map",
  "Set",
  "String",
  "URLSearchParams",
  "encodeURIComponent",
  "fetch",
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
function stripCommentsAndLiterals(source) {
  const out = [...source];
  const blank = (from, to) => {
    for (let i = from; i < to && i < out.length; i += 1) if (out[i] !== "\n") out[i] = " ";
  };
  const templateDepths = [];
  let lastSignificant = "";
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      blank(i, end === -1 ? source.length : end);
      i = end === -1 ? source.length : end - 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      blank(i, end === -1 ? source.length : end + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === "\\") {
          j += 2;
          continue;
        }
        if (char === "`" && source[j] === "$" && source[j + 1] === "{") {
          // Keep the interpolation: it is code, and it may call a helper.
          templateDepths.push(1);
          break;
        }
        if (source[j] === char) break;
        j += 1;
      }
      blank(i, Math.min(j + 1, source.length));
      if (char === "`") {
        // Resume inside the interpolation, if the literal opened one.
        const open = source.indexOf("${", i);
        if (open !== -1 && open < j) {
          i = open + 1;
          continue;
        }
      }
      i = j;
      lastSignificant = char;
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
      blank(i, Math.min(j + 1, source.length));
      i = j;
      lastSignificant = "/";
      continue;
    }
    if (char === "}" && templateDepths.length > 0) {
      templateDepths.pop();
    }
    if (!/\s/.test(char)) lastSignificant = char;
  }
  return out.join("");
}

// `name(` with no space, so `async () => {}` and `if (` are not calls.
function bareCalls(source) {
  const code = stripCommentsAndLiterals(source);
  const names = new Set();
  for (const [, name] of code.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\(/g)) names.add(name);
  return names;
}

function unresolved(source) {
  const known = new Set([...defined(source), ...imported(source), ...PLATFORM]);
  return [...bareCalls(source)].filter((name) => !known.has(name)).sort();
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

test("the ecosystem selector reloads the active view instead of only updating state", () => {
  const handler = /el\("ecosystem"\)\.addEventListener\("change"[\s\S]*?\n\}\);/.exec(app);
  assert.ok(handler, "the ecosystem change handler must exist");
  assert.match(handler[0], /state\.ecosystem = event\.target\.value/);
  assert.match(handler[0], /reloadActiveView\(\)/);
  assert.match(handler[0], /storeEcosystem\(/);
});

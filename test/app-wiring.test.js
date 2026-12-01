import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");

// Handlers call helpers by bare name. A helper that is renamed or dropped
// becomes a ReferenceError inside the handler, which silently leaves the view
// showing the previous data: exactly the failure that made the ecosystem
// selector keep listing Pi agents after switching to Claude.
const INTERNAL_HELPERS = [
  "loadReport",
  "loadDocs",
  "reloadActiveView",
  "renderList",
  "renderDocs",
  "renderDetail",
  "renderSources",
  "syncUrl",
  "announce",
  "refreshTree",
];

function isDefined(source, name) {
  const declaration = new RegExp(`(?:^|\\n)(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const binding = new RegExp(`(?:^|\\n)(?:const|let|var)\\s+${name}\\s*=`);
  const imported = new RegExp(`(?:^|\\n)import\\s+[^;]*\\b${name}\\b[^;]*;`);
  return declaration.test(source) || binding.test(source) || imported.test(source);
}

test("every helper the handlers call is defined in app.js", () => {
  const missing = INTERNAL_HELPERS.filter((name) => !isDefined(app, name));
  assert.deepEqual(missing, [], "these helpers are called but never defined: " + missing.join(", "));
});

test("the ecosystem selector reloads the active view instead of only updating state", () => {
  const handler = /el\("ecosystem"\)\.addEventListener\("change"[\s\S]*?\n\}\);/.exec(app);
  assert.ok(handler, "the ecosystem change handler must exist");
  assert.match(handler[0], /state\.ecosystem = event\.target\.value/);
  assert.match(handler[0], /reloadActiveView\(\)/);
  assert.match(handler[0], /storeEcosystem\(/);
});

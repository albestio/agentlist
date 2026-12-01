import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { listDirectories, MAX_ENTRIES } from "../src/tree.js";
import { createServer } from "../src/server.js";

const INVALID_DIR_ERROR = "Invalid dir: it must be an existing directory";

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "agentlist-tree-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("listDirectories returns one level of directories, sorted, dot-directories flagged", async (t) => {
  const root = resolve(await scratch(t));
  // Created out of alphabetical order on purpose: readdir order must not leak.
  await mkdir(join(root, "beta"));
  await mkdir(join(root, "alpha", "nested"), { recursive: true });
  await mkdir(join(root, ".github"));
  await writeFile(join(root, "notes.md"), "not a directory\n");
  await writeFile(join(root, "alpha", "SKILL.md"), "---\nname: demo\n---\nbody\n");

  const result = await listDirectories(root);

  assert.equal(result.status, "ok");
  assert.equal(result.dir, root);
  assert.equal(result.parent, dirname(root));
  assert.equal(result.truncated, false);
  assert.deepEqual(result.entries, [
    { name: ".github", path: join(root, ".github"), hidden: true },
    { name: "alpha", path: join(root, "alpha"), hidden: false },
    { name: "beta", path: join(root, "beta"), hidden: false },
  ]);
  // Nesting one level deep is the contract: alpha is listed, alpha/nested is not.
  assert.deepEqual(result.entries.map((entry) => entry.name).filter((name) => name === "nested"), []);
  const names = result.entries.map((entry) => entry.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)), "entries are sorted by name");
  // No file names, sizes or contents in the payload (S5).
  const payload = JSON.stringify(result);
  for (const file of ["notes.md", "SKILL.md", "body"]) {
    assert.equal(payload.includes(file), false, file + " must never appear in the payload");
  }
  for (const entry of result.entries) assert.deepEqual(Object.keys(entry).sort(), ["hidden", "name", "path"]);
});

test("a directory that is not a directory is invalid, never an exception", async (t) => {
  const root = resolve(await scratch(t));
  const file = join(root, "notes.md");
  await writeFile(file, "text\n");

  for (const value of [null, undefined, "", join(root, "missing"), file]) {
    const result = await listDirectories(value);
    assert.equal(result.status, "invalid", "value " + JSON.stringify(value) + " must be invalid");
  }
});

test("a symlink to a directory counts, a symlink to a file does not", async (t) => {
  const root = resolve(await scratch(t));
  await mkdir(join(root, "alpha"));
  await writeFile(join(root, "notes.md"), "text\n");
  await symlink(join(root, "alpha"), join(root, "link-dir"));
  await symlink(join(root, "notes.md"), join(root, "link-file"));
  await symlink(join(root, "gone"), join(root, "link-broken"));

  const result = await listDirectories(root);

  assert.equal(result.status, "ok");
  assert.deepEqual(result.entries.map((entry) => entry.name), ["alpha", "link-dir"]);
});

test("the filesystem root is its own parent", async (t) => {
  const result = await listDirectories("/");
  assert.equal(result.status, "ok");
  assert.equal(result.dir, "/");
  assert.equal(result.parent, "/");
});

test("a listing is capped and reports truncation", async (t) => {
  const root = resolve(await scratch(t));
  for (let index = 0; index < MAX_ENTRIES + 2; index += 1) {
    await mkdir(join(root, "d" + String(index).padStart(3, "0")));
  }

  const result = await listDirectories(root);

  assert.equal(result.status, "ok");
  assert.equal(result.truncated, true);
  assert.equal(result.entries.length, MAX_ENTRIES);
  assert.equal(result.entries[0].name, "d000");
  assert.equal(result.entries.at(-1).name, "d" + String(MAX_ENTRIES - 1).padStart(3, "0"));
});

test("an unreadable directory is reported without exposing the reason to the client", async (t) => {
  const root = resolve(await scratch(t));
  const locked = join(root, "locked");
  await mkdir(join(locked, "inner"), { recursive: true });
  await chmod(locked, 0o000);

  try {
    const result = await listDirectories(locked);

    assert.equal(result.status, "unreadable");
    assert.match(result.message, /EACCES|permission denied/i, "the details are kept for console.error");
    assert.equal(Object.hasOwn(result, "entries"), false, "an unreadable directory never returns a listing");
  } finally {
    // Restore the mode inside the test body: the scratch teardown was
    // registered first, so a hook here would still run after it.
    await chmod(locked, 0o755).catch(() => {});
  }
});

async function serve(t, cwd) {
  const root = cwd;
  const server = createServer({
    agentHome: join(root, "agent-home"),
    agentsHome: join(root, "agents-home"),
    claudeHome: join(root, "claude-home"),
    cwd: root,
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  return "http://127.0.0.1:" + server.address().port;
}

test("GET /api/tree serves one level of directories with hardening headers", async (t) => {
  const root = resolve(await scratch(t));
  const project = join(root, "career-ops");
  await mkdir(project, { recursive: true });
  await mkdir(join(root, ".github"));
  await writeFile(join(root, "README.md"), "text\n");
  const base = await serve(t, project);

  const response = await fetch(base + "/api/tree?dir=" + encodeURIComponent(root));

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("content-security-policy") || "", /default-src 'self'/);
  const body = await response.json();
  assert.deepEqual(body, {
    dir: root,
    parent: dirname(root),
    entries: [
      { name: ".github", path: join(root, ".github"), hidden: true },
      { name: "career-ops", path: join(root, "career-ops"), hidden: false },
    ],
    truncated: false,
  });
  assert.equal(JSON.stringify(body).includes("README.md"), false, "a file name must never be served");
});

test("GET /api/tree rejects a missing or non-directory dir with the fixed message", async (t) => {
  const root = resolve(await scratch(t));
  const file = join(root, "notes.md");
  await writeFile(file, "text\n");
  const base = await serve(t, root);

  for (const query of ["", "?dir=", "?dir=" + encodeURIComponent(join(root, "missing")), "?dir=" + encodeURIComponent(file)]) {
    const response = await fetch(base + "/api/tree" + query);
    assert.equal(response.status, 400, "query " + JSON.stringify(query) + " must be rejected");
    const body = await response.json();
    assert.deepEqual(body, { error: INVALID_DIR_ERROR });
  }
});

test("GET /api/tree answers without a cwd and rejects a non-loopback Host", async (t) => {
  const root = resolve(await scratch(t));
  await mkdir(join(root, "alpha"));
  const server = createServer({ cwd: root, agentHome: join(root, "a"), agentsHome: join(root, "b"), claudeHome: join(root, "c") });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => new Promise((done) => server.close(done)));
  const port = server.address().port;
  const path = "/api/tree?dir=" + encodeURIComponent(root);

  const loopback = await rawRequest(port, path, { host: "127.0.0.1:" + port });
  assert.equal(loopback.status, 200, "the tree endpoint only needs dir");
  const foreign = await rawRequest(port, path, { host: "evil.example" });
  assert.equal(foreign.status, 403);
  assert.match(JSON.parse(foreign.body).error, /Host not allowed/);
});

test("GET /api/tree reports an unreadable directory as 403 with a generic message", async (t) => {
  const root = resolve(await scratch(t));
  const locked = join(root, "locked");
  await mkdir(locked);
  const base = await serve(t, root);
  await chmod(locked, 0o000);

  const logged = [];
  const original = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const response = await fetch(base + "/api/tree?dir=" + encodeURIComponent(locked));

    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.error, "Directory is not readable");
    assert.equal(JSON.stringify(body).includes(locked), false, "the path stays out of the response");
    assert.equal(JSON.stringify(body).includes(basename(locked)), false);
    assert.equal(logged.some((line) => line.includes(locked)), true, "the details go to console.error");
  } finally {
    console.error = original;
    await chmod(locked, 0o755).catch(() => {});
  }
});

function rawRequest(port, path, headers) {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => done({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on("error", fail);
    req.end();
  });
}

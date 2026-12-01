import { readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * Hard cap on one level. The panel is a project switcher, not a file manager
 * (S5); a directory with thousands of siblings only needs to be browsable.
 */
export const MAX_ENTRIES = 500;

/** A path is a directory when it is one directly, or through a symlink. */
async function isDirectory(path, dirent) {
  if (dirent.isDirectory()) return true;
  if (!dirent.isSymbolicLink()) return false;
  try {
    return (await stat(path)).isDirectory();
  } catch {
    // A broken symlink is not a directory.
    return false;
  }
}

/**
 * One level of directories, for the project switcher panel.
 *
 * The result is a discriminated object instead of an exception so the two
 * failure modes stay distinguishable: `invalid` (missing, gone, or a file) and
 * `unreadable` (exists but listing it failed, e.g. EACCES). Only directory
 * names are ever returned: no file names, sizes or contents (S5).
 */
export async function listDirectories(dir) {
  if (typeof dir !== "string" || dir === "") return { status: "invalid" };
  const target = resolve(dir);
  let info;
  try {
    info = await stat(target);
  } catch {
    return { status: "invalid" };
  }
  if (!info.isDirectory()) return { status: "invalid" };

  let dirents;
  try {
    dirents = await readdir(target, { withFileTypes: true });
  } catch (error) {
    return { status: "unreadable", message: error.message };
  }

  const directories = [];
  for (const dirent of dirents) {
    const path = join(target, dirent.name);
    if (!(await isDirectory(path, dirent))) continue;
    directories.push({ name: dirent.name, path, hidden: dirent.name.startsWith(".") });
  }
  directories.sort((first, second) => first.name.localeCompare(second.name));

  return {
    status: "ok",
    dir: target,
    parent: dirname(target),
    entries: directories.slice(0, MAX_ENTRIES),
    truncated: directories.length > MAX_ENTRIES,
  };
}

// Git's tree hash of a folder on disk, computed without git. An installed skill
// is unchanged exactly when this equals the tree hash pinned in the lockfile.
// Same rules as `git write-tree`: SHA-1 objects, files are 100644 or 100755,
// symlinks 120000, empty folders don't count.

import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";

/** The folder's tree hash, or undefined if it doesn't exist or holds no files. */
export async function treeHash(dir: string): Promise<string | undefined> {
  try {
    if (!(await lstat(dir)).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  return hashDir(dir);
}

async function hashDir(dir: string): Promise<string | undefined> {
  const entries: { name: string; sortKey: string; mode: string; hash: string }[] = [];
  for (const name of await readdir(dir)) {
    if (name === ".git") continue;
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isDirectory()) {
      const hash = await hashDir(path);
      if (hash !== undefined) entries.push({ name, sortKey: name + "/", mode: "40000", hash });
    } else if (info.isSymbolicLink()) {
      entries.push({ name, sortKey: name, mode: "120000", hash: gitObject("blob", Buffer.from(await readlink(path))) });
    } else if (info.isFile()) {
      const mode = info.mode & 0o100 ? "100755" : "100644";
      entries.push({ name, sortKey: name, mode, hash: gitObject("blob", await readFile(path)) });
    }
  }
  if (entries.length === 0) return undefined;
  // Git sorts by bytes, with folders compared as if their name ended in "/".
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.sortKey), Buffer.from(b.sortKey)));
  const body = Buffer.concat(
    entries.map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.hash, "hex")])),
  );
  return gitObject("tree", body);
}

function gitObject(type: "blob" | "tree", body: Buffer): string {
  return createHash("sha1").update(`${type} ${body.length}\0`).update(body).digest("hex");
}

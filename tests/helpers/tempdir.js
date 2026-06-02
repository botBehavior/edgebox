// Per-test temporary DATA_DIR. Usage:
//
//   import { withTempDataDir } from '../helpers/tempdir.js';
//   await withTempDataDir(async (dir) => {
//     // tests run here; process.env.DATA_DIR is set to `dir`
//     // modules that read DATA_DIR lazily will see this path
//   });
//
// The temp dir is deleted afterward.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function makeTempDataDir() {
  return await mkdtemp(join(tmpdir(), "edgebox-test-"));
}

export async function withTempDataDir(fn) {
  const prev = process.env.DATA_DIR;
  const dir = await makeTempDataDir();
  process.env.DATA_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    process.env.DATA_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
}

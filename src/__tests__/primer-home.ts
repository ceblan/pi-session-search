/**
 * Test-only setup: override HOME with a throwaway dir BEFORE any module
 * under test is evaluated. parser.ts and config.ts resolve `~` paths
 * (session dirs, index dir) at module load, so the override must live in a
 * module imported ahead of them — never in the test file body, whose
 * imports are hoisted.
 *
 * The scratch dir lives under `<repo>/tmp` and the importing test removes it
 * afterwards. os.tmpdir() is RAM-backed on this machine, so a SQLite index
 * plus session fixtures do not belong there.
 *
 * MUST be the first import of the test file.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(import.meta.dirname ?? __dirname, "..", "..");
const scratchRoot = join(repoRoot, "tmp");
mkdirSync(scratchRoot, { recursive: true });

process.env.HOME = mkdtempSync(join(scratchRoot, "primer-home-"));

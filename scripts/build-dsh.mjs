// Build the dsh adapter: compile dsh/src/index.ts -> dsh/lib/index.js and
// dsh/src/client.tsx -> wrapped dsh/lib/client.js for window.__ModuleLoader__.
import { execFileSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dshDir = join(root, "dsh");
const tsc = join(root, "node_modules", ".bin", "tsc");

console.log("[build] dsh host (tsc)");
execFileSync(tsc, ["-p", "tsconfig.json"], { cwd: dshDir, stdio: "inherit" });

console.log("[build] dsh client (tsc)");
execFileSync(tsc, ["-p", "tsconfig.client.json"], { cwd: dshDir, stdio: "inherit" });

const cjsPath = join(dshDir, ".client-build", "client.js");
const outPath = join(dshDir, "lib", "client.js");
const body = await readFile(cjsPath, "utf8");
const wrapped = `window.__ModuleLoader__.load({\n\tid: "agent-mem",\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;\n${body}\n\t\treturn module.exports;\n\t}\n});\n`;
await writeFile(outPath, wrapped, "utf8");
await rm(join(dshDir, ".client-build"), { recursive: true, force: true });
console.log(`[build] wrote ${outPath}`);

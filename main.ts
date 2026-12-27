// Sandbox entrypoint (Node 22, offline): copy the predicted.gg bind receipt
// PREDICTED.json from the repository root to the grader output directory.
// The live bot itself runs outside the sandbox from node/bot.mjs.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = existsSync(join(here, "PREDICTED.json"))
  ? join(here, "PREDICTED.json")
  : "/bot/PREDICTED.json";
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, "PREDICTED.json"));
console.log(`copied ${source} -> ${join(outDir, "PREDICTED.json")}`);

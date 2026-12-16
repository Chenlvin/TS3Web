/**
 * Bundle the gateway into one platform-independent ESM file.
 *
 * The image build normally runs `node --import tsx`, which needs esbuild's
 * native binary and therefore a per-platform install. Bundling ahead of time
 * removes that requirement: the output only needs Node itself, so it can be
 * assembled into a linux image from any machine.
 *
 * opusscript is left external on purpose (it is loaded through createRequire and
 * is pure JavaScript + wasm, so it is shipped as a directory instead).
 */
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));

function findEsbuild() {
  const store = join(root, "node_modules", ".pnpm");
  const candidates = readdirSync(store)
    .filter((name) => name.startsWith("esbuild@"))
    .map((name) => join(store, name, "node_modules", "esbuild"))
    .sort();
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch {
      // try the next one
    }
  }
  throw new Error("esbuild not found in node_modules/.pnpm");
}

const esbuild = findEsbuild();
const outfile = process.env.OUTFILE ?? "dist-image/app/server.mjs";

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["server/src/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile,
  external: ["bufferutil", "utf-8-validate", "@discordjs/opus"],
  logLevel: "info",
  legalComments: "none",
  // Some CommonJS dependencies (express -> body-parser -> debug) call
  // require() for Node built-ins that esbuild cannot rewrite into imports.
  // Handing the bundle a real require() keeps those calls working.
  banner: {
    js: 'import { createRequire as __ts3webCreateRequire } from "node:module"; const require = __ts3webCreateRequire(import.meta.url);',
  },
});

if (result.errors.length > 0) {
  process.exit(1);
}
console.log(`bundled -> ${outfile}`);

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["server/src/opus-worker.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outfile: resolve(dirname(outfile), "opus-worker.mjs"),
  external: ["@discordjs/opus"],
  legalComments: "none",
  banner: { js: 'import { createRequire as __workerRequire } from "node:module"; const require = __workerRequire(import.meta.url);' },
});

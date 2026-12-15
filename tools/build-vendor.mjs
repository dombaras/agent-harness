#!/usr/bin/env node
/*
 * Build deterministic vendored CJS bundles for zero-install target repos.
 * Source lives only in devDependencies; templates/scripts/qa/vendor/ ships the
 * self-contained output (and scripts/qa/vendor/ is the deployed mirror).
 *
 *   node tools/build-vendor.mjs            # write bundles
 *   node tools/build-vendor.mjs --check    # verify determinism/parity, no write
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outTemplates = path.join(root, "templates", "scripts", "qa", "vendor");
const outDeployed = path.join(root, "scripts", "qa", "vendor");

const check = process.argv.includes("--check");

const bundles = [
  {
    name: "zod",
    entry: "module.exports = require(\"zod\");",
    banner: "/*! zod v4 — MIT License — bundled by tools/build-vendor.mjs */",
  },
  {
    name: "picomatch",
    entry: "module.exports = require(\"picomatch\");",
    banner: "/*! picomatch v4 — MIT License — bundled by tools/build-vendor.mjs */",
  },
];

if (!check) {
  fs.mkdirSync(outTemplates, { recursive: true });
  fs.mkdirSync(outDeployed, { recursive: true });
}

let failures = 0;
for (const bundle of bundles) {
  const result = await build({
    stdin: {
      contents: bundle.entry,
      resolveDir: root,
      sourcefile: `${bundle.name}-entry.cjs`,
      loader: "js",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    minify: false,
    legalComments: "none",
    banner: { js: bundle.banner },
    write: false,
    logLevel: "silent",
  });
  const text = result.outputFiles[0].text;
  if (check) {
    for (const dir of [outTemplates, outDeployed]) {
      const file = path.join(dir, `${bundle.name}.cjs`);
      if (!fs.existsSync(file)) {
        console.error(`vendor: missing ${path.relative(root, file)}`);
        failures++;
        continue;
      }
      if (fs.readFileSync(file, "utf8") !== text) {
        console.error(`vendor: ${path.relative(root, file)} differs from a deterministic rebuild`);
        failures++;
      }
    }
    continue;
  }
  for (const dir of [outTemplates, outDeployed]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${bundle.name}.cjs`), text, "utf8");
  }
  console.log(`vendor: ${bundle.name}.cjs (${Buffer.byteLength(text)} bytes)`);
}

if (check) {
  if (failures) {
    console.error(`vendor: check FAILED (${failures} issue(s))`);
    process.exit(1);
  }
  console.log("vendor: check PASS — bundles match a deterministic rebuild and template/deployed parity");
}

// Bundles @solana/web3.js + buffer into site/js/vendor/web3.js (run by Netlify on deploy).
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync("site/js/vendor", { recursive: true });
writeFileSync("/tmp/scribe-entry.js", 'export * from "@solana/web3.js";\nexport { Buffer } from "buffer";\n');
writeFileSync("/tmp/scribe-shim.js", 'import { Buffer } from "buffer";\nexport { Buffer };\n');
await build({ entryPoints: ["/tmp/scribe-entry.js"], bundle: true, format: "esm", minify: true, platform: "browser",
  define: { global: "globalThis" }, inject: ["/tmp/scribe-shim.js"], outfile: "site/js/vendor/web3.js", nodePaths: [process.cwd() + "/node_modules"] });
console.log("built site/js/vendor/web3.js");

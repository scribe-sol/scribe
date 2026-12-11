// Local / VPS runner: HTTP API + worker loop, file storage. (Netlify uses netlify/functions instead.)
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { makeService, handle, config } from "./lib/service.mjs";
import { FileStore } from "./lib/stores.mjs";

const envFile = new URL("./.env", import.meta.url);
if (existsSync(envFile)) for (const l of readFileSync(envFile, "utf8").split("\n")) { const m = l.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2]; }
const svc = makeService({ CFG: config(), store: new FileStore(process.env.DATA_DIR || new URL("./data", import.meta.url).pathname) });
const ORIGIN = process.env.ALLOW_ORIGIN || "*";
const send = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": ORIGIN, "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,OPTIONS" }); res.end(JSON.stringify(body)); };
http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") return send(res, 204, {});
    let body = {};
    if (req.method === "POST") { const parts = []; let n = 0; for await (const c of req) { n += c.length; if (n > 8e6) throw new Error("request too large"); parts.push(c); } body = JSON.parse(Buffer.concat(parts).toString() || "{}"); }
    const [code, out] = await handle(svc, req.method, new URL(req.url, "http://x").pathname, body);
    send(res, code, out);
  } catch (e) { send(res, 400, { error: e.message }); }
}).listen(Number(process.env.PORT || 8788), () => console.log(`SCRIBE inscriber · ${svc.CFG.network} · funding ${svc.deps.wallet?.funding.address}`));
for (;;) { await svc.tick().catch((e) => console.log("tick", e.message)); await new Promise((r) => setTimeout(r, Number(process.env.POLL_MS || 10000))); }

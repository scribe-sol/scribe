// SCRIBE inscription API on Netlify: /api/orders, /api/orders/:id, /api/archives[/:mint], /api/health
import { handle } from "../../inscriber/lib/service.mjs";
import { service } from "./_svc.mjs";

const H = { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: H });
  try {
    const svc = await service();
    const body = req.method === "POST" ? await req.json() : {};
    const [code, out] = await handle(svc, req.method, new URL(req.url).pathname, body);
    return new Response(JSON.stringify(out), { status: code, headers: H });
  } catch (e) { return new Response(JSON.stringify({ error: e.message }), { status: 400, headers: H }); }
};
export const config = { path: ["/api/orders", "/api/orders/*", "/api/archives", "/api/archives/*", "/api/health"] };

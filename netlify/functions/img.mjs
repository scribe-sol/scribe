import { carve, normalizeName } from "../../site/js/sigil.js";
export default async (req) => {
  const raw = new URL(req.url).searchParams.get("name") || "";
  const name = normalizeName(decodeURIComponent(raw).replace(/\.svg$/i, ""));
  const { svg } = carve(name || "SCRIBE", { size: 512, background: "#07060b" });
  return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" } });
};

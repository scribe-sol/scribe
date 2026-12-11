import { carve, normalizeName, displayName } from "../../site/js/sigil.js";
export default async (req) => {
  const url = new URL(req.url);
  const name = normalizeName(decodeURIComponent(url.searchParams.get("name") || ""));
  if (!name) return new Response("bad name", { status: 400 });
  const site = process.env.URL || "https://www.sigilonsol.fun";
  const c = carve(name);
  const body = {
    name: displayName(name),
    symbol: "",
    description: `${displayName(name)} — a scroll inscribed on Solana with SCRIBE. Every name writes its own mark. ${site}`,
    image: `${site}/img/${name}.svg`,
    external_url: `${site}/#/s/${name}`,
    attributes: [{ trait_type: "mark", value: "0x" + c.hex }, { trait_type: "hue", value: c.hue }],
    properties: { category: "image", files: [{ uri: `${site}/img/${name}.svg`, type: "image/svg+xml" }] },
  };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "cache-control": "public, max-age=86400", "access-control-allow-origin": "*" } });
};

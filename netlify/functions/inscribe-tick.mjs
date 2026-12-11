// Runs every minute: detects SOL payments and writes paid orders to Bitcoin.
import { getStore } from "@netlify/blobs";
import { makeService, config as cfgFromEnv } from "../../inscriber/lib/service.mjs";
import { BlobStore } from "../../inscriber/lib/stores.mjs";
export default async () => {
  const svc = makeService({ CFG: cfgFromEnv(process.env), store: new BlobStore(getStore("scribe")) });
  await svc.tick();
};
export const config = { schedule: "* * * * *" };

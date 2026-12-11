// Runs every 2 minutes: detects SOL payments and writes paid orders to Bitcoin.
import { service } from "./_svc.mjs";
export default async () => { await (await service()).tick(); };
export const config = { schedule: "*/2 * * * *" };

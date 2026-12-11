// Storage backends. State = one JSON doc written only by the worker; new orders land in an inbox.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export class MemoryStore {
  constructor() { this.state = {}; this.inbox = new Map(); this.locked = false; }
  async getState() { return structuredClone(this.state); }
  async putState(s) { this.state = structuredClone(s); }
  async putInbox(o) { this.inbox.set(o.id, structuredClone(o)); }
  async getInbox(id) { return this.inbox.get(id) || null; }
  async listInbox() { return [...this.inbox.values()]; }
  async deleteInbox(id) { this.inbox.delete(id); }
  async lock() { if (this.locked) return false; this.locked = true; return true; }
  async unlock() { this.locked = false; }
}

export class FileStore {
  constructor(dir) { this.dir = dir; this.inboxDir = join(dir, "inbox"); mkdirSync(this.inboxDir, { recursive: true }); this.file = join(dir, "state.json"); this.lockFile = join(dir, ".lock"); }
  async getState() { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {}; }
  async putState(s) { writeFileSync(this.file + ".tmp", JSON.stringify(s, null, 1)); renameSync(this.file + ".tmp", this.file); }
  async putInbox(o) { writeFileSync(join(this.inboxDir, o.id + ".json"), JSON.stringify(o)); }
  async getInbox(id) { const f = join(this.inboxDir, id + ".json"); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null; }
  async listInbox() { return readdirSync(this.inboxDir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(this.inboxDir, f), "utf8"))); }
  async deleteInbox(id) { try { unlinkSync(join(this.inboxDir, id + ".json")); } catch {} }
  async lock() { if (existsSync(this.lockFile) && Date.now() - Number(readFileSync(this.lockFile, "utf8")) < 5 * 60e3) return false; writeFileSync(this.lockFile, String(Date.now())); return true; }
  async unlock() { try { unlinkSync(this.lockFile); } catch {} }
}

/** Netlify Blobs (pass a store from @netlify/blobs getStore("scribe")). */
export class BlobStore {
  constructor(blobs) { this.b = blobs; }
  async getState() { return (await this.b.get("state", { type: "json", consistency: "strong" })) || {}; }
  async putState(s) { await this.b.setJSON("state", s); }
  async putInbox(o) { await this.b.setJSON("inbox/" + o.id, o); }
  async getInbox(id) { return (await this.b.get("inbox/" + id, { type: "json", consistency: "strong" })) || null; }
  async listInbox() { const { blobs } = await this.b.list({ prefix: "inbox/" }); return (await Promise.all(blobs.map((x) => this.b.get(x.key, { type: "json", consistency: "strong" })))).filter(Boolean); }
  async deleteInbox(id) { await this.b.delete("inbox/" + id); }
  async lock() { const t = Number(await this.b.get("lock", { consistency: "strong" })); if (t && Date.now() - t < 5 * 60e3) return false; await this.b.set("lock", String(Date.now())); return true; }
  async unlock() { await this.b.delete("lock"); }
}

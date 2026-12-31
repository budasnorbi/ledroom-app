import { createHash } from "crypto";
import { safeStorage } from "electron";
import os from "os";
import { promisify } from "util";
import z from "zod";
import { gzip } from "zlib";

const TIMEOUT_MS = 20_000;
/** A whole rekordbox library, over a slow connection. */
const FILE_TIMEOUT_MS = 10 * 60_000;

export interface HubAddress {
  url: string;
  /** Encrypted with the OS key store (safeStorage), base64. */
  password: string;
}

const HubSchema = z.object({
  hub: z.string(),
  last: z.object({ at: z.number(), source: z.string() }).nullable(),
  docs: z.record(z.string(), z.number())
});
export type Hub = z.infer<typeof HubSchema>;

/** No use going on with the next document: the hub is away, or refuses this computer. */
export class HubError extends Error {}

export const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** The hub on the NAS (sync-hub/server.mjs). */
export class HubClient {
  /** The list as last read, with its etag: unchanged, it is not sent again. */
  private listed: { etag: string; hub: Hub } | null = null;

  constructor(readonly address: HubAddress) {}

  async list(): Promise<Hub> {
    const known = this.listed;
    const res = await this.request("/docs", {
      headers: known ? { "if-none-match": known.etag } : {}
    });
    if (res.status === 304 && known) return known.hub;
    const { data } = HubSchema.safeParse(await this.json(res));
    if (!data) throw new HubError(`${this.address.url} is not a LEDroom sync hub`);
    this.listed = { etag: res.headers.get("etag") ?? "", hub: data };
    return data;
  }

  async get(key: string): Promise<{ doc: unknown; rev: number }> {
    const res = await this.request(`/docs/${encodeURIComponent(key)}`);
    return { doc: await this.json(res), rev: Number(res.headers.get("x-rev")) };
  }

  /** The new version's number; null when the hub's is no longer `base`. */
  async put(key: string, base: number, doc: unknown): Promise<number | null> {
    const query = new URLSearchParams({ base: String(base), source: os.hostname() });
    const res = await this.request(`/docs/${encodeURIComponent(key)}?${query}`, {
      method: "PUT",
      headers: { "content-encoding": "gzip" },
      body: new Uint8Array(await promisify(gzip)(JSON.stringify(doc)))
    });
    if (res.status === 409) return null;
    return ((await this.json(res)) as { rev: number }).rev;
  }

  /** Tells the hub every file in use (it drops the others); which of them it does not have. */
  async missingFiles(hashes: string[]): Promise<string[]> {
    const res = await this.request("/files", { method: "POST", body: JSON.stringify(hashes) });
    return z.array(z.string()).parse(await this.json(res));
  }

  async putFile(hash: string, data: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.json(
      await this.request(`/files/${hash}`, { method: "PUT", body: data }, FILE_TIMEOUT_MS)
    );
  }

  async getFile(hash: string): Promise<Uint8Array> {
    const res = await this.request(`/files/${hash}`, {}, FILE_TIMEOUT_MS);
    this.check(res);
    const data = await res.arrayBuffer().catch((error: Error) => {
      throw new HubError(`The NAS sync's answer broke off: ${error.message}`);
    });
    const file = new Uint8Array(data);
    if (sha256(file) !== hash) throw new HubError("A file from the NAS sync arrived damaged");
    return file;
  }

  private check(res: Response): void {
    if (!res.ok) throw new HubError(`The NAS sync answered with an error (${res.status})`);
  }

  /** The body, whose reading can break off like the request itself. */
  private async json(res: Response): Promise<unknown> {
    this.check(res);
    return res.json().catch((error: Error) => {
      throw new HubError(`The NAS sync's answer broke off: ${error.message}`);
    });
  }

  private async request(
    to: string,
    init: RequestInit = {},
    timeout = TIMEOUT_MS
  ): Promise<Response> {
    const { url } = this.address;
    const password = await safeStorage
      .decryptStringAsync(Buffer.from(this.address.password, "base64"))
      .catch(() => {
        // app data from another computer: its key store encrypted the password
        throw new HubError("The saved password can't be read on this computer: connect again");
      });
    const res = await fetch(url + to, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${password.result}` },
      signal: AbortSignal.timeout(timeout)
    }).catch(() => {
      throw new HubError(`No answer from ${url}`);
    });
    if (res.status === 401) throw new HubError("The NAS sync refused the password");
    return res;
  }
}

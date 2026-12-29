import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Bonjour } from "bonjour-service";
import { networkInterfaces } from "node:os";
import { WLED_DISCOVERY_PROBE_TIMEOUT_MS, WLED_DISCOVERY_RESCAN_MS } from "./led.constants";
import { DiscoveredWled } from "./led.types";
import { TransportService } from "./transport.service";

/** Tailscale / carrier-grade NAT range: not a LAN worth scanning. */
const isCgnat = (ip: string): boolean => {
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b >= 64 && b < 128;
};

/**
 * Finds WLED devices on the local network, identified by MAC so a device stays
 * the same device when DHCP gives it a new IP.
 *
 * Two methods, as multicast is often filtered by routers and firewalls:
 * - mDNS: WLED announces `_wled._tcp` (wled00/wled.cpp initInterfaces).
 * - Scan: `GET /json/info` on every address of the local /24 networks.
 */
@Injectable()
export class WledDiscovery implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WledDiscovery.name);
  /** Devices by MAC, with when they last answered (performance-independent wall time). */
  private readonly found = new Map<string, DiscoveredWled & { seenAt: number }>();
  private readonly listeners = new Set<(device: DiscoveredWled) => void>();
  private bonjour: Bonjour | null = null;
  private scanning: Promise<void> | null = null;
  private rescanTimer: NodeJS.Timeout | null = null;

  constructor(private readonly transport: TransportService) {}

  onModuleInit(): void {
    try {
      this.bonjour = new Bonjour({}, (err: Error) =>
        this.logger.warn(`mDNS unavailable: ${err.message}`)
      );
      this.bonjour.find({ type: "wled" }, (service) => {
        const ip = service.addresses?.find((a) => a.includes("."));
        if (ip) void this.probe(ip);
      });
    } catch (err) {
      this.logger.warn(`mDNS unavailable: ${(err as Error).message}`);
    }
    void this.scan();
    // The scan's 254 requests run in the process that times the show: not while playing.
    this.rescanTimer = setInterval(() => {
      if (!this.transport.isPlaying() && !this.held()) void this.scan();
    }, WLED_DISCOVERY_RESCAN_MS);
  }

  private scanStartedAt = 0;
  /** Whether background scans wait (DJ mode, where the app's own transport stands still). */
  held: () => boolean = () => false;

  /** Called for every device found or seen again (e.g. to follow IP changes). */
  onFound(listener: (device: DiscoveredWled) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Scan now and return the devices that answered (devices gone offline are left out). */
  async discover(): Promise<DiscoveredWled[]> {
    const scan = this.scan();
    const since = this.scanStartedAt; // it may have been running already
    await scan;
    return [...this.found.values()]
      .filter((d) => d.seenAt >= since)
      .map(({ seenAt: _seenAt, ...d }) => d)
      .sort(
        // LEDroom's own strips before other WLED lights in the house
        (a, b) => Number(!a.ledroomId) - Number(!b.ledroomId) || a.name.localeCompare(b.name)
      );
  }

  /** One scan at a time; callers during a scan share its result. */
  private scan(): Promise<void> {
    if (!this.scanning) this.scanStartedAt = Date.now();
    this.scanning ??= Promise.all(this.scanAddresses().map((ip) => this.probe(ip)))
      .then(() => undefined)
      .finally(() => (this.scanning = null));
    return this.scanning;
  }

  /** Every host address of the /24 around each private IPv4 interface address. */
  private scanAddresses(): string[] {
    const own = Object.values(networkInterfaces())
      .flat()
      .filter((a) => a && a.family === "IPv4" && !a.internal && !isCgnat(a.address))
      .map((a) => a!.address);
    const prefixes = new Set(own.map((ip) => ip.split(".").slice(0, 3).join(".")));
    return [...prefixes].flatMap((p) =>
      Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`).filter((ip) => !own.includes(ip))
    );
  }

  private async probe(ip: string): Promise<void> {
    // null: some other HTTP server answered with JSON `null`
    let info: {
      brand?: string;
      name?: string;
      mdns?: string;
      mac?: string;
      ver?: string;
      leds?: { count?: number };
    } | null;
    try {
      const res = await fetch(`http://${ip}/json/info`, {
        signal: AbortSignal.timeout(WLED_DISCOVERY_PROBE_TIMEOUT_MS)
      });
      info = (await res.json()) as typeof info;
    } catch {
      return; // nothing there, or not an HTTP server
    }
    if (info?.brand !== "WLED" || !info.mac) return;
    const device: DiscoveredWled = {
      mac: info.mac,
      name: info.name ?? info.mac,
      ledroomId: /^ledroom-[0-9a-f]{6}$/.test(info.mdns ?? "") ? info.mdns! : null,
      host: ip,
      ver: info.ver ?? "",
      ledCount: info.leds?.count ?? 0
    };
    const known = this.found.get(device.mac);
    if (known?.host !== device.host) this.logger.log(`Found WLED "${device.name}" at ${ip}`);
    this.found.set(device.mac, { ...device, seenAt: Date.now() });
    for (const listener of this.listeners) listener(device);
  }

  onModuleDestroy(): void {
    if (this.rescanTimer) clearInterval(this.rescanTimer);
    this.bonjour?.destroy();
  }
}

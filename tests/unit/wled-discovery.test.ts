import { WledDiscovery } from "@backend/nest/features/led/wled.discovery";
import type { TransportService } from "@backend/nest/features/led/transport.service";
import { expect, it, vi } from "vitest";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => ({ lan: [{ family: "IPv4", internal: false, address: "10.0.0.1" }] })
}));

it("lists LEDroom's own strips first, by the ID their firmware made", async () => {
  const leds = { count: 144 };
  const answers: Record<string, object | null> = {
    "10.0.0.5": { brand: "WLED", name: "A lamp", mdns: "wled-aaaaaa", mac: "000000aaaaaa", leds },
    "10.0.0.6": { brand: "WLED", name: "B lamp", mac: "000000bbbbbb", leds }, // official WLED: no mdns
    "10.0.0.7": { brand: "WLED", name: "Wall", mdns: "ledroom-2042f0", mac: "68b6b32042f0", leds },
    "10.0.0.8": { brand: "WLED", name: "Tube", mdns: "ledroom-mine", mac: "000000cccccc", leds },
    "10.0.0.9": null
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const ip = new URL(url).hostname;
    if (!(ip in answers)) throw new Error("nobody there");
    return { json: async () => answers[ip] };
  });
  const found = await new WledDiscovery({} as TransportService).discover();
  expect(found.map((d) => [d.name, d.ledroomId])).toEqual([
    ["Wall", "ledroom-2042f0"],
    ["A lamp", null],
    ["B lamp", null],
    ["Tube", null]
  ]);
  vi.unstubAllGlobals();
});

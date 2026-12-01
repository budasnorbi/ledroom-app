import { createRequire } from "module";
import { describe, expect, it } from "vitest";

// song-request/i18n.js is CommonJS, like the server
const { guestLang, translate, HU } = createRequire(import.meta.url)("song-request/i18n.js") as {
  guestLang: (req: { headers: Record<string, string> }) => "en" | "hu";
  translate: (text: string, lang: string) => string;
  HU: [RegExp, string][];
};

describe("guest messages in Hungarian", () => {
  it("goes by the phone's first language", () => {
    expect(guestLang({ headers: { "accept-language": "hu-HU,hu;q=0.9" } })).toBe("hu");
    expect(guestLang({ headers: { "accept-language": "hu" } })).toBe("hu");
    expect(guestLang({ headers: { "accept-language": "en-US,hu;q=0.5" } })).toBe("en");
    expect(guestLang({ headers: {} })).toBe("en");
  });

  it("translates messages, numbers and names included", () => {
    expect(translate("Already on the list!", "hu")).toBe("Már a listán van!");
    expect(translate("Others want it too: 3 requests now. The DJ sees that!", "hu")).toBe(
      "Mások is kérték: már 3 kérés. A DJ látja!"
    );
    expect(translate("Can't find that song on Spotify.", "hu")).toBe(
      "Nem találom ezt a számot itt: Spotify."
    );
    expect(translate("Already on the list!", "en")).toBe("Already on the list!");
    expect(translate("Something new", "hu")).toBe("Something new");
  });

  it("covers every message the server and the link parser send", async () => {
    const fs = await import("fs");
    const src = ["song-request/server.js", "song-request/sources.js"]
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");
    // plain string literals given as { error: '…' } / message: '…' / errors in sources.js
    const literals = [...src.matchAll(/(?:error|message): (['"])((?:(?!\1).)+)\1/g)].map(
      (m) => m[2]
    );
    expect(literals.length).toBeGreaterThan(10);
    for (const text of literals) {
      expect(
        HU.some(([re]) => re.test(text)),
        text
      ).toBe(true);
    }
  });
});

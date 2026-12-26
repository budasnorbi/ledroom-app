import { COVER_SIZE as SIZE, dominantColors } from "@backend/nest/features/led/cover-colors";
import type { Rgb } from "@backend/nest/features/led/led.types";

/** Colors per cover URL (a cover is read once per app run). */
const cache = new Map<string, [Rgb, Rgb] | null>();

/** The song's two colors from its cover art (`image://` URL), or null without a usable cover. */
export async function coverColors(url: string | null | undefined): Promise<[Rgb, Rgb] | null> {
  if (!url) return null;
  if (cache.has(url)) return cache.get(url)!;
  let colors: [Rgb, Rgb] | null = null;
  try {
    const res = await fetch(url);
    if (res.ok) {
      const bitmap = await createImageBitmap(await res.blob(), {
        resizeWidth: SIZE,
        resizeHeight: SIZE,
        resizeQuality: "medium"
      });
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0);
        colors = dominantColors(ctx.getImageData(0, 0, SIZE, SIZE).data);
      }
      bitmap.close();
    }
  } catch {
    colors = null;
  }
  cache.set(url, colors);
  return colors;
}

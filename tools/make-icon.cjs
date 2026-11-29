// Renders the LEDroom app icon (an LED waveform, see svg()) and writes the files
// electron-builder and the window use: build/icon.{png,ico,icns,svg} and
// resources/icon.png. Run: pnpm icon  (electron tools/make-icon.cjs)
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS Electron script: in ESM, "electron" resolves to the npm package, not the built-in module */
const { app, BrowserWindow, nativeImage } = require("electron");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const BUILD = path.join(ROOT, "build");
const RESOURCES = path.join(ROOT, "resources");
const COLORS = ["#3b9cff", "#6f7dff", "#a66bff", "#ff5fa8", "#ff8a3d"];
const SEGMENTS = [3, 5, 7, 5, 3]; // LEDs per bar: an audio waveform

/** The icon at 1024: segmented LED bars, or solid bars for the small sizes. */
function svg(segmented) {
  const barW = segmented ? 92 : 112;
  const gap = segmented ? 30 : 36;
  const pitch = segmented ? 78 : 82; // LED height + gap between LEDs
  const ledH = segmented ? 60 : pitch;
  const total = SEGMENTS.length * barW + (SEGMENTS.length - 1) * gap;
  const x0 = 512 - total / 2;
  let bars = "";
  SEGMENTS.forEach((n, i) => {
    const x = x0 + i * (barW + gap);
    const h = n * pitch - (pitch - ledH);
    const y0 = 512 - h / 2;
    if (segmented) {
      for (let k = 0; k < n; k++) {
        bars += `<rect x="${x}" y="${y0 + k * pitch}" width="${barW}" height="${ledH}" rx="18" fill="${COLORS[i]}"/>`;
      }
    } else {
      bars += `<rect x="${x}" y="${y0}" width="${barW}" height="${h}" rx="40" fill="${COLORS[i]}"/>`;
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#1a2130"/><stop offset="1" stop-color="#0b0d12"/>
    </linearGradient>
    <radialGradient id="halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#3b9cff" stop-opacity="0.22"/><stop offset="1" stop-color="#3b9cff" stop-opacity="0"/>
    </radialGradient>
    <filter id="glow" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="${segmented ? 22 : 16}"/>
    </filter>
    <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="0.5" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="40" y="40" width="944" height="944" rx="216" fill="url(#bg)"/>
  <rect x="40" y="40" width="944" height="944" rx="216" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="6"/>
  <circle cx="512" cy="512" r="420" fill="url(#halo)"/>
  <g filter="url(#glow)" opacity="0.85">${bars}</g>
  <g>${bars}</g>
  <g fill="url(#shine)" style="mix-blend-mode:screen" opacity="0.6">${bars.replace(/fill="#[0-9a-f]+"/g, "")}</g>
</svg>`;
}

async function render(markup) {
  const win = new BrowserWindow({ show: false, width: 400, height: 300 });
  await win.loadURL("about:blank");
  const dataUrl = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = c.height = 1024;
      c.getContext("2d").drawImage(img, 0, 0, 1024, 1024);
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = () => reject(new Error("svg did not load"));
    img.src = "data:image/svg+xml;base64,${Buffer.from(markup).toString("base64")}";
  })`);
  win.destroy();
  return nativeImage.createFromDataURL(dataUrl);
}

/** ICO with PNG entries (Windows Vista and later read them). */
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

/** ICNS with PNG chunks. */
function icns(chunks) {
  const parts = chunks.map(({ type, data }) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, "ascii");
    h.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([h, data]);
  });
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.write("icns", 0, "ascii");
  h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}

app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  process.on("unhandledRejection", (e) => {
    console.error(e);
    app.exit(1);
  });
  const big = await render(svg(true));
  const small = await render(svg(false));
  // small sizes get solid bars: LED gaps would blur at 32 px and below
  const at = (size) => {
    const src = size <= 32 ? small : big;
    return size === 1024
      ? src.toPNG()
      : src.resize({ width: size, height: size, quality: "best" }).toPNG();
  };
  fs.writeFileSync(path.join(BUILD, "icon.svg"), svg(true));
  fs.writeFileSync(path.join(BUILD, "icon.png"), at(1024));
  fs.writeFileSync(path.join(RESOURCES, "icon.png"), at(512));
  fs.writeFileSync(
    path.join(BUILD, "icon.ico"),
    ico([16, 20, 24, 32, 40, 48, 64, 96, 128, 256].map((size) => ({ size, data: at(size) })))
  );
  fs.writeFileSync(
    path.join(BUILD, "icon.icns"),
    icns([
      { type: "icp4", data: at(16) },
      { type: "icp5", data: at(32) },
      { type: "icp6", data: at(64) },
      { type: "ic07", data: at(128) },
      { type: "ic08", data: at(256) },
      { type: "ic09", data: at(512) },
      { type: "ic10", data: at(1024) }
    ])
  );
  console.log("icon written to build/ and resources/");
  app.quit();
});

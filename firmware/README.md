# LEDroom strip firmware

[WLED](https://github.com/wled/WLED) with LEDroom's own effects (the `festival_fx` usermod), HD108
support and the UDP stream LEDroom plays shows over. LEDroom also drives strips with plain WLED,
with fewer effects and less exact timing.

| File                         | For                                                                  |
| ---------------------------- | -------------------------------------------------------------------- |
| `s3_hd108-update.bin`        | ESP32-S3 with 16 MB flash and 8 MB PSRAM (N16R8), already on WLED    |
| `s3_hd108-new-board.bin`     | the same board, new and empty                                        |
| `quinled_abe-update.bin`     | QuinLED-ESP32-ABE (ESP32 with ethernet), already on WLED             |
| `quinled_abe-new-board.bin`  | the same board, new and empty                                        |

Other boards need a build of their own (`platformio_ledroom.ini`). A file for the wrong board does
not start.

## Put it on a controller

- **Already on WLED:** save its settings first (Config, Security & Updates, Backup). Then Config,
  Security & Updates, Manual OTA Update: pick the `-update.bin` of its board. Its settings stay.
  Coming from official WLED, tick "Ignore firmware validation" first: the build has another name.
- **New board:** connect it by USB and write the `-new-board.bin` to address `0x0`, for example
  with Espressif's [web flasher](https://espressif.github.io/esptool-js/) in Chrome or Edge. This
  erases what was on it.
  Then join the WiFi network `WLED-AP` (password `wled1234`), open `4.3.2.1` and enter your WiFi.

A strip without a name of its own calls itself `LEDroom-` plus an ID from its hardware address, for
example `LEDroom-2042F0`. LEDroom finds it by itself, and a browser opens it at
`http://ledroom-2042f0.local`.

**Before you connect a strip:** set its LED type, pins, LED count and your power supply's current
limit in Config, LED Preferences. The defaults are HD108 with 144 LEDs.

## Build it

`node firmware/build.mjs` needs git and [PlatformIO](https://platformio.org/). It takes official WLED
at the commit in `base.txt`, applies `ledroom.patch` and writes `firmware/dist/`. The firmware is
developed in a clone in `firmware/WLED` (not part of this repository);
`node firmware/build.mjs --patch` takes its changes over into `ledroom.patch`.

WLED and these changes are under the EUPL 1.2 (`LICENSE.txt` beside the built files). Whoever gets
the built files gets the source too: `base.txt`, `ledroom.patch` and `platformio_ledroom.ini`.

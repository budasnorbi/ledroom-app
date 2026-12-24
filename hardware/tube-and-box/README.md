# LEDroom tube and box

The LED tube and its upright box: design files and hardware plan. These are copies saved on
2026-12-24; the originals live in Claude and are the ones to edit.

| Here                                    | What                                                                                      | Original                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `hardware-plan.md`, `hardware-plan.pdf` | Decisions, layout, parts and shopping lists, risks, build order                           | [Hardware plan](https://claude.ai/artifact/8C6rbpHS5Z52YDnNh2n1Zp) (revision 197)         |
| `model/`                                | Source files of the 3D model, one `.part.txt` per part, `main.asm.txt` puts them together | [3D model](https://claude.ai/artifact/Jw5ZT5Mcst7jMiipRAJpBx) (version `1798132461-1d27`) |

The model files are Partdown text, which CAD programs and slicers cannot open. For STL, 3MF or
STEP files, open the 3D model and use Share > Export.

Nothing here has been built or tested yet. Do not print the collar or the tube foot before the
real speakON parts are measured, and have someone qualified check the mains wiring before
anyone powers the box.

## Where the plan and the firmware differ

The plan and the `s3_hd108` build in `firmware/WLED` do not match yet:

|                        | Plan                    | Firmware                                        |
| ---------------------- | ----------------------- | ----------------------------------------------- |
| LED current limit      | 7.5 A, with a 10 A fuse | 12 A                                            |
| LEDs                   | 140                     | 144                                             |
| Data and clock pins    | 16 and 17               | 40 and 39                                       |
| Ethernet interrupt pin | 14                      | 4                                               |
| LED clock speed        | start near 10 MHz       | the room strip flickered at 10 MHz, 5 MHz works |

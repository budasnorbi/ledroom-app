# Ledroom tube and box: hardware plan

Dec 22, 2026 · @norbert

## Summary

The concept works on paper with your parts: an upright box with the Mean Well supply inside, and a 1 m tube that pushes into the box and twists to connect. The shape is in the [3D model](https://claude.ai/artifact/Jw5ZT5Mcst7jMiipRAJpBx).

- **Target IP65, not submersible.** The box is designed to be sealed, except at the mains socket, the switch and the Ethernet socket, which have no water rating.
- The box collar takes the sideways load, the twist stops the tube lifting off, and an O-ring seals the joint.
- **Yes to a custom PCB,** after one prototype built from modules.
- **Four things need solving early:** water at the mains plug, wind tipping, heat in the tube, and W5500 support in WLED.

Nothing has been built or tested yet. Sizes marked rough in the model must be checked against the parts you buy.

## Decisions

**Settled:**

- The tube stands upright on the box, and the mains supply stays inside it.
- Mains comes in through a standard PC-style (C14) socket, and the box itself is sealed.
- The mains socket is your plain C14 one, with a separate rocker switch beside it on the back. Up is on, down is off.
- Light covers about the front 180° of the tube, from one strip.
- It is for your own shows for now.
- You print it on your Ender 5 Pro.
- No hardware switch between Wi-Fi and Ethernet. The software chooses by itself.
- The first build uses a printed PETG base, with no steel heatsink plate. The steel plate can replace it later without changing the box.
- Outdoor use means it must survive spills, not rain. If it gets wet or rain starts, it is unplugged at once.
- No cover over the plugs and no side tabs for pegs.
- The box has well-rounded corners, and each leg carries a sticky silicone disc against sliding on smooth floors.
- Brightness is capped at 90%. Full white will be rare, and the tube’s aluminium back is open to the air.

Still open, with the choice I would make for each:

| # | Question | My default | Why it matters |
| --- | --- | --- | --- |
| 1 | Will you accept a mains socket with no water rating? | Yes, if the back stays dry | If spills can reach the back, use the sealed Schurter 5707.0401.313.22 with a V-Lock cord and a separate switch |
| 2 | Your LED strip has no silicone coating. Is that enough? | Yes, if both cover seams are sealed | The clip-on cover is not waterproof by itself |
| 3 | One box per outlet, or chained boxes? | One per outlet | Chaining adds a mains output and a second Ethernet port |
| 4 | Ethernet only, or Wi-Fi as backup? | Both | Affects antenna placement |
| 5 | Will future tubes all be 5 V? | Yes | Any other voltage needs a different key shape so it cannot be plugged in by mistake |

## Inside layout

Seen from above, with the sockets at the back: the supply is on the left, and the two boards sit on a printed tray on the right.

- **Supply:** terminals face the front, with L on the mains side and +V on the board side. The white cover and its wires need this space.
- **Mains wires:** run from the back socket down the left side to L, N and earth, tied down and kept apart from the 5 V wires.
- **ESP32-S3 board:** on the far right, with its antenna at the front wall, away from the metal supply. The bay takes boards up to 28 mm wide and about 63 mm long, including the 48.5 mm board and the YD-ESP32-23. They have no screw holes, so foam tape and a cable tie over the USB sockets hold them. Pin order differs between boards, so wire by the printed labels.
- **W5500 board:** beside it, held by two M2.5 screws, with its jack facing the back. The shop listing confirms 55 x 28 mm. Feed 5 V to its pin marked 5V, never to the one marked 3.3V.
- **Tray:** three M3 screws from below. A custom board can replace it later without a new base.

The board sizes come from photos and shop listings, so check both boards on the printed tray first.

## Tube to box connection

The tube goes in one way round and twists. The plug is built so its contacts connect only when it is fully turned.

1. A key lets the tube go on one way round, so the plug lines up before it goes in.
2. One 4-pole speakON plug carries power and signal. The panel socket (NL4MP type) sits in the box and the cable plug (NL4FC type) sits in the tube. The 3D model uses the NL4MP drawing for the socket: 26 × 31 mm plate, countersunk holes 19 × 24 mm apart, and about 33 mm long with its tabs. The plug is modelled as 26 mm round and about 78 mm long. How deep the plug goes in and how far it turns are guesses until the real parts are measured.
3. An O-ring on the tube’s foot seals inside the box collar and can turn there, so grease it with silicone grease. A lip on the foot covers the collar’s rim.
4. Line up the marks, push the tube in and twist it clockwise until it clicks. Twist it back and lift to remove it. The plug has its own small latch, which would be hidden inside the collar, so the printed tube foot holds it open for good. The twist holds the tube, and two printed click bumps stop it from turning back by itself. Never carry the box by the tube.

The collar is closed all round, so there is no window for water. Seal the wires from below with silicone. With the tube off, switch the box off and drop the printed cover over the collar.

| Contact | Count | Why |
| --- | --- | --- |
| +5 V | 1 | Contact 2+, 7.5 A at the limit |
| Ground | 1 | Contact 2−, carries the return current |
| Clock | 1 | HD108 clock, contact 1+ |
| Data | 1 | HD108 data, contact 1− |

**Rating:** Neutrik lists the [original socket](https://www.neutrik.com/product/nl4mp) at 30 A per contact and more than 5,000 plug-ins. Copies may be lower, so ask the seller for at least 10 A. The LED limit is 7.5 A (38 W). One 10 A blade fuse goes in the +5 V wire. Neutrik also says speakON is not for mains or as a power supply connector, so this 5 V use is outside its stated purpose. Never plug the box or the tube into speaker or amplifier gear.

**Still needed:** the size of the speakON plug, how deep it goes in, and how far it turns. Do not print the collar or tube foot yet. A tube ID is left for a later version.

## Parts list

The socket takes a normal PC cord, and the parts around mains need flame-rated PETG instead of your plain PETG.

| Part | Suggested | Note |
| --- | --- | --- |
| LED strip | HD108, 144 LEDs/m, 5 V | [28.8 W and 5.76 A per meter, 12 mm wide](https://luxalight.eu/sites/default/files/2025/02/Datasheet_LS5RGB144HD108SPLX_version_2025-02-28.2.pdf), so it fits the 19.5 mm flat. Cut it to 140 LEDs, because the plug and cap cover the ends of a 1 m profile |
| Power supply | Mean Well LRS-75-5 | [70 W and 14 A at 5 V](https://uk.rs-online.com/web/p/switching-power-supplies/1065835), enough even at the chip’s 8.6 A limit. Full load to 40 °C, falling to 60% (8.4 A) at 70 °C. Fix it with M3 x 12 countersunk screws through the 8 mm base, because its holes take 4.5 mm at most |
| Mains socket | Your plain screw-in C14 socket, 10 A 250 V | Fits from outside with two M3 screws and lock nuts. Bed the flange on neutral-cure silicone. It has no fuse, so put an insulated inline holder with a slow-blow fuse of about 3.15 A in the live wire, right behind the socket. Cover every terminal |
| Ethernet socket | Your own panel socket, not sealed | The W5500 tops out at 100 Mbit, so any Cat5e part will do. The model still has a 25 mm round hole. It changes once the size of your socket is known |
| Controller | Your 48.5 mm ESP32-S3 board (16 MB flash, 8 MB memory). You have five | As you chose. The R8 memory version is rated to 65 °C, see Risks |
| Ethernet chip | W5500 module | As you chose. Runs on 3.3 V and draws about 132 mA. Needs firmware work, see Risks |
| Button and light | Your KCD4-201 rocker, 16 A 250 V, 4 pins, red light. | Settled: it cuts mains, both live and neutral. Its red light is normally made for mains, so it would probably stay dark on 5 V. The 22.2 x 29.2 mm cutout is typical for a KCD4, so try it in the test plate |
| Tube | Your YANGMIN 30 mm round profile, 1 m, with a clip-on opal cover | [A similar closed tube](https://www.wired4signsusa.com/products/1-50-round-polycarbonate-led-lighting-tube-model-smokies) is limited to 20 W/m and not advised outdoors because of UV. Check both points for yours |
| Box base | First build: 8 mm printed PETG V0. Later: the same shape in 8 mm stainless, about 2 kg | Printed: use PETG V0, because the supply sits on it. The steel one adds low weight, spreads heat and gives an earth point |
| Box shell | [PETG V0](https://blog.prusa3d.com/the-new-prusament-gets-ul-certified-were-launching-a-new-self-extinguishing-petg_80711/), printed | Flame rated above 0.75 mm, though only certified on Prusa’s own printers. Do not use plain PETG here |
| Box collar, tube foot, contact cover, cap | Your plain PETG, printed | 5 V side only. Sand the O-ring faces smooth |
| Sealing | EPDM gasket, two O-rings, sealing screws, M12 breather vent | The vent stops the box sucking in water as it cools |
| Mains safety | Earth wire to the supply’s earth terminal, and also to the base once it is steel. Strain relief | Always use a 30 mA RCD outlet outdoors |

## Shopping list for the first build

Only what is missing from your stock, using ready-made modules and no circuit board to put together. A ready-made plug replaces the custom contact boards and the tube ID for this build. The collar takes the sideways load and the twist locks the tube. Limit the LEDs to 7.5 A (38 W) in WLED, and switch the box off before attaching or removing the tube, because its contacts are live when it is on.

| Part | AliExpress search | Pick | Buy |
| --- | --- | --- | --- |
| Tube plug (tube side) | NL4FC speakon 4 pole cable plug | 4 pole, straight cable type. Not the 2 pole NL2 | 1 |
| Tube socket (box side) | NL4MP speakon 4 pole panel socket | 4 pole, 26 × 31 mm plate, at least 10 A per contact | 2 |
| 5 V fuses | inline blade fuse holder, and 10A blade fuse | One, in the +5 V wire to the tube | 1 holder, 5 fuses |
| Level shifter | 74AHCT125 level shifter module | Finished board with pins. Not BSS138 or TXS0108E | 2 |
| Jumper wires | dupont wire female to female 20cm | For the Ethernet module’s pins | 1 set |
| O-ring | O-ring EPDM ID 40mm CS 3mm | 40 mm inside, 3 mm thick. Order after the speakON parts are measured, as the size may change | 3 |
| Gasket cord | silicone rubber round cord 2.5mm solid | Solid, not foam or tube | 2 m |
| M4 inserts | M4 heat set insert OD 6mm | 5 to 6 mm long | 20 |
| M3 inserts | M3 heat set insert OD 4.6mm | 4 to 5 mm long | 10 |
| M4 screws | M4 countersunk screw 14mm, and M4 pan head screw 12mm | Stainless | 10 of each |
| M3 screws | M3 countersunk screw 12mm, and 16mm with M3 nylon lock nuts. Two of the 16mm ones hold the plug in the tube foot | Stainless | 10 of each |
| Small screws | M2.5x6 self tapping screw | Pan head, for the Ethernet module | 10 |
| Feet | self adhesive rubber feet 25mm x 12mm | About that size | 4 |
| Heat shrink | heat shrink tube kit 2:1 | Mixed sizes | 1 |

**Better from a local electrical shop, because they carry mains:**

- Insulated inline fuse holder, 5 x 20 mm, 250 V: 1
- Slow-blow fuses, T3.15A 250 V, 5 x 20 mm: 5
- Fully insulated female spade terminals, 4.8 mm and 6.3 mm: 10 of each, sized to your wire
- Insulated fork terminals for M3.5 screws: 10, for the supply
- Neutral-cure silicone: 1 tube

## PCB or modules

Build the first prototype with modules and a ready-made plug, then move to a custom main board for the second.

| Board | When | What it holds |
| --- | --- | --- |
| Main board | Second prototype | ESP32-S3 module, W5500, level shifter, 5 V switch with current limit, ID input, button and light |

Keep mains off the custom board. The Mean Well supply does that job and is already certified as a component.

**Design notes for the main board**

- Shift clock and data from 3.3 V to 5 V with a [74AHCT125](https://www.adafruit.com/products/1787), with a small series resistor on each line.
- Your working strip uses GPIO 16 for data and GPIO 3 for clock. GPIO 3 is read at boot on the ESP32-S3, so move the clock to an ordinary pin such as GPIO 17. GPIO 0, 45 and 46 are also read at boot.
- The N16R8 version uses GPIO 35 to 37 for its own memory. Leave them free.
- Give the W5500 its own SPI bus, separate from the LEDs: select 10, data out 11, clock 12, data in 13, interrupt 14, reset 18 (the 48.5 mm board has no pin 21). Run it at 33 MHz or less, and hold reset low for at least 0.5 ms.
- The HD108 chip accepts up to 40 MHz on its clock, but the wiring sets the real limit. Start near 10 MHz and raise it on the bench.
- Size the 5 V switch, wiring and contacts for 9 A.

## Risks and tests

Mains near water is the most serious risk. Have a qualified electrician or product safety engineer review the design before anyone powers it.

| Risk | What I found | What to do |
| --- | --- | --- |
| Water at the mains plug | The socket and the switch have no water rating, so a spill on the back can reach mains contacts | Use it where the back and the wall plug stay dry, always on a 30 mA RCD outlet. If it gets wet, cut the power at the outlet and don’t touch the switch |
| Fire | Plain PETG has no flame rating I could find | Print the shell in V-0 PETG |
| Tipping | In simulation the printed base stood at 11 m/s of wind and fell at 12 m/s. The steel one stood at 16 m/s and fell at 17 m/s. Real gusts and uneven ground can tip it sooner | Put about 2 kg on the box with the printed base. Take it down in strong wind |
| Plug or tube foot breaking | No strength test has been run on the twist design, and the force the plug can hold is unknown | Print the collar and tube foot slowly with 6 walls, and never carry the box by the tube |
| Off is not dead | The switch cuts mains to the supply, but the socket and fuse stay live | Label it, and unplug before opening |
| Leaks through the shell | Filament prints can seep between layers | Print slowly with 5 walls, coat the inside, and water test it empty |
| Heat in the tube | The strip maker says 28.8 W/m, the chip’s limit allows 43 W/m, and a comparable tube is limited to 20 W/m. At 28.8 W the tube wall would run roughly 25 °C above the air by hand estimate, and the LEDs hotter | Cap at 90% and 7.5 A (38 W). By the same estimate, 38 W would run the wall about 33 °C above the air, so long full white could pass the strip’s limit. Raise it in steps from 5 A and measure current and strip temperature. The strip is rated to 60 °C |
| Leaks along the tube | The cover clips onto the aluminium, leaving two long seams. The aluminium’s back channel is open, so rain runs down it to the plug | Seal both seams and the printed end cap with neutral-cure silicone, and check them well, because your strip is bare. Pot the tube’s lower end in the plug, up to the drain hole at the back and no higher |
| Heat in the box | The ESP32-S3 R8 is rated to 65 °C air around it, and the sealed box also holds the supply, which loses power above 40 °C | No air holes: the printed base barely conducts heat, so the first build relies on the box walls. Start at 50% brightness, then run the closed box for two hours at the 90% cap and measure the supply case and the air beside the ESP32. If the case passes about 60 °C, fit the steel base with a thermal pad of 0.5 mm or less. A memory error-correction setting raises the limit to 85 °C for 1/16 less memory |
| Ethernet in WLED | A maintainer called W5500 support [experimental in April 2026](https://wled.discourse.group/t/wled-support-for-w5500-ethernet-expansion-board/14863), with no fixed release date | Prove it on the bench before ordering boards |
| Wet contacts | Powered pads corrode quickly when wet | Box off before the tube comes off, then fit the contact cover. Off at once if water gets inside the collar |
| Selling later in the EU | [Cybersecurity rules for connected radio products](https://developer.espressif.com/blog/2025/04/esp32-red-da-en18031-compliance-guide/) apply to the whole product, not just the ESP32 module | Budget for a test lab |

**Tests for the first prototype:** hose test with and without the tube, two hours at the brightness cap in a warm room, 500 twist cycles, a pull test on the plug, and voltage at the far end of the strip.

## Build order

1. **Bench:** ESP32-S3, W5500, level shifter and strip on a desk, running your WLED fork over Ethernet.
2. **Connection only:** measure the speakON parts, then print the collar and tube foot in plain PETG, and test fit, twist, seal and pin contact with 5 V.
3. **Tube:** check that the 30 mm profile slides into a printed plug, seal it, then run the heat test.
4. **Measure before the big print:** the mains socket and supply follow their drawings, and the Ethernet hole waits for the size of your socket. Print the hole test plate (v4) and try the real parts in it first.
5. **Box:** shell and base in PETG V0, with the gasket, water tested empty before any mains goes in.
6. **Full prototype:** mains wired and checked by someone qualified.
7. **Second prototype:** custom main board.

**Printing:** everything fits the [Ender 5 Pro’s 220 × 220 mm bed](https://comparigon.com/fdm-printers/creality-ender-5-pro). The shell is the largest part at 206 × 172 mm. It prints lid down without supports. The collar, tube foot and contact cover need no supports.

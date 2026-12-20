# LP turntable: design plan (v2, "simple + current")

v1 (photographic: plinth, grain, depth of field) read as too serious. v2 keeps
the top-view close-up composition and every interaction, and restyles it as a
simple, current now-playing screen: one living colour field from the album,
one big spinning record, confident type, glass controls.

## Colours

| Name        | Hex / source        | Use |
|-------------|---------------------|-----|
| Field       | album palette x 5   | animated mesh gradient: the 3 palette colours spread a little in hue (album palettes are often one hue) + 1 deep shade + 1 shifted mid tone, multiplied to ~72 % so white reads |
| Ink         | `#0B0B0D`           | the record body |
| Groove      | `#FFFFFF` at 4–12 % | a few crisp rings and the track-gap rings |
| Paper white | `#FFFFFF`           | type, progress fill (100 / 78 / 58 %) |
| Satin alu   | `#F2F2F4`→`#72757C` | tonearm tube, headshell, bearing, knurled ring, cue lever (cylinder ramp + 1 px specular) |
| Graphite    | `#55575E`→`#17181B` | counterweight, arm boss, arm board, rest post |
| Cartridge   | album accent        | most colourful palette colour, S 45–78 %, L 44–56 % (grey covers: `#C43E34`) |
| Glass       | `#FFFFFF` at 10 %   | control pill, crate sheet, settings (blur 24 px, saturate 160 %, 1 px border at 18 %) |
| Shade       | `#000000` at 30–60 %| the record's and the arm's single soft drop shadow (pre-blurred sprites) |

## Type

No web fonts; installed faces only.

- Title: `Ubuntu Sans` 800 (Latin) + `Noto Sans CJK KR` Bold (Hangul),
  `clamp(40px, 4.4vw, 104px)`, line-height 1.04, letter-spacing -0.02em,
  2 lines max with ellipsis.
- Artist: same families, 600 / Bold, `clamp(17px, 1.55vw, 32px)`, 88 %.
- Album, year: 400 / Regular, `clamp(14px, 1.05vw, 21px)`, one line, 62 % and 45 %
  (separated by space, not a dot).
- Times: `Ubuntu Sans` 600, `tabular-nums`, 13–15 px, 70 %.
- UI (pill, crate, settings): `Ubuntu Sans` 500 + `Noto Sans CJK KR`, 14–15 px.

## Layout (1920 x 1080)

```
+-----------------------------------------------------------------+
|  ~ living gradient from the album colours ~      .-''''''-. (o)-| pivot
|                                              .-'           \ |  |
|                                            /    ( label )   \   |
|  Big bold title                           |        o        |   |
|  that can run onto the record             |                 |   |
|  Artist                                    \               /    |
|  Album   year                               '-.         .-'     |
|  ( ======o--------- ) 1:12   3:40              '''''''          |
|  [ glass pill: |< > >|  33 45  vol  box  settings ]  (on move)  |
+-----------------------------------------------------------------+
record R = min(0.58 H, 0.33 W), centre (W - 0.94 R, R - 0.035 H), cropped right
(and 3.5 % at the top); tonearm pivot assembly on screen in the top-right
corner, arm parked along the right edge; text column may overlap the record rim
```

## Principles

1. **One bold thing.** The colour field and the big record carry the screen;
   everything else is white type or glass and stays quiet.
2. **Flat depth.** Depth comes from one soft shadow per object (record, arm,
   sleeves, glass), never from textures, grain or blur of the scene.
3. **Cheap by construction.** Gradient = tiny WebGL shader at 1/7 resolution
   upscaled by CSS; record, gloss, shadows and the arm are cached bitmaps that
   are only rotated / translated per frame; text is DOM. 60 fps only while the
   record turns, the arm/record animates or the user interacts (30 in 절전);
   20 fps when only the colour field moves; 12 fps at night; stopped when the
   tab is hidden.

## Review against the brief (revision notes)

- Dropped from v1: plinth texture, film grain, depth of field, vignette,
  photographic groove sheen, platter rim. Kept: composition, cropped record,
  left text column, all gestures. (The off-screen pill arm was replaced in v2.1,
  see Tonearm.)
- Avoided tells: no all-caps eyebrow, no "A · B · C" meta line, no arrow
  glyphs on buttons, no monospace, no neon glow.
- Motion uses springs (arm lift/drop, record swap, crate) with small overshoot.
- Accessory removed before finishing (v2): the headshell finger lift was cut
  after the first critique round; next to a plain pill arm it read as a stray
  lever. v2.1 brings it back as part of a full headshell, where it reads. v1's dead-wax matrix etching and dust
  specks were not carried over to v2.

## Tonearm (v2.1)

The v2 arm (a white pill entering from off-screen) read as a stray stick.
v2.1 draws a real deck arm, top-down, consistent with the record:

- **References.** Pro-Ject Debut / X-series and Rega Planar (straight tube,
  offset headshell, counterweight right behind a compact bearing, cue lever
  at the rear left of the pivot), Technics SL-1200 / Audio-Technica LP for the
  rest post with clip, Ortofon 2M / AT VM bodies for a coloured cartridge.
- **Tube: straight + offset headshell** (not an S): the cleanest silhouette at
  this scale, matches the graphic record, and the 24° headshell kink is the
  single gesture that says "tonearm".
- **Geometry (a visualisation, not 1:1).** Pivot 1.10 R from the spindle (real
  ~1.45 R), 0.12 R in from the right edge, so bearing, arm board, cue lever and
  counterweight sit on screen in the top-right corner. Stylus parks 1.04 R from
  the spindle, 0.13 R in from the right edge; effective length = pivot to that
  point (~1.39 R). Progress 0..1 still maps lead-in 0.955 R to run-out 0.42 R.
  Record: R 0.65 H to 0.58 H, centre 0.47 H to R - 0.035 H, x W - 0.94 R.
- **Materials.** Satin aluminium (cylinder ramp across the tube, fine
  lengthwise brushing, crisp 1 px specular on the lit side, light from the
  upper left like the record gloss), matte graphite for counterweight, boss,
  arm board and rest post; a knurled aluminium ring on the counterweight. The
  cartridge body is the one colour accent, taken from the album palette.
- **Depth.** One soft cast shadow per unit (arm board group, arm); the arm
  shadow grows and drifts as the lift spring raises it. No chrome, no glow.
- **Cost.** Arm, its two blurred silhouettes, the static base and the bearing
  cap are sprites built per layout (cartridge per palette); per frame only
  drawImage + rotate.
- **Hit areas.** Headshell (0.15 R) and the front half of the tube = drag;
  arm board, bearing, cue lever and the back half of the tube = cue.

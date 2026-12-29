# Ground animation layer

Ice, Werewolf, Arcane and Eldritch Awakening in Patreon Free Pack 2 use a separate floor layer. Pack authors can supply the following manifest fields alongside the foreground videos.

- `groundIntroSrc`: relative `.webm` path for the floor transformation intro.
- `groundBlend`: defaults to `screen`. Use `normal` with transparent alpha video for dark debris and fracture edges.
- `groundSrc`: relative `.webm` path for the floor aura loop. Required when a ground intro is provided.
- `groundScale`: floor diameter relative to the effect's base world size (0.1 to 10). It defaults to the foreground scale.

The pack importer uploads these files along with the foreground videos. Screen blending accepts black or transparent backgrounds. Normal blending requires transparency. Match timing and durations to the corresponding foreground videos, which control intro and loop transitions.

The floor sprite follows the transforming token in canvas coordinates. At the token's elevation it sorts above tiles and below tokens. Elevation takes precedence, so this is not a guarantee that it appears beneath tokens on other floors. This is a visual overlay, not terrain-aware lightning or wall collision.

Ground opacity, fade-out, token visibility, and cleanup follow the transformation lifecycle. Existing animations without these fields keep their existing playback.

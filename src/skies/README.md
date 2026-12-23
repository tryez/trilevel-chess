# Sky images

Every `.jpg`, `.jpeg`, `.png` or `.webp` in this folder shows up in the game's
**Menu → Background** list automatically. Each image needs to be a 360°
**equirectangular panorama**: twice as wide as it is tall, for example 4096×2048.

## Adding one

1. Put the downloaded file (EXR, HDR, JPG, PNG…) in `skies-originals/` at the repo root.
2. Run `npm run skies`. It resizes everything to 4096×2048 JPG (around 1–4 MB each),
   converts EXR/HDR to a normal image, and writes the result here.
   - Smaller files: `npm run skies -- --width 2048`
   - Too dark or too bright after converting an EXR/HDR: `npm run skies -- --exposure 1.5` (or 0.7)
   - Comes out upside down (common for textures from 3D model downloads, e.g. Sketchfab):
     `npm run skies -- --flip canyon` flips every file whose name contains "canyon".
3. Optionally add a nicer name and credit in `credits.json` (below).
4. Commit this folder and push.

`skies-originals/` is ignored by git, so the big source files never end up in the repo.

## credits.json

Keyed by file name (with or without extension). All fields are optional.
The credit line appears under the backgrounds in the menu while that sky is selected.

```json
{
  "qwantani_moonrise_puresky.jpg": {
    "name": "Moonrise",
    "author": "Poly Haven",
    "license": "CC0",
    "url": "https://polyhaven.com/a/qwantani_moonrise_puresky"
  },
  "grand_canyon_yuma_point.jpg": {
    "name": "Grand Canyon",
    "author": "MozillaHubs on Sketchfab",
    "license": "CC BY-NC-SA 4.0",
    "url": "https://sketchfab.com/"
  }
}
```

Poly Haven images are CC0 and need no credit, though a credit is a nice touch.
Licences like CC BY or CC BY-NC-SA (common on Sketchfab) require one, so always
fill this in for those.

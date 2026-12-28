# meshify

A photo becomes a real mesh, on your device.

Drop a photo on the page. The subject is separated from the background, its silhouette and shading become a height field, and that becomes a closed mesh with real thickness: a front surface, a back surface and a rim. Then orbit it, scale it to millimetres, rotate it, cut it, colour it, and export OBJ, STL or GLB for a printer or CAD. Nothing is uploaded, there is no server and no key.

**Open it: [darkdevill1.github.io/meshify](https://darkdevill1.github.io/meshify/)**

![meshify with a reconstructed apple: 64,392 triangles, closed mesh, 100 mm](screenshot.png)

## What it actually does

It reconstructs what the photo shows. One photo is one viewpoint, so meshify does not invent the sides the camera never saw: the back of the model is a rounded, mirrored shell, not the real back. That is the honest limit of a single image, and phase 2 (below) is where invention lives.

Within that limit it produces a real mesh, not an image wrapped on a plane:

- **Segmentation.** The background colour is estimated from the border, flooded inward with a tolerance, the largest blob is kept and its holes are filled. Raise the tolerance when the background is uneven, lower it when part of the subject disappears.
- **Height field.** A two-pass chamfer distance transform gives the distance from the silhouette edge; that becomes the body of the shape, with a rounded shoulder so the rim does not tear. The high-pass of the photo's luminance adds the surface detail the photo shows.
- **Shell.** Vertices sit on the pixel corners, so the front surface, the mirrored back surface and the rim wall share them. The result is closed: every edge belongs to exactly two triangles, which the app checks and reports.
- **Colour.** Per-vertex colour from the photo, so the model keeps its look without a texture file. A solid colour and a brightness control are there when you want a clean print.

## The editor

- **Orbit, zoom, pan** with the mouse, a trackpad or two fingers on a phone.
- **Size** in millimetres, **rotate** on three axes, reset the view.
- **Cut** with a front and a back plane, and **trim** the four sides of the silhouette. The mesh stays closed, so the result still prints.
- **Colour** from the photo, or a solid colour, with brightness.
- **Stats**: vertices, triangles, a watertight check, and the real size in millimetres.
- **Export** to OBJ, STL (binary) and GLB. Files are written in millimetres, centred, with the model sitting on the build plate, so a slicer opens them at the right size. STL carries geometry only; OBJ and GLB keep the colours.

You can also open an existing mesh: **Open a mesh (GLB or OBJ)** loads a model from another tool into the same editor, where you can rotate it, size it, colour it, cut it with a capped plane and export it. That is the handoff for phase 2.

## Phase 2: invented geometry, on a GPU

Completing the sides a photo never showed needs a model that has learned what objects look like from every angle. That cannot run in a phone browser tab with no upload, so it lives in a separate notebook:

**[colab/photo-to-3d.ipynb](colab/photo-to-3d.ipynb)** runs [TripoSR](https://github.com/VAST-AI-Research/TripoSR) (Tripo AI and Stability AI) on a Colab GPU: open it, run the cells, upload a photo, and it downloads a GLB you can open in meshify to cut, size and export.

- **Licence.** TripoSR is MIT, including the pretrained weights, so commercial use is allowed. Keep the attribution and the MIT notice with anything you redistribute.
- **Cost.** The checkpoint is 1.56 GiB and is downloaded once per session (about a minute on Colab). Inference takes a few seconds on a T4 and about 6 GB of VRAM, which fits the free T4.
- **Limits.** Colab does not publish session length, idle timeouts or GPU availability, and they change with demand; a runtime can end without warning, and a long session may be cut short. If that happens, reconnect and run the cells again: the notebook is written to be restartable. Caching the checkpoint in your Drive avoids the download on later sessions.

## Tests

```bash
npm test                      # 42 checks on the engine, node:test, no dependencies
node scripts/verify-ui.mjs    # 20 checks driving the real page in headless Chrome
```

The engine tests build their own photos pixel by pixel and assert the geometry, not just that it runs: the mask covers the circle it should, a hole inside the subject is filled, the height field peaks in the middle and is zero at the edge, the shell is watertight, every vertex has a unit normal, cutting keeps it closed, and the exporters round-trip (a GLB exported by the project is parsed back and compared vertex by vertex).

The browser check loads the samples, orbits with real mouse events, zooms, cuts, trims, switches colour, builds all three exports, checks the STL byte count against the triangle count, exports a GLB and opens it again as a mesh, and fails on any console error.

```bash
node samples/make-samples.mjs   # regenerate the sample photos
```

## How it is put together

```
index.html             the page
assets/reconstruct.js  segmentation, distance transform, height field, shell
assets/meshtools.js    GLB and OBJ import, plane cut with capping
assets/exporters.js    OBJ, binary STL, GLB
assets/app.js          the interface and the renderer wiring
vendor/                three.js (MIT), vendored so the page works offline
samples/               the sample photos and the script that draws them
colab/                 the phase 2 notebook
scripts/verify-ui.mjs  the headless browser check
test/                  engine tests and their fixtures
```

## Limits, plainly

- One photo, one viewpoint. The back and the hidden sides are plausible, not measured.
- Detail comes from shading, so it is approximate: a dark feature becomes a dent, not a measured recess.
- The silhouette is as accurate as the working resolution (120 to 320 px across), which is why the rim can show a fine serration on hard-edged subjects. Raise the resolution for a smoother edge and more triangles.
- Busy or gradient backgrounds confuse the flood fill; one object on a plain background works best.
- The whole photo is processed in the tab, so a very large image is downscaled to the resolution you choose.
- Colours are per-vertex, not a texture: good enough for a print, not for a game asset.
- Cutting a reconstruction clamps the surface at a plane; cutting an imported mesh clips it and caps the hole. Both keep the mesh closed, and the stats tell you when they did not.

## Third party

three.js in `vendor/` is MIT and keeps its notice. The phase 2 notebook installs TripoSR, which is MIT.

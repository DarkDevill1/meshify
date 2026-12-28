# meshify

A photo becomes a real mesh, on your device.

Drop a photo on the page. Two models run in the tab: one cuts the subject out of the background, the other measures depth. Together they become a closed mesh with real thickness: a front surface, a back surface and a rim. Then orbit it, scale it to millimetres, rotate it, cut it, colour it, and export OBJ, STL or GLB for a printer or CAD. Nothing is uploaded, there is no server and no key.

**Open it: [darkdevill1.github.io/meshify](https://darkdevill1.github.io/meshify/)**

![meshify reconstructing a real photo of an apple in the browser: the photo projected on as a texture, 187,356 triangles, closed mesh, 100 mm](screenshot.png)

*The screenshot is a real photo of an apple from Wikimedia Commons (CC BY-SA), reconstructed in the tab by the two models and painted with the photo itself.*

## What runs on your device

| Model | Job | Licence | Download |
| --- | --- | --- | --- |
| [BRIA RMBG-1.4](https://huggingface.co/briaai/RMBG-1.4) | subject mask, 1024 px input | free for non-commercial use; commercial use needs a licence from BRIA | 44 MB |
| [Depth Anything V2 Base](https://huggingface.co/depth-anything/Distilled-Depth-Anything-V2) | monocular depth, 518 px input | Apache-2.0 | 72 MB |
| [Depth Anything V2 Small](https://huggingface.co/depth-anything/Distilled-Depth-Anything-V2) | the fast option, same input | Apache-2.0 | 26 MB |

All three are ONNX and run in this tab: on the GPU through WebGPU when the browser offers it, on the CPU through WebAssembly otherwise, with no upload, no key and no server. They are fetched once on the first photo and then cached by the browser. The panel says what is running, and the first load shows the download percentage.

There is also a **built-in method** with no download at all: a background flood fill and a silhouette height field. It is the fallback if the models cannot load, it works offline, and the panel switches to it and says so.

**Speed, measured in Chrome on a laptop on the CPU build:** segmentation 8.7 s at 1024 px, depth 15.4 s with Base or 3.2 s with Small at 518 px, so about 24 s a photo with Base. WebGPU is several times faster where it is available. The models run once per photo and the result is cached, so changing a cut or a trim does not run them again.

**Why these two.** RMBG-1.4 is the strongest general background remover that runs at this size in a browser, and Depth Anything V2 Small is the smallest depth model that gives a usable relief. Both are real models, not thresholds.

## How the mesh is built

- **Matte.** The model's alpha matte is cleaned, not just thresholded: an opening pass drops speckle and one pixel spurs, connected components smaller than 2% of the subject are removed as islands, a closing pass fills pinholes, and the rim is feathered so the edge is a ramp instead of a step. The matte stays soft, and the geometry and the texture both read from it.
- **Depth.** The depth map is normalised across the subject with a 2nd and 98th percentile, so one bright pixel cannot flatten the shape. The height is multiplied by the soft matte, so the surface comes down to zero exactly where the photo says the subject ends: the rim closes instead of tearing, and no part of the shell stands outside the silhouette.
- **Shell.** Vertices sit on the pixel corners, so the front surface, the mirrored back surface and the rim share them. Every edge belongs to exactly two triangles, and the app checks that and reports it.
- **Texture.** The photo is the texture. Every vertex carries the texture coordinate of the pixel it came from, so the picture is projected onto the shell instead of being flattened into vertex colours. The background is taken back out of the edge before it is painted: the colour a camera records at the rim is a mix of subject and background, and that mix is what leaves a pale halo around a cutout, so it is un-mixed against a background estimate taken from the surrounding pixels. Outside the silhouette the subject's own colour is pushed outwards, so a sample that lands just past the edge still finds subject colour. The result is a 1024 px texture on a 640 cell mesh, and the GLB carries the PNG inside itself.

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
npm test                      # 54 checks on the engine, node:test, no dependencies
node scripts/verify-ui.mjs    # 27 checks driving the real page in headless Chrome
```

The engine tests build their own photos pixel by pixel and assert the geometry, not just that it runs: the mask covers the circle it should, a hole inside the subject is filled, the height field peaks in the middle and is zero at the edge, the shell is watertight, every vertex has a unit normal, cutting keeps it closed, and the exporters round-trip (a GLB exported by the project is parsed back and compared vertex by vertex).

The browser check loads the samples, orbits with real mouse events, zooms, cuts, trims, switches colour, builds all three exports, checks the STL byte count against the triangle count, exports a GLB and opens it again as a mesh, then loads both ONNX models and runs them on a real image, and fails on any console error.

```bash
node samples/make-samples.mjs   # regenerate the sample photos
```

## Versioning and cache busting

The version lives in one place, `package.json`. `npm run version` writes it to `assets/version.js` and appends `?v=<version>` to the page's script and stylesheet, to every module import and to the model URLs, so a browser cannot mix a cached bundle with a new page.

The badge in the header reads `v1.4.0 · models` and tells you two things at once: which build you are on, and whether the ONNX models are the ones running. It reads `loading models` while they download and `built-in` when the no-download method is in use. The same version is in the footer.

## How it is put together

```
index.html             the page
assets/version.js      the version, written by scripts/version.mjs
scripts/version.mjs    bumps every asset URL from package.json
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
- Depth Anything is a relative depth model: it gets the relief of the subject right, not its true millimetres, and the back is still a mirrored shell.
- RMBG-1.4 is trained on objects and people with a clear subject. A photo where the subject fills the whole frame comes back as "the whole frame": the app tells you when the mask kept more than 80% of the picture.
- The silhouette is only as accurate as the mesh grid (up to 640 cells across). Vertices on the outline are snapped onto the matte's 0.5 contour, which smooths the stair step a pixel grid would leave, but a very hard edge still shows fine serration if you zoom right in. Raise the resolution for a smoother edge and more triangles.
- The texture is a projection of one photo, so it stretches where the depth is invented: the sides the camera never saw carry the colours of the silhouette, smeared, not the real surface.
- Inference is on the CPU: about 13 s for a photo on a laptop, slower on a phone. The panel stays usable while it runs, and the built-in method covers the case where the models cannot load.
- RMBG-1.4's licence is non-commercial. If this is used commercially, swap in a model you have licensed, or use the built-in method.
- Busy or gradient backgrounds confuse the built-in flood fill; the models handle them, but one clear subject still works best.
- The whole photo is processed in the tab, so a very large image is downscaled to the resolution you choose.
- OBJ keeps per-vertex colour as well as the texture coordinates, because an OBJ cannot carry its texture inside itself; GLB does, so use GLB when the colours matter.
- Cutting a reconstruction clamps the surface at a plane; cutting an imported mesh clips it and caps the hole. Both keep the mesh closed, and the stats tell you when they did not.

## Third party

three.js in `vendor/` is MIT and keeps its notice. The phase 2 notebook installs TripoSR, which is MIT.

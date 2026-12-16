# Quicktiles

A static, browser-only tool for turning any image into a tileable texture: crop,
straighten, check the repeat live, and download. No server, no uploads, no build step.

Live at <https://quicktiles.1pagetool.com/> — GitHub Pages served through Cloudflare
(proxied, SSL mode Full). The `themrfoxjr.github.io/quicktiles/` URL redirects to the
custom domain.

## What it does

- Opens PNG, JPG, WebP, GIF (first frame), BMP, AVIF and SVG from a file picker,
  drag-and-drop anywhere on the page, or the clipboard.
- **Crop** — drag anywhere on the image to draw a new crop, drag inside the frame to
  move it, or drag any of the eight handles to resize.
- **Keyboard** — click a handle and use the arrow keys to nudge that edge 1 px at a
  time (`Shift` = 10 px). Focus the frame itself to move the whole crop the same way.
- **Rotate** — drag the red knob above the frame, or focus it and use the arrow keys
  for 0.1° steps (`Shift` = 1°). Dragging snaps to 0°, 90°, 180° and −90° within 1.5°.
  Rotation pivots on the crop centre, so the selection stays under the frame.
- **Numeric fields** for X, Y, W, H and angle, plus `0°` and `Fit inside image`
  (shrinks and slides the crop so no corner falls outside a rotated image).
- **Repeat check** — a large preview of the cropped, rotated tile repeated as an endless
  plane. The 2×2 to 5×5 buttons set how many repeats fill the pane at 100%; zoom runs from
  50% to 400% with the −/+ buttons, the slider, or the `+`/`-` keys. Drag the preview with a
  mouse, finger or the arrow keys to pan around the repeat (the texture tiles on forever, so
  there are no edges to hit); double-click, press `0`, or use **Reset view** to recentre.
- **Download** the result as PNG, JPG, WebP or AVIF (AVIF is offered when the browser
  can encode it). JPEG/WebP/AVIF have a quality slider; JPG fills transparent corners
  with a matte colour you pick. Files are named `<original>-tile.<ext>`.
- **Sample texture** — a generated cement-tile image whose pattern period (280 px)
  doesn't divide its 1200 × 900 frame, so it only tiles after cropping to a multiple
  of 280 px (for example 840 × 840).

Everything runs on the visitor's machine with the Canvas API. The only network requests
are the two Google Fonts stylesheets.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Start screen and editor markup |
| `styles.css` | All styling |
| `app.js` | Crop/rotate state, pointer and keyboard handling, preview, export |
| `favicon.svg` | Icon |
| `CNAME` | Custom domain for GitHub Pages |
| `.nojekyll` | Tells Pages to publish the files as-is |

## Run locally

```bash
python3 -m http.server 8124
```

Then open <http://localhost:8124>. Any static server works.

## Deploy to GitHub Pages

The site is plain static files at the repository root, so Pages serves it directly:
Settings → Pages → Deploy from a branch → `main` / `/ (root)`.

Custom domain: `quicktiles.1pagetool.com` is set in Settings → Pages and in `CNAME`.
In Cloudflare (zone `1pagetool.com`) it is a proxied `CNAME` for `quicktiles` pointing to
`themrfoxjr.github.io`, with SSL/TLS mode **Full** — the same setup as `jpg.1pagetool.com`.
The record was created through the Cloudflare API; `http://` requests redirect to `https://`
at Cloudflare's edge.

Cloudflare caches `.css` and `.js` per edge location for hours, so each release bumps the
`?v=` query on `styles.css` and `app.js` in `index.html`. Bump it whenever either file changes,
otherwise some visitors can pair the new HTML with a cached old stylesheet or script.

## Notes and limits

- Images are limited to 100 megapixels and 16,000 px on an edge.
- A crop may reach past the image after rotating; those corners are shown as
  transparent (checkerboard) in the stage and the repeat preview, and the preview
  flags them with a one-click **Fit inside**.
- JPG output is always opaque: empty corners are filled with the chosen matte colour.
- Browser decoding of HEIC/TIFF depends on the browser and is not advertised in the UI.

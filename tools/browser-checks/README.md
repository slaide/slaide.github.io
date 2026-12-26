# Browser checks

This is a static page. To use the full checker locally, serve the repository
root with `python3 -m http.server 8000 --bind 127.0.0.1` and open
[Browser checks](http://127.0.0.1:8000/tools/browser-checks/).
A browser may deny canvas reads when the page is opened as a local file.
The page requests its own files and keeps the results in memory until you
save them. The links under each section open other sites.

## What the results mean

* A row describes the files linked from it. Expand a row to see which
  variant failed, its expected values and the first mismatch. Network
  failures, disabled features and policy restrictions can affect the result.
* The decoder check uses intrinsic dimensions. The pixel check compares
  eight tile centres in the default sRGB canvas against numeric RGBA values.
  It ignores RGB at zero opacity. Each tolerance is in 8-bit channel units.
  A match on a 16-bit file verifies the SDR preview only.
* The ICC files contain the same samples as the plain chart, tagged with
  the Display P3 profile from boxogears' generated test fixture
  `tests/data/profiles/vivid.png`. The reference applies the transfer function,
  converts linear P3 to linear sRGB and clips to the sRGB range.
* Review actual playback in the image element. The
  [canvas specification](https://html.spec.whatwg.org/multipage/canvas.html#image-sources-for-2d-rendering-contexts)
  uses an animated image's default or first frame for drawing.
* The HDR guide preserves the order of the neutral patches at a lower peak.
  PQ uses absolute luminance. The HLG sample assumes a 1,000 nit display
  and system gamma of 1.2. The JPEG gain map starts at 203 nits.
  Display settings and tone mapping affect the result. A visual match does
  not measure peak luminance. See [CSS Color HDR](https://www.w3.org/TR/css-color-hdr/).
* Canvas export checks the returned MIME type, including the
  [PNG fallback](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toDataURL).
  Hardware interface checks leave device access to the user. The WebGPU
  check distinguishes a missing interface from [no available adapter](https://developer.mozilla.org/en-US/docs/Web/API/GPU/requestAdapter).

## Maintenance

Run `node --test tools/browser-checks/test/browser.test.mjs` from the repository
root. Set `CHROME` to a Chromium executable if needed. The tests use a
loopback server and a fresh browser profile. No package installation is needed.

Add formats and variants in `formats.js`. Keep actual files in `images/`.
For a new pattern, include independent expected samples and a reference PNG.
The charts can be regenerated with `node tools/browser-checks/fixtures/make-images.mjs`.
This overwrites the charts. It requires Node 22.15 or later, ImageMagick 7
with the listed codecs, libjpeg-turbo, libavif, libjxl, jxrlib and FFmpeg.
The site uses the committed files directly. The checker has no runtime
dependency on those tools.

## Comparison images

The two original kingfishers were generated with the built-in imagegen tool.
The 512 × 512 PNGs in `examples/` are the comparison masters. The JPEG
uses quality 78 over white, WebP uses quality 75, AVIF uses quality 52,
and JPEG XL uses distance 2. File sizes compare these particular files.
If you re-encode them, update the byte lengths in `checks.js`.

<details>
<summary>Generation prompts</summary>

```text
Use case: photorealistic-natural
Asset type: photograph for a browser image codec comparison, square composition.
A true-to-life, sharply detailed wildlife photograph of one common kingfisher, perched on a slender diagonal twig. The bird faces right in profile with its entire long black beak, both little red feet and tail inside the frame. The bird fills most of the square. Vivid turquoise and cobalt spotted feathers, warm burnt-orange breast, white neck patch, tiny catchlight in the eye. Soft morning sidelight, natural textures, soft green and blue river bokeh in the distance with a few bright circular water glints, subtle smooth gradients behind the fine feather details. Image goes all the way to the edges. No words, markings, borders or watermark.

Use case: illustration-story
Asset type: square clip art for testing image transparency and compression.
Original flat vector-style clip art of one common kingfisher perched on a slender diagonal twig. Facing right in profile, long black pointed beak, little red feet, short tail. Iconic graphic silhouette, crisp precisely curved edges and bold solid areas of turquoise, deep navy, warm orange, white. A few rows of tiny pale turquoise spots on crown and wing, clever negative spaces. Contemporary natural history graphic, elegant and beautifully simplified. Fill the square with the entire bird and the short twig, with clear breathing room all around. Transparent background, clean cutout with natural alpha edges. No sticker outline, shadow, gradient, texture, letters, border, watermark, scenery or other subjects.
```

</details>

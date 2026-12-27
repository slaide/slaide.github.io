# Browser checks

This is a static page. To use the full checker locally, serve the repository
root with `python3 -m http.server 8000 --bind 127.0.0.1` and open
[Browser checks](http://127.0.0.1:8000/tools/browser-checks/).
A browser may deny canvas reads when the page is opened as a local file.
The page requests its own files and keeps the results in memory until you
save them. The links under each section open other sites.

## Compare canvas encoders

Select the photo, illustration or a generated chart, an output format and a canvas API.
**Compare exports** encodes the source at four requested quality values.
The 129 × 65 chart checks opacity near zero, half and full coverage.
Its last four rows form a grayscale ramp to reveal lost shades.
The 255 × 1 row, 1 × 129 column and 1 × 1 translucent pixel stress tiny
dimensions and packing. Generated samples include quality 0.
A successful result has the requested MIME type, matching signature and
correct dimensions. Download its preview to inspect the file. The report
keeps measurements from each run and omits the files.

RGB error compares all three channels after compositing each pixel over
black. Alpha is measured separately. Both are mean absolute errors on a
0–255 scale. Exact results describe this sample after canvas readback.
Other images or browsers can give different results. A WebP switch from
VP8 to VP8L is identified from the bitstream.

The report also records peak RGB and alpha errors and counts each changed
pixel once. Export timing ends when a URL or Blob arrives. Readback runs
from opening that result through drawing and reading the pixels. Each
number is a single local measurement in milliseconds. Caching, precision
and browser scheduling can affect it.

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
* The live diamond uses Display P3 values (255, 0, 0) and (255, 51, 0).
  Both clip to the same sRGB red. The simulated diamond uses those numbers
  directly in sRGB to show the shape. Ignoring the profile can also reveal
  the shape, so check the ICC results as well.
* Each HDR file includes both strips in one image. Left and right share
  the first three levels of 25, 80 and 203 nits. The left stays at 203.
  The right adds 400, 650 and 1,000. For the sRGB guide, divide every
  luminance by 1,000 in linear light and then apply the sRGB transfer curve.
* PQ uses absolute luminance. HLG assumes a 1,000-nit display and system
  gamma of 1.2. The OpenEXR and PFM strips use linear samples with 1.0
  representing 203 nits and 1,000/203 at the peak. The four ISO gain map
  samples start with identical SDR halves and boost just the last three
  highlights as headroom increases.
  Tone mapping can change the spacing or merge steps. A visual match cannot
  measure peak luminance. See [CSS Color HDR](https://www.w3.org/TR/css-color-hdr/).
* Canvas export draws a fresh 64 × 32 chart for each of 30 MIME types.
  A [PNG fallback](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toDataURL)
  fails other formats. The checker inspects the file header, opens the
  exported data URL and compares the dimensions and all eight tile centres.
  A matching header alone leaves the result untested if the browser cannot
  reopen the file. Click an export thumbnail to download the bytes. Saved
  reports include the type, signature result, byte count and dimensions
  when available. The data URLs stay in memory.
* Radiance exports get a separate linear-light check for the eight RGBE
  samples. With a matching file the preview can match sRGB or the ACES
  fitted curve across all eight tiles. The Pixels column still compares
  against sRGB and flags any difference. Other tone curves can change the
  preview even if the stored samples pass.
* Web APIs use local operations such as reading pixels, executing a tiny
  WebAssembly function and exchanging worker messages. The WebGPU check
  distinguishes a missing interface from [no available adapter](https://developer.mozilla.org/en-US/docs/Web/API/GPU/requestAdapter).
  Codec rows query a few configurations. A tick means at least one was
  accepted. Only the image table checks actual image files.
* The method lists show the operations available to this page. Partial
  interfaces get an inconclusive result. Expand a count for the individual
  results. WebGL checks a clear and a shader draw. Optional WebGL extensions
  and WebGPU adapter features have their own results.
* Scanning controllers calls getGamepads() once. A motor button rechecks the
  selected slot and requests a single 250 ms pulse with only that motor active.
  The browser's response and your confirmation are recorded separately.
  No device identifiers or button values are saved. A rescan replaces the
  previous controller results. No hardware is queried automatically.
* The JavaScript suites are original, local examples inspired by
  [Test262](https://github.com/tc39/test262). Fixed syntax expressions
  compile independently so a parse error affects only that case. A policy
  that blocks compilation gives an inconclusive result. Other cases compare
  specific values or exceptions, including asynchronous results.
* Saved JSON includes the individual API checks, controller results,
  JavaScript cases, secure context and isolation status.

## Maintenance

Run `node --test tools/browser-checks/test/*.test.mjs` from the repository
root. Set `CHROME` to a Chromium executable if needed. The tests use a
loopback server and a fresh browser profile. No package installation is needed.

Add formats, resources and variants in `formats.js` and keep the sample files
in `images/`. Add export signatures in `signatures.js`.
Add Web API descriptions, documentation links and probes in `apis.js`.
Controller interaction lives in `gamepads.js` and language cases in `language.js`.
For a new pattern, include independent expected samples and a reference PNG.
The charts can be regenerated with `node tools/browser-checks/fixtures/make-images.mjs`.
This overwrites the charts. It requires Node 22.15 or later, ImageMagick 7
with the listed codecs, libjpeg-turbo, libavif, libheif with x265, libjxl,
jxrlib and FFmpeg.
The site uses the committed files directly. The checker has no runtime
dependency on those tools.

## Additional chart variants

Run `node tools/browser-checks/fixtures/make-variants.mjs` to rebuild only
the extended set. FFmpeg writes the EXRs and ImageMagick writes the four
reference PNGs. The script writes the other formats directly with Node,
including zlib for PSD compression. The page has independent numeric targets.

| Format | What to look for |
|---|---|
| QOI | Long runs continue across row boundaries in two solid bands. |
| OpenEXR | Half and full floats, RLE, single-row ZIPS and 16-row ZIP should give the same preview. The alpha file stores colour multiplied by opacity once. |
| PFM | Both byte orders, grayscale and a scale of two test bottom-up linear samples. |
| PSD | Merged images cover raw RGB, 16-bit samples with distinct high and low bytes, grayscale, CMYK, ZIP, prediction, alpha and a Display P3 profile. Layer editing is outside the check. |
| PCX | Compare monochrome, a four-plane palette, raw RGB and an indexed image with a trailing palette. |
| DDS | Compare RGBA8, a BC1 cutout, BC2 and BC3 alpha, red-only BC4, red-green BC5 and DX10 BGRA8. The mipmap sample checks the default level. All six lower levels are magenta. |

## ISO gain map fixtures

The generator encodes the same two rasters and [ISO 21496-1 metadata](https://www.iso.org/standard/86775.html)
in four containers. The map is neutral except for the last three steps. It
spans log2(1000/203) stops with a linear gain curve and zero offsets.
Each HDR entry in the downloaded JSON keeps the visual verdict in `state`
and a separate `canvas` result. The latter records detection, an inconclusive
reading or an unavailable image, and the two sets of six green-channel
samples when readback succeeds. The test requests floating-point sRGB and
falls back to 8-bit readback. It checks opacity, neutral colours, the common
first three patches, the left plateau and three rising highlights. When
extended samples preserve the SDR reference levels, the last linear value
P predicts the other two as P^(108/255) and P^(186/255) within 1%. A
tone-mapped canvas can show the pattern without preserving this ratio.
Equal halves can mean either an SDR rendition or no headroom. Canvas and
the displayed image may differ, so a visual review is always available
for a loaded strip.

* JPEG uses two images, an MPF directory and APP2 metadata.
* AVIF and HEIC use a HEIF `tmap` item referencing the SDR base and
  hidden gain image in that order. Both layers use AV1 in AVIF and
  HEVC in HEIC. FFmpeg can decode the two streams separately.
* JPEG XL wraps two lossless codestreams in `jxlc` and `jhgm`.
  `jxlinfo -v` reports the map and metadata sizes.

## Comparison images

Click either picture to inspect the same detail at 8×. The zoom buttons
start at the eye. Drag, tap to recenter or pan with the arrow keys. Fit or
Escape returns to the whole image. Changing the encoding preserves the
crop, including on the four picture export previews. The links above the
images open the original files. All measurements use the whole image.

The illustration also offers SVG and Palette PNG. The reference PNG stores
8 bits per RGBA channel. The palette version uses an 8-bit index into 249
entries, including partially transparent colours. Reducing the colours
without dithering changes some antialiased edges. Use **Difference ×8**
to see where the two PNGs differ.

**Difference ×8** replaces the right raster with the absolute difference
from the PNG. The checker draws both over white to match the JPEG background.
Each RGB channel is amplified eightfold and clipped at 255 for display.
Black means all three channels match. The reported mean uses the original
0–255 errors across all channels and pixels. Transparency is checked
separately in the canvas encoder tests. The SVG stays a live vector image
at every zoom level, so the fixed pixel grid comparison is hidden for SVG.

**Time all formats** measures every encoding of the selected subject,
including the PNG reference. The photograph has five files. The illustration
also has SVG and Palette PNG. Each file is fetched once before timing.
The table reports median milliseconds for five fresh decodes per API.

* ImageDecoder measures from construction to the first complete frame.
* createImageBitmap includes loading an image element from a fresh Blob
  URL and creating the bitmap, including rasterization for SVG.

Both paths check the dimensions and release the frame or bitmap each time.
Unavailable timings appear as a dash. Switching the encoding updates the
two captions from the latest run for that subject. The captions prefer
ImageDecoder if both files support it, then createImageBitmap.
**Save results** keeps all runs in `decoderTrials`. Each file records its
byte count and a `timings` entry for each API with the five readings,
median and dimensions or a measurement error. A failed fetch records
a file error and the run continues.

Downloads and screen drawing are excluded. Setup, scheduling, caching and
clock precision can affect these local measurements. Compare like sizes
and APIs.

### Sources and regeneration

* `examples/photo.png` is a crop of [Common kingfisher on a branch 01](https://commons.wikimedia.org/wiki/File:Common_kingfisher_on_a_branch_01.jpg)
  © Alexis Lours, [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/).
  The 3933 × 2622 original was converted from Adobe RGB to sRGB, cropped
  to 1540 × 1540 at (1560, 588), resized to 1024 × 1024 and stripped of
  metadata. The thumbnail and comparison files are re-encodings of this crop.
* `examples/art.svg` is an original AI-authored drawing made of paths,
  circles and reusable shapes with a transparent background. Its 512 × 512
  PNG rendering supplies the pixels for all the illustration encodings.
  The canvas encoder trials use 512 × 512 for both subjects, or 256 × 256
  for icons.

Run `node tools/browser-checks/fixtures/make-examples.mjs` to rebuild the
thumbnails and comparison files from these two masters. It needs rsvg-convert,
ImageMagick, cwebp, avifenc and cjxl. Copy the printed byte counts into
`pictures` in `compare.js`. JPEG uses quality 78 over white, WebP uses
quality 75, AVIF uses quality 52 and JPEG XL uses distance 2. Sizes and
errors describe these specific files and settings.

## Decoder variants

The additional EXIF, animation, SVG, colour priority, JPEG 2000, JPEG XR and KTX 2 charts come from
the engine's own `tests/gen_browser_probes.py`. They use the same eight source
colours as the rest of the table. The animation checks are visual. The internal
suite samples whole frames at known times and checks them against independently
calculated pixel grids. The SVG filter chain moves every tile offscreen and
swaps red and blue before bringing the result back. The JP2 pair compares
separate RGB channels with a reversible transform and five wavelet levels.
JPEG XR adds straight alpha, a Display P3 profile and a spatially coded
sample exported at quality 75. The main chart remains the independent
lossless reference. The canvas check requests `image/vnd.ms-photo` at
quality 1 and compares every tile exactly.
The KTX 2 alpha sample stores seven mip levels. The export check requests
`image/ktx2` and verifies the signature and the decoded tiles.

Progressive JPEG appears twice. One check reads the finished image. The other
feeds just the first scan to ImageDecoder and gives it 500 ms to return an
incomplete frame. No early frame is inconclusive, since scheduling and access
to the streaming API vary. The preview check requires a fetchable page.

# Agentic Image Audit (Top 100) — CLI

A tiny CLI to audit product **hero images** for agentic commerce:
- Checks **dimensions** (long side ≥1500 px by default)
- Validates **format** (JPEG/WebP/AVIF/PNG) and **bytes**
- Estimates **background lightness** (edge sampling) — proxy for white/neutral
- Flags **banner-like** aspect ratios (bad heroes)
- Detects **EXIF orientation** issues
- Writes a CSV with pass/fail for your **Top 100**

> Built for Step **1.2** of the *Agentic Readiness* series. Provide **high-res masters** for crawlers, and serve responsive variants to humans.

## Quick start

```bash
# Node 18+ recommended
git clone https://github.com/your-org/agentic-image-audit.git
cd agentic-image-audit
npm install

# Run against a Top100.csv (see examples/Top100.csv)
node bin/agentic-img-audit.mjs --input ./examples/Top100.csv --out ./audit.csv
```

The tool will print a summary and create `audit.csv` with columns:
```
sku, image_url, width_px, height_px, bytes, format, background_score, background_hint,
aspect_hint, exif_orientation_ok, status, notes
```

## CLI usage

```
node bin/agentic-img-audit.mjs --input <path> --out <path> [options]

Options:
  --min-long <px>       Minimum long-side in pixels (default: 1500)
  --max-bytes <n>       Soft cap to flag oversized files (default: 2000000)
  --concurrency <n>     Parallel requests (default: 6)
  --timeout <ms>        Per-image timeout in ms (default: 15000)
  --ua <str>            Custom User-Agent (default: 'AgenticImageAudit/1.0')
  --formats <csv>       Allowed formats (default: jpeg,jpg,webp,avif,png)
  --include-extras      Include extra debug columns
  -h, --help            Show help
```

## CSV expectations

Your input CSV must include at least:
```
image_url
```
Optionally include:
```
sku,title,brand,gtin,parent_sku
```
All extra columns are preserved in the output so you can join back to your Top 100 file.

## Why these checks?

- **≥1500 px long side**: preserves detail before platforms downsample/crop; more stable segmentation and embeddings.
- **Light/neutral background**: reduces crop errors; consistent masks for auto-croppers.
- **Orientation normalized**: prevents sideways indexing by bots that ignore EXIF flags.
- **Aspect sanity**: ultrawide/tall banners make poor heroes after auto-cropping.

## Example

```bash
node bin/agentic-img-audit.mjs --input ./examples/Top100.csv --out ./audit.csv --concurrency 8
```

Then open `audit.csv`, filter `status = needs_fix`, and reshoot/re-export those SKUs.

## On-site delivery (humans) vs. crawlers (agents)

- **Crawlers/agents**: keep a canonical **high-res JPEG** master reachable at a stable URL.
- **Humans**: serve AVIF/WebP (with JPEG fallback) via `<picture>` and `srcset` so phones don’t download desktop-size assets.

## License

MIT

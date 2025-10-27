#!/usr/bin/env node
import { readFileSync, createReadStream, writeFileSync } from 'node:fs';
import { parse as parseCsv } from 'csv-parse';
import { stringify } from 'csv-stringify/sync';
import { request } from 'undici';
import probe from 'probe-image-size';
import sharp from 'sharp';
import * as exifr from 'exifr';

const HELP = `
Agentic Image Audit — CLI

Usage:
  agentic-img-audit --input <path> --out <path> [options]

Options:
  --min-long <px>       Minimum long-side in pixels (default: 1500)
  --max-bytes <n>       Soft cap to flag oversized files (default: 2000000)
  --concurrency <n>     Parallel requests (default: 6)
  --timeout <ms>        Per-image timeout in ms (default: 15000)
  --ua <str>            Custom User-Agent (default: 'AgenticImageAudit/1.0')
  --formats <csv>       Allowed formats (default: jpeg,jpg,webp,avif,png)
  --include-extras      Include extra debug columns
  -h, --help            Show this help
`;

function parseArgs(argv) {
  const args = { minLong: 1500, maxBytes: 2000000, concurrency: 6, timeout: 15000, ua: 'AgenticImageAudit/1.0', formats: 'jpeg,jpg,webp,avif,png', includeExtras: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input') args.input = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--min-long') args.minLong = Number(argv[++i]);
    else if (a === '--max-bytes') args.maxBytes = Number(argv[++i]);
    else if (a === '--concurrency') args.concurrency = Number(argv[++i]);
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '--ua') args.ua = argv[++i];
    else if (a === '--formats') args.formats = argv[++i];
    else if (a === '--include-extras') args.includeExtras = true;
    else if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
  }
  if (!args.input || !args.out) {
    console.error('ERROR: --input and --out are required.\n' + HELP);
    process.exit(1);
  }
  args.allowedFormats = args.formats.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return args;
}

function aspectHint(w, h) {
  if (!w || !h) return 'unknown';
  const ar = w / h;
  if (ar < 0.7 || ar > 1.5) return 'banner_like';
  return 'product_like';
}

async function edgeLightness(buf) {
  try {
    const { data, info } = await sharp(buf).resize(240, 240, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const w = info.width, h = info.height;
    const sample = (x, y) => {
      const i = (y * w + x) * 3;
      return (data[i] + data[i + 1] + data[i + 2]) / (3 * 255);
    };
    const xs = [0, 1, w - 2, w - 1], ys = [0, 1, h - 2, h - 1];
    const vals = [];
    for (let y of ys) for (let x = 0; x < w; x += 5) vals.push(sample(x, y));
    for (let x of xs) for (let y = 0; y < h; y += 5) vals.push(sample(x, y));
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    return Number(avg.toFixed(3)); // 0..1 (higher = lighter)
  } catch {
    return null;
  }
}

async function fetchBuffer(url, timeout, ua) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await request(url, { method: 'GET', signal: ctrl.signal, headers: { 'User-Agent': ua, 'Accept': '*/*' } });
    const buf = Buffer.from(await res.body.arrayBuffer());
    const contentType = res.headers['content-type'] || 'unknown';
    const contentLength = res.headers['content-length'] ? Number(res.headers['content-length']) : buf.length;
    return { buf, contentType, bytes: contentLength };
  } finally {
    clearTimeout(timer);
  }
}

async function analyzeImage(row, args) {
  const { image_url } = row;
  if (!image_url) return { ...row, status: 'missing_url' };

  try {
    const { buf, contentType, bytes } = await fetchBuffer(image_url, args.timeout, args.ua);

    // dimensions/format
    let dims;
    try {
      dims = await probe(buf);
    } catch {
      const meta = await sharp(buf).metadata();
      dims = { width: meta.width, height: meta.height, type: meta.format };
    }

    const width = dims.width || null;
    const height = dims.height || null;
    const longSide = Math.max(width || 0, height || 0);
    const detectedFormat = (dims.type || contentType || '').toLowerCase();
    const bg = await edgeLightness(buf);
    const bgHint = bg == null ? 'unknown' : (bg >= 0.85 ? 'light' : 'dark/mixed');
    let exifOk = 'unknown';
    try {
      const exif = await exifr.parse(buf, { tiff: true, ifd0: true });
      const orient = exif?.Orientation || 1;
      exifOk = (orient === 1) ? 'ok' : `needs_normalize(${orient})`;
    } catch {}

    const fmtOk = args.allowedFormats.some(f => detectedFormat.includes(f));
    const dimOk = longSide >= args.minLong;
    const sizeOk = (args.maxBytes ? bytes <= args.maxBytes : true);

    const status = (dimOk && fmtOk) ? 'pass' : 'needs_fix';

    const out = {
      ...row,
      width_px: width,
      height_px: height,
      bytes,
      format: detectedFormat,
      background_score: bg,
      background_hint: bgHint,
      aspect_hint: aspectHint(width, height),
      exif_orientation_ok: exifOk,
      status
    };

    if (args.includeExtras) {
      out.content_type = contentType;
      out.long_side_px = longSide;
      out.size_ok = sizeOk;
    }

    return out;
  } catch (e) {
    return { ...row, status: 'fetch_error', notes: String(e?.message || e) };
  }
}

async function main() {
  const args = parseArgs(process.argv);

  // Read CSV
  const rows = [];
  await new Promise((resolve, reject) => {
    createReadStream(args.input)
      .pipe(parseCsv({ columns: true, skip_empty_lines: true }))
      .on('data', d => rows.push(d))
      .on('end', resolve)
      .on('error', reject);
  });

  const total = rows.length;
  const conc = Math.max(1, Number(args.concurrency) || 6);
  let i = 0, done = 0;
  const results = new Array(total);

  async function worker(idx) {
    while (i < total) {
      const my = i++;
      const r = rows[my];
      const out = await analyzeImage(r, args);
      results[my] = out;
      done++;
      if (done % 5 === 0 || done === total) {
        process.stdout.write(`\rAudited ${done}/${total}...`);
      }
    }
  }

  const workers = Array.from({ length: conc }, (_, k) => worker(k));
  await Promise.all(workers);
  process.stdout.write('\n');

  // Write CSV
  const csv = stringify(results, { header: true });
  writeFileSync(args.out, csv);

  // Summary
  const pass = results.filter(r => r.status === 'pass').length;
  const fix  = results.filter(r => r.status === 'needs_fix').length;
  const err  = results.filter(r => r.status === 'fetch_error').length;
  console.log(`Done. pass=${pass}, needs_fix=${fix}, fetch_error=${err}`);
  console.log(`Output: ${args.out}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

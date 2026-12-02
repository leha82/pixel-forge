import type { Color } from './color';
import { PixelImage } from './pixelImage';

/**
 * 단순 변환(2단계): 사진·이미지를 도트로. 서버 없이 브라우저에서 돈다.
 * pyxelate(https://github.com/sedthh/pyxelate, MIT)의 방식을 참고해 JS로 옮겼다.
 *  1. 축소: 칸마다 대표색을 고른다. '선명하게'는 윤곽(소벨 필터로 찾은 경계)에 가중치를 더 줘서 외곽선이 살아남게 한다.
 *  2. (선택) 채도·대비 높이기, 테두리에 닿은 배경을 투명하게.
 *  3. 색 정하기: 프로필 팔레트(많이 쓰인 N색만 쓸 수도 있음) 또는 k-평균으로 N색.
 *  4. 매핑: 가장 가까운 색(OKLab 거리), 디더링은 없음 / 규칙(Bayer) / 오차 확산(Floyd–Steinberg).
 */

/** RGBA 바이트 이미지 (ImageData와 같은 배치) */
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type DownsampleMode = 'smooth' | 'sharp';
export type DitherMode = 'none' | 'ordered' | 'diffusion';

export interface ConvertOptions {
  /** 결과 크기 */
  width: number;
  height: number;
  /** 'smooth': 칸의 평균색, 'sharp': 칸에서 가장 많이 차지한 색(윤곽 가중) */
  mode: DownsampleMode;
  /** 채도·대비를 조금 높인다 (축소하면 색이 탁해지는 것을 보정) */
  boost: boolean;
  /** 테두리에 닿은 배경색 영역을 투명하게 */
  removeBackground: boolean;
  /** 쓸 팔레트. null이면 그림에서 색을 뽑는다(k-평균). */
  palette: readonly Color[] | null;
  /** 최대 색 수. 팔레트가 있으면 그중 많이 쓰인 색만 쓴다. */
  maxColors: number;
  dither: DitherMode;
}

export const MIN_COLORS = 2;
export const MAX_COLORS = 64;
/** 이보다 투명하면 투명 픽셀로 */
const ALPHA_THRESHOLD = 128;
/** 배경으로 볼 색 거리 (OKLab) */
const BACKGROUND_TOLERANCE = 0.1;

// ── 색 공간 ──

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb8(v: number): number {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

/** 선형 RGB → OKLab (https://bottosson.github.io/posts/oklab/) */
function linearToOklab(r: number, g: number, b: number, out: Float32Array, o: number): void {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

/** OKLab → 8비트 sRGB */
function oklabToSrgb8(L: number, A: number, B: number): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    linearToSrgb8(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb8(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb8(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const packColor = (r: number, g: number, b: number, a = 255): Color => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;

function colorToOklab(color: Color, out: Float32Array, o: number): void {
  linearToOklab(SRGB_TO_LINEAR[color & 255]!, SRGB_TO_LINEAR[(color >>> 8) & 255]!, SRGB_TO_LINEAR[(color >>> 16) & 255]!, out, o);
}

/** 축소 결과: 칸마다 선형 RGB(불투명일 때)와 투명 여부 */
interface Cells {
  width: number;
  height: number;
  /** 선형 RGB, 칸마다 3개 */
  rgb: Float32Array;
  opaque: Uint8Array;
}

// ── 1. 축소 ──

/** 밝기의 소벨 경계 세기 (0~1) */
function sobel(src: Raster): Float32Array {
  const { width: w, height: h, data } = src;
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3]! / 255;
    luma[i] = (0.2126 * data[i * 4]! + 0.7152 * data[i * 4 + 1]! + 0.0722 * data[i * 4 + 2]!) * a;
  }
  const out = new Float32Array(w * h);
  let max = 0;
  const at = (x: number, y: number) => luma[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))]!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const g = Math.hypot(gx, gy);
      out[y * w + x] = g;
      if (g > max) max = g;
    }
  }
  if (max > 0) for (let i = 0; i < out.length; i++) out[i] = out[i]! / max;
  return out;
}

/** 원본을 결과 크기의 칸으로 나눠 칸마다 색 하나를 고른다. */
export function downsample(src: Raster, width: number, height: number, mode: DownsampleMode): Cells {
  const { width: sw, height: sh, data } = src;
  const rgb = new Float32Array(width * height * 3);
  const opaque = new Uint8Array(width * height);
  const edges = mode === 'sharp' ? sobel(src) : null;
  const buckets = new Map<number, Float64Array>();

  for (let ty = 0; ty < height; ty++) {
    const y0 = Math.floor((ty * sh) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * sh) / height));
    for (let tx = 0; tx < width; tx++) {
      const x0 = Math.floor((tx * sw) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * sw) / width));
      let alphaSum = 0;
      let count = 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sw8 = 0;
      buckets.clear();
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * sw + x;
          const a = data[i * 4 + 3]!;
          alphaSum += a;
          count++;
          if (a === 0) continue;
          const r8 = data[i * 4]!;
          const g8 = data[i * 4 + 1]!;
          const b8 = data[i * 4 + 2]!;
          const r = SRGB_TO_LINEAR[r8]!;
          const g = SRGB_TO_LINEAR[g8]!;
          const b = SRGB_TO_LINEAR[b8]!;
          if (!edges) {
            const w = a / 255;
            sr += r * w;
            sg += g * w;
            sb += b * w;
            sw8 += w;
            continue;
          }
          // 비슷한 색(채널마다 16단계)끼리 묶고, 윤곽 픽셀은 4배까지 무겁게 센다.
          const w = (a / 255) * (1 + 3 * edges[i]!);
          const key = ((r8 >> 4) << 8) | ((g8 >> 4) << 4) | (b8 >> 4);
          let bucket = buckets.get(key);
          if (!bucket) {
            bucket = new Float64Array(4);
            buckets.set(key, bucket);
          }
          bucket[0] = bucket[0]! + w;
          bucket[1] = bucket[1]! + r * w;
          bucket[2] = bucket[2]! + g * w;
          bucket[3] = bucket[3]! + b * w;
        }
      }
      const cell = ty * width + tx;
      if (alphaSum / count < ALPHA_THRESHOLD) continue;
      if (edges) {
        let best: Float64Array | null = null;
        for (const bucket of buckets.values()) if (!best || bucket[0]! > best[0]!) best = bucket;
        if (!best || best[0] === 0) continue;
        sr = best[1]!;
        sg = best[2]!;
        sb = best[3]!;
        sw8 = best[0]!;
      }
      if (sw8 === 0) continue;
      opaque[cell] = 1;
      rgb[cell * 3] = sr / sw8;
      rgb[cell * 3 + 1] = sg / sw8;
      rgb[cell * 3 + 2] = sb / sw8;
    }
  }
  return { width, height, rgb, opaque };
}

// ── 2. 보정 ──

/** 채도 1.25배, 대비 1.1배 (sRGB 기준) */
function boost(cells: Cells): void {
  const { rgb, opaque } = cells;
  for (let i = 0; i < opaque.length; i++) {
    if (!opaque[i]) continue;
    const s = [0, 1, 2].map((c) => linearToSrgb8(rgb[i * 3 + c]!) / 255);
    const luma = 0.2126 * s[0]! + 0.7152 * s[1]! + 0.0722 * s[2]!;
    for (let c = 0; c < 3; c++) {
      let v = luma + (s[c]! - luma) * 1.25;
      v = (v - 0.5) * 1.1 + 0.5;
      rgb[i * 3 + c] = SRGB_TO_LINEAR[Math.round(Math.min(1, Math.max(0, v)) * 255)]!;
    }
  }
}

function cellsToOklab(cells: Cells): Float32Array {
  const lab = new Float32Array(cells.opaque.length * 3);
  for (let i = 0; i < cells.opaque.length; i++) {
    if (cells.opaque[i]) linearToOklab(cells.rgb[i * 3]!, cells.rgb[i * 3 + 1]!, cells.rgb[i * 3 + 2]!, lab, i * 3);
  }
  return lab;
}

const dist2 = (a: Float32Array, i: number, b: Float32Array, j: number) => {
  const dl = a[i]! - b[j]!;
  const da = a[i + 1]! - b[j + 1]!;
  const db = a[i + 2]! - b[j + 2]!;
  return dl * dl + da * da + db * db;
};

/** 테두리에 닿은 칸 가운데 가장 흔한 색과 비슷한 영역을 테두리부터 이어서 투명하게 한다. */
function removeBackground(cells: Cells, lab: Float32Array): void {
  const { width: w, height: h, opaque } = cells;
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) border.push(y * w, y * w + w - 1);
  // 테두리 색을 L·a·b 0.05 칸으로 묶어 가장 많은 묶음의 평균을 배경색으로 본다.
  const groups = new Map<string, { n: number; sum: [number, number, number] }>();
  for (const i of border) {
    if (!opaque[i]) continue;
    const key = [0, 1, 2].map((c) => Math.round(lab[i * 3 + c]! / 0.05)).join(',');
    const g = groups.get(key) ?? { n: 0, sum: [0, 0, 0] };
    g.n++;
    for (let c = 0; c < 3; c++) g.sum[c] = g.sum[c]! + lab[i * 3 + c]!;
    groups.set(key, g);
  }
  let best: { n: number; sum: [number, number, number] } | null = null;
  for (const g of groups.values()) if (!best || g.n > best.n) best = g;
  if (!best) return;
  const bg = Float32Array.from(best.sum.map((v) => v / best.n));
  const tol = BACKGROUND_TOLERANCE * BACKGROUND_TOLERANCE;

  const seen = new Uint8Array(w * h);
  const stack = border.filter((i) => opaque[i] && dist2(lab, i * 3, bg, 0) <= tol);
  for (const i of stack) seen[i] = 1;
  while (stack.length > 0) {
    const i = stack.pop()!;
    opaque[i] = 0;
    const x = i % w;
    const y = (i - x) / w;
    const next = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of next) {
      if (j < 0 || seen[j] || !opaque[j]) continue;
      seen[j] = 1;
      if (dist2(lab, j * 3, bg, 0) <= tol) stack.push(j);
    }
  }
}

// ── 3. 색 정하기 ──

function paletteLab(palette: readonly Color[]): Float32Array {
  const lab = new Float32Array(palette.length * 3);
  palette.forEach((c, i) => colorToOklab(c, lab, i * 3));
  return lab;
}

function nearestIndex(lab: Float32Array, o: number, palette: Float32Array, count: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let p = 0; p < count; p++) {
    const d = dist2(lab, o, palette, p * 3);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/** 팔레트에서 그림에 가장 많이 쓰일 색 `max`개 (팔레트 순서 유지) */
export function pickPaletteSubset(lab: Float32Array, opaque: Uint8Array, palette: readonly Color[], max: number): Color[] {
  if (palette.length <= max) return [...palette];
  const pLab = paletteLab(palette);
  const counts = new Array<number>(palette.length).fill(0);
  for (let i = 0; i < opaque.length; i++) if (opaque[i]) counts[nearestIndex(lab, i * 3, pLab, palette.length)]!++;
  const keep = new Set(
    palette
      .map((_, i) => i)
      .sort((a, b) => counts[b]! - counts[a]! || a - b)
      .slice(0, max),
  );
  return palette.filter((_, i) => keep.has(i));
}

/** k-평균(OKLab)으로 그림의 대표색 `k`개를 뽑는다. 시작점은 무작위 없이 정해서 결과가 매번 같다. */
export function kMeansColors(lab: Float32Array, opaque: Uint8Array, k: number): Color[] {
  // 같은 색은 한 점으로 묶는다(개수를 가중치로).
  const unique = new Map<string, { n: number; i: number }>();
  for (let i = 0; i < opaque.length; i++) {
    if (!opaque[i]) continue;
    const key = `${lab[i * 3]!.toFixed(4)},${lab[i * 3 + 1]!.toFixed(4)},${lab[i * 3 + 2]!.toFixed(4)}`;
    const u = unique.get(key);
    if (u) u.n++;
    else unique.set(key, { n: 1, i });
  }
  const points = [...unique.values()];
  if (points.length === 0) return [];
  const pts = new Float32Array(points.length * 3);
  const weights = new Float64Array(points.length);
  points.forEach((p, j) => {
    pts.set(lab.subarray(p.i * 3, p.i * 3 + 3), j * 3);
    weights[j] = p.n;
  });
  const n = points.length;
  const count = Math.min(k, n);

  // 시작점: 가장 많은 색, 그다음은 (가중치 × 가까운 중심까지 거리²)가 가장 큰 점 (k-means++를 결정적으로)
  const centers = new Float32Array(count * 3);
  let first = 0;
  for (let j = 1; j < n; j++) if (weights[j]! > weights[first]!) first = j;
  centers.set(pts.subarray(first * 3, first * 3 + 3), 0);
  const nearest = new Float64Array(n).fill(Infinity);
  for (let c = 1; c < count; c++) {
    let pick = 0;
    let pickScore = -1;
    for (let j = 0; j < n; j++) {
      nearest[j] = Math.min(nearest[j]!, dist2(pts, j * 3, centers, (c - 1) * 3));
      const score = nearest[j]! * weights[j]!;
      if (score > pickScore) {
        pickScore = score;
        pick = j;
      }
    }
    centers.set(pts.subarray(pick * 3, pick * 3 + 3), c * 3);
  }

  const assign = new Int32Array(n);
  for (let iter = 0; iter < 16; iter++) {
    let moved = false;
    for (let j = 0; j < n; j++) {
      const c = nearestIndex(pts, j * 3, centers, count);
      if (c !== assign[j]) {
        assign[j] = c;
        moved = true;
      }
    }
    const sums = new Float64Array(count * 4);
    for (let j = 0; j < n; j++) {
      const c = assign[j]!;
      const w = weights[j]!;
      sums[c * 4] = sums[c * 4]! + w;
      for (let d = 0; d < 3; d++) sums[c * 4 + 1 + d] = sums[c * 4 + 1 + d]! + pts[j * 3 + d]! * w;
    }
    for (let c = 0; c < count; c++) {
      const w = sums[c * 4]!;
      if (w > 0) for (let d = 0; d < 3; d++) centers[c * 3 + d] = sums[c * 4 + 1 + d]! / w;
    }
    if (!moved && iter > 0) break;
  }
  const colors = new Set<Color>();
  for (let c = 0; c < count; c++) {
    const [r, g, b] = oklabToSrgb8(centers[c * 3]!, centers[c * 3 + 1]!, centers[c * 3 + 2]!);
    colors.add(packColor(r, g, b));
  }
  return [...colors];
}

// ── 4. 매핑 ──

/** 4×4 Bayer 행렬 (0~15) */
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const;
/** 오차 확산에서 넘길 오차의 비율 (1이면 원래 Floyd–Steinberg, 줄이면 덜 지글거린다) */
const DIFFUSION_DAMPING = 0.8;

/**
 * 규칙 디더링: 가장 가까운 두 색 A·B 사이에서 원래 색이 B 쪽으로 얼마나 가 있는지(t, 0~0.5)를 재서,
 * Bayer 문턱값보다 크면 B를 쓴다. 넓게 보면 A와 B가 t 비율로 섞여 원래 색에 가까워진다(어떤 팔레트에도 맞음).
 */
function orderedIndex(lab: Float32Array, o: number, palette: Float32Array, count: number, threshold: number): number {
  let a = 0;
  let b = -1;
  let da = Infinity;
  let db = Infinity;
  for (let p = 0; p < count; p++) {
    const d = dist2(lab, o, palette, p * 3);
    if (d < da) {
      b = a;
      db = da;
      a = p;
      da = d;
    } else if (d < db) {
      b = p;
      db = d;
    }
  }
  if (b < 0 || b === a) return a;
  let dot = 0;
  let len = 0;
  for (let c = 0; c < 3; c++) {
    const ab = palette[b * 3 + c]! - palette[a * 3 + c]!;
    dot += (lab[o + c]! - palette[a * 3 + c]!) * ab;
    len += ab * ab;
  }
  const t = len > 0 ? Math.min(1, Math.max(0, dot / len)) : 0;
  return t > threshold ? b : a;
}

function mapColors(cells: Cells, lab: Float32Array, palette: readonly Color[], dither: DitherMode): PixelImage {
  const { width: w, height: h, opaque } = cells;
  const out = new PixelImage(w, h);
  if (palette.length === 0) return out;
  const pLab = paletteLab(palette);
  const n = palette.length;
  const work = dither === 'diffusion' ? Float32Array.from(lab) : lab;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!opaque[i]) continue;
      let index: number;
      if (dither === 'ordered') {
        index = orderedIndex(work, i * 3, pLab, n, (BAYER4[(y % 4) * 4 + (x % 4)]! + 0.5) / 16);
      } else {
        index = nearestIndex(work, i * 3, pLab, n);
      }
      out.setAt(i, palette[index]!);
      if (dither !== 'diffusion') continue;
      // 오차를 오른쪽·아래로 나눠 준다(투명 칸은 받지 않음).
      const spread = (dx: number, dy: number, f: number) => {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= w || ny >= h) return;
        const j = ny * w + nx;
        if (!opaque[j]) return;
        for (let c = 0; c < 3; c++) work[j * 3 + c] = work[j * 3 + c]! + (work[i * 3 + c]! - pLab[index * 3 + c]!) * f * DIFFUSION_DAMPING;
      };
      spread(1, 0, 7 / 16);
      spread(-1, 1, 3 / 16);
      spread(0, 1, 5 / 16);
      spread(1, 1, 1 / 16);
    }
  }
  return out;
}

/** 원본을 도트 그림으로 바꾼다. */
export function convertImage(src: Raster, options: ConvertOptions): PixelImage {
  const cells = downsample(src, options.width, options.height, options.mode);
  if (options.boost) boost(cells);
  const lab = cellsToOklab(cells);
  if (options.removeBackground) removeBackground(cells, lab);
  const max = Math.min(MAX_COLORS, Math.max(MIN_COLORS, Math.round(options.maxColors)));
  const palette = options.palette
    ? pickPaletteSubset(lab, cells.opaque, options.palette, max)
    : kMeansColors(lab, cells.opaque, max);
  return mapColors(cells, lab, palette, options.dither);
}

/** 원본 비율을 지키며 `maxWidth × maxHeight` 안에 들어가는 가장 큰 크기 (1픽셀 이상) */
export function fitSize(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.min(maxWidth, Math.round(width * scale))),
    height: Math.max(1, Math.min(maxHeight, Math.round(height * scale))),
  };
}

/** 가로 `width`일 때 원본 비율에 맞는 세로 (캔버스 높이를 넘지 않게) */
export function sizeForWidth(
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  maxHeight: number,
): { width: number; height: number } {
  let height = Math.max(1, Math.round((width * sourceHeight) / sourceWidth));
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.max(1, Math.round((height * sourceWidth) / sourceHeight));
  }
  return { width, height };
}

/** 그림을 캔버스 크기의 새 그림 위에 놓는다. 크기 변경과 같이 아래쪽·가운데(남는 1픽셀은 오른쪽). */
export function placeOnCanvas(image: PixelImage, canvasWidth: number, canvasHeight: number): PixelImage {
  const out = new PixelImage(canvasWidth, canvasHeight);
  const ox = Math.trunc((canvasWidth - image.width) / 2);
  const oy = canvasHeight - image.height;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const tx = x + ox;
      const ty = y + oy;
      if (tx >= 0 && ty >= 0 && tx < canvasWidth && ty < canvasHeight) out.setAt(ty * canvasWidth + tx, image.getAt(y * image.width + x));
    }
  }
  return out;
}

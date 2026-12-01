import { alphaOf, hexToColor, type Color } from './color';
import { EditRecorder, type PixelEdit } from './edit';
import type { PixelImage } from './pixelImage';
import { LIMITS, normalizeHex, type PaletteColor } from './profile';

/** 팔레트 색을 불투명 Color 목록으로. */
export function paletteToColors(colors: readonly PaletteColor[]): Color[] {
  return colors.map((c) => hexToColor(c.hex));
}

/**
 * 사람 눈에 가까운 색을 고르는 RGB 거리(redmean 가중).
 * 단순 RGB 거리보다 어두운 색·밝은 색의 차이를 덜 왜곡한다.
 */
function distance(a: Color, b: Color): number {
  const r1 = a & 255;
  const g1 = (a >>> 8) & 255;
  const b1 = (a >>> 16) & 255;
  const r2 = b & 255;
  const g2 = (b >>> 8) & 255;
  const b2 = (b >>> 16) & 255;
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
}

/** 팔레트에서 가장 가까운 색. 투명은 투명 그대로, 팔레트가 비면 그대로. */
export function nearestColor(color: Color, palette: readonly Color[]): Color {
  if (alphaOf(color) === 0 || palette.length === 0) return color;
  const opaque = (color | 0xff000000) >>> 0;
  let best = palette[0]!;
  let bestDistance = Infinity;
  for (const candidate of palette) {
    const d = distance(opaque, candidate);
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
      if (d === 0) break;
    }
  }
  return best;
}

/** 팔레트에 없는 칠한 픽셀 수 (투명은 세지 않는다). */
export function countOffPalette(images: readonly PixelImage[], palette: readonly Color[]): number {
  const allowed = new Set(palette);
  let count = 0;
  for (const image of images) {
    for (let i = 0; i < image.width * image.height; i++) {
      const c = image.getAt(i);
      if (alphaOf(c) !== 0 && !allowed.has(c)) count++;
    }
  }
  return count;
}

/** 그림의 모든 색을 팔레트의 가장 가까운 색으로 바꾼다. 바뀐 게 없으면 null. */
export function remapImage(image: PixelImage, palette: readonly Color[]): PixelEdit | null {
  if (palette.length === 0) return null;
  const recorder = new EditRecorder(image);
  const cache = new Map<Color, Color>();
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const c = image.get(x, y);
      if (alphaOf(c) === 0) continue;
      let mapped = cache.get(c);
      if (mapped === undefined) {
        mapped = nearestColor(c, palette);
        cache.set(c, mapped);
      }
      recorder.paint(x, y, mapped);
    }
  }
  return recorder.finish();
}

export interface PaletteFile {
  colors: PaletteColor[];
  /** `.gpl`의 `Name:` 줄 */
  name: string;
}

/** 줄마다 `rrggbb`(앞에 `#`이 있어도 됨). Lospec 등에서 받는 `.hex` 파일. `;`로 시작하는 줄은 설명. */
export function parseHexPalette(text: string): PaletteFile {
  const colors: PaletteColor[] = [];
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith(';') || trimmed.startsWith('//')) continue;
    const hex = normalizeHex(trimmed.split(/\s+/)[0]);
    if (hex) colors.push({ hex, name: '' });
  }
  return { colors, name: '' };
}

/**
 * GIMP 팔레트(`.gpl`): 첫 줄 `GIMP Palette`, `Name:`·`Columns:` 머리말, `#` 주석,
 * 색 줄은 `R G B 이름`(0~255, 공백이나 탭으로 구분).
 */
export function parseGplPalette(text: string): PaletteFile {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== 'GIMP Palette') throw new Error('GIMP 팔레트(.gpl) 형식이 아닙니다.');
  let name = '';
  const colors: PaletteColor[] = [];
  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const header = /^(Name|Columns):\s*(.*)$/i.exec(trimmed);
    if (header) {
      if (header[1]!.toLowerCase() === 'name') name = header[2]!.trim();
      continue;
    }
    const match = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+(.*))?$/.exec(trimmed);
    if (!match) continue;
    const rgb = [match[1], match[2], match[3]].map(Number);
    if (rgb.some((v) => v > 255)) continue;
    const hex = `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    const colorName = (match[4] ?? '').trim();
    // GIMP는 이름이 없을 때 "Untitled"나 HEX를 이름으로 넣기도 한다.
    const useful = colorName !== '' && colorName.toLowerCase() !== 'untitled' && normalizeHex(colorName) === null;
    colors.push({ hex, name: useful ? colorName.slice(0, LIMITS.colorName) : '' });
  }
  return { colors, name };
}

/** 확장자로 형식을 고르고, 모르면 내용으로 짐작한다. 색이 하나도 없으면 오류. */
export function parsePaletteFile(fileName: string, text: string): PaletteFile {
  const lower = fileName.toLowerCase();
  const isGpl = lower.endsWith('.gpl') || (!lower.endsWith('.hex') && text.replace(/^﻿/, '').startsWith('GIMP Palette'));
  const result = isGpl ? parseGplPalette(text) : parseHexPalette(text);
  if (result.colors.length === 0) throw new Error('파일에서 색을 찾지 못했습니다.');
  return result;
}

/**
 * 픽셀 색 하나. ImageData의 메모리 순서(R, G, B, A)를 리틀엔디언 uint32 하나로 묶은 값이다.
 * 브라우저는 모두 리틀엔디언이므로 Uint32Array로 ImageData 버퍼를 그대로 읽고 쓸 수 있다.
 */
export type Color = number;

export const TRANSPARENT: Color = 0;

export function rgba(r: number, g: number, b: number, a = 255): Color {
  return (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
}

export function alphaOf(color: Color): number {
  return color >>> 24;
}

export function isTransparent(color: Color): boolean {
  return alphaOf(color) === 0;
}

/** `#rrggbb` → 불투명한 색 */
export function hexToColor(hex: string): Color {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) throw new Error(`잘못된 색 값입니다: ${hex}`);
  const n = Number.parseInt(match[1], 16);
  return rgba((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

/** 색 → `#rrggbb` (알파는 버린다) */
export function colorToHex(color: Color): string {
  const r = color & 255;
  const g = (color >>> 8) & 255;
  const b = (color >>> 16) & 255;
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

import { describe, expect, it } from 'vitest';
import { hexToColor, type Color } from './color';
import { convertImage, fitSize, placeOnCanvas, sizeForWidth, type ConvertOptions, type Raster } from './convert';
import { PixelImage } from './pixelImage';

const BLACK = hexToColor('#000000');
const WHITE = hexToColor('#ffffff');
const RED = hexToColor('#ff0000');
const BLUE = hexToColor('#0000ff');

/** 색 함수로 원본 이미지를 만든다. */
function raster(width: number, height: number, color: (x: number, y: number) => Color): Raster {
  const image = new PixelImage(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) image.setAt(y * width + x, color(x, y));
  return { width, height, data: image.data };
}

const base = (extra: Partial<ConvertOptions>): ConvertOptions => ({
  width: 4,
  height: 4,
  mode: 'sharp',
  boost: false,
  removeBackground: false,
  palette: [BLACK, WHITE, RED, BLUE],
  maxColors: 64,
  dither: 'none',
  ...extra,
});

const colorsOf = (image: PixelImage) => new Set(Array.from({ length: image.width * image.height }, (_, i) => image.getAt(i)));

describe('단순 변환', () => {
  it('같은 크기·팔레트 색이면 그대로 나온다', () => {
    const src = raster(4, 4, (x, y) => [BLACK, WHITE, RED, BLUE][(x + y) % 4]!);
    const out = convertImage(src, base({}));
    for (let i = 0; i < 16; i++) expect(out.getAt(i)).toBe(new Uint32Array(src.data.buffer)[i]);
  });

  it('결과는 팔레트 색과 투명만 쓴다', () => {
    const src = raster(40, 30, (x, y) => (((x * 7 + y * 13) & 255) << 8) | ((x * 5) & 255) | 0xff000000);
    const out = convertImage(src, base({ width: 10, height: 8 }));
    for (const c of colorsOf(out)) expect([BLACK, WHITE, RED, BLUE]).toContain(c);
  });

  it("'선명하게'는 칸을 많이 차지한 색, '부드럽게'는 평균색", () => {
    // 4×4 칸에 흰색 10개, 빨강 6개
    const src = raster(4, 4, (x, y) => (y * 4 + x < 10 ? WHITE : RED));
    const sharp = convertImage(src, base({ width: 1, height: 1, palette: null, maxColors: 2 }));
    expect(sharp.getAt(0)).toBe(WHITE);
    const smooth = convertImage(src, base({ width: 1, height: 1, mode: 'smooth', palette: null, maxColors: 2 }));
    const c = smooth.getAt(0);
    expect(c & 255).toBe(255); // 빨강 채널은 그대로
    expect((c >>> 8) & 255).toBeGreaterThan(150); // 초록·파랑은 흰색과 빨강 사이(선형 평균)
    expect((c >>> 8) & 255).toBeLessThan(255);
  });

  it("'선명하게'는 경계에 중간색을 만들지 않는다", () => {
    // 칸 경계와 어긋난 검정·흰색 경계 → '부드럽게'는 회색이 생기고 '선명하게'는 두 색만 남는다
    const src = raster(12, 4, (x) => (x < 5 ? BLACK : WHITE));
    const options = { width: 3, height: 1, palette: null, maxColors: 8 } as const;
    expect(colorsOf(convertImage(src, base(options)))).toEqual(new Set([BLACK, WHITE]));
    expect(colorsOf(convertImage(src, base({ ...options, mode: 'smooth' }))).size).toBe(3);
  });

  it('팔레트가 많으면 많이 쓰인 색만 쓴다', () => {
    const src = raster(10, 1, (x) => (x < 6 ? RED : x < 9 ? BLUE : BLACK));
    const out = convertImage(src, base({ width: 10, height: 1, maxColors: 2 }));
    expect(colorsOf(out)).toEqual(new Set([RED, BLUE]));
  });

  it('팔레트가 없으면 k-평균으로 색을 뽑는다', () => {
    const src = raster(6, 6, (x) => (x < 3 ? hexToColor('#336699') : hexToColor('#cc8844')));
    const out = convertImage(src, base({ width: 6, height: 6, palette: null, maxColors: 2 }));
    const colors = [...colorsOf(out)].map((c) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255]);
    expect(colors).toHaveLength(2);
    for (const [r, g, b] of colors) {
      const near = (t: number[]) => Math.abs(r! - t[0]!) <= 1 && Math.abs(g! - t[1]!) <= 1 && Math.abs(b! - t[2]!) <= 1;
      expect(near([0x33, 0x66, 0x99]) || near([0xcc, 0x88, 0x44])).toBe(true);
    }
  });

  it('투명한 곳은 투명하게 남는다', () => {
    const src = raster(4, 4, (x) => (x < 2 ? 0 : RED));
    const out = convertImage(src, base({}));
    expect(out.getAt(0)).toBe(0);
    expect(out.getAt(3)).toBe(RED);
  });

  it('배경 지우기: 테두리에 이어진 배경만 투명하게', () => {
    // 흰 바탕, 가운데 빨간 사각형, 그 안에 테두리와 이어지지 않은 흰 점
    const src = raster(7, 7, (x, y) => (x >= 2 && x <= 4 && y >= 2 && y <= 4 ? (x === 3 && y === 3 ? WHITE : RED) : WHITE));
    const out = convertImage(src, base({ width: 7, height: 7, removeBackground: true }));
    expect(out.getAt(0)).toBe(0);
    expect(out.getAt(2 * 7 + 2)).toBe(RED);
    expect(out.getAt(3 * 7 + 3)).toBe(WHITE);
  });

  it('디더링: 회색을 검정·흰색 두 색으로 섞어 표현한다', () => {
    const gray = hexToColor('#777777');
    const src = raster(16, 16, () => gray);
    const count = (image: PixelImage, c: Color) => Array.from({ length: 256 }, (_, i) => image.getAt(i)).filter((v) => v === c).length;
    const plain = convertImage(src, base({ width: 16, height: 16, palette: [BLACK, WHITE] }));
    expect(new Set([count(plain, BLACK), count(plain, WHITE)])).toEqual(new Set([0, 256]));
    for (const dither of ['ordered', 'diffusion'] as const) {
      const out = convertImage(src, base({ width: 16, height: 16, palette: [BLACK, WHITE], dither }));
      expect(count(out, BLACK)).toBeGreaterThan(40);
      expect(count(out, WHITE)).toBeGreaterThan(40);
    }
  });

  it('사진 크기도 몇 초 안에 (1024×768 → 128×96)', () => {
    const src = raster(1024, 768, (x, y) => (((x ^ y) & 255) << 16) | ((x & 255) << 8) | (y & 255) | 0xff000000);
    const palette = Array.from({ length: 32 }, (_, i) => (((i * 37) & 255) << 16) | (((i * 91) & 255) << 8) | ((i * 53) & 255) | 0xff000000);
    const start = performance.now();
    convertImage(src, base({ width: 128, height: 96, palette: palette.map((c) => c >>> 0), boost: true, dither: 'diffusion' }));
    convertImage(src, base({ width: 128, height: 96, palette: null, maxColors: 16 }));
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('크기·배치', () => {
  it('비율을 지켜 캔버스 안에 맞춘다', () => {
    expect(fitSize(400, 300, 32, 48)).toEqual({ width: 32, height: 24 });
    expect(fitSize(300, 600, 32, 48)).toEqual({ width: 24, height: 48 });
    expect(sizeForWidth(400, 300, 20, 48)).toEqual({ width: 20, height: 15 });
    expect(sizeForWidth(100, 400, 20, 48)).toEqual({ width: 12, height: 48 });
  });

  it('아래쪽·가운데에 놓는다 (남는 1픽셀은 오른쪽)', () => {
    const image = new PixelImage(3, 2);
    image.setAt(0, RED);
    const placed = placeOnCanvas(image, 8, 4);
    expect(placed.width).toBe(8);
    expect(placed.getAt(2 * 8 + 2)).toBe(RED); // x = trunc(5/2) = 2, y = 4 - 2 = 2
  });
});

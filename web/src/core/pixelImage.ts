import { TRANSPARENT, type Color } from './color';

/** 한 장의 도트 그림. 처음에는 모든 픽셀이 투명하다. */
export class PixelImage {
  readonly width: number;
  readonly height: number;
  /** ImageData와 같은 RGBA 바이트 배열 */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
  private readonly pixels: Uint32Array<ArrayBuffer>;
  /** 픽셀을 바꿀 때마다 1씩 는다. 자동 저장이 바뀐 그림만 골라 올리는 데 쓴다. */
  private changes = 0;

  constructor(width: number, height: number) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError(`캔버스 크기가 올바르지 않습니다: ${width}×${height}`);
    }
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
    this.pixels = new Uint32Array(this.data.buffer);
  }

  inBounds(x: number, y: number): boolean {
    return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < this.width && y < this.height;
  }

  indexOf(x: number, y: number): number {
    return y * this.width + x;
  }

  /** 캔버스 밖이면 투명을 돌려준다. */
  get(x: number, y: number): Color {
    return this.inBounds(x, y) ? this.getAt(this.indexOf(x, y)) : TRANSPARENT;
  }

  getAt(index: number): Color {
    return this.pixels[index] ?? TRANSPARENT;
  }

  setAt(index: number, color: Color): void {
    this.pixels[index] = color;
    this.changes++;
  }

  /** 지금까지 픽셀을 바꾼 횟수 (`data`를 직접 고친 것은 세지 않는다) */
  get version(): number {
    return this.changes;
  }

  /** 같은 크기·같은 픽셀의 새 그림 */
  clone(): PixelImage {
    const copy = new PixelImage(this.width, this.height);
    copy.data.set(this.data);
    return copy;
  }

  /** 칠한 픽셀이 하나도 없는지 */
  isEmpty(): boolean {
    return this.pixels.every((c) => c >>> 24 === 0);
  }
}

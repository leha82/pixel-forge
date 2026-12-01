import type { Color } from './color';
import type { PixelImage } from './pixelImage';

/** 실행 취소 한 단위(획 하나, 채우기 한 번)에서 바뀐 픽셀들 */
export interface PixelEdit {
  readonly indices: Uint32Array;
  readonly before: Uint32Array;
  readonly after: Uint32Array;
}

/**
 * 그림을 바꾸면서 바뀌기 전 색을 기억한다.
 * 같은 픽셀을 여러 번 칠해도 처음 색 하나만 기억하므로, 되돌리면 획 전체가 한 번에 사라진다.
 */
export class EditRecorder {
  /** 칠하는 대상 그림 */
  readonly image: PixelImage;
  private readonly before = new Map<number, Color>();

  constructor(image: PixelImage) {
    this.image = image;
  }

  /** 캔버스 밖이거나 이미 같은 색이면 아무것도 하지 않고 false를 돌려준다. */
  paint(x: number, y: number, color: Color): boolean {
    if (!this.image.inBounds(x, y)) return false;
    const index = this.image.indexOf(x, y);
    const current = this.image.getAt(index);
    if (current === color) return false;
    if (!this.before.has(index)) this.before.set(index, current);
    this.image.setAt(index, color);
    return true;
  }

  /** 실제로 바뀐 픽셀이 없으면 null (실행 취소 기록에 남기지 않는다). */
  finish(): PixelEdit | null {
    const indices: number[] = [];
    const before: number[] = [];
    const after: number[] = [];
    for (const [index, oldColor] of this.before) {
      const newColor = this.image.getAt(index);
      if (newColor === oldColor) continue;
      indices.push(index);
      before.push(oldColor);
      after.push(newColor);
    }
    if (indices.length === 0) return null;
    return {
      indices: Uint32Array.from(indices),
      before: Uint32Array.from(before),
      after: Uint32Array.from(after),
    };
  }
}

export function applyEdit(image: PixelImage, edit: PixelEdit, direction: 'undo' | 'redo'): void {
  const colors = direction === 'undo' ? edit.before : edit.after;
  edit.indices.forEach((index, i) => image.setAt(index, colors[i] ?? 0));
}

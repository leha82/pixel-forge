import type { Color } from './color';
import type { EditRecorder } from './edit';
import type { PixelImage } from './pixelImage';

/** (x, y)와 상하좌우로 이어진 같은 색 영역을 color로 칠한다. 대각선으로만 닿은 픽셀은 칠하지 않는다. */
export function floodFill(image: PixelImage, x: number, y: number, color: Color, recorder: EditRecorder): void {
  if (!image.inBounds(x, y)) return;
  const target = image.get(x, y);
  if (target === color) return;

  const { width, height } = image;
  const stack = [image.indexOf(x, y)];
  while (stack.length > 0) {
    const index = stack.pop()!;
    if (image.getAt(index) !== target) continue;
    const px = index % width;
    const py = (index - px) / width;
    recorder.paint(px, py, color);
    if (px > 0) stack.push(index - 1);
    if (px < width - 1) stack.push(index + 1);
    if (py > 0) stack.push(index - width);
    if (py < height - 1) stack.push(index + width);
  }
}

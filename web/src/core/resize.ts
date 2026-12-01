import { isTransparent } from './color';
import type { PixelDocument } from './document';
import type { ResizeRecord } from './history';
import { PixelImage } from './pixelImage';

export const MIN_CANVAS_SIZE = 8;
export const MAX_CANVAS_SIZE = 256;

/**
 * 크기를 바꿀 때 그림 처리 방식.
 * - `scale`: 새 크기에 들어가는 가장 큰 정수 배율로 키운다(줄일 때는 축소하지 않고 잘라낸다).
 * - `extend`: 그림 크기는 그대로 두고 캔버스만 바꾼다.
 * 두 방식 모두 아래쪽·가운데를 기준으로 배치한다.
 */
export type ResizeMode = 'scale' | 'extend';

/** 입력값을 정수로 반올림하고 8~256으로 자른다. 숫자가 아니면 null. */
export function clampCanvasSize(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  return Math.min(Math.max(Math.round(value), MIN_CANVAS_SIZE), MAX_CANVAS_SIZE);
}

/** 원래 그림을 새 캔버스 안에 들어가게 키울 수 있는 가장 큰 정수 배율 (최소 1). */
export function fitScale(srcWidth: number, srcHeight: number, dstWidth: number, dstHeight: number): number {
  return Math.max(1, Math.floor(Math.min(dstWidth / srcWidth, dstHeight / srcHeight)));
}

export interface ResizePlan {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** 새 캔버스에서 (배율을 적용한) 원래 그림의 왼쪽 위 위치. 음수면 그만큼 잘린다. */
  readonly offsetX: number;
  readonly offsetY: number;
}

/**
 * 아래쪽·가운데 기준 배치를 계산한다.
 * 가로 여백이 홀수이면 남는 1픽셀은 오른쪽으로 간다. 넓혔다가 다시 줄이면 원래 위치로 돌아온다.
 */
export function planResize(srcWidth: number, srcHeight: number, width: number, height: number, mode: ResizeMode): ResizePlan {
  const scale = mode === 'scale' ? fitScale(srcWidth, srcHeight, width, height) : 1;
  return {
    width,
    height,
    scale,
    offsetX: Math.trunc((width - srcWidth * scale) / 2),
    offsetY: height - srcHeight * scale,
  };
}

/** 칠해진 픽셀 중 새 캔버스에 한 칸도 남지 않는 픽셀 수. */
export function countLostPixels(src: PixelImage, plan: ResizePlan): number {
  const { scale, offsetX, offsetY, width, height } = plan;
  let lost = 0;
  for (let y = 0; y < src.height; y++) {
    const top = y * scale + offsetY;
    const rowVisible = top + scale > 0 && top < height;
    for (let x = 0; x < src.width; x++) {
      if (isTransparent(src.get(x, y))) continue;
      const left = x * scale + offsetX;
      const visible = rowVisible && left + scale > 0 && left < width;
      if (!visible) lost++;
    }
  }
  return lost;
}

/** 계획대로 새 그림을 만든다. 원래 그림은 바꾸지 않는다. */
export function resizeImage(src: PixelImage, plan: ResizePlan): PixelImage {
  const { scale, offsetX, offsetY } = plan;
  const dst = new PixelImage(plan.width, plan.height);
  for (let y = 0; y < dst.height; y++) {
    const sy = Math.floor((y - offsetY) / scale);
    if (sy < 0 || sy >= src.height) continue;
    for (let x = 0; x < dst.width; x++) {
      const sx = Math.floor((x - offsetX) / scale);
      if (sx < 0 || sx >= src.width) continue;
      dst.setAt(dst.indexOf(x, y), src.get(sx, sy));
    }
  }
  return dst;
}

/** 모든 레이어 × 프레임에서 잘려 나가는 칠한 픽셀 수의 합. */
export function countLostPixelsInDocument(doc: PixelDocument, plan: ResizePlan): number {
  return doc.allImages().reduce((sum, image) => sum + countLostPixels(image, plan), 0);
}

/** 모든 레이어 × 프레임을 같은 계획으로 바꾼다. 바뀐 내용을 돌려주므로 실행 취소 기록에 넣는다. */
export function resizeDocument(doc: PixelDocument, plan: ResizePlan): ResizeRecord {
  const before = { width: doc.width, height: doc.height };
  const changes = doc.allCels().map((cel) => {
    const old = cel.image;
    cel.image = resizeImage(old, plan);
    return { cel, before: old, after: cel.image };
  });
  doc.setSize(plan.width, plan.height);
  return { changes, before, after: { width: plan.width, height: plan.height } };
}

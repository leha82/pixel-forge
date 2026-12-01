import type { Color } from '../core/color';
import type { EditRecorder } from '../core/edit';
import type { PixelImage } from '../core/pixelImage';

export type ToolId = 'pen' | 'eraser' | 'fill' | 'eyedropper';

/** 도구가 편집기에 요청할 수 있는 것들 */
export interface ToolContext {
  /** 현재 레이어의 그림. 칠하는 도구는 여기에만 칠한다. */
  readonly image: PixelImage;
  readonly color: Color;
  /** 화면에 보이는 그대로의 색(보이는 레이어를 모두 겹친 색). 캔버스 밖이면 투명. */
  sampleColor(x: number, y: number): Color;
  setColor(color: Color): void;
  beginEdit(): EditRecorder;
  /** 바뀐 픽셀이 있으면 실행 취소 기록에 한 단위로 남긴다. */
  commitEdit(recorder: EditRecorder): void;
}

/** 좌표는 캔버스 픽셀 단위다. 캔버스 밖 좌표가 들어올 수도 있다(끌다가 밖으로 나간 경우). */
export interface Tool {
  readonly id: ToolId;
  readonly label: string;
  readonly shortcut: string;
  /** 현재 레이어의 픽셀을 바꾸는 도구인지. 숨긴 레이어에서는 이런 도구를 쓸 수 없다. */
  readonly paints: boolean;
  pointerDown(ctx: ToolContext, x: number, y: number): void;
  pointerMove(ctx: ToolContext, x: number, y: number): void;
  pointerUp(ctx: ToolContext): void;
}

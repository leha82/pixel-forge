import { TRANSPARENT, isTransparent, type Color } from '../core/color';
import type { EditRecorder } from '../core/edit';
import { floodFill } from '../core/fill';
import { linePoints } from '../core/line';
import type { Tool, ToolContext, ToolId } from './tool';

/** 펜·지우개: 누른 채 움직인 경로를 선으로 이어 칠하고, 손을 떼면 한 획으로 기록한다. */
function createBrush(id: ToolId, label: string, shortcut: string, colorOf: (ctx: ToolContext) => Color): Tool {
  let recorder: EditRecorder | null = null;
  let last: [number, number] | null = null;

  return {
    id,
    label,
    shortcut,
    paints: true,
    pointerDown(ctx, x, y) {
      recorder = ctx.beginEdit();
      recorder.paint(x, y, colorOf(ctx));
      last = [x, y];
    },
    pointerMove(ctx, x, y) {
      if (!recorder || !last) return;
      if (last[0] === x && last[1] === y) return;
      const color = colorOf(ctx);
      for (const [px, py] of linePoints(last[0], last[1], x, y)) recorder.paint(px, py, color);
      last = [x, y];
    },
    pointerUp(ctx) {
      if (recorder) ctx.commitEdit(recorder);
      recorder = null;
      last = null;
    },
  };
}

const pen = createBrush('pen', '펜', 'B', (ctx) => ctx.color);
const eraser = createBrush('eraser', '지우개', 'E', () => TRANSPARENT);

const fill: Tool = {
  id: 'fill',
  label: '채우기',
  shortcut: 'G',
  paints: true,
  pointerDown(ctx, x, y) {
    const recorder = ctx.beginEdit();
    floodFill(ctx.image, x, y, ctx.color, recorder);
    ctx.commitEdit(recorder);
  },
  pointerMove() {},
  pointerUp() {},
};

/** 누른 곳(끌면 지나가는 곳)에 보이는 색을 현재 색으로 고른다. 투명한 곳은 무시한다. */
function pick(ctx: ToolContext, x: number, y: number): void {
  if (!ctx.image.inBounds(x, y)) return;
  const color = ctx.sampleColor(x, y);
  if (!isTransparent(color)) ctx.setColor(color);
}

const eyedropper: Tool = {
  id: 'eyedropper',
  label: '스포이트',
  shortcut: 'I',
  paints: false,
  pointerDown: pick,
  pointerMove: pick,
  pointerUp() {},
};

export const TOOLS: readonly Tool[] = [pen, eraser, fill, eyedropper];

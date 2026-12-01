import { describe, expect, it } from 'vitest';
import { TRANSPARENT, hexToColor, type Color } from '../core/color';
import { EditRecorder } from '../core/edit';
import { PixelDocument } from '../core/document';
import { History } from '../core/history';
import type { ToolContext, ToolId } from './tool';
import { TOOLS } from './tools';

const RED = hexToColor('#ff0000');
const BLUE = hexToColor('#0000ff');

function setup(width = 8, height = 4, color: Color = RED) {
  const doc = new PixelDocument(width, height);
  const image = doc.activeLayer.image;
  const history = new History();
  const state = { color };
  const ctx: ToolContext = {
    image,
    get color() {
      return state.color;
    },
    sampleColor: (x, y) => doc.colorAt(x, y),
    setColor: (c) => {
      state.color = c;
    },
    beginEdit: () => new EditRecorder(image),
    commitEdit: (r) => {
      const e = r.finish();
      if (e) history.pushPixels(image, e);
    },
  };
  return { doc, image, history, state, ctx };
}

const tool = (id: ToolId) => TOOLS.find((t) => t.id === id)!;

describe('펜', () => {
  it('빠르게 움직여도 끊기지 않고, 한 획이 실행 취소 한 번에 사라진다', () => {
    const { doc, image, history, ctx } = setup();
    const pen = tool('pen');
    pen.pointerDown(ctx, 0, 0);
    pen.pointerMove(ctx, 7, 0); // 한 번에 7칸 이동
    pen.pointerUp(ctx);
    for (let x = 0; x < 8; x++) expect(image.get(x, 0)).toBe(RED);

    history.undo(doc);
    for (let x = 0; x < 8; x++) expect(image.get(x, 0)).toBe(TRANSPARENT);
    expect(history.canUndo).toBe(false);
  });

  it('캔버스 밖으로 끌고 나가도 안쪽 부분만 칠한다', () => {
    const { image, ctx } = setup();
    const pen = tool('pen');
    pen.pointerDown(ctx, 6, 1);
    pen.pointerMove(ctx, 12, 1);
    pen.pointerUp(ctx);
    expect(image.get(6, 1)).toBe(RED);
    expect(image.get(7, 1)).toBe(RED);
  });
});

describe('지우개', () => {
  it('투명으로 지운다', () => {
    const { image, ctx } = setup();
    tool('pen').pointerDown(ctx, 2, 2);
    tool('pen').pointerUp(ctx);
    tool('eraser').pointerDown(ctx, 2, 2);
    tool('eraser').pointerUp(ctx);
    expect(image.get(2, 2)).toBe(TRANSPARENT);
  });
});

describe('채우기', () => {
  it('빈 캔버스를 한 번에 채우고 한 번에 되돌린다', () => {
    const { doc, image, history, ctx } = setup();
    tool('fill').pointerDown(ctx, 3, 3);
    expect(image.get(0, 0)).toBe(RED);
    expect(image.get(7, 3)).toBe(RED);
    history.undo(doc);
    expect(image.get(0, 0)).toBe(TRANSPARENT);
  });
});

describe('스포이트', () => {
  it('칠해진 색을 고르고, 투명한 곳은 무시한다', () => {
    const { ctx, state } = setup();
    tool('pen').pointerDown(ctx, 1, 1);
    tool('pen').pointerUp(ctx);

    state.color = BLUE;
    tool('eyedropper').pointerDown(ctx, 1, 1);
    expect(state.color).toBe(RED);

    state.color = BLUE;
    tool('eyedropper').pointerDown(ctx, 5, 3);
    expect(state.color).toBe(BLUE);
  });
});

describe('스포이트 + 레이어', () => {
  it('아래 레이어의 색도 보이는 그대로 집는다', () => {
    const { doc, ctx, state } = setup();
    doc.activeLayer.image.setAt(doc.activeLayer.image.indexOf(4, 2), BLUE);
    doc.addLayer(); // 위에 빈 레이어
    state.color = RED;
    tool('eyedropper').pointerDown(ctx, 4, 2);
    expect(state.color).toBe(BLUE);
  });
});

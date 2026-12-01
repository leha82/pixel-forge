import { describe, expect, it } from 'vitest';
import { TRANSPARENT, alphaOf, colorToHex, hexToColor, rgba } from './color';
import { EditRecorder } from './edit';
import { floodFill } from './fill';
import { History } from './history';
import { linePoints } from './line';
import { PixelImage } from './pixelImage';
import { clampCanvasSize, countLostPixels, fitScale, planResize, resizeImage } from './resize';

const RED = hexToColor('#ff0000');
const BLUE = hexToColor('#0000ff');

/** 테스트용: 문자열 격자로 그림을 만든다. '.'=투명, 'R'=빨강, 'B'=파랑 */
function imageFrom(rows: string[]): PixelImage {
  const image = new PixelImage(rows[0]!.length, rows.length);
  const map: Record<string, number> = { '.': TRANSPARENT, R: RED, B: BLUE };
  rows.forEach((row, y) => [...row].forEach((ch, x) => image.setAt(image.indexOf(x, y), map[ch]!)));
  return image;
}

function rowsOf(image: PixelImage): string[] {
  const rows: string[] = [];
  for (let y = 0; y < image.height; y++) {
    let row = '';
    for (let x = 0; x < image.width; x++) {
      const c = image.get(x, y);
      row += c === RED ? 'R' : c === BLUE ? 'B' : c === TRANSPARENT ? '.' : '?';
    }
    rows.push(row);
  }
  return rows;
}

describe('color', () => {
  it('HEX와 색을 서로 바꾼다', () => {
    expect(colorToHex(hexToColor('#1a2B3c'))).toBe('#1a2b3c');
    expect(alphaOf(hexToColor('#000000'))).toBe(255);
  });

  it('ImageData 바이트 순서(R, G, B, A)와 맞는다', () => {
    const bytes = new Uint8ClampedArray(new Uint32Array([rgba(1, 2, 3, 4)]).buffer);
    expect([...bytes]).toEqual([1, 2, 3, 4]);
  });

  it('잘못된 HEX는 거부한다', () => {
    expect(() => hexToColor('#12345')).toThrow();
  });
});

describe('PixelImage', () => {
  it('처음에는 투명하고, 캔버스 밖은 투명으로 읽힌다', () => {
    const image = new PixelImage(16, 24);
    expect(image.get(0, 0)).toBe(TRANSPARENT);
    expect(image.get(-1, 0)).toBe(TRANSPARENT);
    expect(image.get(16, 0)).toBe(TRANSPARENT);
  });

  it('잘못된 크기는 거부한다', () => {
    expect(() => new PixelImage(0, 10)).toThrow();
    expect(() => new PixelImage(1.5, 10)).toThrow();
  });
});

describe('linePoints', () => {
  it('양 끝을 포함하고 끊김 없이 잇는다', () => {
    const points = linePoints(0, 0, 5, 2);
    expect(points[0]).toEqual([0, 0]);
    expect(points.at(-1)).toEqual([5, 2]);
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1]!;
      const [bx, by] = points[i]!;
      expect(Math.max(Math.abs(ax - bx), Math.abs(ay - by))).toBe(1);
    }
  });

  it('한 점이면 그 점 하나', () => {
    expect(linePoints(3, 4, 3, 4)).toEqual([[3, 4]]);
  });

  it('역방향도 같은 길이', () => {
    expect(linePoints(5, 2, 0, 0)).toHaveLength(linePoints(0, 0, 5, 2).length);
  });
});

describe('floodFill', () => {
  it('상하좌우로 이어진 영역만 칠한다 (대각선은 제외)', () => {
    const image = imageFrom([
      '..R.', //
      '.R..',
      'R...',
    ]);
    floodFill(image, 0, 0, BLUE, new EditRecorder(image));
    expect(rowsOf(image)).toEqual([
      'BBR.', //
      'BR..',
      'R...',
    ]);
  });

  it('같은 색을 칠하면 아무것도 바뀌지 않는다', () => {
    const image = imageFrom(['RR', 'RR']);
    const recorder = new EditRecorder(image);
    floodFill(image, 0, 0, RED, recorder);
    expect(recorder.finish()).toBeNull();
  });

  it('256×256 전체 채우기도 끝난다', () => {
    const image = new PixelImage(256, 256);
    floodFill(image, 10, 10, RED, new EditRecorder(image));
    expect(image.get(255, 255)).toBe(RED);
  });
});

describe('EditRecorder + History', () => {
  it('획 하나를 한 번에 되돌리고 다시 실행한다', () => {
    const image = imageFrom(['....']);
    const history = new History();

    const recorder = new EditRecorder(image);
    for (const [x, y] of linePoints(0, 0, 3, 0)) recorder.paint(x, y, RED);
    recorder.paint(1, 0, BLUE); // 같은 획에서 덧칠
    history.push(recorder.finish()!);
    expect(rowsOf(image)).toEqual(['RBRR']);

    expect(history.undo(image)).toBe(image);
    expect(rowsOf(image)).toEqual(['....']);
    expect(history.redo(image)).toBe(image);
    expect(rowsOf(image)).toEqual(['RBRR']);
  });

  it('칠했다가 원래 색으로 되돌린 픽셀은 기록하지 않는다', () => {
    const image = imageFrom(['..']);
    const recorder = new EditRecorder(image);
    recorder.paint(0, 0, RED);
    recorder.paint(0, 0, TRANSPARENT);
    expect(recorder.finish()).toBeNull();
  });

  it('캔버스 밖은 칠하지 않는다', () => {
    const image = imageFrom(['..']);
    const recorder = new EditRecorder(image);
    expect(recorder.paint(-1, 0, RED)).toBe(false);
    expect(recorder.paint(2, 0, RED)).toBe(false);
    expect(recorder.finish()).toBeNull();
  });

  it('새 편집이 들어오면 다시 실행 기록은 사라진다', () => {
    const image = imageFrom(['..']);
    const history = new History();
    const paint = (x: number, color: number) => {
      const r = new EditRecorder(image);
      r.paint(x, 0, color);
      history.push(r.finish()!);
    };
    paint(0, RED);
    history.undo(image);
    paint(1, BLUE);
    expect(history.canRedo).toBe(false);
    expect(rowsOf(image)).toEqual(['.B']);
  });

  it('기록 상한을 넘으면 오래된 것부터 버린다', () => {
    const image = new PixelImage(8, 1);
    const history = new History(3);
    for (let x = 0; x < 5; x++) {
      const r = new EditRecorder(image);
      r.paint(x, 0, RED);
      history.push(r.finish()!);
    }
    let undone = 0;
    while (history.undo(image)) undone++;
    expect(undone).toBe(3);
    expect(image.get(1, 0)).toBe(RED); // 버려진 기록은 되돌릴 수 없다
    expect(history.undo(image)).toBeNull();
  });
});

describe('resize', () => {
  it('입력값을 반올림하고 8~256으로 자른다', () => {
    expect(clampCanvasSize(3)).toBe(8);
    expect(clampCanvasSize(999)).toBe(256);
    expect(clampCanvasSize(31.6)).toBe(32);
    expect(clampCanvasSize(Number.NaN)).toBeNull();
  });

  it('새 캔버스에 들어가는 가장 큰 정수 배율을 고른다', () => {
    expect(fitScale(16, 24, 64, 96)).toBe(4);
    expect(fitScale(16, 24, 32, 32)).toBe(1);
    expect(fitScale(16, 24, 128, 192)).toBe(8);
    expect(fitScale(16, 24, 8, 8)).toBe(1); // 줄일 때는 축소하지 않는다
  });

  it('그림 함께 확대: 정수 배율로 키워 아래쪽·가운데에 둔다', () => {
    const src = imageFrom(['R.', '.B']);
    const plan = planResize(2, 2, 5, 6, 'scale'); // 배율 2, 가로 여백 1은 오른쪽으로
    expect(plan).toMatchObject({ scale: 2, offsetX: 0, offsetY: 2 });
    expect(rowsOf(resizeImage(src, plan))).toEqual([
      '.....',
      '.....',
      'RR...',
      'RR...',
      '..BB.',
      '..BB.',
    ]);
  });

  it('캔버스만 넓히기: 그림 크기는 그대로, 아래쪽·가운데에 둔다', () => {
    const src = imageFrom(['RB', 'BR']);
    const plan = planResize(2, 2, 6, 3, 'extend');
    expect(rowsOf(resizeImage(src, plan))).toEqual(['......', '..RB..', '..BR..']);
  });

  it('줄일 때는 아래쪽·가운데를 남기고 잘라내며, 잘리는 칠한 픽셀 수를 센다', () => {
    const src = imageFrom(['R..B', '.RR.', 'B..R']);
    const plan = planResize(4, 3, 2, 2, 'scale');
    expect(plan).toMatchObject({ scale: 1, offsetX: -1, offsetY: -1 });
    expect(rowsOf(resizeImage(src, plan))).toEqual(['RR', '..']);
    expect(countLostPixels(src, plan)).toBe(4); // 맨 윗줄 R·B, 아랫줄 양 끝 B·R
  });

  it('넓혔다가 다시 줄이면 원래 그림으로 돌아온다', () => {
    const src = imageFrom(['RB.', '.BR']);
    const wide = resizeImage(src, planResize(3, 2, 4, 3, 'extend'));
    const back = resizeImage(wide, planResize(4, 3, 3, 2, 'extend'));
    expect(rowsOf(back)).toEqual(['RB.', '.BR']);
  });

  it('크기 변경도 한 번에 되돌리고, 앞뒤 획 기록이 이어진다', () => {
    const history = new History();
    const small = imageFrom(['..']);
    const paint = (image: PixelImage, x: number, color: number) => {
      const r = new EditRecorder(image);
      r.paint(x, 0, color);
      history.push(r.finish()!);
    };

    paint(small, 0, RED);
    const big = resizeImage(small, planResize(2, 1, 4, 1, 'extend'));
    history.pushResize(small, big);
    paint(big, 3, BLUE);
    expect(rowsOf(big)).toEqual(['.R.B']);

    let current = history.undo(big)!; // 파랑 획
    expect(current).toBe(big);
    expect(rowsOf(big)).toEqual(['.R..']);
    current = history.undo(current)!; // 크기 변경
    expect(current).toBe(small);
    expect(rowsOf(current)).toEqual(['R.']);
    current = history.undo(current)!; // 빨강 획
    expect(rowsOf(current)).toEqual(['..']);

    current = history.redo(current)!;
    current = history.redo(current)!;
    expect(current).toBe(big);
    current = history.redo(current)!;
    expect(rowsOf(current)).toEqual(['.R.B']);
    expect(history.canRedo).toBe(false);
  });
});

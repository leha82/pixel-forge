import { describe, expect, it } from 'vitest';
import { TRANSPARENT, alphaOf, colorToHex, hexToColor, rgba } from './color';
import { PixelDocument, blendOver } from './document';
import { EditRecorder } from './edit';
import { floodFill } from './fill';
import { History } from './history';
import { linePoints } from './line';
import { PixelImage } from './pixelImage';
import {
  clampCanvasSize,
  countLostPixels,
  countLostPixelsInDocument,
  fitScale,
  planResize,
  resizeDocument,
  resizeImage,
} from './resize';

const RED = hexToColor('#ff0000');
const BLUE = hexToColor('#0000ff');

/** 테스트용: 문자열 격자로 그림을 만든다. '.'=투명, 'R'=빨강, 'B'=파랑 */
function imageFrom(rows: string[]): PixelImage {
  const image = new PixelImage(rows[0]!.length, rows.length);
  const map: Record<string, number> = { '.': TRANSPARENT, R: RED, B: BLUE };
  rows.forEach((row, y) => [...row].forEach((ch, x) => image.setAt(image.indexOf(x, y), map[ch]!)));
  return image;
}

/** 테스트용: 레이어 하나짜리 문서에 그림을 넣는다. */
function docFrom(rows: string[]): { doc: PixelDocument; image: PixelImage } {
  const doc = new PixelDocument(rows[0]!.length, rows.length);
  const image = imageFrom(rows);
  doc.cel(doc.activeLayer.id, doc.activeFrame.id).image = image;
  return { doc, image };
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
    const { doc, image } = docFrom(['....']);
    const history = new History();

    const recorder = new EditRecorder(image);
    for (const [x, y] of linePoints(0, 0, 3, 0)) recorder.paint(x, y, RED);
    recorder.paint(1, 0, BLUE); // 같은 획에서 덧칠
    history.pushPixels(image, recorder.finish()!);
    expect(rowsOf(image)).toEqual(['RBRR']);

    expect(history.undo(doc)).not.toBeNull();
    expect(rowsOf(image)).toEqual(['....']);
    expect(history.redo(doc)).not.toBeNull();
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
    const { doc, image } = docFrom(['..']);
    const history = new History();
    const paint = (x: number, color: number) => {
      const r = new EditRecorder(image);
      r.paint(x, 0, color);
      history.pushPixels(image, r.finish()!);
    };
    paint(0, RED);
    history.undo(doc);
    paint(1, BLUE);
    expect(history.canRedo).toBe(false);
    expect(rowsOf(image)).toEqual(['.B']);
  });

  it('기록 상한을 넘으면 오래된 것부터 버린다', () => {
    const doc = new PixelDocument(8, 1);
    const image = doc.activeImage;
    const history = new History(3);
    for (let x = 0; x < 5; x++) {
      const r = new EditRecorder(image);
      r.paint(x, 0, RED);
      history.pushPixels(image, r.finish()!);
    }
    let undone = 0;
    while (history.undo(doc)) undone++;
    expect(undone).toBe(3);
    expect(image.get(1, 0)).toBe(RED); // 버려진 기록은 되돌릴 수 없다
    expect(history.undo(doc)).toBeNull();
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
    const { doc } = docFrom(['..']);
    const current = () => doc.activeImage;
    const paint = (x: number, color: number) => {
      const r = new EditRecorder(current());
      r.paint(x, 0, color);
      history.pushPixels(current(), r.finish()!);
    };

    paint(0, RED);
    history.pushResize(resizeDocument(doc, planResize(2, 1, 4, 1, 'extend')));
    expect(doc.width).toBe(4);
    paint(3, BLUE);
    expect(rowsOf(current())).toEqual(['.R.B']);

    history.undo(doc); // 파랑 획
    expect(rowsOf(current())).toEqual(['.R..']);
    history.undo(doc); // 크기 변경
    expect(doc.width).toBe(2);
    expect(rowsOf(current())).toEqual(['R.']);
    history.undo(doc); // 빨강 획
    expect(rowsOf(current())).toEqual(['..']);

    history.redo(doc);
    history.redo(doc);
    expect(doc.width).toBe(4);
    history.redo(doc);
    expect(rowsOf(current())).toEqual(['.R.B']);
    expect(history.canRedo).toBe(false);
  });

  it('모든 레이어를 같은 방식으로 바꾸고, 잘리는 픽셀을 모든 레이어에서 센다', () => {
    const { doc } = docFrom(['R...']);
    doc.addLayer();
    doc.cel(doc.activeLayer.id, doc.activeFrame.id).image = imageFrom(['...B']);
    doc.addFrame(true); // 같은 그림의 두 번째 프레임
    const plan = planResize(4, 1, 2, 1, 'extend'); // 가운데 2칸만 남음
    expect(countLostPixelsInDocument(doc, plan)).toBe(4);
    resizeDocument(doc, plan);
    expect(doc.allImages().map((image) => rowsOf(image)[0])).toEqual(['..', '..', '..', '..']);
    expect(doc.allImages().every((image) => image.width === 2)).toBe(true);
  });
});

describe('PixelDocument (레이어)', () => {
  it('현재 레이어 위에 새 레이어를 넣고 현재 레이어로 만든다', () => {
    const doc = new PixelDocument(4, 4);
    const first = doc.activeLayer;
    const second = doc.addLayer()!;
    doc.setActiveLayer(first.id);
    const third = doc.addLayer()!;
    expect(doc.layers.map((l) => l.id)).toEqual([first.id, third.id, second.id]);
    expect(doc.activeLayer).toBe(third);
    expect(third.name).toBe('레이어 3');
  });

  it('새 레이어 이름은 쓰이지 않는 가장 작은 번호를 쓴다', () => {
    const doc = new PixelDocument(4, 4);
    const second = doc.addLayer()!;
    doc.addLayer();
    doc.removeLayer(second.id);
    expect(doc.addLayer()!.name).toBe('레이어 2');
  });

  it('레이어는 32개까지, 마지막 하나는 지울 수 없다', () => {
    const doc = new PixelDocument(4, 4);
    for (let i = 1; i < 32; i++) expect(doc.addLayer()).not.toBeNull();
    expect(doc.addLayer()).toBeNull();

    const single = new PixelDocument(4, 4);
    expect(single.removeLayer(single.activeLayer.id)).toBe(false);
  });

  it('현재 레이어를 지우면 바로 아래 레이어가 현재 레이어가 된다', () => {
    const doc = new PixelDocument(4, 4);
    const a = doc.activeLayer;
    const b = doc.addLayer()!;
    const c = doc.addLayer()!;
    doc.setActiveLayer(b.id);
    doc.removeLayer(b.id);
    expect(doc.activeLayer).toBe(a);
    doc.removeLayer(a.id); // 맨 아래를 지우면 그 위
    expect(doc.activeLayer).toBe(c);
  });

  it('순서를 바꾸고, 끝에서는 더 움직이지 않는다', () => {
    const doc = new PixelDocument(4, 4);
    const a = doc.activeLayer;
    const b = doc.addLayer()!;
    expect(doc.moveLayer(b.id, 1)).toBe(false);
    expect(doc.moveLayer(b.id, -1)).toBe(true);
    expect(doc.layers).toEqual([b, a]);
  });

  it('이름은 공백을 지우고 40자로 자르며, 빈 이름은 무시한다', () => {
    const doc = new PixelDocument(4, 4);
    const layer = doc.activeLayer;
    expect(doc.renameLayer(layer.id, '   ')).toBe(false);
    expect(doc.renameLayer(layer.id, '  몸통  ')).toBe(true);
    expect(layer.name).toBe('몸통');
    doc.renameLayer(layer.id, 'x'.repeat(60));
    expect(layer.name).toHaveLength(40);
  });

  it('보이는 레이어만 겹쳐서 색을 낸다', () => {
    const { doc } = docFrom(['R.']);
    const top = doc.addLayer()!;
    doc.cel(top.id, doc.activeFrame.id).image = imageFrom(['B.']);
    expect(doc.colorAt(0, 0)).toBe(BLUE);
    doc.setVisible(top.id, false);
    expect(doc.colorAt(0, 0)).toBe(RED);
    expect(doc.colorAt(1, 0)).toBe(TRANSPARENT);
    expect(doc.visibleImages()).toHaveLength(1);
  });

  it('반투명 색은 알파 합성한다', () => {
    expect(blendOver(RED, rgba(0, 0, 255, 0))).toBe(RED);
    expect(blendOver(TRANSPARENT, rgba(0, 0, 255, 128))).toBe(rgba(0, 0, 255, 128));
    expect(blendOver(rgba(255, 255, 255), rgba(0, 0, 0, 128))).toBe(rgba(127, 127, 127));
  });

  it('레이어 추가·삭제·순서 바꾸기를 되돌리고 다시 실행한다', () => {
    const doc = new PixelDocument(4, 4);
    const history = new History();
    const change = (fn: () => unknown) => {
      const before = doc.snapshot();
      fn();
      history.pushStructure(before, doc.snapshot());
    };
    const a = doc.activeLayer;
    let b = a;
    change(() => (b = doc.addLayer()!));
    change(() => doc.moveLayer(b.id, -1));
    change(() => doc.removeLayer(a.id));
    expect(doc.layers).toEqual([b]);

    history.undo(doc);
    expect(doc.layers).toEqual([b, a]);
    history.undo(doc);
    expect(doc.layers).toEqual([a, b]);
    expect(doc.activeLayer).toBe(b);
    history.undo(doc);
    expect(doc.layers).toEqual([a]);
    history.redo(doc);
    history.redo(doc);
    history.redo(doc);
    expect(doc.layers).toEqual([b]);
  });
});

describe('PixelDocument (프레임)', () => {
  it('새 프레임은 현재 프레임 뒤에, 애니메이션 이름을 이어받고, 이름에 순번이 붙는다', () => {
    const doc = new PixelDocument(4, 4);
    const first = doc.activeFrame;
    expect(doc.frameLabel(first)).toBe('대기 1');
    const second = doc.addFrame()!;
    expect(doc.frames).toEqual([first, second]);
    expect(doc.activeFrame).toBe(second);
    expect(doc.frameLabel(second)).toBe('대기 2');

    doc.renameAnimation(second.id, '  걷기 ');
    const third = doc.addFrame()!;
    expect(doc.frames.map((f) => doc.frameLabel(f))).toEqual(['대기 1', '걷기 1', '걷기 2']);
    expect(doc.animationFrames(third.id)).toEqual([second, third]);
  });

  it('복제는 모든 레이어의 그림을 복사하고, 복사본은 원본과 따로 칠해진다', () => {
    const { doc, image } = docFrom(['R.']);
    doc.addLayer();
    doc.activeImage.setAt(1, BLUE);
    const original = doc.activeFrame;
    const copy = doc.addFrame(true)!;
    expect(doc.layers.map((l) => rowsOf(doc.image(l.id, copy.id))[0])).toEqual(['R.', '.B']);
    doc.image(doc.layers[0]!.id, copy.id).setAt(0, BLUE);
    expect(rowsOf(image)[0]).toBe('R.'); // 원본은 그대로
    expect(doc.colorAt(0, 0, copy.id)).toBe(BLUE);
    expect(doc.colorAt(0, 0, original.id)).toBe(RED);
  });

  it('레이어를 추가하면 모든 프레임에 빈 그림이 생긴다', () => {
    const doc = new PixelDocument(2, 2);
    const f1 = doc.activeFrame;
    const f2 = doc.addFrame()!;
    const layer = doc.addLayer()!;
    expect(doc.image(layer.id, f1.id)).not.toBe(doc.image(layer.id, f2.id));
    expect(doc.allImages()).toHaveLength(4);
  });

  it('프레임은 64개까지, 마지막 하나는 지울 수 없고, 지우면 바로 앞 프레임으로 간다', () => {
    const doc = new PixelDocument(2, 2);
    const first = doc.activeFrame;
    for (let i = 1; i < 64; i++) expect(doc.addFrame()).not.toBeNull();
    expect(doc.addFrame()).toBeNull();
    const third = doc.frames[2]!;
    doc.setActiveFrame(third.id);
    doc.removeFrame(third.id);
    expect(doc.activeFrame).toBe(doc.frames[1]);
    const single = new PixelDocument(2, 2);
    expect(single.removeFrame(single.activeFrame.id)).toBe(false);
    expect(first).toBe(doc.frames[0]);
  });

  it('프레임 순서를 바꾸고, 추가·삭제·이동을 되돌린다 (그림도 함께 돌아온다)', () => {
    const { doc } = docFrom(['R.']);
    const history = new History();
    const change = (fn: () => unknown) => {
      const before = doc.snapshot();
      fn();
      history.pushStructure(before, doc.snapshot());
    };
    const a = doc.activeFrame;
    let b = a;
    change(() => (b = doc.addFrame(true)!));
    change(() => doc.moveFrame(b.id, -1));
    expect(doc.frames).toEqual([b, a]);
    change(() => doc.removeFrame(a.id));
    expect(doc.frames).toEqual([b]);

    history.undo(doc);
    expect(doc.frames).toEqual([b, a]);
    expect(rowsOf(doc.image(doc.activeLayer.id, a.id))[0]).toBe('R.');
    history.undo(doc);
    history.undo(doc);
    expect(doc.frames).toEqual([a]);
    expect(doc.activeFrame).toBe(a);
  });

  it('어니언 스킨은 같은 애니메이션의 앞·뒤 프레임만 고른다', () => {
    const doc = new PixelDocument(2, 2);
    const idle1 = doc.activeFrame;
    const idle2 = doc.addFrame()!;
    const walk1 = doc.addFrame()!;
    doc.renameAnimation(walk1.id, '걷기');
    const walk2 = doc.addFrame()!;
    expect(doc.onionNeighbors(idle2.id)).toEqual({ previous: idle1, next: null });
    expect(doc.onionNeighbors(walk1.id)).toEqual({ previous: null, next: walk2 });
  });

  it('보이는 레이어를 겹친 한 장을 만들고, 그림이 어느 프레임 것인지 찾는다', () => {
    const { doc } = docFrom(['RR']);
    doc.addLayer();
    doc.activeImage.setAt(1, BLUE);
    expect(rowsOf(doc.composite())).toEqual(['RB']);
    const second = doc.addFrame()!;
    expect(doc.locate(doc.image(doc.layers[0]!.id, second.id))).toEqual({ layerId: doc.layers[0]!.id, frameId: second.id });
    expect(doc.locate(new PixelImage(2, 1))).toBeNull();
  });

  it('픽셀 편집을 되돌리면 어느 그림이 바뀌었는지 알려 준다', () => {
    const { doc, image } = docFrom(['..']);
    const history = new History();
    const r = new EditRecorder(image);
    r.paint(0, 0, RED);
    history.pushPixels(image, r.finish()!);
    expect(history.undo(doc)!.images).toEqual([image]);
  });
});

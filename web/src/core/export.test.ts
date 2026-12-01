import { describe, expect, it } from 'vitest';
import { hexToColor } from './color';
import { PixelDocument } from './document';
import { buildSheet, crc32, createZip, formatFrameName, layoutSheet, safeFileName, scaleImage } from './export';
import { PixelImage } from './pixelImage';
import { defaultProfileData } from './profile';

const RED = hexToColor('#ff0000');
const BLUE = hexToColor('#0000ff');
const spec = () => ({ ...defaultProfileData().export });

describe('내보내기: 시트 배치', () => {
  it('열 수만큼 놓고 줄을 바꾸며, 간격은 프레임 사이에만 둔다', () => {
    const layout = layoutSheet(5, 16, 24, 3, 2);
    expect(layout).toMatchObject({ columns: 3, rows: 2, width: 3 * 16 + 2 * 2, height: 2 * 24 + 2 });
    expect(layout.positions[1]).toEqual({ x: 18, y: 0 });
    expect(layout.positions[3]).toEqual({ x: 0, y: 26 });
  });

  it('프레임이 열 수보다 적으면 그만큼만 넓다', () => {
    expect(layoutSheet(2, 8, 8, 8, 0)).toMatchObject({ columns: 2, rows: 1, width: 16, height: 8 });
  });

  it('정수 배율로 보간 없이 키운다', () => {
    const image = new PixelImage(2, 1);
    image.setAt(1, RED);
    const big = scaleImage(image, 3);
    expect(big.width).toBe(6);
    expect(big.get(2, 2)).toBe(0);
    expect(big.get(3, 0)).toBe(RED);
    expect(big.get(5, 2)).toBe(RED);
  });

  it('프레임 이름 규칙을 채운다', () => {
    expect(formatFrameName('{animation}_{index}', '걷기', 2, 5)).toBe('걷기_2');
    expect(formatFrameName('f{frame}', '대기', 1, 0)).toBe('f0');
  });

  it('파일 이름에 못 쓰는 글자는 바꾼다', () => {
    expect(safeFileName('캐릭터: 기사/1')).toBe('캐릭터_ 기사_1');
    expect(safeFileName('   ')).toBe('sprite');
  });
});

describe('내보내기: 시트와 JSON', () => {
  function sample() {
    const doc = new PixelDocument(2, 2);
    doc.activeImage.setAt(0, RED); // 대기 1: (0,0) 빨강
    doc.addFrame();
    doc.activeImage.setAt(3, BLUE); // 대기 2: (1,1) 파랑
    const walk = doc.addFrame()!;
    doc.renameAnimation(walk.id, '걷기');
    doc.fps = 10;
    return doc;
  }

  it('보이는 레이어를 합쳐 프레임을 시트에 놓고, 메타데이터를 만든다', () => {
    const doc = sample();
    const { image, meta } = buildSheet(doc, { frames: doc.frames, scale: 1, spec: { ...spec(), sheetColumns: 2, framePadding: 1 }, imageName: 'a.png' });
    expect([image.width, image.height]).toEqual([5, 5]);
    expect(image.get(0, 0)).toBe(RED);
    expect(image.get(4, 1)).toBe(BLUE); // 두 번째 칸 (3,0)부터 → (1,1)은 (4,1)
    expect(meta.frames.map((f) => f.name)).toEqual(['대기_1', '대기_2', '걷기_1']);
    expect(meta.frames[2]).toMatchObject({ x: 0, y: 3, w: 2, h: 2, duration: 100, index: 1 });
    expect(meta.animations).toEqual([
      { name: '대기', frames: ['대기_1', '대기_2'] },
      { name: '걷기', frames: ['걷기_1'] },
    ]);
    expect(meta).toMatchObject({ format: 'pixel-forge-v1', image: 'a.png', size: { w: 5, h: 5 }, frameSize: { w: 2, h: 2 }, fps: 10 });
  });

  it('배율을 적용하고, 숨긴 레이어는 빼며, 겹치는 이름에는 번호를 붙인다', () => {
    const doc = sample();
    const top = doc.addLayer()!;
    doc.image(top.id, doc.frames[0]!.id).setAt(1, BLUE);
    doc.setVisible(top.id, false);
    const { image, meta } = buildSheet(doc, { frames: doc.frames.slice(0, 2), scale: 2, spec: { ...spec(), frameNamePattern: '{animation}' }, imageName: 'b.png' });
    expect([image.width, image.height]).toEqual([8, 4]);
    expect(image.get(1, 1)).toBe(RED);
    expect(image.get(2, 0)).toBe(0); // 숨긴 레이어의 파랑은 없다
    expect(meta.frames.map((f) => f.name)).toEqual(['대기', '대기_2']);
    expect(meta.frameSize).toEqual({ w: 4, h: 4 });
  });
});

describe('내보내기: zip', () => {
  it('CRC-32가 표준 값과 같다', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('파일 머리말·목록·끝 표시를 갖춘 zip을 만든다', () => {
    const a = new TextEncoder().encode('hello');
    const zip = createZip([{ name: '시트.json', data: a }], new Date(2026, 0, 2, 3, 4, 6));
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(6, true) & 0x0800).toBe(0x0800); // UTF-8 이름
    const nameLength = view.getUint16(26, true);
    expect(new TextDecoder().decode(zip.slice(30, 30 + nameLength))).toBe('시트.json');
    expect(new TextDecoder().decode(zip.slice(30 + nameLength, 35 + nameLength))).toBe('hello');
    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(1);
    const centralOffset = view.getUint32(end + 16, true);
    expect(view.getUint32(centralOffset, true)).toBe(0x02014b50);
  });
});

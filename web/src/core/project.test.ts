import { describe, expect, it } from 'vitest';
import { PixelDocument } from './document';
import { crc32 } from './export';
import { PixelImage } from './pixelImage';
import { PngError, decodePng, encodePng } from './png';
import {
  DEFAULT_PROJECT_NAME,
  ProjectError,
  celBelongs,
  celId,
  documentCels,
  documentStructure,
  normalizeProjectMeta,
  parseCelId,
} from './project';

function randomImage(width: number, height: number, seed = 1): PixelImage {
  const image = new PixelImage(width, height);
  let s = seed;
  for (let i = 0; i < width * height; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    image.setAt(i, s);
  }
  return image;
}

describe('PNG', () => {
  it('RGBA를 그대로 되읽는다(반투명 색 포함)', async () => {
    const image = randomImage(17, 9);
    image.setAt(0, 0x80_10_20_30); // 반투명
    image.setAt(1, 0x00_ff_ff_ff); // 완전 투명인데 색 값이 있음
    const png = await encodePng(image);
    expect([...png.subarray(1, 4)]).toEqual([80, 78, 71]); // "PNG"
    const back = await decodePng(png);
    expect(back.width).toBe(17);
    expect(back.height).toBe(9);
    expect([...back.data]).toEqual([...image.data]);
  });

  it('도트 그림은 작게 줄어든다', async () => {
    const image = new PixelImage(64, 96);
    for (let i = 0; i < 64 * 40; i++) image.setAt(i, 0xff_33_66_99);
    const png = await encodePng(image);
    expect(png.length).toBeLessThan(400);
  });

  it('다른 프로그램이 쓴 필터(Sub·Up)와 RGB도 읽는다', async () => {
    // 2×2 RGB: 첫 줄 Sub 필터, 둘째 줄 Up 필터
    const pixels = [
      [10, 20, 30, 40, 50, 60],
      [15, 25, 35, 45, 55, 65],
    ] as const;
    const raw = new Uint8Array([
      1, ...pixels[0].slice(0, 3), ...pixels[0].slice(3).map((v, i) => v - pixels[0][i]!),
      2, ...pixels[1].map((v, i) => v - pixels[0][i]!),
    ]);
    const deflated = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const chunk = (type: string, body: Uint8Array) => {
      const out = new Uint8Array(12 + body.length);
      const v = new DataView(out.buffer);
      v.setUint32(0, body.length);
      out.set([...type].map((c) => c.charCodeAt(0)), 4);
      out.set(body, 8);
      v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
      return out;
    };
    const header = new Uint8Array([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
    const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflated), chunk('IEND', new Uint8Array())];
    const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      png.set(p, o);
      o += p.length;
    }
    const image = await decodePng(png);
    expect([...image.data]).toEqual([10, 20, 30, 255, 40, 50, 60, 255, 15, 25, 35, 255, 45, 55, 65, 255]);
  });

  it('PNG가 아니거나 손상되면 PngError', async () => {
    await expect(decodePng(new Uint8Array([1, 2, 3]))).rejects.toBeInstanceOf(PngError);
    const png = await encodePng(randomImage(4, 4));
    await expect(decodePng(png.subarray(0, 40))).rejects.toBeInstanceOf(PngError);
  });
});

describe('작품 저장 형식', () => {
  const base = {
    id: 'p1',
    name: '마법사',
    profileId: 'prof',
    width: 16,
    height: 24,
    fps: 8,
    layers: [{ id: 1, name: '레이어 1', visible: true }],
    frames: [{ id: 1, animation: '대기' }],
    createdAt: 1,
    updatedAt: 2,
  };

  it('그림 저장 이름', () => {
    expect(celId(3, 12)).toBe('3_12');
    expect(parseCelId('3_12')).toEqual({ layerId: 3, frameId: 12 });
    expect(parseCelId('0_1')).toBeNull();
    expect(parseCelId('../x')).toBeNull();
  });

  it('빠진 값은 기본값으로 채우고 다음 ID를 맞춘다', () => {
    const meta = normalizeProjectMeta({ ...base, name: '  ', fps: 99, schemaVersion: undefined, nextLayerId: 1 });
    expect(meta.name).toBe(DEFAULT_PROJECT_NAME);
    expect(meta.fps).toBe(24);
    expect(meta.nextLayerId).toBe(2);
    expect(meta.nextFrameId).toBe(2);
    expect(normalizeProjectMeta({ ...base, nextLayerId: 9 }).nextLayerId).toBe(9);
  });

  it('구성이 틀리면 읽지 않는다', () => {
    expect(() => normalizeProjectMeta({ ...base, width: 4 })).toThrow(ProjectError);
    expect(() => normalizeProjectMeta({ ...base, layers: [] })).toThrow(ProjectError);
    expect(() => normalizeProjectMeta({ ...base, frames: [{ id: 1 }, { id: 1 }] })).toThrow(ProjectError);
    expect(() => normalizeProjectMeta({ ...base, schemaVersion: 99 })).toThrow(/새로운 버전/);
    expect(() => normalizeProjectMeta('x')).toThrow(ProjectError);
  });

  it('문서 → 저장 형식 → 문서로 그대로 돌아온다', () => {
    const doc = new PixelDocument(16, 24);
    doc.addLayer();
    doc.addFrame(false);
    doc.renameAnimation(doc.activeFrame.id, '걷기');
    doc.activeImage.setAt(5, 0xff0000ff);
    doc.fps = 12;
    const removed = doc.addLayer()!;
    doc.removeLayer(removed.id); // 지운 레이어 ID(3)는 다시 쓰지 않는다

    const structure = documentStructure(doc);
    expect(structure.nextLayerId).toBe(4);
    const images = new Map(documentCels(doc).map((c) => [c.id, c.image.clone()]));

    const copy = new PixelDocument(8, 8);
    copy.load(structure, (l, f) => images.get(celId(l, f)));
    expect(documentStructure(copy)).toEqual(structure);
    expect(copy.image(2, 2).getAt(5)).toBe(0xff0000ff);
    expect(copy.addLayer()!.id).toBe(4);
  });

  it('크기가 다른 그림은 빈 그림으로 둔다', () => {
    const doc = new PixelDocument(16, 24);
    const structure = documentStructure(doc);
    doc.load(structure, () => new PixelImage(8, 8));
    expect(doc.activeImage.width).toBe(16);
    expect(doc.activeImage.isEmpty()).toBe(true);
  });

  it('구성에 없는 그림인지', () => {
    const meta = normalizeProjectMeta(base);
    expect(celBelongs(meta, '1_1')).toBe(true);
    expect(celBelongs(meta, '2_1')).toBe(false);
    expect(celBelongs(meta, 'bad')).toBe(false);
  });
});

describe('AI 레이어 (3단계)', () => {
  it('AI 레이어 정보도 저장되고 돌아온다', () => {
    const doc = new PixelDocument(16, 24);
    const layer = doc.addLayer()!;
    layer.ai = { jobId: 'job123', candidate: 2, targetLayerId: 1 };
    const structure = documentStructure(doc);
    const meta = normalizeProjectMeta({ ...structure, id: 'p', name: 'x', profileId: '', createdAt: 1, updatedAt: 1 });
    expect(meta.layers[1]!.ai).toEqual({ jobId: 'job123', candidate: 2, targetLayerId: 1 });
    expect(normalizeProjectMeta({ ...meta, layers: [{ id: 1, name: 'a', visible: true, ai: { jobId: 3 } }] }).layers[0]!.ai).toBeUndefined();
    const copy = new PixelDocument(8, 8);
    copy.load(meta, () => undefined);
    expect(copy.layers[1]!.ai?.jobId).toBe('job123');
  });

  it('확정(합치기)은 실행 취소 한 번으로 되돌리고 다시 한다', async () => {
    const { History } = await import('./history');
    const { EditRecorder } = await import('./edit');
    const doc = new PixelDocument(4, 4);
    const history = new History();
    const base = doc.activeLayer;
    const ai = doc.addLayer()!;
    doc.image(ai.id, 1).setAt(5, 0xff0000ff);
    const bottom = doc.image(base.id, 1);
    const recorder = new EditRecorder(bottom);
    recorder.paint(1, 1, 0xff0000ff);
    const before = doc.snapshot();
    doc.removeLayer(ai.id);
    history.pushMerge([{ image: bottom, edit: recorder.finish()! }], before, doc.snapshot());
    expect(doc.layers).toHaveLength(1);
    expect(bottom.getAt(5)).toBe(0xff0000ff);

    history.undo(doc);
    expect(doc.layers).toHaveLength(2);
    expect(bottom.getAt(5)).toBe(0);
    history.redo(doc);
    expect(doc.layers).toHaveLength(1);
    expect(bottom.getAt(5)).toBe(0xff0000ff);
  });
});

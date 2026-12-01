import type { Frame, PixelDocument } from './document';
import { PixelImage } from './pixelImage';
import type { ExportSpec } from './profile';

/** 시트 메타데이터 JSON 형식 이름. 규격 초안은 shared/sprite-sheet.schema.json (5단계에 확정). */
export const SHEET_FORMAT = 'pixel-forge-v1';
export const EXPORT_SCALES = [1, 2, 3, 4, 6, 8] as const;

/** 정수 배율로 키운 새 그림 (보간 없음). */
export function scaleImage(image: PixelImage, scale: number): PixelImage {
  if (scale === 1) return image.clone();
  const out = new PixelImage(image.width * scale, image.height * scale);
  for (let y = 0; y < out.height; y++) {
    const sy = Math.floor(y / scale);
    for (let x = 0; x < out.width; x++) out.setAt(out.indexOf(x, y), image.getAt(image.indexOf(Math.floor(x / scale), sy)));
  }
  return out;
}

/**
 * 프레임 이름 규칙을 채운다.
 * `{animation}` 애니메이션 이름, `{index}` 같은 애니메이션 안의 순번(1부터), `{frame}` 시트 안의 순번(0부터).
 */
export function formatFrameName(pattern: string, animation: string, index: number, frame: number): string {
  return pattern.replaceAll('{animation}', animation).replaceAll('{index}', String(index)).replaceAll('{frame}', String(frame));
}

export interface SheetLayout {
  columns: number;
  rows: number;
  width: number;
  height: number;
  /** 프레임마다 왼쪽 위 위치 */
  positions: Array<{ x: number; y: number }>;
}

/** 프레임을 왼쪽에서 오른쪽, 위에서 아래로 놓는다. 간격은 프레임 사이에만 둔다(바깥 여백 없음). */
export function layoutSheet(count: number, frameWidth: number, frameHeight: number, columnsWanted: number, padding: number): SheetLayout {
  const columns = Math.max(1, Math.min(columnsWanted, count));
  const rows = Math.max(1, Math.ceil(count / columns));
  const positions = Array.from({ length: count }, (_, i) => ({
    x: (i % columns) * (frameWidth + padding),
    y: Math.floor(i / columns) * (frameHeight + padding),
  }));
  return {
    columns,
    rows,
    width: columns * frameWidth + (columns - 1) * padding,
    height: rows * frameHeight + (rows - 1) * padding,
    positions,
  };
}

export interface SheetFrameMeta {
  name: string;
  animation: string;
  /** 같은 애니메이션 안의 순번 (1부터) */
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 이 프레임을 보여 주는 시간 (ms) */
  duration: number;
}

export interface SheetMeta {
  format: typeof SHEET_FORMAT;
  image: string;
  size: { w: number; h: number };
  frameSize: { w: number; h: number };
  scale: number;
  fps: number;
  frames: SheetFrameMeta[];
  /** 애니메이션마다 프레임 이름 목록 (시트에 놓인 순서) */
  animations: Array<{ name: string; frames: string[] }>;
}

export interface SheetOptions {
  frames: readonly Frame[];
  scale: number;
  spec: ExportSpec;
  /** JSON에 적을 PNG 파일 이름 */
  imageName: string;
}

/** 이름이 겹치면 `_2`, `_3`…을 붙인다(이름 규칙에 {index}가 없을 때 등). */
function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name}_${n}`;
  });
}

/** 스프라이트 시트 한 장과 그 메타데이터. 숨긴 레이어는 빠진다. */
export function buildSheet(doc: PixelDocument, options: SheetOptions): { image: PixelImage; meta: SheetMeta } {
  const { frames, scale, spec } = options;
  const w = doc.width * scale;
  const h = doc.height * scale;
  const layout = layoutSheet(frames.length, w, h, spec.sheetColumns, spec.framePadding);
  const sheet = new PixelImage(layout.width, layout.height);

  frames.forEach((frame, i) => {
    const pos = layout.positions[i]!;
    const image = scaleImage(doc.composite(frame.id), scale);
    for (let y = 0; y < h; y++) {
      const row = (pos.y + y) * sheet.width + pos.x;
      for (let x = 0; x < w; x++) sheet.setAt(row + x, image.getAt(y * w + x));
    }
  });

  const duration = Math.round(1000 / doc.fps);
  const names = uniqueNames(
    frames.map((frame, i) => formatFrameName(spec.frameNamePattern, frame.animation, doc.frameNumber(frame), i)),
  );
  const metaFrames = frames.map((frame, i) => ({
    name: names[i]!,
    animation: frame.animation,
    index: doc.frameNumber(frame),
    ...{ x: layout.positions[i]!.x, y: layout.positions[i]!.y, w, h },
    duration,
  }));
  const animations: SheetMeta['animations'] = [];
  for (const f of metaFrames) {
    let group = animations.find((a) => a.name === f.animation);
    if (!group) {
      group = { name: f.animation, frames: [] };
      animations.push(group);
    }
    group.frames.push(f.name);
  }

  return {
    image: sheet,
    meta: {
      format: SHEET_FORMAT,
      image: options.imageName,
      size: { w: layout.width, h: layout.height },
      frameSize: { w, h },
      scale,
      fps: doc.fps,
      frames: metaFrames,
      animations,
    },
  };
}

/** 파일 이름에 쓸 수 없는 글자를 `_`로 바꾼다. */
export function safeFileName(name: string, fallback = 'sprite'): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80);
  return safe || fallback;
}

// ── zip (압축 없이 묶기만) ──

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 여러 파일을 압축하지 않고(stored) zip 하나로 묶는다. PNG는 이미 압축되어 있어 손해가 거의 없다.
 * 파일 이름은 UTF-8(한글 이름 가능).
 */
export function createZip(files: ReadonlyArray<{ name: string; data: Uint8Array }>, date = new Date()): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const UTF8_FLAG = 0x0800;

  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const size = file.data.length;

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, UTF8_FLAG, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, UTF8_FLAG, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, file.data);
    centrals.push(central);
    offset += local.length + size;
  }

  const centralSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const parts = [...locals, ...centrals, end];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

import { crc32 } from './export';
import { PixelImage } from './pixelImage';

/**
 * PNG 인코더·디코더 (RGBA 8비트).
 * 캔버스를 거치면 반투명 픽셀의 색이 미리 곱한 알파 때문에 조금씩 바뀔 수 있어, 저장용 PNG는 직접 만든다.
 * 압축은 브라우저(와 Node)의 CompressionStream('deflate') = zlib 형식을 쓴다.
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;
/** 읽을 수 있는 가장 큰 가로·세로 (잘못된 파일로 메모리를 크게 잡지 않게) */
export const MAX_PNG_SIDE = 4096;

export class PngError extends Error {}

async function transform(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const output = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** 그림을 PNG 파일 내용으로 바꾼다(RGBA, 투명 그대로). */
export async function encodePng(image: PixelImage): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height, data } = image;
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8); // 8비트, RGBA, 기본 압축·필터, 인터레이스 없음

  // 줄마다 필터 0(없음). 도트 그림은 같은 색이 이어져 deflate만으로도 충분히 작다.
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);

  return concat([
    Uint8Array.from(SIGNATURE),
    chunk('IHDR', header),
    chunk('IDAT', await transform(raw, new CompressionStream('deflate'))),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** PNG를 그림으로 읽는다. 8비트 RGBA·RGB, 인터레이스 없는 파일만 읽는다(이 앱이 만든 PNG 포함). */
export async function decodePng(bytes: Uint8Array): Promise<PixelImage> {
  if (bytes.length < 8 || SIGNATURE.some((b, i) => bytes[i] !== b)) throw new PngError('PNG 파일이 아닙니다.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  let offset = 8;
  let ended = false;
  while (offset + 12 <= bytes.length && !ended) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) throw new PngError('PNG 파일이 잘려 있습니다.');
    if (type === 'IHDR') {
      const hv = new DataView(body.buffer, body.byteOffset, body.byteLength);
      width = hv.getUint32(0);
      height = hv.getUint32(4);
      const [depth, colorType, , , interlace] = body.subarray(8, 13);
      if (depth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
        throw new PngError('지원하지 않는 PNG 형식입니다(8비트 RGBA·RGB만).');
      }
      channels = colorType === 6 ? 4 : 3;
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      ended = true;
    }
    offset += 12 + length;
  }
  if (channels === 0 || width < 1 || height < 1) throw new PngError('PNG 머리 정보가 없습니다.');
  if (width > MAX_PNG_SIDE || height > MAX_PNG_SIDE) throw new PngError(`PNG가 너무 큽니다(${MAX_PNG_SIDE}픽셀까지).`);

  let raw: Uint8Array;
  try {
    raw = await transform(concat(idat), new DecompressionStream('deflate'));
  } catch {
    throw new PngError('PNG 그림 데이터가 손상되었습니다.');
  }
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new PngError('PNG 그림 데이터가 모자랍니다.');

  const image = new PixelImage(width, height);
  const out = image.data;
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.slice(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels]! : 0;
      const up = previous[i]!;
      const upLeft = i >= channels ? previous[i - channels]! : 0;
      let add: number;
      switch (filter) {
        case 0: add = 0; break;
        case 1: add = left; break;
        case 2: add = up; break;
        case 3: add = (left + up) >> 1; break;
        case 4: add = paeth(left, up, upLeft); break;
        default: throw new PngError('PNG 필터 값이 올바르지 않습니다.');
      }
      line[i] = (line[i]! + add) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      out[o] = line[x * channels]!;
      out[o + 1] = line[x * channels + 1]!;
      out[o + 2] = line[x * channels + 2]!;
      out[o + 3] = channels === 4 ? line[x * channels + 3]! : 255;
    }
    previous = line;
  }
  return image;
}

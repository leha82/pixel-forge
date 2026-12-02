import { TRANSPARENT, alphaOf, type Color } from './color';
import { PixelImage } from './pixelImage';
import type { ProjectStructure } from './project';

export const MAX_LAYERS = 32;
export const MAX_FRAMES = 64;
export const MAX_LAYER_NAME_LENGTH = 40;
export const MAX_ANIMATION_NAME_LENGTH = 30;
export const DEFAULT_ANIMATION = '대기';
export const DEFAULT_FPS = 8;
export const MIN_FPS = 1;
export const MAX_FPS = 24;

/** AI 결과 레이어 정보 (3단계). '확정'하면 `targetLayerId` 레이어에 합쳐지고 사라진다. */
export interface AiLayerInfo {
  readonly jobId: string;
  /** 몇 번째 후보인지 (1부터) */
  readonly candidate: number;
  /** 적용할 때의 현재 레이어 (합칠 곳) */
  readonly targetLayerId: number;
}

/** 레이어 하나. 모든 프레임에 공통이다. 이름·보이기는 실행 취소 기록에 넣지 않는다. */
export interface Layer {
  readonly id: number;
  name: string;
  visible: boolean;
  /** AI 결과 레이어면 있음 (아직 확정 전) */
  ai?: AiLayerInfo;
}

/** 프레임 하나. 이름은 `애니메이션 이름 + 같은 애니메이션 안의 순번`으로 보여 준다. */
export interface Frame {
  readonly id: number;
  animation: string;
}

/** 한 레이어 × 한 프레임의 그림. 크기를 바꿀 때 `image`를 새 그림으로 갈아 끼운다. */
export interface Cel {
  image: PixelImage;
}

/** 레이어·프레임 순서와 현재 위치. 추가·삭제·순서 바꾸기를 되돌릴 때 이 상태로 돌아간다. */
export interface DocState {
  /** 아래에서 위 순서. 마지막 레이어가 맨 위에 그려진다. */
  readonly layers: readonly Layer[];
  /** 재생 순서 */
  readonly frames: readonly Frame[];
  readonly activeLayerId: number;
  readonly activeFrameId: number;
}

const celKey = (layerId: number, frameId: number) => `${layerId}:${frameId}`;

/**
 * 레이어 × 프레임으로 이루어진 작품 한 장.
 * 그림(Cel)은 지운 레이어·프레임 것도 남겨 두어, 지우기를 되돌리면 그대로 돌아온다.
 */
export class PixelDocument {
  private state: DocState;
  private readonly cels = new Map<string, Cel>();
  private nextLayerId = 1;
  private nextFrameId = 1;
  private size: { width: number; height: number };
  /** 재생 속도. 작품 전체에 하나(실행 취소 대상 아님). */
  fps = DEFAULT_FPS;

  constructor(width: number, height: number) {
    this.size = { width, height };
    const layer = this.newLayer([]);
    const frame: Frame = { id: this.nextFrameId++, animation: DEFAULT_ANIMATION };
    this.cels.set(celKey(layer.id, frame.id), { image: new PixelImage(width, height) });
    this.state = { layers: [layer], frames: [frame], activeLayerId: layer.id, activeFrameId: frame.id };
  }

  get width(): number {
    return this.size.width;
  }

  get height(): number {
    return this.size.height;
  }

  /** 아래에서 위 순서 */
  get layers(): readonly Layer[] {
    return this.state.layers;
  }

  get frames(): readonly Frame[] {
    return this.state.frames;
  }

  get activeLayer(): Layer {
    return this.state.layers.find((l) => l.id === this.state.activeLayerId) ?? this.state.layers[0]!;
  }

  get activeFrame(): Frame {
    return this.state.frames.find((f) => f.id === this.state.activeFrameId) ?? this.state.frames[0]!;
  }

  get canAddLayer(): boolean {
    return this.state.layers.length < MAX_LAYERS;
  }

  get canRemoveLayer(): boolean {
    return this.state.layers.length > 1;
  }

  get canAddFrame(): boolean {
    return this.state.frames.length < MAX_FRAMES;
  }

  get canRemoveFrame(): boolean {
    return this.state.frames.length > 1;
  }

  // ── 그림 ──

  cel(layerId: number, frameId: number): Cel {
    const key = celKey(layerId, frameId);
    let cel = this.cels.get(key);
    if (!cel) {
      cel = { image: new PixelImage(this.width, this.height) };
      this.cels.set(key, cel);
    }
    return cel;
  }

  image(layerId: number, frameId: number): PixelImage {
    return this.cel(layerId, frameId).image;
  }

  /** 현재 레이어 × 현재 프레임의 그림 (칠하는 대상) */
  get activeImage(): PixelImage {
    return this.image(this.activeLayer.id, this.activeFrame.id);
  }

  /** 지금 있는 모든 레이어 × 프레임의 그림 */
  allCels(): Cel[] {
    return this.state.frames.flatMap((f) => this.state.layers.map((l) => this.cel(l.id, f.id)));
  }

  allImages(): PixelImage[] {
    return this.allCels().map((c) => c.image);
  }

  /** 보이는 레이어의 그림 (아래에서 위 순서) */
  visibleImages(frameId = this.state.activeFrameId): PixelImage[] {
    return this.state.layers.filter((l) => l.visible).map((l) => this.image(l.id, frameId));
  }

  /** 화면에 보이는 그대로의 색(보이는 레이어를 모두 겹친 색). */
  colorAt(x: number, y: number, frameId = this.state.activeFrameId): Color {
    let color = TRANSPARENT;
    for (const image of this.visibleImages(frameId)) color = blendOver(color, image.get(x, y));
    return color;
  }

  /** 보이는 레이어를 겹친 한 장 (썸네일·내보내기용) */
  composite(frameId = this.state.activeFrameId): PixelImage {
    const images = this.visibleImages(frameId);
    if (images.length === 1) return images[0]!.clone();
    const out = new PixelImage(this.width, this.height);
    for (const image of images) {
      for (let i = 0; i < out.width * out.height; i++) {
        const top = image.getAt(i);
        if (alphaOf(top) !== 0) out.setAt(i, blendOver(out.getAt(i), top));
      }
    }
    return out;
  }

  /** 그림이 어느 레이어·프레임 것인지 (실행 취소 때 그 프레임으로 옮겨 가는 데 쓴다) */
  locate(image: PixelImage): { layerId: number; frameId: number } | null {
    for (const frame of this.state.frames) {
      for (const layer of this.state.layers) {
        if (this.cels.get(celKey(layer.id, frame.id))?.image === image) return { layerId: layer.id, frameId: frame.id };
      }
    }
    return null;
  }

  /** 다음에 쓸 레이어·프레임 ID (저장용) */
  get idCounters(): { nextLayerId: number; nextFrameId: number } {
    return { nextLayerId: this.nextLayerId, nextFrameId: this.nextFrameId };
  }

  /** 크기 변경과 그 실행 취소에서만 부른다. */
  setSize(width: number, height: number): void {
    this.size = { width, height };
  }

  /**
   * 저장해 둔 작품으로 통째로 바꾼다(작품 열기). `imageOf`가 없는 칸은 빈 그림, 크기가 다른 그림은 무시한다.
   * 현재 위치는 맨 위 레이어 · 첫 프레임. 실행 취소 기록은 부르는 쪽에서 비운다.
   */
  load(structure: ProjectStructure, imageOf: (layerId: number, frameId: number) => PixelImage | undefined): void {
    const { width, height } = structure;
    const layers: Layer[] = structure.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, ...(l.ai ? { ai: { ...l.ai } } : {}) }));
    const frames: Frame[] = structure.frames.map((f) => ({ id: f.id, animation: f.animation }));
    if (layers.length === 0 || frames.length === 0) throw new RangeError('레이어와 프레임은 하나 이상 있어야 합니다.');
    this.size = { width, height };
    this.cels.clear();
    for (const layer of layers) {
      for (const frame of frames) {
        const image = imageOf(layer.id, frame.id);
        const fits = image !== undefined && image.width === width && image.height === height;
        this.cels.set(celKey(layer.id, frame.id), { image: fits ? image : new PixelImage(width, height) });
      }
    }
    this.nextLayerId = Math.max(structure.nextLayerId, ...layers.map((l) => l.id + 1));
    this.nextFrameId = Math.max(structure.nextFrameId, ...frames.map((f) => f.id + 1));
    this.fps = Math.min(Math.max(Math.round(structure.fps), MIN_FPS), MAX_FPS);
    this.state = { layers, frames, activeLayerId: layers[layers.length - 1]!.id, activeFrameId: frames[0]!.id };
  }

  // ── 상태 (실행 취소) ──

  snapshot(): DocState {
    return this.state;
  }

  restore(state: DocState): void {
    this.state = state;
  }

  // ── 레이어 ──

  setActiveLayer(id: number): boolean {
    if (id === this.state.activeLayerId || !this.state.layers.some((l) => l.id === id)) return false;
    this.state = { ...this.state, activeLayerId: id };
    return true;
  }

  /** 현재 레이어 바로 위에 빈 레이어를 넣고 현재 레이어로 만든다. 상한이면 null. */
  addLayer(): Layer | null {
    if (!this.canAddLayer) return null;
    const layer = this.newLayer(this.state.layers);
    for (const frame of this.state.frames) this.cel(layer.id, frame.id);
    const layers = [...this.state.layers];
    layers.splice(this.layerIndex(this.state.activeLayerId) + 1, 0, layer);
    this.state = { ...this.state, layers, activeLayerId: layer.id };
    return layer;
  }

  /** 레이어를 지우고, 바로 아래(없으면 위) 레이어를 현재 레이어로 만든다. 마지막 하나는 지우지 않는다. */
  removeLayer(id: number): boolean {
    const index = this.layerIndex(id);
    if (index < 0 || !this.canRemoveLayer) return false;
    const layers = this.state.layers.filter((l) => l.id !== id);
    const activeLayerId = this.state.activeLayerId === id ? layers[Math.max(0, index - 1)]!.id : this.state.activeLayerId;
    this.state = { ...this.state, layers, activeLayerId };
    return true;
  }

  /** `delta`가 +1이면 한 칸 위로, -1이면 한 칸 아래로. */
  moveLayer(id: number, delta: 1 | -1): boolean {
    const layers = moved(this.state.layers, this.layerIndex(id), delta);
    if (!layers) return false;
    this.state = { ...this.state, layers };
    return true;
  }

  /** 앞뒤 공백을 지우고 40자로 자른다. 비어 있으면 바꾸지 않는다. */
  renameLayer(id: number, name: string): boolean {
    const layer = this.state.layers.find((l) => l.id === id);
    const clean = name.trim().slice(0, MAX_LAYER_NAME_LENGTH);
    if (!layer || clean === '' || clean === layer.name) return false;
    layer.name = clean;
    return true;
  }

  setVisible(id: number, visible: boolean): boolean {
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer || layer.visible === visible) return false;
    layer.visible = visible;
    return true;
  }

  // ── 프레임 ──

  setActiveFrame(id: number): boolean {
    if (id === this.state.activeFrameId || !this.state.frames.some((f) => f.id === id)) return false;
    this.state = { ...this.state, activeFrameId: id };
    return true;
  }

  /**
   * 현재 프레임 바로 뒤에 프레임을 넣고 현재 프레임으로 만든다. 애니메이션 이름은 현재 프레임 것을 이어받는다.
   * `copy`면 현재 프레임의 그림을 그대로 복사한다(복제). 상한이면 null.
   */
  addFrame(copy = false): Frame | null {
    if (!this.canAddFrame) return null;
    const source = this.activeFrame;
    const frame: Frame = { id: this.nextFrameId++, animation: source.animation };
    for (const layer of this.state.layers) {
      const image = copy ? this.image(layer.id, source.id).clone() : new PixelImage(this.width, this.height);
      this.cels.set(celKey(layer.id, frame.id), { image });
    }
    const frames = [...this.state.frames];
    frames.splice(this.frameIndex(source.id) + 1, 0, frame);
    this.state = { ...this.state, frames, activeFrameId: frame.id };
    return frame;
  }

  /** 프레임을 지우고, 바로 앞(없으면 뒤) 프레임을 현재 프레임으로 만든다. 마지막 하나는 지우지 않는다. */
  removeFrame(id: number): boolean {
    const index = this.frameIndex(id);
    if (index < 0 || !this.canRemoveFrame) return false;
    const frames = this.state.frames.filter((f) => f.id !== id);
    const activeFrameId = this.state.activeFrameId === id ? frames[Math.max(0, index - 1)]!.id : this.state.activeFrameId;
    this.state = { ...this.state, frames, activeFrameId };
    return true;
  }

  /** `delta`가 +1이면 뒤로, -1이면 앞으로 한 칸. */
  moveFrame(id: number, delta: 1 | -1): boolean {
    const frames = moved(this.state.frames, this.frameIndex(id), delta);
    if (!frames) return false;
    this.state = { ...this.state, frames };
    return true;
  }

  /** 앞뒤 공백을 지우고 30자로 자른다. 비어 있으면 바꾸지 않는다. */
  renameAnimation(frameId: number, name: string): boolean {
    const frame = this.state.frames.find((f) => f.id === frameId);
    const clean = name.trim().slice(0, MAX_ANIMATION_NAME_LENGTH);
    if (!frame || clean === '' || clean === frame.animation) return false;
    frame.animation = clean;
    return true;
  }

  /** 같은 애니메이션의 프레임들 (재생 순서) */
  animationFrames(frameId = this.state.activeFrameId): Frame[] {
    const frame = this.state.frames.find((f) => f.id === frameId);
    if (!frame) return [];
    return this.state.frames.filter((f) => f.animation === frame.animation);
  }

  /** 같은 애니메이션 안에서 몇 번째인지 (1부터) */
  frameNumber(frame: Frame): number {
    return this.animationFrames(frame.id).indexOf(frame) + 1;
  }

  /** 화면에 보이는 프레임 이름. 예: `대기 2` */
  frameLabel(frame: Frame): string {
    return `${frame.animation} ${this.frameNumber(frame)}`;
  }

  /** 어니언 스킨으로 보여 줄 같은 애니메이션의 바로 앞·뒤 프레임 */
  onionNeighbors(frameId = this.state.activeFrameId): { previous: Frame | null; next: Frame | null } {
    const frames = this.animationFrames(frameId);
    const index = frames.findIndex((f) => f.id === frameId);
    return { previous: frames[index - 1] ?? null, next: frames[index + 1] ?? null };
  }

  private layerIndex(id: number): number {
    return this.state.layers.findIndex((l) => l.id === id);
  }

  private frameIndex(id: number): number {
    return this.state.frames.findIndex((f) => f.id === id);
  }

  /** 이름은 지금 쓰이지 않는 가장 작은 번호로 짓는다(지웠다가 되돌려도 번호가 크게 벌어지지 않게). */
  private newLayer(existing: readonly Layer[]): Layer {
    const names = new Set(existing.map((l) => l.name));
    let n = 1;
    while (names.has(`레이어 ${n}`)) n++;
    return { id: this.nextLayerId++, name: `레이어 ${n}`, visible: true };
  }
}

/** 목록에서 한 칸 옮긴 새 배열. 옮길 수 없으면 null. */
function moved<T>(list: readonly T[], index: number, delta: number): T[] | null {
  const target = index + delta;
  if (index < 0 || target < 0 || target >= list.length) return null;
  const copy = [...list];
  [copy[index], copy[target]] = [copy[target]!, copy[index]!];
  return copy;
}

/** `top`을 `bottom` 위에 겹친 색 (일반 알파 합성). */
export function blendOver(bottom: Color, top: Color): Color {
  const ta = alphaOf(top);
  if (ta === 255) return top;
  if (ta === 0) return bottom;
  const ba = alphaOf(bottom);
  if (ba === 0) return top;

  const a = ta + (ba * (255 - ta)) / 255;
  const channel = (shift: number) => {
    const t = (top >>> shift) & 255;
    const b = (bottom >>> shift) & 255;
    return Math.round((t * ta + (b * ba * (255 - ta)) / 255) / a);
  };
  return ((Math.round(a) << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)) >>> 0;
}

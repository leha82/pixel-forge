import type { PixelImage } from '../core/pixelImage';

/** 화면에 보여 줄 그림. 레이어 문서(PixelDocument)가 이 모양을 갖는다. */
export interface CanvasSource {
  readonly width: number;
  readonly height: number;
  /** 아래에서 위 순서로 겹쳐 그린다. */
  visibleImages(): readonly PixelImage[];
  /** 그림 아래에 반투명하게 깔 앞·뒤 프레임 (어니언 스킨) */
  onionLayers(): readonly OnionLayer[];
}

export interface OnionLayer {
  /** 그 프레임의 보이는 레이어 (아래에서 위 순서) */
  readonly images: readonly PixelImage[];
  /** 덧칠할 색 (CSS 색) */
  readonly tint: string;
  /** 0~1 */
  readonly opacity: number;
}

/** 화면 픽셀 크기 단계 (UI.md 배율 바) */
export const ZOOM_STEPS = [1, 2, 3, 4, 6, 8, 12, 16, 20, 24, 32] as const;
/** 화면 픽셀이 이 크기 이상일 때만 격자를 그린다. */
export const GRID_MIN_ZOOM = 4;

const CHECKER_SIZE = 16;
const CHECKER_LIGHT = '#2e333c';
const CHECKER_DARK = '#262a32';
const GRID_COLOR = 'rgba(231, 233, 238, 0.12)';

export interface CanvasPointerHandlers {
  down(x: number, y: number): void;
  move(x: number, y: number): void;
  up(): void;
  /** 마우스가 가리키는 캔버스 픽셀. 캔버스 밖이면 null */
  hover(point: { x: number; y: number } | null): void;
}

/** 레이어들을 겹쳐 정수 배율로 확대해 보여 주고, 마우스 입력을 캔버스 픽셀 좌표로 바꿔 넘긴다. */
export class CanvasView {
  readonly element: HTMLCanvasElement;
  private readonly doc: CanvasSource;
  /** 레이어 하나를 원본 크기로 옮겨 두는 곳. 화면에는 이것을 보간 없이 확대해서 겹친다. */
  private readonly source: HTMLCanvasElement;
  /** 어니언 스킨 한 장을 겹치고 색을 입히는 곳 */
  private readonly onion: HTMLCanvasElement;
  private zoom: number = ZOOM_STEPS[0];
  private pressedPointer: number | null = null;

  constructor(doc: CanvasSource, handlers: CanvasPointerHandlers) {
    this.doc = doc;
    this.element = document.createElement('canvas');
    this.element.className = 'pixel-canvas';
    this.element.setAttribute('role', 'img');
    this.source = document.createElement('canvas');
    this.onion = document.createElement('canvas');
    this.bindPointer(handlers);
  }

  get zoomLevel(): number {
    return this.zoom;
  }

  get gridVisible(): boolean {
    return this.zoom >= GRID_MIN_ZOOM;
  }

  setZoom(zoom: number): void {
    this.zoom = zoom;
    this.render();
  }

  render(): void {
    const { width, height } = this.doc;
    const z = this.zoom;
    const cssWidth = width * z;
    const cssHeight = height * z;

    // 고해상도 화면에서도 선이 흐려지지 않게 기기 픽셀 단위로 그린다.
    const dpr = window.devicePixelRatio || 1;
    const backingWidth = Math.round(cssWidth * dpr);
    const backingHeight = Math.round(cssHeight * dpr);
    if (this.element.width !== backingWidth || this.element.height !== backingHeight) {
      this.element.width = backingWidth;
      this.element.height = backingHeight;
      this.element.style.width = `${cssWidth}px`;
      this.element.style.height = `${cssHeight}px`;
      this.element.setAttribute('aria-label', `도트 캔버스 ${width} × ${height}`);
    }
    for (const c of [this.source, this.onion]) {
      if (c.width !== width || c.height !== height) {
        c.width = width;
        c.height = height;
      }
    }

    const ctx = this.element.getContext('2d');
    const sourceCtx = this.source.getContext('2d');
    if (!ctx || !sourceCtx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    // 1) 투명 부분 체커보드
    ctx.fillStyle = CHECKER_DARK;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    ctx.fillStyle = CHECKER_LIGHT;
    for (let cy = 0; cy < cssHeight; cy += CHECKER_SIZE) {
      for (let cx = (cy / CHECKER_SIZE) % 2 === 0 ? CHECKER_SIZE : 0; cx < cssWidth; cx += CHECKER_SIZE * 2) {
        ctx.fillRect(cx, cy, CHECKER_SIZE, CHECKER_SIZE);
      }
    }

    // 2) 어니언 스킨: 앞·뒤 프레임을 색을 입혀 반투명하게 깐다
    const onionCtx = this.onion.getContext('2d');
    if (onionCtx) {
      for (const layer of this.doc.onionLayers()) {
        onionCtx.globalCompositeOperation = 'source-over';
        onionCtx.clearRect(0, 0, width, height);
        for (const image of layer.images) {
          sourceCtx.putImageData(new ImageData(image.data, width, height), 0, 0);
          onionCtx.drawImage(this.source, 0, 0);
        }
        onionCtx.globalCompositeOperation = 'source-atop';
        onionCtx.fillStyle = layer.tint;
        onionCtx.fillRect(0, 0, width, height);
        ctx.globalAlpha = layer.opacity;
        ctx.drawImage(this.onion, 0, 0, cssWidth, cssHeight);
        ctx.globalAlpha = 1;
      }
    }

    // 3) 보이는 레이어를 아래부터 겹친다 (보간 없이 정수 배율 확대)
    for (const image of this.doc.visibleImages()) {
      sourceCtx.putImageData(new ImageData(image.data, width, height), 0, 0);
      ctx.drawImage(this.source, 0, 0, cssWidth, cssHeight);
    }

    // 4) 격자
    if (this.gridVisible) {
      ctx.strokeStyle = GRID_COLOR;
      ctx.lineWidth = 1 / dpr;
      ctx.beginPath();
      for (let x = 1; x < width; x++) {
        ctx.moveTo(x * z, 0);
        ctx.lineTo(x * z, cssHeight);
      }
      for (let y = 1; y < height; y++) {
        ctx.moveTo(0, y * z);
        ctx.lineTo(cssWidth, y * z);
      }
      ctx.stroke();
    }
  }

  private toPixel(event: PointerEvent): { x: number; y: number } {
    const rect = this.element.getBoundingClientRect();
    return {
      x: Math.floor(((event.clientX - rect.left) / rect.width) * this.doc.width),
      y: Math.floor(((event.clientY - rect.top) / rect.height) * this.doc.height),
    };
  }

  private bindPointer(handlers: CanvasPointerHandlers): void {
    const el = this.element;
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.pressedPointer !== null) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      this.pressedPointer = e.pointerId;
      const p = this.toPixel(e);
      handlers.down(p.x, p.y);
    });

    el.addEventListener('pointermove', (e) => {
      const p = this.toPixel(e);
      const inside = p.x >= 0 && p.y >= 0 && p.x < this.doc.width && p.y < this.doc.height;
      handlers.hover(inside ? p : null);
      if (e.pointerId === this.pressedPointer) handlers.move(p.x, p.y);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== this.pressedPointer) return;
      this.pressedPointer = null;
      handlers.up();
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('pointerleave', () => handlers.hover(null));
  }
}

/** 화면(뷰포트)에 그림 전체가 들어가는 가장 큰 배율 단계. 아무것도 안 들어가면 가장 작은 단계. */
export function fitZoomIndex(imageWidth: number, imageHeight: number, viewWidth: number, viewHeight: number): number {
  let best = 0;
  ZOOM_STEPS.forEach((z, i) => {
    if (imageWidth * z <= viewWidth && imageHeight * z <= viewHeight) best = i;
  });
  return best;
}

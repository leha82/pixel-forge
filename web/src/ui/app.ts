import { colorToHex, hexToColor, type Color } from '../core/color';
import { EditRecorder } from '../core/edit';
import { History } from '../core/history';
import { PixelImage } from '../core/pixelImage';
import type { Tool, ToolContext } from '../tools/tool';
import { TOOLS } from '../tools/tools';
import { CanvasView, GRID_MIN_ZOOM, ZOOM_STEPS, fitZoomIndex } from './canvasView';
import { ICONS } from './icons';

/** 1-a에서는 캔버스 크기를 바꿀 수 없다(1-b에서 추가). */
const INITIAL_SIZE = { width: 16, height: 24 } as const;
const INITIAL_COLOR = '#000000';
/** 처음 배율을 정할 때 캔버스 둘레에 남길 여백(px) */
const FIT_MARGIN = 48;

/** 1-a 범위 밖이라 자리만 두는 도구 */
const PLACEHOLDER_TOOLS = [
  { label: '사각 선택', shortcut: 'M', icon: ICONS.select, ai: false },
  { label: '이동', shortcut: 'V', icon: ICONS.move, ai: false },
  { label: 'AI 편집 영역 칠하기', shortcut: 'A', icon: ICONS.aiArea, ai: true },
] as const;

function query<T extends Element>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`화면 요소를 찾을 수 없습니다: ${selector}`);
  return el;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

export class App {
  private readonly image = new PixelImage(INITIAL_SIZE.width, INITIAL_SIZE.height);
  private readonly history = new History();
  private readonly view: CanvasView;
  private readonly root: HTMLElement;
  private color: Color = hexToColor(INITIAL_COLOR);
  private activeTool: Tool = TOOLS[0]!;
  private zoomIndex = 0;
  private stroking = false;

  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly els: {
    viewport: HTMLElement;
    zoomLabel: HTMLElement;
    zoomOut: HTMLButtonElement;
    zoomIn: HTMLButtonElement;
    gridNote: HTMLElement;
    cursor: HTMLElement;
    undo: HTMLButtonElement;
    redo: HTMLButtonElement;
    colorInput: HTMLInputElement;
    colorHex: HTMLElement;
  };

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = this.template();
    this.els = {
      viewport: query(root, '.viewport'),
      zoomLabel: query(root, '[data-zoom-label]'),
      zoomOut: query(root, '[data-action="zoom-out"]'),
      zoomIn: query(root, '[data-action="zoom-in"]'),
      gridNote: query(root, '[data-grid-note]'),
      cursor: query(root, '[data-cursor]'),
      undo: query(root, '[data-action="undo"]'),
      redo: query(root, '[data-action="redo"]'),
      colorInput: query(root, '[data-color-input]'),
      colorHex: query(root, '[data-color-hex]'),
    };

    this.view = new CanvasView(this.image, {
      down: (x, y) => {
        this.stroking = true;
        this.activeTool.pointerDown(this.toolContext, x, y);
        this.view.render();
      },
      move: (x, y) => {
        this.activeTool.pointerMove(this.toolContext, x, y);
        this.view.render();
      },
      up: () => {
        this.activeTool.pointerUp(this.toolContext);
        this.stroking = false;
        this.view.render();
        this.updateHistoryButtons();
      },
      hover: (p) => {
        this.els.cursor.textContent = p ? `x ${p.x} · y ${p.y}` : '';
      },
    });
    query(root, '.canvas-frame').append(this.view.element);

    this.buildToolbar();
    this.bindControls();
    this.setColor(this.color);
    this.selectTool(this.activeTool);
    this.updateHistoryButtons();

    // 레이아웃이 잡힌 뒤 화면에 맞는 배율로 시작한다.
    requestAnimationFrame(() => {
      const { clientWidth, clientHeight } = this.els.viewport;
      this.setZoomIndex(
        fitZoomIndex(this.image.width, this.image.height, clientWidth - FIT_MARGIN, clientHeight - FIT_MARGIN),
      );
    });
  }

  private readonly toolContext: ToolContext = this.createToolContext();

  private createToolContext(): ToolContext {
    const self = this;
    return {
      get image() {
        return self.image;
      },
      get color() {
        return self.color;
      },
      setColor: (color) => self.setColor(color),
      beginEdit: () => new EditRecorder(self.image),
      commitEdit: (recorder) => {
        const edit = recorder.finish();
        if (edit) self.history.push(edit);
      },
    };
  }

  private template(): string {
    const { width, height } = this.image;
    return `
      <header class="topbar">
        <div class="topbar-left">
          <span class="logo">pixel-forge</span>
          <span class="path">새 작품</span>
          <span class="resolution mono">${width} × ${height}</span>
        </div>
        <div class="topbar-right">
          <span class="chip"><span class="dot dot-idle"></span>저장 · 준비 중</span>
          <span class="chip"><span class="dot dot-idle"></span>연구실 GPU · 준비 중</span>
          <button type="button" class="btn" disabled title="준비 중">내보내기</button>
          <span class="avatar" aria-label="계정 (준비 중)" title="계정 (준비 중)"></span>
        </div>
      </header>

      <div class="workspace">
        <nav class="toolbar" aria-label="도구">
          <div class="tool-group" data-tools></div>
          <hr class="tool-divider" />
          <div class="tool-group" data-placeholder-tools></div>
          <label class="color-well" title="현재 색 (임시 색 선택기, 1-c에서 팔레트로 바뀜)">
            <input type="color" data-color-input aria-label="현재 색" />
          </label>
          <span class="color-hex mono" data-color-hex></span>
        </nav>

        <main class="center">
          <div class="bar size-bar">
            <span class="bar-label">캔버스 크기</span>
            <span class="mono">${width} × ${height}</span>
            <span class="muted">크기 변경은 준비 중</span>
          </div>

          <div class="bar zoom-bar">
            <button type="button" class="icon-btn" data-action="undo" aria-label="실행 취소 (Ctrl+Z)" title="실행 취소 (Ctrl+Z)">${ICONS.undo}</button>
            <button type="button" class="icon-btn" data-action="redo" aria-label="다시 실행 (Ctrl+Shift+Z)" title="다시 실행 (Ctrl+Shift+Z / Ctrl+Y)">${ICONS.redo}</button>
            <span class="bar-sep"></span>
            <span class="bar-label">배율</span>
            <button type="button" class="icon-btn" data-action="zoom-out" aria-label="축소 (-)" title="축소 (-)">${ICONS.minus}</button>
            <span class="zoom-label mono" data-zoom-label aria-live="polite"></span>
            <button type="button" class="icon-btn" data-action="zoom-in" aria-label="확대 (+)" title="확대 (+)">${ICONS.plus}</button>
            <span class="muted" data-grid-note></span>
            <span class="bar-spacer"></span>
            <span class="muted mono" data-cursor></span>
          </div>

          <div class="viewport">
            <div class="canvas-frame"></div>
          </div>

          <div class="bottom">
            <section class="panel" aria-label="프레임">
              <h2 class="panel-title">프레임</h2>
              <p class="muted">준비 중</p>
            </section>
            <section class="panel" aria-label="레이어">
              <h2 class="panel-title">레이어</h2>
              <p class="muted">준비 중</p>
            </section>
          </div>
        </main>

        <aside class="side">
          <div class="tabs" role="tablist" aria-label="오른쪽 패널">
            <button type="button" role="tab" class="tab" aria-selected="false" disabled>레이어</button>
            <button type="button" role="tab" class="tab" aria-selected="false" disabled>팔레트</button>
            <button type="button" role="tab" class="tab" aria-selected="false" disabled>AI 스튜디오</button>
          </div>
          <p class="muted side-empty">준비 중</p>
        </aside>
      </div>
    `;
  }

  private buildToolbar(): void {
    const group = query<HTMLElement>(this.root, '[data-tools]');
    for (const tool of TOOLS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tool-btn';
      const name = `${tool.label} (${tool.shortcut})`;
      button.setAttribute('aria-label', name);
      button.title = name;
      button.innerHTML = ICONS[tool.id];
      button.addEventListener('click', () => this.selectTool(tool));
      group.append(button);
      this.toolButtons.set(tool, button);
    }

    const placeholders = query<HTMLElement>(this.root, '[data-placeholder-tools]');
    for (const tool of PLACEHOLDER_TOOLS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = tool.ai ? 'tool-btn tool-ai' : 'tool-btn';
      button.disabled = true;
      const name = `${tool.label} (${tool.shortcut}) · 준비 중`;
      button.setAttribute('aria-label', name);
      button.title = name;
      button.innerHTML = tool.icon;
      placeholders.append(button);
    }
  }

  private bindControls(): void {
    this.els.zoomOut.addEventListener('click', () => this.setZoomIndex(this.zoomIndex - 1));
    this.els.zoomIn.addEventListener('click', () => this.setZoomIndex(this.zoomIndex + 1));
    this.els.undo.addEventListener('click', () => this.undo());
    this.els.redo.addEventListener('click', () => this.redo());
    this.els.colorInput.addEventListener('input', () => this.setColor(hexToColor(this.els.colorInput.value)));

    window.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        this.redo();
        return;
      }
      if (mod || e.altKey) return;

      const tool = TOOLS.find((t) => t.shortcut.toLowerCase() === key);
      if (tool) {
        this.selectTool(tool);
      } else if (key === '+' || key === '=') {
        this.setZoomIndex(this.zoomIndex + 1);
      } else if (key === '-' || key === '_') {
        this.setZoomIndex(this.zoomIndex - 1);
      }
    });
  }

  private selectTool(tool: Tool): void {
    if (this.stroking) return;
    this.activeTool = tool;
    for (const [t, button] of this.toolButtons) {
      button.setAttribute('aria-pressed', String(t === tool));
    }
    this.view.element.dataset.tool = tool.id;
  }

  private setColor(color: Color): void {
    this.color = color;
    const hex = colorToHex(color);
    this.els.colorInput.value = hex;
    this.els.colorHex.textContent = hex.toUpperCase();
  }

  private setZoomIndex(index: number): void {
    this.zoomIndex = Math.min(Math.max(index, 0), ZOOM_STEPS.length - 1);
    const zoom = ZOOM_STEPS[this.zoomIndex]!;
    this.view.setZoom(zoom);
    this.els.zoomLabel.textContent = `${zoom}px`;
    this.els.zoomOut.disabled = this.zoomIndex === 0;
    this.els.zoomIn.disabled = this.zoomIndex === ZOOM_STEPS.length - 1;
    this.els.gridNote.textContent = this.view.gridVisible ? '격자 표시 중' : `격자는 ${GRID_MIN_ZOOM}px 이상에서 표시`;
  }

  private undo(): void {
    if (this.stroking) return;
    if (this.history.undo(this.image)) this.view.render();
    this.updateHistoryButtons();
  }

  private redo(): void {
    if (this.stroking) return;
    if (this.history.redo(this.image)) this.view.render();
    this.updateHistoryButtons();
  }

  private updateHistoryButtons(): void {
    this.els.undo.disabled = !this.history.canUndo;
    this.els.redo.disabled = !this.history.canRedo;
  }
}

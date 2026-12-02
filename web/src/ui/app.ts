import { colorToHex, hexToColor, type Color } from '../core/color';
import { DEFAULT_ANIMATION, DEFAULT_FPS, PixelDocument, blendOver } from '../core/document';
import { EditRecorder } from '../core/edit';
import type { GpuStatus } from '../storage/jobs';
import { History, type PixelChange, type UndoResult } from '../core/history';
import { countOffPalette, nearestColor, paletteToColors, remapImage } from '../core/palette';
import { ProfileError, defaultProfileData, presetLabel, type CanvasPreset, type Profile, type ProfileData } from '../core/profile';
import {
  MAX_CANVAS_SIZE,
  MIN_CANVAS_SIZE,
  clampCanvasSize,
  countLostPixelsInDocument,
  planResize,
  resizeDocument,
  type ResizeMode,
} from '../core/resize';
import { placeOnCanvas } from '../core/convert';
import type { PixelImage } from '../core/pixelImage';
import { DEFAULT_PROJECT_NAME, celId, cleanProjectName } from '../core/project';
import type { SaveState } from '../storage/autosave';
import type { ProfileLibrary } from '../storage/profileLibrary';
import { ProjectSession, type ProjectInfo, type SessionStart } from '../storage/session';
import type { AdoptResult, LoadedProject, StorageEnv, Workspace } from '../storage/workspace';
import type { Tool, ToolContext } from '../tools/tool';
import { TOOLS } from '../tools/tools';
import { AccountMenu, type AccountAvailability } from './accountMenu';
import { AiStudio } from './aiStudio';
import { downloadText } from './download';
import { ExportDialog } from './exportDialog';
import { ConvertDialog } from './convertDialog';
import { CanvasView, GRID_MIN_ZOOM, ZOOM_STEPS, fitZoomIndex, type OnionLayer } from './canvasView';
import { FramePanel } from './framePanel';
import { ICONS } from './icons';
import { LayerPanel } from './layerPanel';
import { PalettePanel } from './palettePanel';
import { ProfileEditor, type EditorTab } from './profileEditor';
import { ProfileMenu, type ProfileCommand } from './profileMenu';
import { ProjectMenu, type ProjectCommand } from './projectMenu';

const INITIAL_SIZE = { width: 16, height: 24 } as const;

const RESIZE_MODES: ReadonlyArray<{ mode: ResizeMode; label: string; hint: string }> = [
  { mode: 'scale', label: '그림 함께 확대', hint: '그림을 정수 배율로 키웁니다. 줄일 때는 잘라냅니다.' },
  { mode: 'extend', label: '캔버스만 넓히기', hint: '그림 크기는 그대로 두고 캔버스만 바꿉니다.' },
];
const INITIAL_COLOR = '#000000';
/** 처음 배율을 정할 때 캔버스 둘레에 남길 여백(px) */
const FIT_MARGIN = 48;
/** 안내 메시지를 보여 주는 시간(ms) */
const TOAST_MS = 2500;
/** 가져올 프로필 JSON 파일의 최대 크기 */
const MAX_PROFILE_FILE_BYTES = 1024 * 1024;
/** 어니언 스킨: 앞 프레임은 붉은 기, 뒤 프레임은 푸른 기 */
const ONION_PREVIOUS = { tint: 'rgba(255, 92, 92, 0.65)', opacity: 0.4 } as const;
const ONION_NEXT = { tint: 'rgba(92, 140, 255, 0.65)', opacity: 0.3 } as const;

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

/** 계정 버튼이 부르는 것 (main.ts가 Firebase를 붙인다) */
export interface AccountActions {
  signIn(): void;
  signOut(): void;
}

/** 글자를 입력하는 칸이면 단축키를 쓰지 않는다(체크박스·색 선택 같은 입력은 해당 없음). */
const TEXT_INPUT_TYPES = new Set(['text', 'number', 'search', 'email', 'url', 'tel', 'password']);
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type);
}

export class App {
  private readonly doc = new PixelDocument(INITIAL_SIZE.width, INITIAL_SIZE.height);
  private readonly history = new History();
  private readonly view: CanvasView;
  private readonly layerPanel: LayerPanel;
  private readonly framePanel: FramePanel;
  /** 재생 중이면 타이머와 재생을 시작한 프레임 */
  private playback: { timer: number; startFrameId: number } | null = null;
  private onionEnabled = false;
  private readonly palettePanel: PalettePanel;
  private readonly profileMenu: ProfileMenu;
  private readonly profileEditor: ProfileEditor;
  private readonly exportDialog: ExportDialog;
  private readonly convertDialog: ConvertDialog;
  private readonly aiStudio: AiStudio;
  /** 연구실 GPU 상태 구독 해제 */
  private stopGpu: (() => void) | null = null;
  private readonly projectMenu: ProjectMenu;
  private readonly accountMenu: AccountMenu;
  private readonly env: StorageEnv;
  /** 지금 주인(로그인 전 또는 계정)의 프로필·작품 */
  private workspace: Workspace;
  /** 열려 있는 작품과 그 자동 저장 */
  private session: ProjectSession;
  private accountAvailability: AccountAvailability = 'loading';
  /** 작품 열기·로그인 전환 중 (그동안 다른 작품 명령은 받지 않는다) */
  private busy = false;
  /** 이번 획에서 픽셀이 실제로 바뀌었는지 */
  private strokeChanged = false;
  /** 현재 프로필 팔레트의 색 */
  private paletteColors: Color[] = [];
  private readonly root: HTMLElement;
  private color: Color = hexToColor(INITIAL_COLOR);
  private activeTool: Tool = TOOLS[0]!;
  private zoomIndex = 0;
  private stroking = false;
  /** 숨긴 레이어라서 이번 누름을 무시하는 중 */
  private blockedStroke = false;
  /** 마지막으로 화면에 맞춘 캔버스 크기. 실행 취소로 크기가 바뀌었는지 알아보는 데 쓴다. */
  private shownSize = { width: 0, height: 0 };
  private toastTimer = 0;
  private resizeMode: ResizeMode = 'scale';

  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly presetButtons = new Map<CanvasPreset, HTMLButtonElement>();
  private readonly modeButtons = new Map<ResizeMode, HTMLButtonElement>();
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
    colorWell: HTMLElement;
    colorHex: HTMLElement;
    profileFile: HTMLInputElement;
    imageFile: HTMLInputElement;
    resolution: HTMLElement;
    sizeForm: HTMLFormElement;
    sizeWidth: HTMLInputElement;
    sizeHeight: HTMLInputElement;
    toast: HTMLElement;
    saveText: HTMLElement;
    saveDot: HTMLElement;
    gpuText: HTMLElement;
    gpuDot: HTMLElement;
    sideTabs: HTMLButtonElement[];
    sidePanels: HTMLElement[];
  };

  constructor(root: HTMLElement, env: StorageEnv, workspace: Workspace, account: AccountActions) {
    this.root = root;
    this.env = env;
    this.workspace = workspace;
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
      colorWell: query(root, '.color-well'),
      colorHex: query(root, '[data-color-hex]'),
      profileFile: query(root, '[data-profile-file]'),
      imageFile: query(root, '[data-image-file]'),
      resolution: query(root, '[data-resolution]'),
      sizeForm: query(root, '[data-size-form]'),
      sizeWidth: query(root, '[data-size-width]'),
      sizeHeight: query(root, '[data-size-height]'),
      toast: query(root, '[data-toast]'),
      saveText: query(root, '[data-save-text]'),
      saveDot: query(root, '[data-save-dot]'),
      gpuText: query(root, '[data-gpu-text]'),
      gpuDot: query(root, '[data-gpu-dot]'),
      sideTabs: [...root.querySelectorAll<HTMLButtonElement>('[data-side-tab]')],
      sidePanels: [...root.querySelectorAll<HTMLElement>('[data-side-panel]')],
    };
    // 시작할 때는 빈 새 작품. main.ts가 곧 마지막 작품을 연다(openStartProject).
    this.session = this.createSession(this.newProjectInfo(), { kind: 'new' });

    const doc = this.doc;
    const source = {
      get width() {
        return doc.width;
      },
      get height() {
        return doc.height;
      },
      visibleImages: () => doc.visibleImages(),
      onionLayers: () => this.onionLayers(),
    };
    this.view = new CanvasView(source, {
      down: (x, y) => {
        if (this.playback) {
          this.stopPlayback();
          this.blockedStroke = true;
          return;
        }
        if (this.activeTool.paints && !this.doc.activeLayer.visible) {
          this.blockedStroke = true;
          this.showToast('숨긴 레이어에는 그릴 수 없습니다. 레이어를 보이게 한 뒤 그려 주세요.');
          return;
        }
        this.stroking = true;
        this.activeTool.pointerDown(this.toolContext, x, y);
        this.view.render();
      },
      move: (x, y) => {
        if (this.blockedStroke) return;
        this.activeTool.pointerMove(this.toolContext, x, y);
        this.view.render();
      },
      up: () => {
        if (this.blockedStroke) {
          this.blockedStroke = false;
          return;
        }
        this.activeTool.pointerUp(this.toolContext);
        this.stroking = false;
        this.refresh('active', this.strokeChanged);
        this.strokeChanged = false;
      },
      hover: (p) => {
        this.els.cursor.textContent = p ? `x ${p.x} · y ${p.y}` : '';
      },
    });
    query(root, '.canvas-frame').append(this.view.element);

    this.layerPanel = new LayerPanel(query(root, '[data-layer-panel]'), this.doc, {
      select: (id) => {
        if (this.doc.setActiveLayer(id)) this.layerPanel.render();
      },
      setVisible: (id, visible) => {
        if (this.doc.setVisible(id, visible)) this.refresh();
      },
      rename: (id, name) => {
        if (this.doc.renameLayer(id, name)) {
          this.layerPanel.render();
          this.session.touch();
        }
      },
      add: () => this.changeStructure(() => this.doc.addLayer() !== null),
      remove: (id) => this.changeStructure(() => this.doc.removeLayer(id)),
      move: (id, delta) => this.changeStructure(() => this.doc.moveLayer(id, delta)),
      confirmAi: (id) => this.confirmAiLayer(id),
    });

    this.framePanel = new FramePanel(query(root, '[data-frame-panel]'), this.doc, {
      select: (id) => this.selectFrame(id),
      rename: (id, animation) => {
        if (this.doc.renameAnimation(id, animation)) this.session.touch();
        this.renderFramePanel('none');
      },
      add: () => this.changeStructure(() => this.doc.addFrame(false) !== null),
      duplicate: () => this.changeStructure(() => this.doc.addFrame(true) !== null),
      remove: (id) => this.changeStructure(() => this.doc.removeFrame(id)),
      move: (id, delta) => this.changeStructure(() => this.doc.moveFrame(id, delta)),
      togglePlay: () => (this.playback ? this.stopPlayback() : this.startPlayback()),
      setFps: (fps) => {
        if (this.doc.fps === fps) return;
        this.doc.fps = fps;
        this.session.touch();
        if (this.playback) this.restartTimer();
      },
      setOnion: (enabled) => {
        this.onionEnabled = enabled;
        this.view.render();
      },
    });

    this.palettePanel = new PalettePanel(query(root, '[data-palette-panel]'), {
      pick: (color) => this.setColor(color),
      addCurrent: () => this.addCurrentColorToPalette(),
      edit: () => this.openEditor('edit', 'palette'),
    });
    this.profileMenu = new ProfileMenu(query(root, '[data-profile-menu]'), {
      select: (id) =>
        this.task(async () => {
          if (await this.library.setCurrent(id)) {
            this.applyProfile(true);
            this.showToast(`작업 프로필을 "${this.library.current.name}"(으)로 바꿨습니다.`);
          }
        }),
      command: (command) => this.runProfileCommand(command),
    });
    this.aiStudio = new AiStudio(query(root, '[data-ai-panel]'), {
      context: () => ({
        jobs: this.workspace.jobs,
        width: this.doc.width,
        height: this.doc.height,
        profileId: this.library.current.id,
        paletteCount: this.paletteColors.length,
        locked: this.locked,
      }),
      apply: (image, jobId, candidate) => this.applyAiCandidate(image, jobId, candidate),
      notify: (message) => this.showToast(message),
      rememberJob: (id) => {
        const key = `aiJob:${this.workspace.owner}`;
        this.env.settings.set(key, id ?? '').catch(() => undefined);
      },
    });
    this.projectMenu = new ProjectMenu(query(root, '[data-project-menu]'), {
      list: () => this.workspace.listProjects(),
      open: (id) => this.exclusive(() => this.openProject(id)),
      command: (command) => this.runProjectCommand(command),
    });
    this.accountMenu = new AccountMenu(query(root, '[data-account-menu]'), {
      signIn: () => account.signIn(),
      signOut: () => account.signOut(),
    });
    this.profileEditor = new ProfileEditor(root, { save: (data, mode) => this.saveProfile(data, mode) });
    this.exportDialog = new ExportDialog(root, { done: (message) => this.showToast(message) });
    this.convertDialog = new ConvertDialog(root, {
      insert: (image, name) => this.insertImageLayer(image, name),
      error: (message) => this.showToast(message),
    });
    query(root, '[data-action="import-image"]').addEventListener('click', () => this.els.imageFile.click());
    query(root, '[data-action="export"]').addEventListener('click', () => {
      this.stopPlayback();
      this.exportDialog.open(this.doc, this.library.current);
    });

    this.buildToolbar();
    this.buildSizeBar();
    this.bindControls();
    this.bindSaving();
    this.bindImageImport();
    this.bindSideTabs();
    this.applyProfile(false);
    this.setColor(this.color);
    this.selectTool(this.activeTool);
    this.setResizeMode(this.resizeMode);
    this.updateSizeControls();
    this.updateHistoryButtons();
    this.layerPanel.render();
    this.renderFramePanel('all');
    this.renderProjectName();
    this.renderAccount();
    this.renderSaveStatus();
    this.connectAi();

    // 레이아웃이 잡힌 뒤 화면에 맞는 배율로 시작한다.
    this.shownSize = { width: this.doc.width, height: this.doc.height };
    requestAnimationFrame(() => this.fitZoom());

    if (!env.persistent) {
      this.showToast('이 브라우저에서는 저장소를 쓸 수 없어, 로그인하지 않으면 새로고침할 때 작품이 사라집니다.');
    }
  }

  private get library(): ProfileLibrary {
    return this.workspace.library;
  }

  private readonly toolContext: ToolContext = this.createToolContext();

  private createToolContext(): ToolContext {
    const self = this;
    return {
      get image() {
        return self.doc.activeImage;
      },
      get color() {
        return self.color;
      },
      sampleColor: (x, y) => self.doc.colorAt(x, y),
      setColor: (color) => self.setColor(color),
      beginEdit: () => new EditRecorder(self.doc.activeImage),
      commitEdit: (recorder) => {
        const edit = recorder.finish();
        if (edit) {
          self.history.pushPixels(recorder.image, edit);
          self.strokeChanged = true;
        }
      },
    };
  }

  private template(): string {
    const { width, height } = this.doc;
    return `
      <header class="topbar">
        <div class="topbar-left">
          <span class="logo">pixel-forge</span>
          <div data-project-menu></div>
          <span class="resolution mono" data-resolution>${width} × ${height}</span>
          <div data-profile-menu></div>
        </div>
        <div class="topbar-right">
          <span class="chip save-chip" role="status" data-save-chip><span class="dot dot-idle" data-save-dot></span><span data-save-text>저장 · 준비 중</span></span>
          <span class="chip gpu-chip" role="status" data-gpu-chip><span class="dot dot-idle" data-gpu-dot></span><span data-gpu-text>연구실 GPU · 로그인 필요</span></span>
          <button type="button" class="btn" data-action="import-image" title="사진·이미지를 도트로 바꿔 새 레이어로 (끌어다 놓기 · Ctrl+V 붙여넣기도 됨)">이미지 가져오기</button>
          <button type="button" class="btn" data-action="export" title="PNG · 스프라이트 시트 + JSON">내보내기</button>
          <div data-account-menu></div>
        </div>
      </header>

      <div class="workspace">
        <nav class="toolbar" aria-label="도구">
          <div class="tool-group" data-tools></div>
          <hr class="tool-divider" />
          <div class="tool-group" data-placeholder-tools></div>
          <label class="color-well">
            <input type="color" data-color-input aria-label="현재 색 (자유 색 선택)" />
          </label>
          <span class="color-hex mono" data-color-hex></span>
        </nav>

        <main class="center">
          <div class="bar size-bar">
            <span class="bar-label">캔버스 크기</span>
            <div class="preset-group" role="group" aria-label="크기 프리셋" data-presets></div>
            <span class="bar-sep"></span>
            <form class="size-form" data-size-form novalidate>
              <label class="bar-label" for="size-width">가로</label>
              <input id="size-width" class="num-input mono" type="number" inputmode="numeric" min="${MIN_CANVAS_SIZE}" max="${MAX_CANVAS_SIZE}" step="1" data-size-width />
              <span class="muted" aria-hidden="true">×</span>
              <label class="bar-label" for="size-height">세로</label>
              <input id="size-height" class="num-input mono" type="number" inputmode="numeric" min="${MIN_CANVAS_SIZE}" max="${MAX_CANVAS_SIZE}" step="1" data-size-height />
              <button type="submit" class="btn btn-small" title="${MIN_CANVAS_SIZE}~${MAX_CANVAS_SIZE} 픽셀 (Enter)">적용</button>
            </form>
            <span class="bar-sep"></span>
            <span class="bar-label" id="resize-mode-label">바꿀 때</span>
            <div class="segmented" role="radiogroup" aria-labelledby="resize-mode-label" data-resize-modes></div>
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
          <div class="toast" role="status" aria-live="polite" data-toast hidden></div>

          <div class="bottom">
            <section class="panel frame-panel" aria-label="프레임" data-frame-panel></section>
            <section class="panel layer-panel" aria-label="레이어" data-layer-panel></section>
          </div>
        </main>

        <aside class="side">
          <div class="tabs" role="tablist" aria-label="오른쪽 패널">
            <button type="button" role="tab" class="tab" aria-selected="false" disabled title="레이어는 아래 패널에 있습니다">레이어</button>
            <button type="button" role="tab" class="tab" id="side-tab-palette" aria-selected="true" aria-controls="side-palette" data-side-tab="palette">팔레트</button>
            <button type="button" role="tab" class="tab" id="side-tab-ai" aria-selected="false" aria-controls="side-ai" data-side-tab="ai" tabindex="-1">AI 스튜디오</button>
          </div>
          <section class="side-panel" id="side-palette" role="tabpanel" aria-labelledby="side-tab-palette" data-palette-panel data-side-panel="palette"></section>
          <section class="side-panel" id="side-ai" role="tabpanel" aria-labelledby="side-tab-ai" data-ai-panel data-side-panel="ai" hidden></section>
        </aside>
        <input type="file" accept=".json,application/json" hidden data-profile-file />
        <input type="file" accept="image/*" hidden data-image-file />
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

  private buildSizeBar(): void {
    const modes = query<HTMLElement>(this.root, '[data-resize-modes]');
    for (const { mode, label, hint } of RESIZE_MODES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'segment';
      button.setAttribute('role', 'radio');
      button.textContent = label;
      button.title = hint;
      button.addEventListener('click', () => this.setResizeMode(mode));
      modes.append(button);
      this.modeButtons.set(mode, button);
    }
    // 라디오 그룹 키보드 조작: 방향키로 선택을 옮긴다.
    modes.addEventListener('keydown', (e) => {
      const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown';
      const backward = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
      if (!forward && !backward) return;
      e.preventDefault();
      const count = RESIZE_MODES.length;
      const index = RESIZE_MODES.findIndex((m) => m.mode === this.resizeMode);
      const next = RESIZE_MODES[(index + (forward ? 1 : -1) + count) % count]!;
      this.setResizeMode(next.mode);
      this.modeButtons.get(next.mode)?.focus();
    });

    this.els.sizeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const width = clampCanvasSize(this.els.sizeWidth.valueAsNumber);
      const height = clampCanvasSize(this.els.sizeHeight.valueAsNumber);
      if (width === null || height === null) {
        this.updateSizeControls(); // 숫자가 아니면 현재 크기로 되돌린다.
        return;
      }
      this.resizeCanvas(width, height);
    });
  }

  /** 현재 프로필의 크기 프리셋으로 버튼을 다시 만든다. */
  private renderPresets(): void {
    const container = query<HTMLElement>(this.root, '[data-presets]');
    this.presetButtons.clear();
    const presets = this.library.current.canvasPresets;
    container.replaceChildren(
      ...presets.map((preset) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'chip-btn mono';
        button.textContent = presetLabel(preset);
        button.title = `${preset.width} × ${preset.height}`;
        button.addEventListener('click', () => this.resizeCanvas(preset.width, preset.height));
        this.presetButtons.set(preset, button);
        return button;
      }),
    );
    if (presets.length === 0) {
      const note = document.createElement('span');
      note.className = 'muted';
      note.textContent = '프리셋 없음';
      container.append(note);
    }
  }

  private bindControls(): void {
    this.els.zoomOut.addEventListener('click', () => this.setZoomIndex(this.zoomIndex - 1));
    this.els.zoomIn.addEventListener('click', () => this.setZoomIndex(this.zoomIndex + 1));
    this.els.undo.addEventListener('click', () => this.undo());
    this.els.redo.addEventListener('click', () => this.redo());
    this.els.colorInput.addEventListener('input', () => this.setColor(hexToColor(this.els.colorInput.value)));

    this.els.profileFile.addEventListener('change', () => {
      const file = this.els.profileFile.files?.[0];
      this.els.profileFile.value = '';
      if (file) this.importProfile(file);
    });

    window.addEventListener('keydown', (e) => {
      // AI 스튜디오가 보일 때 Ctrl+Enter는 어디서든 생성하기
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !this.dialogOpen && !isTypingTarget(e.target)) {
        e.preventDefault();
        this.aiStudio.generateShortcut();
        return;
      }
      if (isTypingTarget(e.target) || this.dialogOpen) return;
      if (e.target instanceof HTMLElement && e.target.closest('[role="menu"]')) return;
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

      if (key === 'escape' && this.playback) {
        this.stopPlayback();
        return;
      }
      if (key === ',' || key === '.') {
        e.preventDefault();
        this.stepFrame(key === ',' ? -1 : 1);
        return;
      }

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

  private get dialogOpen(): boolean {
    return this.profileEditor.isOpen || this.exportDialog.isOpen || this.convertDialog.isOpen;
  }

  // ── 이미지 가져오기 (단순 변환) ──

  /** 파일 고르기 · 끌어다 놓기 · 붙여넣기로 이미지를 받는다. */
  private bindImageImport(): void {
    this.els.imageFile.addEventListener('change', () => {
      const file = this.els.imageFile.files?.[0];
      this.els.imageFile.value = '';
      if (file) this.openConvert(file, file.name);
    });
    const imageIn = (items: DataTransfer | null): File | null =>
      [...(items?.files ?? [])].find((f) => f.type.startsWith('image/')) ?? null;
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });
    window.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      e.preventDefault();
      const file = imageIn(e.dataTransfer);
      if (!file) {
        this.showToast('이미지 파일(PNG·JPEG·WebP·GIF)만 가져올 수 있습니다.');
        return;
      }
      if (!this.dialogOpen || this.convertDialog.isOpen) this.openConvert(file, file.name);
    });
    window.addEventListener('paste', (e) => {
      if (isTypingTarget(e.target) || (this.dialogOpen && !this.convertDialog.isOpen)) return;
      const file = imageIn(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      this.openConvert(file, file.name && file.name !== 'image.png' ? file.name : '붙여넣은 이미지');
    });
  }

  private openConvert(file: File, name: string): void {
    if (this.stroking) return;
    this.stopPlayback();
    const profile = this.library.current;
    void this.convertDialog.open(file, name, {
      canvasWidth: this.doc.width,
      canvasHeight: this.doc.height,
      palette: this.paletteColors,
      paletteName: profile.name,
      locked: this.locked,
    });
  }

  /** 변환 결과를 현재 레이어 위 새 레이어(현재 프레임)에 아래쪽·가운데로 넣는다. 실행 취소 한 번. */
  private insertImageLayer(image: PixelImage, name: string): void {
    if (this.stroking) return;
    if (!this.doc.canAddLayer) {
      this.showToast('레이어가 가득 찼습니다(32개). 레이어를 지운 뒤 다시 가져와 주세요.');
      return;
    }
    this.stopPlayback();
    const before = this.doc.snapshot();
    const layer = this.doc.addLayer()!;
    this.doc.renameLayer(layer.id, name);
    this.doc.cel(layer.id, this.doc.activeFrame.id).image = placeOnCanvas(image, this.doc.width, this.doc.height);
    this.history.pushStructure(before, this.doc.snapshot());
    this.refresh();
    this.showToast(`"${this.doc.activeLayer.name}" 레이어로 넣었습니다. Ctrl+Z로 되돌릴 수 있습니다.`);
  }

  private selectTool(tool: Tool): void {
    if (this.stroking) return;
    this.activeTool = tool;
    for (const [t, button] of this.toolButtons) {
      button.setAttribute('aria-pressed', String(t === tool));
    }
    this.view.element.dataset.tool = tool.id;
  }

  /** 팔레트 고정이 켜져 있으면 가장 가까운 팔레트 색으로 바꿔서 고른다. */
  private setColor(color: Color): void {
    this.color = this.locked ? nearestColor(color, this.paletteColors) : color;
    const hex = colorToHex(this.color);
    this.els.colorInput.value = hex;
    this.els.colorHex.textContent = hex.toUpperCase();
    this.palettePanel.render(this.library.current, this.color);
  }

  private get locked(): boolean {
    return this.library.current.palette.locked && this.paletteColors.length > 0;
  }

  // ── 작업 프로필 ──

  /**
   * 현재 프로필을 화면에 반영한다(팔레트, 크기 프리셋, 프로필 칩).
   * `offerRemap`이면 팔레트 고정일 때 팔레트 밖 색이 있는지 확인하고 바꿀지 묻는다.
   */
  private applyProfile(offerRemap: boolean): void {
    const profile = this.library.current;
    // 작품은 현재 프로필을 쓴다(프로필을 바꾸면 작품의 프로필도 바뀐다).
    if (this.session.info.profileId !== profile.id) {
      this.session.info.profileId = profile.id;
      this.session.touch();
    }
    this.paletteColors = paletteToColors(profile.palette.colors);
    this.renderPresets();
    this.updateSizeControls();
    this.profileMenu.render(this.library.profiles, profile, this.library.canRemove);

    const locked = this.locked;
    this.els.colorInput.disabled = locked;
    this.els.colorWell.classList.toggle('is-locked', locked);
    this.els.colorWell.title = locked ? '팔레트 고정 중 · 오른쪽 팔레트에서 색을 고르세요' : '현재 색 (누르면 자유 색 선택)';
    this.setColor(this.color);

    this.aiStudio?.render();
    // 편집 창이 닫힌 뒤에 묻는다.
    if (offerRemap && locked) window.setTimeout(() => this.offerRemap(), 0);
  }

  /** 팔레트 밖 색이 칠해져 있으면 가장 가까운 팔레트 색으로 바꿀지 묻는다(모든 레이어, 실행 취소 한 번). */
  private offerRemap(): void {
    if (!this.locked || this.stroking) return;
    this.stopPlayback();
    const images = this.doc.allImages();
    const off = countOffPalette(images, this.paletteColors);
    if (off === 0) return;
    const ok = window.confirm(
      `그림에 팔레트에 없는 색의 픽셀이 ${off}개 있습니다.\n가장 가까운 팔레트 색으로 바꿀까요? (Ctrl+Z로 되돌릴 수 있습니다)`,
    );
    if (!ok) return;
    const changes: PixelChange[] = [];
    for (const image of images) {
      const edit = remapImage(image, this.paletteColors);
      if (edit) changes.push({ image, edit });
    }
    this.history.pushPixelBatch(changes);
    this.refresh();
    this.showToast(`픽셀 ${off}개를 팔레트 색으로 바꿨습니다.`);
  }

  /** 저장소 작업을 돌리고, 실패하면 안내를 띄운다. */
  private task(work: () => Promise<void>): void {
    work().catch((e: unknown) => {
      // 잘못된 파일 같은 사용자 쪽 문제(ProfileError)는 안내만 하고, 그 밖의 것은 오류로 남긴다.
      if (e instanceof ProfileError) {
        this.showToast(e.message);
        return;
      }
      console.error(e);
      this.showToast(
        this.workspace.signedIn ? '저장하지 못했습니다. 연결 상태를 확인해 주세요.' : '저장하지 못했습니다. 브라우저 저장소를 확인해 주세요.',
      );
    });
  }

  private runProfileCommand(command: ProfileCommand): void {
    const current = this.library.current;
    switch (command) {
      case 'new':
        this.openEditor('create');
        break;
      case 'edit':
        this.openEditor('edit');
        break;
      case 'import':
        this.els.profileFile.click();
        break;
      case 'export': {
        const { fileName, json } = this.library.exportJson(current.id);
        downloadText(fileName, json);
        this.showToast(`"${fileName}" 파일로 내보냈습니다.`);
        break;
      }
      case 'delete':
        if (!this.library.canRemove) return;
        if (!window.confirm(`"${current.name}" 프로필을 삭제할까요? 되돌릴 수 없습니다.\n(필요하면 먼저 JSON 내보내기로 보관해 두세요)`)) return;
        this.task(async () => {
          await this.library.remove(current.id);
          this.applyProfile(true);
          this.showToast(`"${current.name}" 프로필을 삭제했습니다. 지금 프로필: "${this.library.current.name}"`);
        });
        break;
    }
  }

  private openEditor(mode: 'create' | 'edit', tab?: EditorTab): void {
    const data: ProfileData = mode === 'create' ? defaultProfileData('새 프로필') : this.library.current;
    this.profileEditor.open(data, {
      mode,
      tab,
      suggestColor: colorToHex(this.color),
      suggestSize: { width: this.doc.width, height: this.doc.height },
    });
  }

  /** 편집 창의 `저장`. 실패하면 예외를 던져 창에 오류를 보여 준다. */
  private async saveProfile(data: ProfileData, mode: 'create' | 'edit'): Promise<void> {
    let saved: Profile;
    try {
      saved = mode === 'create' ? await this.library.create(data) : await this.library.update(this.library.current.id, data);
    } catch (e) {
      if (e instanceof ProfileError) throw e;
      console.error(e);
      throw new Error(
        this.workspace.signedIn ? 'Firebase에 저장하지 못했습니다. 연결 상태를 확인해 주세요.' : '브라우저 저장소에 저장하지 못했습니다.',
      );
    }
    this.applyProfile(true);
    this.showToast(mode === 'create' ? `"${saved.name}" 프로필을 만들었습니다.` : `"${saved.name}" 프로필을 저장했습니다.`);
  }

  private importProfile(file: File): void {
    if (file.size > MAX_PROFILE_FILE_BYTES) {
      this.showToast('파일이 너무 큽니다(1MB까지).');
      return;
    }
    this.task(async () => {
      const profile = await this.library.importJson(await file.text());
      this.applyProfile(true);
      this.showToast(`"${profile.name}" 프로필을 가져왔습니다.`);
    });
  }

  private addCurrentColorToPalette(): void {
    const profile = this.library.current;
    const hex = colorToHex(this.color);
    if (profile.palette.colors.some((c) => c.hex === hex)) return;
    this.task(async () => {
      await this.library.update(profile.id, {
        ...profile,
        palette: { ...profile.palette, colors: [...profile.palette.colors, { hex, name: '' }] },
      });
      this.applyProfile(false);
    });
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

  /** 화면에 그림 전체가 들어가는 가장 큰 배율로 맞춘다. */
  private fitZoom(): void {
    const { clientWidth, clientHeight } = this.els.viewport;
    this.setZoomIndex(
      fitZoomIndex(this.doc.width, this.doc.height, clientWidth - FIT_MARGIN, clientHeight - FIT_MARGIN),
    );
  }

  private setResizeMode(mode: ResizeMode): void {
    this.resizeMode = mode;
    for (const [m, button] of this.modeButtons) {
      const checked = m === mode;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    }
  }

  /** 캔버스 크기를 바꾼다. 칠한 픽셀이 잘리면 먼저 묻는다. */
  private resizeCanvas(width: number, height: number): void {
    if (this.stroking) return;
    this.stopPlayback();
    const doc = this.doc;
    if (width === doc.width && height === doc.height) {
      this.updateSizeControls();
      return;
    }
    const plan = planResize(doc.width, doc.height, width, height, this.resizeMode);
    const lost = countLostPixelsInDocument(doc, plan);
    if (lost > 0 && !window.confirm(`칠한 픽셀 ${lost}개가 잘립니다. 계속할까요?`)) {
      this.updateSizeControls();
      return;
    }
    this.history.pushResize(resizeDocument(doc, plan));
    this.refresh();
  }

  /** 레이어·프레임 추가·복제·삭제·순서 바꾸기를 하고, 실제로 바뀌었으면 실행 취소 기록에 남긴다. */
  private changeStructure(change: () => boolean): void {
    if (this.stroking) return;
    this.stopPlayback();
    const before = this.doc.snapshot();
    if (!change()) return;
    this.history.pushStructure(before, this.doc.snapshot());
    this.refresh();
  }

  // ── 프레임 ──

  private selectFrame(id: number): void {
    if (this.stroking) return;
    this.stopPlayback(false);
    this.doc.setActiveFrame(id);
    this.view.render();
    this.layerPanel.render();
    this.renderFramePanel('none');
  }

  /** `,` / `.`: 이전·다음 프레임 (끝에서 멈춘다) */
  private stepFrame(delta: -1 | 1): void {
    const frames = this.doc.frames;
    const next = frames[frames.indexOf(this.doc.activeFrame) + delta];
    if (next) this.selectFrame(next.id);
  }

  private renderFramePanel(thumbs: 'all' | 'active' | 'none'): void {
    this.framePanel.render({ playing: this.playback !== null, onion: this.onionEnabled, thumbs });
  }

  /** 어니언 스킨으로 깔 앞·뒤 프레임. 꺼져 있거나 재생 중이면 없음. */
  private onionLayers(): OnionLayer[] {
    if (!this.onionEnabled || this.playback) return [];
    const { previous, next } = this.doc.onionNeighbors();
    const layers: OnionLayer[] = [];
    if (previous) layers.push({ images: this.doc.visibleImages(previous.id), ...ONION_PREVIOUS });
    if (next) layers.push({ images: this.doc.visibleImages(next.id), ...ONION_NEXT });
    return layers;
  }

  /** 현재 프레임이 속한 애니메이션을 반복 재생한다. */
  private startPlayback(): void {
    if (this.stroking || this.playback) return;
    if (this.doc.animationFrames().length < 2) {
      this.showToast(`"${this.doc.activeFrame.animation}" 애니메이션에 프레임이 하나뿐입니다. 프레임을 추가하거나 복제한 뒤 재생해 주세요.`);
      return;
    }
    this.playback = { timer: 0, startFrameId: this.doc.activeFrame.id };
    this.restartTimer();
    this.view.render();
    this.renderFramePanel('none');
  }

  private restartTimer(): void {
    if (!this.playback) return;
    window.clearInterval(this.playback.timer);
    this.playback.timer = window.setInterval(() => this.tick(), 1000 / this.doc.fps);
  }

  private tick(): void {
    if (!this.playback) return;
    const frames = this.doc.animationFrames(this.playback.startFrameId);
    if (frames.length === 0) {
      this.stopPlayback(false);
      return;
    }
    const index = frames.indexOf(this.doc.activeFrame);
    this.doc.setActiveFrame(frames[(index + 1) % frames.length]!.id);
    this.view.render();
    this.renderFramePanel('none');
  }

  /** 재생을 멈춘다. `returnToStart`면 재생을 시작한 프레임으로 돌아간다. */
  private stopPlayback(returnToStart = true): void {
    if (!this.playback) return;
    window.clearInterval(this.playback.timer);
    if (returnToStart) this.doc.setActiveFrame(this.playback.startFrameId);
    this.playback = null;
    this.view.render();
    this.layerPanel.render();
    this.renderFramePanel('none');
  }

  /**
   * 그림·레이어·프레임이 바뀐 뒤 화면 전체를 맞춘다. 크기가 달라졌으면 배율과 크기 표시도 갱신한다.
   * `thumbs`: 프레임 썸네일을 어디까지 다시 그릴지 (획 하나 뒤에는 현재 프레임만).
   */
  private refresh(thumbs: 'all' | 'active' = 'all', changed = true): void {
    if (changed) this.session.touch();
    this.aiStudio.render();
    const { width, height } = this.doc;
    const sizeChanged = width !== this.shownSize.width || height !== this.shownSize.height;
    this.shownSize = { width, height };
    if (sizeChanged) {
      this.updateSizeControls();
      this.fitZoom();
    } else {
      this.view.render();
    }
    this.layerPanel.render();
    this.renderFramePanel(thumbs);
    this.updateHistoryButtons();
  }

  private showToast(message: string): void {
    const toast = this.els.toast;
    toast.textContent = message;
    toast.hidden = false;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      toast.hidden = true;
    }, TOAST_MS);
  }

  private updateSizeControls(): void {
    const { width, height } = this.doc;
    this.els.resolution.textContent = `${width} × ${height}`;
    this.els.sizeWidth.value = String(width);
    this.els.sizeHeight.value = String(height);
    for (const [preset, button] of this.presetButtons) {
      button.setAttribute('aria-pressed', String(preset.width === width && preset.height === height));
    }
  }

  private undo(): void {
    if (this.stroking) return;
    this.stopPlayback();
    this.showUndone(this.history.undo(this.doc));
  }

  private redo(): void {
    if (this.stroking) return;
    this.stopPlayback();
    this.showUndone(this.history.redo(this.doc));
  }

  /** 되돌린 픽셀이 다른 프레임·레이어 것이면 그리로 옮겨 가서 보여 준다. */
  private showUndone(result: UndoResult | null): void {
    if (!result) return;
    const first = result.images[0];
    const place = first ? this.doc.locate(first) : null;
    if (place) {
      this.doc.setActiveFrame(place.frameId);
      this.doc.setActiveLayer(place.layerId);
    }
    this.refresh();
  }

  // ── 작품 · 자동 저장 · 계정 ──

  private newProjectInfo(): ProjectInfo {
    const now = Date.now();
    return { id: crypto.randomUUID(), name: DEFAULT_PROJECT_NAME, profileId: this.library.current.id, createdAt: now, updatedAt: now };
  }

  private createSession(info: ProjectInfo, start: SessionStart): ProjectSession {
    return new ProjectSession(this.doc, info, this.workspace, start, () => this.renderSaveStatus());
  }

  /** 작품 열기·로그인 전환은 차례로 하나씩 한다. 실패하면 안내를 띄운다. */
  private exclusive(work: () => Promise<void>): Promise<void> {
    const run = this.queue.then(async () => {
      this.busy = true;
      try {
        await work();
      } catch (e) {
        console.error(e);
        this.showToast(navigator.onLine ? '작품을 불러오거나 저장하지 못했습니다.' : '오프라인이라 할 수 없습니다. 연결된 뒤 다시 해 주세요.');
      } finally {
        this.busy = false;
      }
    });
    this.queue = run;
    return run;
  }

  private queue: Promise<void> = Promise.resolve();

  /** 처음 열 때(main.ts): 마지막으로 연 작품, 없으면 가장 최근 작품, 그것도 없으면 새 작품 */
  openStartProject(): Promise<void> {
    return this.exclusive(() => this.openStart());
  }

  private async openStart(): Promise<void> {
    const ws = this.workspace;
    const lastId = await ws.lastProjectId();
    let loaded = lastId ? await this.tryLoad(lastId) : null;
    if (!loaded) {
      const recent = (await ws.listProjects().catch(() => [])).find((item) => item.meta.id !== lastId);
      if (recent) loaded = await this.tryLoad(recent.meta.id);
    }
    if (loaded) this.applyLoaded(loaded);
    else this.startNewProject();
  }

  private async tryLoad(id: string): Promise<LoadedProject | null> {
    try {
      return await this.workspace.loadProject(id);
    } catch (e) {
      console.warn('작품을 열지 못했습니다.', id, e);
      return null;
    }
  }

  private async openProject(id: string): Promise<void> {
    await this.session.flush();
    const loaded = await this.workspace.loadProject(id);
    if (!loaded) {
      this.showToast('작품을 찾을 수 없습니다. 다른 기기에서 지웠을 수 있습니다.');
      return;
    }
    this.applyLoaded(loaded);
    this.showToast(`"${loaded.meta.name}" 작품을 열었습니다.`);
  }

  private applyLoaded(loaded: LoadedProject): void {
    const { meta } = loaded;
    this.stopPlayback(false);
    this.doc.load(meta, (layerId, frameId) => loaded.images.get(celId(layerId, frameId)));
    const { id, name, profileId, createdAt, updatedAt } = meta;
    this.replaceSession({ id, name, profileId, createdAt, updatedAt }, { kind: 'loaded', cloud: loaded.cloud });
  }

  /** 새 작품: 현재 프로필의 첫 크기 프리셋, 레이어·프레임 하나 */
  private startNewProject(): void {
    this.stopPlayback(false);
    const size = this.library.current.canvasPresets[0] ?? INITIAL_SIZE;
    this.doc.load(
      {
        width: size.width,
        height: size.height,
        fps: DEFAULT_FPS,
        layers: [{ id: 1, name: '레이어 1', visible: true }],
        frames: [{ id: 1, animation: DEFAULT_ANIMATION }],
        nextLayerId: 2,
        nextFrameId: 2,
      },
      () => undefined,
    );
    this.replaceSession(this.newProjectInfo(), { kind: 'new' });
  }

  /** 문서를 다른 작품으로 바꾼 뒤: 새 자동 저장, 작품의 프로필로 전환, 화면 전체 갱신 */
  private replaceSession(info: ProjectInfo, start: SessionStart): void {
    this.session.dispose();
    this.history.clear();
    if (this.library.profiles.some((p) => p.id === info.profileId)) {
      this.library.setCurrent(info.profileId).catch((e: unknown) => console.warn('현재 프로필을 기억하지 못했습니다.', e));
    }
    this.session = this.createSession(info, start);
    this.applyProfile(false); // 작품의 프로필이 지워졌으면 지금 프로필로 바꿔 저장한다.
    this.renderProjectName();
    this.refresh('all', false);
    this.fitZoom();
    this.renderSaveStatus();
    this.workspace.setLastProjectId(info.id).catch((e: unknown) => console.warn('마지막 작품을 기억하지 못했습니다.', e));
  }

  private runProjectCommand(command: ProjectCommand): void {
    if (this.busy) {
      this.showToast('앞의 작업을 처리하는 중입니다. 잠시 뒤에 다시 해 주세요.');
      return;
    }
    this.stopPlayback();
    switch (command) {
      case 'new':
        void this.exclusive(async () => {
          await this.session.flush();
          this.startNewProject();
          this.showToast('새 작품을 만들었습니다. 그리면 자동으로 저장됩니다.');
        });
        break;
      case 'rename': {
        const input = window.prompt('작품 이름', this.session.info.name);
        if (input === null) return;
        const name = cleanProjectName(input);
        if (name === this.session.info.name) return;
        this.session.info.name = name;
        this.session.touch();
        this.renderProjectName();
        break;
      }
      case 'delete': {
        const info = this.session.info;
        const where = this.workspace.signedIn ? '\n(Firebase와 이 브라우저에서 모두 지워집니다)' : '';
        if (!window.confirm(`"${info.name}" 작품을 삭제할까요? 되돌릴 수 없습니다.${where}`)) return;
        void this.exclusive(async () => {
          await this.session.flush();
          this.session.dispose(); // 지우는 동안 다시 저장하지 않게
          try {
            await this.workspace.deleteProject(info.id);
          } catch (e) {
            // 지우지 못했으면 그대로 이어서 편집·저장한다.
            this.session = this.createSession(info, { kind: 'adopted' });
            this.renderSaveStatus();
            throw e;
          }
          await this.openStart();
          this.showToast(`"${info.name}" 작품을 삭제했습니다.`);
        });
        break;
      }
    }
  }

  /** 로그인·로그아웃 뒤(main.ts): 그 주인의 프로필·작품으로 바꾼다. */
  switchWorkspace(next: Workspace, adopted: AdoptResult | null): Promise<void> {
    return this.exclusive(async () => {
      const current = this.session.info;
      await this.session.flush();
      this.session.dispose();
      this.workspace = next;
      this.env.settings.set('lastOwner', next.owner).catch((e: unknown) => console.warn(e));

      const moved = adopted ? await next.cache.get(current.id) : null;
      if (moved) {
        // 그리던 작품을 계정으로 옮겼으면 그대로 이어서 그린다(실행 취소 기록 유지).
        const info: ProjectInfo = { ...current, profileId: moved.meta.profileId };
        if (next.library.profiles.some((p) => p.id === info.profileId)) await next.library.setCurrent(info.profileId);
        this.session = this.createSession(info, { kind: 'adopted' });
        this.applyProfile(false);
        this.renderProjectName();
        this.renderSaveStatus();
        await next.setLastProjectId(info.id);
      } else {
        await this.openStart();
      }
      this.renderAccount();
      this.connectAi();
      next.pushPending(this.session.info.id).catch((e: unknown) => console.warn('브라우저에 쌓인 변경을 올리지 못했습니다.', e));

      if (!next.user) {
        this.showToast('로그아웃했습니다. 이제 이 브라우저에만 저장합니다.');
      } else if (adopted && adopted.projects + adopted.profiles > 0) {
        this.showToast(`로그인했습니다. 이 브라우저에서 만든 작품 ${adopted.projects}개·프로필 ${adopted.profiles}개를 계정으로 옮겼습니다.`);
      } else {
        this.showToast(`${next.user.name || '계정'}(으)로 로그인했습니다. Firebase에 자동 저장합니다.`);
      }
    });
  }

  /** 로그아웃 전에 남은 변경을 올린다. */
  flushSaves(): Promise<void> {
    return this.session.flush();
  }

  get owner(): string {
    return this.workspace.owner;
  }

  setAccountAvailability(availability: AccountAvailability): void {
    this.accountAvailability = availability;
    this.renderAccount();
  }

  /** 로그인 실패 등 안내 */
  notify(message: string): void {
    this.showToast(message);
  }

  private renderAccount(): void {
    this.accountMenu.set(this.workspace.user, this.accountAvailability);
  }

  // ── AI (3단계) ──

  private bindSideTabs(): void {
    const show = (name: string, focus: boolean) => {
      for (const tab of this.els.sideTabs) {
        const selected = tab.dataset.sideTab === name;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        if (selected && focus) tab.focus();
      }
      for (const panel of this.els.sidePanels) panel.hidden = panel.dataset.sidePanel !== name;
    };
    for (const tab of this.els.sideTabs) {
      tab.addEventListener('click', () => show(tab.dataset.sideTab!, false));
      tab.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const tabs = this.els.sideTabs;
        const next = tabs[(tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!;
        show(next.dataset.sideTab!, true);
      });
    }
  }

  /** 로그인 상태가 바뀌면 GPU 상태 구독·AI 작업 보기를 새로 한다. */
  private connectAi(): void {
    this.stopGpu?.();
    this.stopGpu = null;
    this.aiStudio.reset();
    const jobs = this.workspace.jobs;
    if (!jobs) {
      this.renderGpu(null);
      return;
    }
    this.renderGpu({ online: false, queued: 0, busy: false, model: '' }, true);
    this.stopGpu = jobs.watchGpu((status) => {
      this.renderGpu(status);
      this.aiStudio.setGpu(status);
    });
    const owner = this.workspace.owner;
    this.env.settings
      .getString(`aiJob:${owner}`)
      .then((id) => {
        if (id && this.workspace.owner === owner) this.aiStudio.resume(id);
      })
      .catch(() => undefined);
  }

  private renderGpu(status: GpuStatus | null, loading = false): void {
    const { gpuText, gpuDot } = this.els;
    const chip = gpuText.parentElement!;
    if (!status) {
      gpuText.textContent = '연구실 GPU · 로그인 필요';
      gpuDot.className = 'dot dot-idle';
      chip.title = '로그인하면 연구실 GPU의 상태를 볼 수 있습니다.';
    } else if (loading) {
      gpuText.textContent = '연구실 GPU · 확인 중';
      gpuDot.className = 'dot dot-idle';
      chip.title = '';
    } else if (status.online) {
      gpuText.textContent = `연구실 GPU 온라인 · 대기 ${status.queued}건`;
      gpuDot.className = `dot ${status.busy ? 'dot-busy' : 'dot-ok'}`;
      chip.title = `${status.model || 'FLUX.2 klein 4B'}${status.busy ? ' · 생성 중' : ' · 쉬는 중'}`;
    } else {
      gpuText.textContent = '연구실 GPU 오프라인';
      gpuDot.className = 'dot dot-warn';
      chip.title = '워커가 꺼져 있습니다. 작업을 보내 두면 켜졌을 때 처리합니다.';
    }
  }

  /** AI 후보를 현재 레이어 위 새 AI 레이어(현재 프레임)로 넣는다. 실행 취소 한 번. */
  private applyAiCandidate(image: PixelImage, jobId: string, candidate: number): void {
    if (this.stroking) return;
    if (!this.doc.canAddLayer) {
      this.showToast('레이어가 가득 찼습니다(32개). 레이어를 지운 뒤 다시 적용해 주세요.');
      return;
    }
    this.stopPlayback();
    const target = this.doc.activeLayer;
    // AI 레이어 위에 적용하면 그 AI 레이어가 합칠 곳으로 삼던 레이어에 합친다.
    const targetLayerId = target.ai?.targetLayerId ?? target.id;
    const before = this.doc.snapshot();
    const layer = this.doc.addLayer()!;
    this.doc.renameLayer(layer.id, `AI · 후보 ${candidate} · #${jobId.slice(0, 6)}`);
    layer.ai = { jobId, candidate, targetLayerId };
    // 팔레트 고정이면 혹시 모를 팔레트 밖 색도 가장 가까운 색으로(워커가 이미 맞춰 보냄).
    const placed = placeOnCanvas(image, this.doc.width, this.doc.height);
    if (this.locked) remapImage(placed, this.paletteColors); // 기록은 레이어 추가 하나로 충분하다
    this.doc.cel(layer.id, this.doc.activeFrame.id).image = placed;
    this.history.pushStructure(before, this.doc.snapshot());
    this.refresh();
    this.showToast(`후보 ${candidate}을(를) AI 레이어로 넣었습니다. 다듬은 뒤 레이어의 '확정'을 누르면 합쳐집니다.`);
  }

  /** AI 레이어를 합칠 레이어(없으면 바로 아래 레이어)에 모든 프레임에 걸쳐 합치고 지운다. 실행 취소 한 번. */
  private confirmAiLayer(id: number): void {
    if (this.stroking) return;
    const layers = this.doc.layers;
    const ai = layers.find((l) => l.id === id);
    if (!ai?.ai) return;
    this.stopPlayback();
    const index = layers.indexOf(ai);
    const target = layers.find((l) => l.id === ai.ai!.targetLayerId && l.id !== id) ?? layers[index - 1];
    if (!target) {
      // 아래에 합칠 레이어가 없으면 AI 표시만 떼어 일반 레이어로 둔다.
      delete ai.ai;
      this.layerPanel.render();
      this.session.touch();
      this.showToast('아래에 합칠 레이어가 없어 일반 레이어로 바꿨습니다.');
      return;
    }
    const changes: PixelChange[] = [];
    for (const frame of this.doc.frames) {
      const top = this.doc.image(ai.id, frame.id);
      const bottom = this.doc.image(target.id, frame.id);
      const recorder = new EditRecorder(bottom);
      for (let y = 0; y < top.height; y++) {
        for (let x = 0; x < top.width; x++) {
          const color = top.get(x, y);
          if (color >>> 24 !== 0) recorder.paint(x, y, blendOver(bottom.get(x, y), color));
        }
      }
      const edit = recorder.finish();
      if (edit) changes.push({ image: bottom, edit });
    }
    const before = this.doc.snapshot();
    this.doc.removeLayer(ai.id);
    this.doc.setActiveLayer(target.id);
    this.history.pushMerge(changes, before, this.doc.snapshot());
    this.refresh();
    this.showToast(`AI 레이어를 "${target.name}" 레이어에 합쳤습니다. Ctrl+Z로 되돌릴 수 있습니다.`);
  }

  private renderProjectName(): void {
    const { name, id } = this.session.info;
    this.projectMenu.render(name, id);
    document.title = `${name} · pixel-forge`;
  }

  private renderSaveStatus(): void {
    // 자동 저장은 만들어지는 중에도 상태를 알린다(아직 this.session에 넣기 전). 넣은 뒤 다시 그린다.
    const session = this.session as ProjectSession | undefined;
    if (!session) return;
    const { local, cloud } = session.status;
    const view = saveStatusView(local, cloud, this.env.persistent);
    this.els.saveText.textContent = view.text;
    this.els.saveDot.className = `dot dot-${view.tone}`;
    this.els.saveText.parentElement!.title = view.hint;
  }

  private bindSaving(): void {
    // 아직 저장하지 않은 변경이 있으면 페이지를 떠나기 전에 묻는다.
    window.addEventListener('beforeunload', (e) => {
      if (!this.session.unsaved) return;
      e.preventDefault();
      e.returnValue = '';
    });
    // 탭을 숨기거나 닫을 때는 기다리지 않고 바로 저장해 본다.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.session.flush();
    });
    window.addEventListener('online', () => {
      this.session.retry();
      this.workspace.pushPending(this.session.info.id).catch((e: unknown) => console.warn(e));
      this.renderSaveStatus();
    });
    window.addEventListener('offline', () => this.renderSaveStatus());
  }

  private updateHistoryButtons(): void {
    this.els.undo.disabled = !this.history.canUndo;
    this.els.redo.disabled = !this.history.canRedo;
  }
}

export type SaveTone = 'ok' | 'idle' | 'busy' | 'warn' | 'error';

/** 저장 칩에 보여 줄 문구·색·설명 */
export function saveStatusView(
  local: SaveState,
  cloud: SaveState | null,
  persistent: boolean,
): { text: string; tone: SaveTone; hint: string } {
  if (local.kind === 'error') {
    return { text: '저장 실패', tone: 'error', hint: `브라우저 저장소에 저장하지 못했습니다: ${local.message}` };
  }
  const localBusy = local.kind === 'pending' || local.kind === 'saving';
  if (!cloud) {
    if (!persistent) {
      return { text: '저장 안 됨 · 로그인 필요', tone: 'warn', hint: '이 브라우저는 저장소를 쓸 수 없습니다. 로그인하면 Firebase에 저장됩니다.' };
    }
    if (localBusy) return { text: '저장 중…', tone: 'busy', hint: '이 브라우저에 저장하는 중입니다.' };
    return { text: '이 브라우저에 저장됨', tone: 'idle', hint: '로그인하면 Firebase에 자동 저장되어 다른 PC에서도 열 수 있습니다.' };
  }
  const kept = '이 브라우저에는 저장되어 있습니다.';
  switch (cloud.kind) {
    case 'saved':
      return localBusy
        ? { text: '저장 중…', tone: 'busy', hint: '저장하는 중입니다.' }
        : { text: 'Firebase 자동 저장됨', tone: 'ok', hint: '모든 변경을 Firebase에 저장했습니다.' };
    case 'pending':
    case 'saving':
      return { text: '저장 중…', tone: 'busy', hint: '바뀐 그림을 몇 초마다 묶어 Firebase에 올립니다.' };
    case 'slow':
      return { text: '연결 확인 중', tone: 'warn', hint: `Firebase 응답이 늦습니다. ${kept}` };
    case 'offline':
      return { text: '오프라인 · 브라우저에 보관', tone: 'warn', hint: `연결되면 Firebase에 올립니다. ${kept}` };
    case 'quota':
      return {
        text: '무료 한도 초과 · 브라우저에 보관',
        tone: 'warn',
        hint: `오늘 Firestore 무료 한도를 넘었습니다. 한도가 다시 채워지면(한국 시간 오후 4~5시) 올립니다. ${kept}`,
      };
    case 'denied':
      return {
        text: 'Firebase 권한 없음',
        tone: 'error',
        hint: `Firestore 보안 규칙에 막혔습니다. 콘솔에 firestore.rules가 게시되었는지 확인해 주세요. ${kept}`,
      };
    case 'error':
      return { text: '저장 실패 · 다시 시도 중', tone: 'error', hint: `${cloud.message} · ${kept}` };
  }
}

import { decodePng } from '../core/png';
import type { PixelImage } from '../core/pixelImage';
import {
  MAX_CANDIDATES,
  MAX_PROMPT_LENGTH,
  type GpuStatus,
  type JobService,
  type JobSnapshot,
  type JobStage,
} from '../storage/jobs';
import { PRESETS, STYLE_PRESETS, SUBJECT_KINDS, hasPhrase, togglePhrase, type PresetGroup, type SubjectKind } from './promptPresets';

/** 지금 작업 공간·작품에서 읽는 값 */
export interface AiStudioContext {
  jobs: JobService | null;
  width: number;
  height: number;
  profileId: string;
  paletteCount: number;
  locked: boolean;
}

export interface AiStudioActions {
  context(): AiStudioContext;
  /** 후보를 새 AI 레이어로 넣는다. */
  apply(image: PixelImage, jobId: string, candidate: number): void;
  notify(message: string): void;
  /** 진행 중인 작업 ID를 기억한다(새로고침해도 이어서 보려고). null이면 잊는다. */
  rememberJob(id: string | null): void;
}

const MODES = [
  { id: 'text', label: '텍스트 생성', hint: '글로 설명하면 도트 그림 후보를 만듭니다.', ready: true },
  { id: 'edit', label: '참조 편집', hint: '', ready: false },
  { id: 'photo', label: '사진 변환', hint: '', ready: false },
  { id: 'icon', label: '아이콘', hint: '', ready: false },
] as const;

const STAGE_TEXT: Record<JobStage, string> = {
  expanding: '프롬프트 보강 중',
  generating: '생성 중',
  cleaning: '픽셀 정리 중',
  uploading: '결과 올리는 중',
};

const CANDIDATE_BOX = 128;

/**
 * 오른쪽 `AI 스튜디오` 패널 (3단계: 텍스트 생성 모드).
 * 생성하기를 누르면 Firestore에 작업을 만들고, 연구실 GPU 워커가 끝낸 결과(후보 PNG)를 받아 보여 준다.
 */
export class AiStudio {
  private readonly root: HTMLElement;
  private readonly actions: AiStudioActions;
  private readonly els: {
    login: HTMLElement;
    form: HTMLElement;
    prompt: HTMLTextAreaElement;
    expand: HTMLInputElement;
    expanded: HTMLElement;
    size: HTMLElement;
    palette: HTMLElement;
    count: HTMLSelectElement;
    generate: HTMLButtonElement;
    status: HTMLElement;
    statusText: HTMLElement;
    cancel: HTMLButtonElement;
    results: HTMLElement;
    resultActions: HTMLElement;
    apply: HTMLButtonElement;
    again: HTMLButtonElement;
    kinds: HTMLButtonElement[];
    kindHint: HTMLElement;
    presets: HTMLElement;
  };
  /** 그릴 대상 (인물·사물·배경) */
  private kind: SubjectKind = 'character';
  private gpu: GpuStatus | null = null;
  private job: JobSnapshot | null = null;
  private stopWatch: (() => void) | null = null;
  private candidates: PixelImage[] = [];
  private selected = 0;
  private submitting = false;
  /** 결과를 읽어 온 작업 (같은 작업 결과를 두 번 읽지 않게) */
  private loadedJobId = '';

  constructor(root: HTMLElement, actions: AiStudioActions) {
    this.root = root;
    this.actions = actions;
    root.classList.add('ai-studio');
    root.innerHTML = `
      <div class="ai-modes" role="radiogroup" aria-label="AI 모드">
        ${MODES.map(
          (m) =>
            `<button type="button" class="segment" role="radio" aria-checked="${m.id === 'text'}" ${m.ready ? '' : 'disabled title="4단계에서 추가됩니다"'}>${m.label}</button>`,
        ).join('')}
      </div>
      <p class="muted ai-hint">${MODES[0].hint}</p>
      <p class="ai-note" data-ai-login hidden>로그인하면 연구실 GPU로 생성할 수 있습니다. 오른쪽 위 <b>로그인</b>을 눌러 주세요.</p>
      <div class="ai-form" data-ai-form>
        <div class="field">
          <span class="field-label" id="ai-kind-label">무엇을 그리나요?</span>
          <div class="segmented ai-kinds" role="radiogroup" aria-labelledby="ai-kind-label">
            ${SUBJECT_KINDS.map((k) => `<button type="button" class="segment" role="radio" data-ai-kind="${k.id}" title="${k.hint}">${k.label}</button>`).join('')}
          </div>
          <span class="muted ai-kind-hint" data-ai-kind-hint></span>
        </div>
        <label class="field">
          <span class="field-label">무엇을 그릴까요?</span>
          <textarea class="text-input" rows="3" maxlength="${MAX_PROMPT_LENGTH}" data-ai-prompt></textarea>
        </label>
        <details class="ai-presets-box">
          <summary>프롬프트 옵션 <span class="muted">누르면 붙고, 다시 누르면 빠집니다</span></summary>
          <div class="ai-presets" data-ai-presets></div>
        </details>
        <label class="check"><input type="checkbox" data-ai-expand checked /> 프롬프트 보강 · 프로필 설정 반영</label>
        <div class="ai-expanded mono" data-ai-expanded aria-live="polite"></div>
        <div class="ai-cards">
          <div class="ai-card"><span class="muted">출력 크기</span><b class="mono" data-ai-size></b></div>
          <div class="ai-card"><span class="muted">팔레트</span><b data-ai-palette></b></div>
          <label class="ai-card"><span class="muted">후보 수</span>
            <select class="ai-select" data-ai-count>
              ${Array.from({ length: MAX_CANDIDATES }, (_, i) => `<option value="${i + 1}" ${i + 1 === MAX_CANDIDATES ? 'selected' : ''}>${i + 1}장</option>`).join('')}
            </select>
          </label>
          <div class="ai-card"><span class="muted">실행</span><b>연구실 GPU · FLUX.2 klein 4B</b></div>
        </div>
        <button type="button" class="btn btn-primary ai-generate" data-ai-generate title="Ctrl+Enter">생성하기 <span class="kbd">Ctrl+Enter</span></button>
      </div>
      <div class="ai-status" data-ai-status hidden>
        <span role="status" data-ai-status-text></span>
        <button type="button" class="btn btn-small" data-ai-cancel hidden>취소</button>
      </div>
      <div class="ai-results" data-ai-results role="listbox" aria-label="후보"></div>
      <div class="ai-result-actions" data-ai-result-actions hidden>
        <button type="button" class="btn btn-primary" data-ai-apply></button>
        <button type="button" class="btn" data-ai-again title="같은 요청을 다른 시드로 다시 생성">다시</button>
        <p class="muted">적용하면 현재 레이어 위에 AI 레이어로 들어갑니다. 손으로 다듬은 뒤 레이어 목록의 <b>확정</b>을 누르면 아래 레이어에 합쳐집니다.</p>
      </div>
    `;
    const q = <T extends Element>(sel: string) => root.querySelector<T>(sel)!;
    this.els = {
      login: q('[data-ai-login]'),
      form: q('[data-ai-form]'),
      prompt: q('[data-ai-prompt]'),
      expand: q('[data-ai-expand]'),
      expanded: q('[data-ai-expanded]'),
      size: q('[data-ai-size]'),
      palette: q('[data-ai-palette]'),
      count: q('[data-ai-count]'),
      generate: q('[data-ai-generate]'),
      status: q('[data-ai-status]'),
      statusText: q('[data-ai-status-text]'),
      cancel: q('[data-ai-cancel]'),
      results: q('[data-ai-results]'),
      resultActions: q('[data-ai-result-actions]'),
      apply: q('[data-ai-apply]'),
      again: q('[data-ai-again]'),
      kinds: [...root.querySelectorAll<HTMLButtonElement>('[data-ai-kind]')],
      kindHint: q('[data-ai-kind-hint]'),
      presets: q('[data-ai-presets]'),
    };
    for (const button of this.els.kinds) {
      button.addEventListener('click', () => this.setKind(button.dataset.aiKind as SubjectKind));
    }
    this.els.kinds[0]!.parentElement!.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const ids = SUBJECT_KINDS.map((k) => k.id);
      const next = ids[(ids.indexOf(this.kind) + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length]!;
      this.setKind(next);
      this.els.kinds.find((b) => b.dataset.aiKind === next)?.focus();
    });
    this.setKind(this.kind);
    this.els.generate.addEventListener('click', () => void this.submit(this.els.prompt.value, this.els.expand.checked, Number(this.els.count.value)));
    this.els.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.els.generate.click();
      }
    });
    this.els.prompt.addEventListener('input', () => {
      this.renderForm();
      this.syncPresets();
    });
    this.els.cancel.addEventListener('click', () => void this.cancel());
    this.els.apply.addEventListener('click', () => {
      const image = this.candidates[this.selected];
      if (image && this.job) this.actions.apply(image, this.job.id, this.selected + 1);
    });
    this.els.again.addEventListener('click', () => {
      const job = this.job;
      if (job) void this.submit(job.prompt, this.els.expand.checked, job.count || Number(this.els.count.value), job.kind);
    });
    this.renderExpanded();
    this.render();
  }

  /** 그릴 대상을 바꾸면 안내·예시·옵션 버튼도 바뀐다. */
  private setKind(kind: SubjectKind): void {
    this.kind = kind;
    const info = SUBJECT_KINDS.find((k) => k.id === kind)!;
    for (const button of this.els.kinds) {
      const checked = button.dataset.aiKind === kind;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    }
    this.els.kindHint.textContent = info.hint;
    this.els.prompt.placeholder = info.placeholder;
    this.renderPresets();
  }

  private renderPresets(): void {
    const groups: PresetGroup[] = [...PRESETS[this.kind], STYLE_PRESETS];
    this.els.presets.replaceChildren(
      ...groups.map((group) => {
        const row = document.createElement('div');
        row.className = 'ai-preset-group';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', group.label);
        const label = document.createElement('span');
        label.className = 'ai-preset-label';
        label.textContent = group.label;
        row.append(label);
        for (const phrase of group.options) {
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'ai-chip';
          chip.textContent = phrase;
          chip.dataset.phrase = phrase;
          chip.addEventListener('click', () => {
            this.els.prompt.value = togglePhrase(this.els.prompt.value, phrase).slice(0, MAX_PROMPT_LENGTH);
            this.syncPresets();
            this.renderForm();
          });
          row.append(chip);
        }
        return row;
      }),
    );
    this.syncPresets();
  }

  /** 프롬프트에 들어 있는 문구의 버튼을 눌린 상태로 */
  private syncPresets(): void {
    const prompt = this.els.prompt.value;
    for (const chip of this.els.presets.querySelectorAll<HTMLButtonElement>('.ai-chip')) {
      chip.setAttribute('aria-pressed', String(hasPhrase(prompt, chip.dataset.phrase!)));
    }
  }

  /** 작품·프로필·로그인 상태가 바뀌었을 때 */
  render(): void {
    const ctx = this.actions.context();
    const signedIn = ctx.jobs !== null;
    this.els.login.hidden = signedIn;
    this.els.size.textContent = `${ctx.width} × ${ctx.height}`;
    this.els.palette.textContent = ctx.paletteCount > 0 ? `${ctx.paletteCount}색 · ${ctx.locked ? '고정' : '자유'}` : '없음';
    this.renderForm();
  }

  setGpu(status: GpuStatus | null): void {
    this.gpu = status;
    this.renderStatus();
  }

  /** 로그아웃·계정 전환: 진행 중인 작업 보기를 멈추고 비운다. */
  reset(): void {
    this.stopWatch?.();
    this.stopWatch = null;
    this.job = null;
    this.candidates = [];
    this.loadedJobId = '';
    this.renderExpanded();
    this.renderStatus();
    this.renderResults();
    this.render();
  }

  /** 새로고침 전에 보던 작업을 다시 지켜본다. */
  resume(id: string): void {
    if (this.actions.context().jobs) this.watch(id);
  }

  private get pending(): boolean {
    return this.submitting || this.job?.status === 'queued' || this.job?.status === 'running';
  }

  private renderForm(): void {
    const signedIn = this.actions.context().jobs !== null;
    const empty = this.els.prompt.value.trim() === '';
    this.els.generate.disabled = !signedIn || empty || this.pending;
    this.els.generate.title = !signedIn ? '로그인이 필요합니다' : empty ? '무엇을 그릴지 먼저 적어 주세요' : this.pending ? '앞의 작업이 끝나면 다시 할 수 있습니다' : 'Ctrl+Enter';
  }

  private renderExpanded(): void {
    const text = this.job?.promptExpanded;
    this.els.expanded.textContent = text ?? '생성하면 실제로 모델에 들어간 영어 프롬프트가 여기에 보입니다.';
    this.els.expanded.classList.toggle('is-empty', !text);
  }

  private async submit(prompt: string, expand: boolean, count: number, kind: SubjectKind = this.kind): Promise<void> {
    const ctx = this.actions.context();
    const text = prompt.trim().slice(0, MAX_PROMPT_LENGTH);
    if (!ctx.jobs || text === '' || this.pending) return;
    this.submitting = true;
    this.renderForm();
    try {
      const id = await ctx.jobs.submit({
        kind,
        prompt: text,
        expand,
        width: ctx.width,
        height: ctx.height,
        count: Math.min(MAX_CANDIDATES, Math.max(1, count)),
        profileId: ctx.profileId,
        seed: Math.floor(Math.random() * 2 ** 31),
      });
      this.watch(id);
    } catch (e) {
      console.error(e);
      this.actions.notify(
        (e as { code?: unknown }).code === 'permission-denied'
          ? '작업을 만들 권한이 없습니다. Firestore 보안 규칙(firestore.rules)을 새로 게시했는지 확인해 주세요.'
          : '작업을 보내지 못했습니다. 연결 상태를 확인해 주세요.',
      );
    } finally {
      this.submitting = false;
      this.renderForm();
    }
  }

  private watch(id: string): void {
    const jobs = this.actions.context().jobs;
    if (!jobs) return;
    this.stopWatch?.();
    this.job = null;
    this.candidates = [];
    this.loadedJobId = '';
    this.renderResults();
    this.actions.rememberJob(id);
    this.stopWatch = jobs.watch(
      id,
      (job) => {
        if (!job) {
          // 취소했거나 지워진 작업
          this.job = null;
          this.actions.rememberJob(null);
        } else {
          this.job = job;
          if (job.status === 'done' && this.loadedJobId !== job.id) void this.loadResults(job);
          if (job.status === 'done' || job.status === 'error') this.actions.rememberJob(null);
        }
        this.renderExpanded();
        this.renderStatus();
        this.renderForm();
      },
      (e) => {
        console.error('작업을 지켜보지 못했습니다.', e);
        this.actions.rememberJob(null);
        this.job = null;
        this.renderStatus();
        this.renderForm();
      },
    );
    this.renderStatus();
  }

  private async cancel(): Promise<void> {
    const job = this.job;
    const jobs = this.actions.context().jobs;
    if (!job || !jobs || job.status !== 'queued') return;
    try {
      await jobs.cancel(job.id);
      this.actions.notify('작업을 취소했습니다.');
    } catch (e) {
      console.warn(e);
      this.actions.notify('취소하지 못했습니다. 이미 시작된 작업일 수 있습니다.');
    }
  }

  private async loadResults(job: JobSnapshot): Promise<void> {
    const jobs = this.actions.context().jobs;
    if (!jobs) return;
    this.loadedJobId = job.id;
    try {
      const pngs = await jobs.results(job.resultPaths);
      const images = await Promise.all(pngs.map((png) => decodePng(png)));
      if (this.job?.id !== job.id) return;
      this.candidates = images;
      this.selected = 0;
    } catch (e) {
      console.error(e);
      this.actions.notify('결과 그림을 읽지 못했습니다.');
    }
    this.renderResults();
    this.renderStatus();
  }

  private renderStatus(): void {
    const job = this.job;
    const { status, statusText, cancel } = this.els;
    if (!job && !this.submitting) {
      status.hidden = true;
      return;
    }
    status.hidden = false;
    const tag = job ? `작업 #${job.id.slice(0, 6)}` : '작업';
    let text: string;
    let tone = 'busy';
    if (!job) {
      text = `${tag} · 보내는 중…`;
    } else if (job.status === 'queued') {
      const gpu = this.gpu;
      text = !gpu?.online
        ? `${tag} · 대기 중 · 연구실 GPU가 꺼져 있어 켜지면 시작합니다`
        : `${tag} · 대기 중${gpu.queued > 1 ? ` (대기열 ${gpu.queued}건)` : ''}`;
    } else if (job.status === 'running') {
      text = `${tag} · ${job.stage ? STAGE_TEXT[job.stage] : '처리 중'}…`;
    } else if (job.status === 'done') {
      tone = 'ok';
      const ctx = this.actions.context();
      const palette = ctx.paletteCount > 0 ? (ctx.locked ? ' · 팔레트 고정 적용됨' : ' · 프로필 팔레트 적용됨') : '';
      text = `${tag} · 완료 · 픽셀 정리${palette}`;
      if (this.candidates.length === 0 && this.loadedJobId === job.id) text = `${tag} · 완료 · 결과 읽는 중…`;
    } else {
      tone = 'error';
      text = `${tag} · 실패: ${job.error ?? '알 수 없는 오류'}`;
    }
    statusText.textContent = text;
    status.dataset.tone = tone;
    cancel.hidden = job?.status !== 'queued';
  }

  private renderResults(): void {
    const { results, resultActions } = this.els;
    const images = this.candidates;
    results.replaceChildren(
      ...images.map((image, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ai-candidate';
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(i === this.selected));
        b.setAttribute('aria-label', `후보 ${i + 1}`);
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const zoom = Math.max(1, Math.floor(CANDIDATE_BOX / Math.max(image.width, image.height)));
        canvas.style.width = `${image.width * zoom}px`;
        canvas.style.height = `${image.height * zoom}px`;
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
        const label = document.createElement('span');
        label.className = 'ai-candidate-label mono';
        label.textContent = String(i + 1);
        b.append(canvas, label);
        b.addEventListener('click', () => {
          this.selected = i;
          this.renderResults();
        });
        b.addEventListener('dblclick', () => this.els.apply.click());
        return b;
      }),
    );
    resultActions.hidden = images.length === 0;
    this.els.apply.textContent = `후보 ${this.selected + 1} 적용`;
  }

  /** 다른 곳에 초점이 있어도 패널의 생성하기를 누른다 (패널이 보일 때 Ctrl+Enter). */
  generateShortcut(): void {
    if (!this.els.generate.disabled && this.root.offsetParent !== null) this.els.generate.click();
  }
}

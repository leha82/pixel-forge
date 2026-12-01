import type { PixelDocument } from '../core/document';
import { EXPORT_SCALES, buildSheet, createZip, formatFrameName, safeFileName, scaleImage } from '../core/export';
import type { PixelImage } from '../core/pixelImage';
import type { Profile } from '../core/profile';
import { downloadBlob } from './download';

type ExportKind = 'sheet-zip' | 'sheet-png' | 'frame-png';
type ExportRange = 'all' | 'animation';

const KINDS: ReadonlyArray<{ kind: ExportKind; label: string; hint: string }> = [
  { kind: 'sheet-zip', label: '스프라이트 시트 + JSON (.zip)', hint: '게임에 바로 넣는 묶음: 시트 PNG와 프레임 위치·이름 JSON' },
  { kind: 'sheet-png', label: '시트 PNG만', hint: '프레임을 한 장에 늘어놓은 그림' },
  { kind: 'frame-png', label: '현재 프레임 PNG', hint: '지금 보고 있는 프레임 한 장' },
];

const PREVIEW_MAX = { width: 560, height: 220 };

/** 그림을 PNG 파일 내용으로 바꾼다. */
async function toPng(image: PixelImage): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG를 만들지 못했습니다.'))), 'image/png'),
  );
}

export interface ExportDialogCallbacks {
  done(message: string): void;
}

/** 상단 바 `내보내기`: PNG·스프라이트 시트·JSON. 시트 규격은 현재 프로필의 내보내기 규격을 따른다. */
export class ExportDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly callbacks: ExportDialogCallbacks;
  private doc!: PixelDocument;
  private profile!: Profile;
  private kind: ExportKind = 'sheet-zip';
  private range: ExportRange = 'all';
  private scale = 1;
  private baseName = '새 작품';
  private busy = false;

  constructor(host: HTMLElement, callbacks: ExportDialogCallbacks) {
    this.callbacks = callbacks;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'dialog export-dialog';
    this.dialog.setAttribute('aria-labelledby', 'export-title');
    host.append(this.dialog);
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(doc: PixelDocument, profile: Profile): void {
    this.doc = doc;
    this.profile = profile;
    this.render();
    this.dialog.showModal();
    this.dialog.querySelector<HTMLElement>('input[name="export-kind"]:checked')?.focus();
  }

  private get frames() {
    return this.range === 'all' ? this.doc.frames : this.doc.animationFrames();
  }

  private render(): void {
    const doc = this.doc;
    const spec = this.profile.export;
    const animation = doc.activeFrame.animation;
    this.dialog.innerHTML = `
      <form method="dialog" class="dialog-body" novalidate>
        <header class="dialog-head">
          <h2 id="export-title">내보내기</h2>
          <p class="muted">프로필 "${escapeHtml(this.profile.name)}"의 규격: ${spec.sheetColumns}열 · 간격 ${spec.framePadding}px · 이름 <span class="mono">${escapeHtml(spec.frameNamePattern)}</span> · ${escapeHtml(spec.jsonFormat)} <span class="muted">(프로필 편집 → 내보내기 탭에서 바꿉니다)</span></p>
        </header>
        <div class="dialog-panel">
          <fieldset class="choice-group">
            <legend class="field-label">내보낼 것</legend>
            ${KINDS.map(
              ({ kind, label, hint }) => `
              <label class="choice">
                <input type="radio" name="export-kind" value="${kind}" ${kind === this.kind ? 'checked' : ''} />
                <span><b>${label}</b><span class="muted">${hint}</span></span>
              </label>`,
            ).join('')}
          </fieldset>
          <fieldset class="choice-group inline" data-range ${this.kind === 'frame-png' ? 'disabled' : ''}>
            <legend class="field-label">범위</legend>
            <label class="choice"><input type="radio" name="export-range" value="all" ${this.range === 'all' ? 'checked' : ''} /> 모든 프레임 (${doc.frames.length})</label>
            <label class="choice"><input type="radio" name="export-range" value="animation" ${this.range === 'animation' ? 'checked' : ''} /> 현재 애니메이션 "${escapeHtml(animation)}" (${doc.animationFrames().length})</label>
          </fieldset>
          <div class="field-row">
            <label class="field">
              <span class="field-label">배율</span>
              <select class="text-input" data-scale>
                ${EXPORT_SCALES.map((s) => `<option value="${s}" ${s === this.scale ? 'selected' : ''}>${s}배 (${doc.width * s}×${doc.height * s})</option>`).join('')}
              </select>
            </label>
            <label class="field grow">
              <span class="field-label">파일 이름</span>
              <input type="text" class="text-input" maxlength="80" data-base-name />
            </label>
          </div>
          <div class="export-preview">
            <canvas data-preview aria-label="내보낼 그림 미리보기"></canvas>
          </div>
          <p class="muted mono" data-summary aria-live="polite"></p>
          <p class="form-error" role="alert" data-error hidden></p>
        </div>
        <footer class="dialog-foot">
          <button type="button" class="btn" data-cancel>취소</button>
          <button type="submit" class="btn btn-primary" data-submit>내보내기</button>
        </footer>
      </form>
    `;
    const q = <T extends Element>(sel: string) => this.dialog.querySelector<T>(sel)!;
    const baseName = q<HTMLInputElement>('[data-base-name]');
    baseName.value = this.baseName;
    baseName.addEventListener('input', () => {
      this.baseName = baseName.value;
      this.updatePreview();
    });
    for (const radio of this.dialog.querySelectorAll<HTMLInputElement>('input[name="export-kind"]')) {
      radio.addEventListener('change', () => {
        this.kind = radio.value as ExportKind;
        q<HTMLFieldSetElement>('[data-range]').disabled = this.kind === 'frame-png';
        this.updatePreview();
      });
    }
    for (const radio of this.dialog.querySelectorAll<HTMLInputElement>('input[name="export-range"]')) {
      radio.addEventListener('change', () => {
        this.range = radio.value as ExportRange;
        this.updatePreview();
      });
    }
    q<HTMLSelectElement>('[data-scale]').addEventListener('change', (e) => {
      this.scale = Number((e.target as HTMLSelectElement).value);
      this.updatePreview();
    });
    q('[data-cancel]').addEventListener('click', () => this.dialog.close());
    q<HTMLFormElement>('form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.export();
    });
    this.updatePreview();
  }

  /** 지금 고른 내용으로 만들 그림과 파일 이름 */
  private plan(): { image: PixelImage; fileName: string; json?: string; jsonName?: string; summary: string } {
    const doc = this.doc;
    const base = safeFileName(this.baseName);
    const spec = this.profile.export;
    if (this.kind === 'frame-png') {
      const frame = doc.activeFrame;
      const name = formatFrameName(spec.frameNamePattern, frame.animation, doc.frameNumber(frame), doc.frames.indexOf(frame));
      const image = scaleImage(doc.composite(), this.scale);
      return { image, fileName: `${base}_${safeFileName(name, 'frame')}.png`, summary: `${doc.frameLabel(frame)} · ${image.width}×${image.height}px` };
    }
    const { image, meta } = buildSheet(doc, { frames: this.frames, scale: this.scale, spec, imageName: `${base}.png` });
    const rows = Math.ceil(meta.frames.length / Math.min(spec.sheetColumns, meta.frames.length));
    const summary = `프레임 ${meta.frames.length}개 · ${Math.min(spec.sheetColumns, meta.frames.length)}열 × ${rows}행 · ${image.width}×${image.height}px`;
    if (this.kind === 'sheet-png') return { image, fileName: `${base}.png`, summary };
    return {
      image,
      fileName: `${base}.zip`,
      json: `${JSON.stringify(meta, null, 2)}\n`,
      jsonName: `${base}.json`,
      summary: `${summary} · ${base}.zip 안에 ${base}.png, ${base}.json`,
    };
  }

  private updatePreview(): void {
    const { image, summary } = this.plan();
    const canvas = this.dialog.querySelector<HTMLCanvasElement>('[data-preview]')!;
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')!.putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
    // 미리보기 칸에 맞추되, 키울 때는 정수 배율로만.
    const fit = Math.min(PREVIEW_MAX.width / image.width, PREVIEW_MAX.height / image.height);
    const scale = fit >= 1 ? Math.floor(fit) : fit;
    canvas.style.width = `${image.width * scale}px`;
    canvas.style.height = `${image.height * scale}px`;
    this.dialog.querySelector('[data-summary]')!.textContent = summary;
  }

  private async export(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const error = this.dialog.querySelector<HTMLElement>('[data-error]')!;
    error.hidden = true;
    try {
      const { image, fileName, json, jsonName } = this.plan();
      const png = await toPng(image);
      if (json && jsonName) {
        const pngName = fileName.replace(/\.zip$/, '.png');
        const zip = createZip([
          { name: pngName, data: new Uint8Array(await png.arrayBuffer()) },
          { name: jsonName, data: new TextEncoder().encode(json) },
        ]);
        downloadBlob(fileName, new Blob([zip], { type: 'application/zip' }));
      } else {
        downloadBlob(fileName, png);
      }
      this.dialog.close();
      this.callbacks.done(`"${fileName}" 파일로 내보냈습니다.`);
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : '내보내지 못했습니다.';
      error.hidden = false;
    } finally {
      this.busy = false;
    }
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

import type { PixelImage } from '../core/pixelImage';
import { encodePng } from '../core/png';
import type { CelRef, ProjectMeta } from '../core/project';

/** 그림 하나를 저장할 내용 */
export interface CelWrite {
  id: string;
  png: Uint8Array;
}

/** 저장 상태 (상단 바 저장 칩에 보여 준다) */
export type SaveState =
  | { kind: 'saved' }
  | { kind: 'pending' }
  | { kind: 'saving' }
  /** 저장이 오래 걸림 (연결이 느리거나 끊김) */
  | { kind: 'slow' }
  | { kind: 'offline' }
  /** 무료 한도를 넘음 */
  | { kind: 'quota' }
  /** 보안 규칙에 막힘 */
  | { kind: 'denied' }
  | { kind: 'error'; message: string };

export interface FailureInfo {
  state: SaveState;
  /** 다시 시도할 때까지 기다릴 시간. null이면 다음 변경이나 `retry()` 때까지 기다린다. */
  retryMs: number | null;
}

/** 저장할 곳 (브라우저 IndexedDB, Firestore) */
export interface SaveTarget {
  /** 작품 정보와 바뀐 그림을 쓰고, 지울 그림(`removes`)을 지운다. */
  write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[]): Promise<void>;
  /** 지금 쓸 수 있는지 (예: 오프라인이면 false) */
  available?(): boolean;
  /** 실패를 상태와 재시도 시간으로 바꾼다. 없으면 오류로 보이고 30초 뒤 다시 한다. */
  classify?(error: unknown): FailureInfo;
}

/** 지금 편집 중인 작품 */
export interface SaveSource {
  meta(): ProjectMeta;
  cels(): CelRef[];
}

export interface AutoSaveOptions {
  /** 마지막 변경 뒤 이만큼 조용하면 저장한다(ms). */
  delayMs: number;
  /** 계속 그려도 첫 변경 뒤 이만큼 지나면 저장한다(ms). */
  maxDelayMs: number;
  /** 저장이 이보다 오래 걸리면 'slow'로 알린다(ms). */
  slowMs?: number;
}

interface StoredCel {
  /** 저장한 그림 (원격에만 있고 아직 모르는 것은 null) */
  image: PixelImage | null;
  version: number;
  /** 빈 그림이라 저장소에 없음 */
  empty: boolean;
}

interface Plan {
  meta: ProjectMeta;
  metaJson: string;
  puts: Array<{ id: string; image: PixelImage; version: number }>;
  removes: string[];
  /** 빈 그림이라 쓸 것은 없지만 기억해 둘 것 */
  empties: Array<{ id: string; image: PixelImage; version: number }>;
  currentIds: Set<string>;
}

/**
 * 저장소에 무엇이 들어 있는지 기억해서, 바뀐 그림만 골라 쓴다.
 * 그림이 바뀌었는지는 그림 객체(크기를 바꾸면 새 객체)와 `version`(픽셀을 바꾼 횟수)으로 안다.
 */
export class CelTracker {
  private stored = new Map<string, StoredCel>();
  private metaJson = '';

  /** 저장소에 지금 이 상태가 그대로 들어 있다고 기억한다(불러온 직후). `orphanIds`는 저장소에만 있는 그림. */
  baseline(meta: ProjectMeta, cels: readonly CelRef[], orphanIds: Iterable<string> = []): void {
    this.stored.clear();
    for (const id of orphanIds) this.stored.set(id, { image: null, version: -1, empty: false });
    for (const { id, image } of cels) this.stored.set(id, { image, version: image.version, empty: image.isEmpty() });
    this.metaJson = JSON.stringify(meta);
  }

  /** 저장소 내용을 모른다고 보고 다음에 모두 쓴다. `remoteIds`는 저장소에 있는 그림(안 쓰이면 지운다). */
  forget(remoteIds: Iterable<string> = []): void {
    this.stored.clear();
    for (const id of remoteIds) this.stored.set(id, { image: null, version: -1, empty: false });
    this.metaJson = '';
  }

  plan(meta: ProjectMeta, cels: readonly CelRef[]): Plan | null {
    const puts: Plan['puts'] = [];
    const removes: string[] = [];
    const empties: Plan['empties'] = [];
    const currentIds = new Set<string>();
    for (const { id, image } of cels) {
      currentIds.add(id);
      const prev = this.stored.get(id);
      const version = image.version;
      if (prev && prev.image === image && prev.version === version) continue;
      if (!image.isEmpty()) {
        puts.push({ id, image, version });
      } else {
        // 빈 그림은 저장하지 않는다. 저장소에 있던 것이면 지운다.
        if (prev && !prev.empty) removes.push(id);
        empties.push({ id, image, version });
      }
    }
    for (const [id, prev] of this.stored) {
      if (!currentIds.has(id) && !prev.empty) removes.push(id);
    }
    const metaJson = JSON.stringify(meta);
    if (puts.length === 0 && removes.length === 0 && metaJson === this.metaJson) {
      // 쓸 것은 없어도 빈 그림은 기억해서 다음에 다시 보지 않는다.
      for (const e of empties) this.stored.set(e.id, { image: e.image, version: e.version, empty: true });
      return null;
    }
    return { meta, metaJson, puts, removes, empties, currentIds };
  }

  commit(plan: Plan): void {
    for (const p of plan.puts) this.stored.set(p.id, { image: p.image, version: p.version, empty: false });
    for (const e of plan.empties) this.stored.set(e.id, { image: e.image, version: e.version, empty: true });
    // 지금 없는 칸(지운 레이어·프레임)의 그림은 잊는다. 지금 있는 칸은 위에서 빈 그림으로 기억했다.
    for (const id of plan.removes) if (!plan.currentIds.has(id)) this.stored.delete(id);
    this.metaJson = plan.metaJson;
  }
}

const DEFAULT_FAILURE = (error: unknown): FailureInfo => ({
  state: { kind: 'error', message: error instanceof Error ? error.message : String(error) },
  retryMs: 30_000,
});

/**
 * 바뀐 내용을 모아 두었다가 조용해지면 저장한다. 한 번에 하나만 쓰고, 쓰는 동안 바뀌면 끝난 뒤 다시 쓴다.
 * 실패하면 대상이 정한 시간 뒤에 다시 한다.
 */
export class AutoSaver {
  private readonly tracker = new CelTracker();
  private readonly target: SaveTarget;
  private readonly source: SaveSource;
  private readonly options: Required<AutoSaveOptions>;
  private readonly onState: (state: SaveState) => void;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private firstChangeAt: number | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private disposed = false;
  private current: SaveState = { kind: 'saved' };

  constructor(target: SaveTarget, source: SaveSource, options: AutoSaveOptions, onState: (state: SaveState) => void) {
    this.target = target;
    this.source = source;
    this.options = { slowMs: 15_000, ...options };
    this.onState = onState;
  }

  get state(): SaveState {
    return this.current;
  }

  /** 아직 이 대상에 저장하지 않은 변경이 있는지 */
  get dirty(): boolean {
    return this.current.kind !== 'saved';
  }

  /** 불러온 직후: 저장소에 이 상태가 그대로 있다. */
  baseline(orphanIds: Iterable<string> = []): void {
    this.tracker.baseline(this.source.meta(), this.source.cels(), orphanIds);
    this.cancelTimers();
    this.setState({ kind: 'saved' });
  }

  /** 저장소 내용을 모르니 곧 모두 쓴다. */
  forget(remoteIds: Iterable<string> = []): void {
    this.tracker.forget(remoteIds);
    this.touch();
  }

  /** 무엇인가 바뀌었다. */
  touch(): void {
    if (this.disposed) return;
    const now = Date.now();
    this.firstChangeAt ??= now;
    if (this.current.kind === 'saved') this.setState({ kind: 'pending' });
    // 실패해서 기다리는 중이면 정해 둔 재시도 때 함께 쓴다(한도 초과 때 계속 두드리지 않게).
    if (this.retryTimer !== null || this.current.kind === 'offline') return;
    if (this.running) {
      this.again = true;
      return;
    }
    const wait = Math.max(0, Math.min(this.options.delayMs, this.firstChangeAt + this.options.maxDelayMs - now));
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, wait);
  }

  /** 실패 뒤 기다리는 중이면 지금 다시 해 본다(예: 다시 온라인이 됨). */
  retry(): void {
    if (this.retryTimer !== null || this.current.kind === 'offline') {
      if (this.retryTimer !== null) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      void this.flush();
    }
  }

  /** 지금 바로 저장한다. 끝났을 때 저장하지 않은 변경이 없으면 true. */
  async flush(): Promise<boolean> {
    if (this.disposed) return !this.dirty;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.running) await this.running;
    if (this.disposed) return !this.dirty;
    this.running = this.saveOnce().finally(() => {
      this.running = null;
    });
    await this.running;
    if (this.again && !this.disposed) {
      this.again = false;
      this.touch();
    }
    return !this.dirty;
  }

  /** 작품을 닫을 때. 남은 타이머를 멈추고 더 쓰지 않는다. */
  dispose(): void {
    this.disposed = true;
    this.cancelTimers();
  }

  private cancelTimers(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.timer = null;
    this.retryTimer = null;
    this.firstChangeAt = null;
  }

  private async saveOnce(): Promise<void> {
    if (this.target.available && !this.target.available()) {
      // 연결되면 retry()로 다시 온다.
      this.setState({ kind: 'offline' });
      return;
    }
    const plan = this.tracker.plan(this.source.meta(), this.source.cels());
    this.firstChangeAt = null;
    if (!plan) {
      this.setState({ kind: 'saved' });
      return;
    }
    this.setState({ kind: 'saving' });
    const slow = setTimeout(() => this.setState({ kind: 'slow' }), this.options.slowMs);
    try {
      // 인코딩은 시작할 때(동기 부분) 픽셀을 읽으므로, 그동안 그려도 `version`으로 다음에 다시 쓴다.
      const puts = await Promise.all(plan.puts.map(async (p) => ({ id: p.id, png: await encodePng(p.image) })));
      await this.target.write(plan.meta, puts, plan.removes);
      if (this.disposed) return;
      this.tracker.commit(plan);
      this.setState(this.again ? { kind: 'pending' } : { kind: 'saved' });
    } catch (error) {
      if (this.disposed) return;
      const info = (this.target.classify ?? DEFAULT_FAILURE)(error);
      this.setState(info.state);
      if (info.retryMs !== null) {
        if (this.retryTimer !== null) clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.flush();
        }, info.retryMs);
      }
    } finally {
      clearTimeout(slow);
    }
  }

  private setState(state: SaveState): void {
    if (this.disposed) return;
    this.current = state;
    this.onState(state);
  }
}

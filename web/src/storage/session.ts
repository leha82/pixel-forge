import type { PixelDocument } from '../core/document';
import {
  PROJECT_SCHEMA_VERSION,
  documentCels,
  documentStructure,
  type ProjectMeta,
} from '../core/project';
import { AutoSaver, type SaveState, type SaveTarget } from './autosave';
import type { LoadedProject, Workspace } from './workspace';

/** 작품의 이름·프로필·시각 (구성과 그림은 편집 중인 문서에서) */
export interface ProjectInfo {
  id: string;
  name: string;
  profileId: string;
  createdAt: number;
  updatedAt: number;
}

/** 브라우저 임시 저장: 바뀌고 0.4초 뒤(계속 그려도 2초마다) */
const LOCAL_TIMING = { delayMs: 400, maxDelayMs: 2000 };
/** Firestore: 바뀌고 3초 뒤(계속 그려도 15초마다). 무료 한도(하루 쓰기 2만 회)를 아끼려고 묶어 쓴다. */
const CLOUD_TIMING = { delayMs: 3000, maxDelayMs: 15_000 };

export type SessionStart =
  /** 저장소에서 불러옴 */
  | { kind: 'loaded'; cloud: LoadedProject['cloud'] }
  /** 새 작품 (아직 아무 데도 없음, 바뀌면 저장) */
  | { kind: 'new' }
  /** 브라우저 사본은 지금 내용과 같고, Firestore에는 모두 올려야 함 (로그인하며 옮긴 작품) */
  | { kind: 'adopted' };

export interface SessionStatus {
  local: SaveState;
  cloud: SaveState | null;
}

/**
 * 열려 있는 작품 하나의 자동 저장. 브라우저 사본(IndexedDB)과 Firestore에 각각 바뀐 것만 쓴다.
 */
export class ProjectSession {
  readonly info: ProjectInfo;
  readonly workspace: Workspace;
  private readonly doc: PixelDocument;
  private readonly local: AutoSaver;
  private readonly cloud: AutoSaver | null;

  constructor(doc: PixelDocument, info: ProjectInfo, workspace: Workspace, start: SessionStart, onState: () => void) {
    this.doc = doc;
    this.info = info;
    this.workspace = workspace;
    const source = { meta: () => this.meta(), cels: () => documentCels(this.doc) };
    const cache = workspace.cache;
    const signedIn = workspace.remote !== null;

    const localTarget: SaveTarget = {
      write: (meta, puts, removes) => cache.write(meta, puts, removes, signedIn),
    };
    this.local = new AutoSaver(localTarget, source, LOCAL_TIMING, onState);

    const remote = workspace.remote;
    if (remote) {
      const cloudTarget: SaveTarget = {
        write: async (meta, puts, removes) => {
          await remote.write(meta, puts, removes);
          await cache.markSynced(meta.id, meta.updatedAt);
        },
        available: () => navigator.onLine,
        // storage/cloud.ts를 정적으로 불러오지 않으려고 workspace에서 받는다.
        classify: (error) => workspace.classify(error),
      };
      this.cloud = new AutoSaver(cloudTarget, source, CLOUD_TIMING, onState);
    } else {
      this.cloud = null;
    }

    this.local.baseline();
    if (start.kind === 'loaded' && start.cloud?.mode === 'synced') this.cloud?.baseline(start.cloud.orphanIds);
    else if (start.kind === 'new') this.cloud?.baseline();
    else this.cloud?.forget();
  }

  meta(): ProjectMeta {
    return { schemaVersion: PROJECT_SCHEMA_VERSION, ...this.info, ...documentStructure(this.doc) };
  }

  /** 작품이 바뀌었다(그림·구성·이름·프로필). */
  touch(): void {
    this.info.updatedAt = Math.max(Date.now(), this.info.updatedAt + 1);
    this.local.touch();
    this.cloud?.touch();
  }

  get status(): SessionStatus {
    return { local: this.local.state, cloud: this.cloud?.state ?? null };
  }

  /** 닫으면 잃을 수 있는 변경이 있는지 (브라우저에 아직 안 썼거나, Firestore에 올리는 중) */
  get unsaved(): boolean {
    if (this.local.dirty) return true;
    const kind = this.cloud?.state.kind;
    return kind === 'pending' || kind === 'saving';
  }

  /** 다시 온라인이 되었을 때 */
  retry(): void {
    this.local.retry();
    this.cloud?.retry();
  }

  /** 지금 바로 저장한다(작품을 바꾸거나 로그인·로그아웃하기 전, 탭을 숨길 때). */
  async flush(timeoutMs = 10_000): Promise<void> {
    // Firestore는 연결이 끊기면 응답을 끝없이 기다릴 수 있어 시간을 정해 둔다(브라우저 사본에는 남아 있다).
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, timeoutMs));
    const cloud = this.cloud && navigator.onLine ? this.cloud.flush() : Promise.resolve(true);
    await Promise.race([Promise.all([this.local.flush(), cloud]).then(() => undefined), timeout]);
  }

  dispose(): void {
    this.local.dispose();
    this.cloud?.dispose();
  }
}

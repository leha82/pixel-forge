import { normalizeProjectMeta, type ProjectMeta } from '../core/project';
import type { CelWrite } from './autosave';
import { STORES, promisify, transactionDone } from './db';

/** 로그인하지 않았을 때 작품 주인 */
export const LOCAL_OWNER = 'local';

interface ProjectRecord {
  owner: string;
  id: string;
  meta: ProjectMeta;
  /** Firestore에 아직 올리지 않은 변경이 있음 (로그인했을 때만 의미 있음) */
  cloudPending: boolean;
}

interface CelRecord {
  owner: string;
  projectId: string;
  id: string;
  png: Uint8Array;
}

export interface LocalProject {
  meta: ProjectMeta;
  cloudPending: boolean;
}

/** 브라우저에 둔 작품 사본 (IndexedDB, 못 쓰면 메모리) */
export interface ProjectCache {
  readonly owner: string;
  list(): Promise<LocalProject[]>;
  get(id: string): Promise<LocalProject | null>;
  cels(projectId: string): Promise<Map<string, Uint8Array>>;
  write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[], cloudPending: boolean): Promise<void>;
  replace(meta: ProjectMeta, cels: ReadonlyMap<string, Uint8Array>, cloudPending: boolean): Promise<void>;
  markSynced(id: string, updatedAt: number): Promise<void>;
  remove(id: string): Promise<void>;
}

/** IndexedDB를 쓸 수 없을 때(새로고침하면 사라짐). 주인끼리 `shared`를 함께 쓴다. */
export class MemoryProjects implements ProjectCache {
  readonly owner: string;
  private readonly shared: Map<string, { project: LocalProject; cels: Map<string, Uint8Array> }>;

  constructor(owner: string, shared: Map<string, { project: LocalProject; cels: Map<string, Uint8Array> }> = new Map()) {
    this.owner = owner;
    this.shared = shared;
  }

  private key(id: string): string {
    return `${this.owner}/${id}`;
  }

  async list(): Promise<LocalProject[]> {
    const prefix = `${this.owner}/`;
    return [...this.shared].filter(([k]) => k.startsWith(prefix)).map(([, v]) => structuredClone(v.project));
  }

  async get(id: string): Promise<LocalProject | null> {
    const entry = this.shared.get(this.key(id));
    return entry ? structuredClone(entry.project) : null;
  }

  async cels(projectId: string): Promise<Map<string, Uint8Array>> {
    return new Map(this.shared.get(this.key(projectId))?.cels ?? []);
  }

  async write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[], cloudPending: boolean): Promise<void> {
    const entry = this.shared.get(this.key(meta.id)) ?? { project: { meta, cloudPending }, cels: new Map() };
    entry.project = { meta: structuredClone(meta), cloudPending };
    for (const id of removes) entry.cels.delete(id);
    for (const p of puts) entry.cels.set(p.id, p.png);
    this.shared.set(this.key(meta.id), entry);
  }

  async replace(meta: ProjectMeta, cels: ReadonlyMap<string, Uint8Array>, cloudPending: boolean): Promise<void> {
    this.shared.set(this.key(meta.id), { project: { meta: structuredClone(meta), cloudPending }, cels: new Map(cels) });
  }

  async markSynced(id: string, updatedAt: number): Promise<void> {
    const entry = this.shared.get(this.key(id));
    if (entry && entry.project.meta.updatedAt === updatedAt) entry.project.cloudPending = false;
  }

  async remove(id: string): Promise<void> {
    this.shared.delete(this.key(id));
  }
}

/**
 * 브라우저 IndexedDB의 작품 저장(주인별).
 * 로그인 전에는 작품이 여기에만 있고, 로그인한 뒤에는 Firestore의 임시 사본이다
 * (오프라인·탭 닫힘·무료 한도 초과 때 남겨 두었다가 나중에 올린다).
 */
export class LocalProjects implements ProjectCache {
  private readonly db: IDBDatabase;
  readonly owner: string;

  constructor(db: IDBDatabase, owner: string) {
    this.db = db;
    this.owner = owner;
  }

  private celRange(projectId: string): IDBKeyRange {
    return IDBKeyRange.bound([this.owner, projectId], [this.owner, projectId, []]);
  }

  /** 이 주인의 작품 목록 (읽을 수 없는 것은 건너뛴다) */
  async list(): Promise<LocalProject[]> {
    const tx = this.db.transaction(STORES.projects, 'readonly');
    const range = IDBKeyRange.bound([this.owner], [this.owner, []]);
    const records = (await promisify(tx.objectStore(STORES.projects).getAll(range))) as ProjectRecord[];
    const out: LocalProject[] = [];
    for (const r of records) {
      try {
        out.push({ meta: normalizeProjectMeta(r.meta), cloudPending: r.cloudPending === true });
      } catch (e) {
        console.warn('읽을 수 없는 임시 저장 작품을 건너뜁니다.', e);
      }
    }
    return out;
  }

  async get(id: string): Promise<LocalProject | null> {
    const tx = this.db.transaction(STORES.projects, 'readonly');
    const record = (await promisify(tx.objectStore(STORES.projects).get([this.owner, id]))) as ProjectRecord | undefined;
    if (!record) return null;
    try {
      return { meta: normalizeProjectMeta(record.meta), cloudPending: record.cloudPending === true };
    } catch (e) {
      console.warn('읽을 수 없는 임시 저장 작품입니다.', e);
      return null;
    }
  }

  /** 작품의 그림들 (저장 이름 → PNG) */
  async cels(projectId: string): Promise<Map<string, Uint8Array>> {
    const tx = this.db.transaction(STORES.cels, 'readonly');
    const records = (await promisify(tx.objectStore(STORES.cels).getAll(this.celRange(projectId)))) as CelRecord[];
    return new Map(records.map((r) => [r.id, r.png]));
  }

  /** 바뀐 것만 쓴다(자동 저장). `cloudPending`: Firestore에 아직 올리지 않았음. */
  async write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[], cloudPending: boolean): Promise<void> {
    const tx = this.db.transaction([STORES.projects, STORES.cels], 'readwrite');
    const record: ProjectRecord = { owner: this.owner, id: meta.id, meta, cloudPending };
    tx.objectStore(STORES.projects).put(record);
    const cels = tx.objectStore(STORES.cels);
    for (const id of removes) cels.delete([this.owner, meta.id, id]);
    for (const p of puts) cels.put({ owner: this.owner, projectId: meta.id, id: p.id, png: p.png } satisfies CelRecord);
    await transactionDone(tx);
  }

  /** 통째로 바꿔 쓴다(Firestore에서 불러온 사본을 둘 때, 다른 주인에게서 옮겨 올 때). */
  async replace(meta: ProjectMeta, cels: ReadonlyMap<string, Uint8Array>, cloudPending: boolean): Promise<void> {
    const tx = this.db.transaction([STORES.projects, STORES.cels], 'readwrite');
    tx.objectStore(STORES.projects).put({ owner: this.owner, id: meta.id, meta, cloudPending } satisfies ProjectRecord);
    const store = tx.objectStore(STORES.cels);
    store.delete(this.celRange(meta.id));
    for (const [id, png] of cels) store.put({ owner: this.owner, projectId: meta.id, id, png } satisfies CelRecord);
    await transactionDone(tx);
  }

  /** Firestore에 `updatedAt` 시점까지 올렸다. 그 뒤에 또 바뀌었으면 그대로 둔다. */
  async markSynced(id: string, updatedAt: number): Promise<void> {
    const tx = this.db.transaction(STORES.projects, 'readwrite');
    const store = tx.objectStore(STORES.projects);
    const record = (await promisify(store.get([this.owner, id]))) as ProjectRecord | undefined;
    if (record && record.cloudPending && record.meta.updatedAt === updatedAt) store.put({ ...record, cloudPending: false });
    await transactionDone(tx);
  }

  async remove(id: string): Promise<void> {
    const tx = this.db.transaction([STORES.projects, STORES.cels], 'readwrite');
    tx.objectStore(STORES.projects).delete([this.owner, id]);
    tx.objectStore(STORES.cels).delete(this.celRange(id));
    await transactionDone(tx);
  }
}

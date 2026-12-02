import { decodePng } from '../core/png';
import type { PixelImage } from '../core/pixelImage';
import {
  DEFAULT_PROJECT_NAME,
  celBelongs,
  parseCelId,
  type ProjectMeta,
} from '../core/project';
import { defaultProfileData, normalizeStoredProfile, profileToJson, uniqueName, type Profile } from '../core/profile';
import type { CelWrite, FailureInfo } from './autosave';
import { Settings } from './db';
import { IndexedDbBackend } from './indexedDbBackend';
import type { JobService } from './jobs';
import { LOCAL_OWNER, LocalProjects, MemoryProjects, type LocalProject, type ProjectCache } from './localProjects';
import { MemoryBackend, ProfileLibrary, type ProfileBackend } from './profileLibrary';

/** Firestore 작품 저장소 (storage/cloud.ts의 CloudProjects). 테스트에서는 가짜를 넣는다. */
export interface RemoteProjects {
  list(): Promise<ProjectMeta[]>;
  meta(id: string): Promise<ProjectMeta | null>;
  cels(projectId: string): Promise<Map<string, Uint8Array>>;
  write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[]): Promise<void>;
  remove(id: string): Promise<void>;
}

/** 로그인한 사용자 */
export interface AccountUser {
  uid: string;
  name: string;
  email: string;
  photoUrl: string | null;
}

/** 브라우저 저장소 (IndexedDB, 못 쓰면 메모리) */
export class StorageEnv {
  readonly db: IDBDatabase | null;
  readonly settings: Settings;
  /** 로그인하지 않았을 때의 프로필 */
  readonly localProfiles: ProfileBackend;
  private readonly memory = new Map<string, { project: LocalProject; cels: Map<string, Uint8Array> }>();

  constructor(db: IDBDatabase | null) {
    this.db = db;
    this.settings = new Settings(db);
    this.localProfiles = db ? new IndexedDbBackend(db) : new MemoryBackend();
  }

  /** 새로고침해도 남는지 */
  get persistent(): boolean {
    return this.db !== null;
  }

  cache(owner: string): ProjectCache {
    return this.db ? new LocalProjects(this.db, owner) : new MemoryProjects(owner, this.memory);
  }
}

export interface ProjectListItem {
  meta: ProjectMeta;
  /** Firestore에 아직 올리지 않은 변경이 있음 */
  pending: boolean;
}

/** 불러온 작품 */
export interface LoadedProject {
  meta: ProjectMeta;
  /** 저장 이름 → 그림 (빈 그림은 없음) */
  images: Map<string, PixelImage>;
  /**
   * Firestore와의 관계. 'synced': 지금 내용이 Firestore와 같다(`orphanIds`는 Firestore에만 남은 지울 그림).
   * 'push': 브라우저에만 있는 변경이 있어 올려야 한다. 로그인하지 않았으면 null.
   */
  cloud: { mode: 'synced'; orphanIds: string[] } | { mode: 'push' } | null;
}

/** 로그인할 때 이 브라우저에서 옮긴 것 */
export interface AdoptResult {
  projects: number;
  profiles: number;
  /** 옮긴 작품의 새 프로필 ID (프로필이 계정의 같은 프로필로 합쳐졌을 때) */
  profileIdMap: Map<string, string>;
}

async function decodeAll(pngs: ReadonlyMap<string, Uint8Array>): Promise<Map<string, PixelImage>> {
  const images = new Map<string, PixelImage>();
  await Promise.all(
    [...pngs].map(async ([id, png]) => {
      try {
        images.set(id, await decodePng(png));
      } catch (e) {
        console.warn('읽을 수 없는 그림을 건너뜁니다.', id, e);
      }
    }),
  );
  return images;
}

const byRecent = (a: { meta: ProjectMeta }, b: { meta: ProjectMeta }) => b.meta.updatedAt - a.meta.updatedAt;

/** 아무것도 하지 않은 새 작품 (로그인할 때 옮기지 않고 버린다) */
function isUntouched(meta: ProjectMeta, pngs: ReadonlyMap<string, Uint8Array>): boolean {
  return meta.name === DEFAULT_PROJECT_NAME && pngs.size === 0 && meta.layers.length === 1 && meta.frames.length === 1;
}

function normalizeAll(raw: readonly unknown[]): Profile[] {
  const out: Profile[] = [];
  for (const r of raw) {
    try {
      out.push(normalizeStoredProfile(r));
    } catch (e) {
      console.warn('읽을 수 없는 프로필을 건너뜁니다.', e);
    }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * 지금 주인(로그인 전 'local' 또는 uid)의 프로필과 작품.
 * 로그인하면 Firestore가 원본이고 브라우저 IndexedDB는 임시 사본, 로그인 전에는 IndexedDB가 원본이다.
 */
export class Workspace {
  readonly env: StorageEnv;
  readonly owner: string;
  readonly user: AccountUser | null;
  readonly library: ProfileLibrary;
  readonly cache: ProjectCache;
  readonly remote: RemoteProjects | null;
  /** AI 작업 큐 (로그인했을 때만) */
  readonly jobs: JobService | null;
  private readonly classifier: ((error: unknown) => FailureInfo) | null;

  private constructor(
    env: StorageEnv,
    user: AccountUser | null,
    library: ProfileLibrary,
    remote: RemoteProjects | null,
    classify: ((error: unknown) => FailureInfo) | null,
    jobs: JobService | null = null,
  ) {
    this.jobs = jobs;
    this.env = env;
    this.user = user;
    this.owner = user?.uid ?? LOCAL_OWNER;
    this.library = library;
    this.cache = env.cache(this.owner);
    this.remote = remote;
    this.classifier = classify;
  }

  static async local(env: StorageEnv): Promise<Workspace> {
    return new Workspace(env, null, await ProfileLibrary.open(env.localProfiles), null, null);
  }

  /**
   * 로그인한 사용자의 작업 공간. 이 브라우저에서 로그인 없이 만든 작품·프로필이 있으면 계정으로 옮긴다
   * (같은 내용의 프로필은 계정 것으로 합친다). 처음 로그인이면 `ProfileLibrary`가 "기본" 프로필을 만든다.
   */
  static async cloud(
    env: StorageEnv,
    user: AccountUser,
    profiles: ProfileBackend,
    remote: RemoteProjects,
    classify: (error: unknown) => FailureInfo,
    jobs: JobService | null = null,
  ): Promise<{ workspace: Workspace; adopted: AdoptResult }> {
    const adopted = await adoptLocalWork(env, user.uid, profiles);
    const library = await ProfileLibrary.open(profiles);
    return { workspace: new Workspace(env, user, library, remote, classify, jobs), adopted };
  }

  get signedIn(): boolean {
    return this.remote !== null;
  }

  /** Firestore 실패를 저장 상태로 */
  classify(error: unknown): FailureInfo {
    if (this.classifier) return this.classifier(error);
    return { state: { kind: 'error', message: error instanceof Error ? error.message : String(error) }, retryMs: 60_000 };
  }

  lastProjectId(): Promise<string | null> {
    return this.env.settings.getString(`lastProject:${this.owner}`);
  }

  setLastProjectId(id: string): Promise<void> {
    return this.env.settings.set(`lastProject:${this.owner}`, id);
  }

  /** 작품 목록 (최근 것부터). 오프라인이면 브라우저 사본으로. */
  async listProjects(): Promise<ProjectListItem[]> {
    const cached = await this.cache.list();
    if (!this.remote) return cached.map((c) => ({ meta: c.meta, pending: false })).sort(byRecent);

    let remote: ProjectMeta[];
    try {
      remote = await this.remote.list();
    } catch (e) {
      console.warn('작품 목록을 Firestore에서 읽지 못해 브라우저 사본을 보여 줍니다.', e);
      return cached.map((c) => ({ meta: c.meta, pending: c.cloudPending })).sort(byRecent);
    }
    const items = new Map<string, ProjectListItem>(remote.map((meta) => [meta.id, { meta, pending: false }]));
    // 사본에만 있고 올리지 않은 변경도 없으면 다른 기기에서 지운 작품이라 목록에서 뺀다.
    // (사본은 여기서 지우지 않는다. 목록을 읽는 사이 올리기가 끝난 작품일 수 있어, 지우기는 열 때 확인하고 한다.)
    for (const c of cached) {
      if (c.cloudPending) items.set(c.meta.id, { meta: c.meta, pending: true });
    }
    return [...items.values()].sort(byRecent);
  }

  /** 작품을 불러온다. 없으면 null. 오프라인이면 브라우저 사본으로 연다. */
  async loadProject(id: string): Promise<LoadedProject | null> {
    const cached = await this.cache.get(id);
    if (!this.remote) {
      return cached ? { meta: cached.meta, images: await decodeAll(await this.cache.cels(id)), cloud: null } : null;
    }
    // 올리지 못한 변경이 있으면 브라우저 사본이 최신이다.
    if (cached?.cloudPending) {
      return { meta: cached.meta, images: await decodeAll(await this.cache.cels(id)), cloud: { mode: 'push' } };
    }
    let remoteMeta: ProjectMeta | null;
    try {
      remoteMeta = await this.remote.meta(id);
    } catch (e) {
      if (!cached) throw e;
      console.warn('Firestore에서 작품을 확인하지 못해 브라우저 사본으로 엽니다.', e);
      return { meta: cached.meta, images: await decodeAll(await this.cache.cels(id)), cloud: { mode: 'synced', orphanIds: [] } };
    }
    if (!remoteMeta) {
      if (cached) await this.cache.remove(id);
      return null;
    }
    // 사본이 Firestore와 같은 시점이면 그림을 다시 받지 않는다(읽기 횟수 절약).
    if (cached && cached.meta.updatedAt >= remoteMeta.updatedAt) {
      return { meta: cached.meta, images: await decodeAll(await this.cache.cels(id)), cloud: { mode: 'synced', orphanIds: [] } };
    }
    const all = await this.remote.cels(id);
    const keep = new Map<string, Uint8Array>();
    const orphanIds: string[] = [];
    for (const [celId, png] of all) {
      if (celBelongs(remoteMeta, celId)) keep.set(celId, png);
      else orphanIds.push(celId);
    }
    await this.cache.replace(remoteMeta, keep, false);
    return { meta: remoteMeta, images: await decodeAll(keep), cloud: { mode: 'synced', orphanIds } };
  }

  /** 작품을 지운다. 로그인했으면 Firestore에서도(오프라인이면 실패). */
  async deleteProject(id: string): Promise<void> {
    if (this.remote) await this.remote.remove(id);
    await this.cache.remove(id);
  }

  /**
   * 브라우저에만 있는 변경(오프라인·한도 초과 때 쌓인 것)을 Firestore에 올린다. `exceptId`(지금 연 작품)는
   * 그 작품의 자동 저장이 맡는다. 하나라도 실패하면 멈추고 올린 개수를 돌려준다.
   */
  async pushPending(exceptId: string | null): Promise<number> {
    if (!this.remote) return 0;
    let pushed = 0;
    for (const { meta, cloudPending } of await this.cache.list()) {
      if (!cloudPending || meta.id === exceptId) continue;
      const cels = await this.cache.cels(meta.id);
      const puts = [...cels].filter(([celId]) => parseCelId(celId) && celBelongs(meta, celId)).map(([celId, png]) => ({ id: celId, png }));
      await this.remote.write(meta, puts, []);
      await this.cache.markSynced(meta.id, meta.updatedAt);
      pushed++;
    }
    return pushed;
  }
}

/**
 * 로그인 전에 이 브라우저에서 만든 프로필·작품을 계정(uid)으로 옮긴다.
 * - 프로필: 계정에 같은 내용이 있으면 그것으로 합치고, 손대지 않은 기본 프로필은 계정의 첫 프로필로 합친다.
 *   나머지는 이름이 겹치면 번호를 붙여 올린다.
 * - 작품: 아무것도 하지 않은 새 작품은 버리고, 나머지는 계정의 브라우저 사본으로 옮겨 "올릴 것"으로 표시한다.
 * 옮긴 뒤 로그인 전 저장소에서는 지운다.
 */
async function adoptLocalWork(env: StorageEnv, uid: string, remoteProfiles: ProfileBackend): Promise<AdoptResult> {
  const result: AdoptResult = { projects: 0, profiles: 0, profileIdMap: new Map() };
  const localCache = env.cache(LOCAL_OWNER);
  const localProjects = await localCache.list();
  const localProfiles = normalizeAll(await env.localProfiles.loadAll());
  if (localProjects.length === 0 && localProfiles.length === 0) return result;

  const cloudProfiles = normalizeAll(await remoteProfiles.loadAll());
  const defaultJson = profileToJson(defaultProfileData());
  for (const lp of localProfiles) {
    const json = profileToJson(lp);
    const same = cloudProfiles.find((cp) => profileToJson(cp) === json);
    if (same) {
      result.profileIdMap.set(lp.id, same.id);
    } else if (json === defaultJson && cloudProfiles.length > 0) {
      result.profileIdMap.set(lp.id, cloudProfiles[0]!.id);
    } else {
      const moved: Profile = { ...lp, name: uniqueName(lp.name, cloudProfiles.map((p) => p.name)) };
      await remoteProfiles.put(moved);
      cloudProfiles.push(moved);
      result.profileIdMap.set(lp.id, lp.id);
      result.profiles++;
    }
  }

  // 로그인 전에 고른 현재 프로필을 이어 간다(계정에 아직 고른 것이 없을 때).
  const localCurrent = await env.localProfiles.getCurrentId();
  const mappedCurrent = localCurrent ? result.profileIdMap.get(localCurrent) : undefined;
  if (mappedCurrent && !(await remoteProfiles.getCurrentId())) await remoteProfiles.setCurrentId(mappedCurrent);

  const target = env.cache(uid);
  for (const { meta } of localProjects) {
    const cels = await localCache.cels(meta.id);
    if (!isUntouched(meta, cels)) {
      const profileId = result.profileIdMap.get(meta.profileId) ?? meta.profileId;
      await target.replace({ ...meta, profileId }, cels, true);
      result.projects++;
    }
    await localCache.remove(meta.id);
  }
  for (const lp of localProfiles) await env.localProfiles.remove(lp.id);
  return result;
}

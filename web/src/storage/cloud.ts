/**
 * Firebase 로그인과 Firestore 저장. 무거워서 편집기가 뜬 뒤 `import('./cloud')`로 따로 불러온다.
 *
 * 문서 구조 (docs/PLAN.md "이미지 문서")
 * - users/{uid}/profiles/{profileId}: 작업 프로필
 * - users/{uid}/projects/{projectId}: 작품 정보 (크기, 프로필, 레이어·프레임 구성)
 * - users/{uid}/projects/{projectId}/cels/{layerId_frameId}: 그림 PNG 바이트 (빈 그림은 저장하지 않음)
 */
import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  Bytes,
  FirestoreError,
  Timestamp,
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  serverTimestamp,
  setDoc,
  writeBatch,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase/firestore';
import { normalizeProjectMeta, parseCelId, type ProjectMeta } from '../core/project';
import type { Profile } from '../core/profile';
import { FIREBASE_CONFIG } from '../firebaseConfig';
import type { CelWrite, FailureInfo } from './autosave';
import {
  GPU_OFFLINE_AFTER_MS,
  SUBJECT_KIND_IDS,
  type GenerateRequest,
  type GpuStatus,
  type JobService,
  type JobSnapshot,
  type JobStage,
  type JobStatus,
  type SubjectKind,
} from './jobs';
import type { Settings } from './db';
import type { ProfileBackend } from './profileLibrary';

export interface CloudUser {
  uid: string;
  name: string;
  email: string;
  photoUrl: string | null;
}

/** 로그인 실패를 사용자에게 보여 줄 문장으로. 사용자가 창을 닫은 것이면 null. */
export function signInErrorMessage(error: unknown): string | null {
  const code = (error as { code?: unknown }).code;
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return null;
    case 'auth/popup-blocked':
      return '로그인 창이 막혔습니다. 브라우저 주소창의 팝업 차단을 풀고 다시 눌러 주세요.';
    case 'auth/unauthorized-domain':
      return `이 주소(${location.hostname})는 로그인이 허용되지 않았습니다. Firebase 콘솔 Authentication → 설정 → 승인된 도메인에 추가해 주세요.`;
    case 'auth/operation-not-allowed':
      return 'Google 로그인이 꺼져 있습니다. Firebase 콘솔 Authentication → 로그인 방법에서 Google을 사용 설정해 주세요.';
    case 'auth/network-request-failed':
      return '인터넷에 연결되어 있지 않아 로그인하지 못했습니다.';
    default:
      return `로그인하지 못했습니다. (${typeof code === 'string' ? code : String(error)})`;
  }
}

/** Firestore 실패를 저장 상태와 재시도 시간으로 바꾼다. */
export function classifyCloudError(error: unknown): FailureInfo {
  const code = error instanceof FirestoreError ? error.code : (error as { code?: unknown }).code;
  switch (code) {
    case 'resource-exhausted':
      // 무료 한도 초과: 하루 한도는 태평양 시간 자정에 다시 채워진다. 30분마다 가볍게 다시 해 본다.
      return { state: { kind: 'quota' }, retryMs: 30 * 60_000 };
    case 'permission-denied':
    case 'unauthenticated':
      return { state: { kind: 'denied' }, retryMs: 5 * 60_000 };
    case 'unavailable':
    case 'deadline-exceeded':
      return { state: { kind: 'offline' }, retryMs: 30_000 };
    default:
      return {
        state: { kind: 'error', message: error instanceof Error ? error.message : String(error) },
        retryMs: 60_000,
      };
  }
}

/** Firestore 쓰기 한 번(batch)에 넣을 최대 개수·크기. 한도는 500개·10MiB라 여유를 둔다. */
const BATCH_MAX_OPS = 400;
const BATCH_MAX_BYTES = 8 * 1024 * 1024;

type Op =
  | { kind: 'set'; ref: DocumentReference; data: Record<string, unknown>; bytes: number }
  | { kind: 'delete'; ref: DocumentReference; bytes: number };

export class Cloud {
  private readonly auth: Auth;
  readonly db: Firestore;

  private constructor(auth: Auth, db: Firestore) {
    this.auth = auth;
    this.db = db;
  }

  static init(): Cloud {
    const app = initializeApp(FIREBASE_CONFIG);
    const auth = initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
    // 오프라인에서도 읽을 수 있게 Firestore 사본을 브라우저에 둔다(여러 탭 공유).
    const db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      ignoreUndefinedProperties: true,
    });
    return new Cloud(auth, db);
  }

  /** 로그인 상태가 정해지거나 바뀔 때마다 부른다(처음 한 번은 꼭 부른다). */
  onUser(callback: (user: CloudUser | null) => void): () => void {
    return onAuthStateChanged(this.auth, (u) =>
      callback(u ? { uid: u.uid, name: u.displayName ?? '', email: u.email ?? '', photoUrl: u.photoURL } : null),
    );
  }

  async signIn(): Promise<void> {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithPopup(this.auth, provider);
  }

  signOut(): Promise<void> {
    return signOut(this.auth);
  }

  profiles(uid: string, settings: Settings, report: (error: unknown) => void): ProfileBackend {
    return new FirestoreProfileBackend(this.db, uid, settings, report);
  }

  projects(uid: string): CloudProjects {
    return new CloudProjects(this.db, uid);
  }

  jobs(uid: string): JobService {
    return new CloudJobs(this.db, uid);
  }
}

const STATUSES: readonly JobStatus[] = ['queued', 'running', 'done', 'error'];
const STAGES: readonly JobStage[] = ['expanding', 'generating', 'cleaning', 'uploading'];

function jobFrom(snap: DocumentSnapshot): JobSnapshot | null {
  if (!snap.exists()) return null;
  const d = snap.data();
  const params = (d.params ?? {}) as Record<string, unknown>;
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    id: snap.id,
    kind: SUBJECT_KIND_IDS.includes(params.kind as SubjectKind) ? (params.kind as SubjectKind) : 'character',
    status: STATUSES.includes(d.status) ? (d.status as JobStatus) : 'error',
    stage: STAGES.includes(d.stage) ? (d.stage as JobStage) : null,
    prompt: typeof d.prompt === 'string' ? d.prompt : '',
    promptExpanded: typeof d.promptExpanded === 'string' ? d.promptExpanded : null,
    resultPaths: Array.isArray(d.resultPaths) ? d.resultPaths.filter((p: unknown): p is string => typeof p === 'string') : [],
    error: typeof d.error === 'string' ? d.error : null,
    width: num(params.width, 0),
    height: num(params.height, 0),
    count: num(params.count, 0),
    seed: num(params.seed, 0),
  };
}

/**
 * AI 작업 큐. 작업 문서는 요청한 사람만 만들고 읽을 수 있다(firestore.rules).
 * 상태·결과는 연구실 GPU 워커(Admin SDK)가 적는다.
 */
class CloudJobs implements JobService {
  private readonly db: Firestore;
  private readonly uid: string;

  constructor(db: Firestore, uid: string) {
    this.db = db;
    this.uid = uid;
  }

  async submit(request: GenerateRequest): Promise<string> {
    const ref = await addDoc(collection(this.db, 'jobs'), {
      uid: this.uid,
      type: 'generate',
      prompt: request.prompt,
      expand: request.expand,
      params: {
        kind: request.kind,
        width: request.width,
        height: request.height,
        count: request.count,
        profileId: request.profileId,
        seed: request.seed,
      },
      status: 'queued',
      createdAt: serverTimestamp(),
    });
    return ref.id;
  }

  watch(id: string, onChange: (job: JobSnapshot | null) => void, onError: (error: unknown) => void): () => void {
    return onSnapshot(doc(this.db, 'jobs', id), (snap) => onChange(jobFrom(snap)), onError);
  }

  cancel(id: string): Promise<void> {
    return deleteDoc(doc(this.db, 'jobs', id));
  }

  async results(paths: readonly string[]): Promise<Uint8Array[]> {
    const prefix = `users/${this.uid}/images/`;
    return Promise.all(
      paths.map(async (path) => {
        // 내 이미지 문서만 읽는다(워커가 적은 경로를 그대로 믿지 않음).
        if (!path.startsWith(prefix) || path.slice(prefix.length).includes('/')) throw new Error(`잘못된 결과 경로: ${path}`);
        const snap = await getDoc(doc(this.db, path));
        const png: unknown = snap.get('png');
        if (!(png instanceof Bytes)) throw new Error(`결과 이미지가 없습니다: ${path}`);
        return png.toUint8Array();
      }),
    );
  }

  watchGpu(onChange: (status: GpuStatus) => void): () => void {
    let latest: Record<string, unknown> | null = null;
    const emit = () => {
      const seen = latest?.lastSeen instanceof Timestamp ? latest.lastSeen.toMillis() : 0;
      onChange({
        online: latest?.online === true && Date.now() - seen < GPU_OFFLINE_AFTER_MS,
        queued: typeof latest?.queued === 'number' ? latest.queued : 0,
        busy: typeof latest?.running === 'string' && latest.running !== '',
        model: typeof latest?.model === 'string' ? latest.model : '',
      });
    };
    // 신호가 끊겨도 알 수 있게 1분마다 다시 판단한다.
    const timer = window.setInterval(emit, 60_000);
    const stop = onSnapshot(
      doc(this.db, 'gpu', 'status'),
      (snap) => {
        latest = snap.exists() ? snap.data() : null;
        emit();
      },
      (e) => {
        console.warn('연구실 GPU 상태를 읽지 못했습니다.', e);
        latest = null;
        emit();
      },
    );
    return () => {
      window.clearInterval(timer);
      stop();
    };
  }
}

/**
 * 프로필을 Firestore에 둔다. 현재 프로필 선택은 기기마다 다를 수 있어 브라우저 설정에 둔다.
 * 오프라인이면 서버 응답을 기다리지 않는다(Firestore가 브라우저에 쌓아 두었다가 연결되면 올림).
 */
class FirestoreProfileBackend implements ProfileBackend {
  private readonly db: Firestore;
  private readonly uid: string;
  private readonly settings: Settings;
  private readonly report: (error: unknown) => void;

  constructor(db: Firestore, uid: string, settings: Settings, report: (error: unknown) => void) {
    this.db = db;
    this.uid = uid;
    this.settings = settings;
    this.report = report;
  }

  private ref(id: string): DocumentReference {
    return doc(this.db, 'users', this.uid, 'profiles', id);
  }

  private async send(write: Promise<void>): Promise<void> {
    if (navigator.onLine) return write;
    write.catch(this.report);
  }

  async loadAll(): Promise<unknown[]> {
    const snap = await getDocs(collection(this.db, 'users', this.uid, 'profiles'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  }

  put(profile: Profile): Promise<void> {
    return this.send(setDoc(this.ref(profile.id), { ...profile }));
  }

  remove(id: string): Promise<void> {
    return this.send(deleteDoc(this.ref(id)));
  }

  getCurrentId(): Promise<string | null> {
    return this.settings.getString(`currentProfileId:${this.uid}`);
  }

  setCurrentId(id: string): Promise<void> {
    return this.settings.set(`currentProfileId:${this.uid}`, id);
  }
}

/** Firestore의 작품들 */
export class CloudProjects {
  private readonly db: Firestore;
  private readonly uid: string;

  constructor(db: Firestore, uid: string) {
    this.db = db;
    this.uid = uid;
  }

  private projectRef(id: string): DocumentReference {
    return doc(this.db, 'users', this.uid, 'projects', id);
  }

  private celsRef(projectId: string) {
    return collection(this.db, 'users', this.uid, 'projects', projectId, 'cels');
  }

  /** 작품 목록 (읽을 수 없는 것은 건너뛴다) */
  async list(): Promise<ProjectMeta[]> {
    const snap = await getDocs(collection(this.db, 'users', this.uid, 'projects'));
    const out: ProjectMeta[] = [];
    for (const d of snap.docs) {
      try {
        out.push(normalizeProjectMeta({ ...d.data(), id: d.id }));
      } catch (e) {
        console.warn('읽을 수 없는 작품을 건너뜁니다.', d.id, e);
      }
    }
    return out;
  }

  async meta(id: string): Promise<ProjectMeta | null> {
    const snap = await getDoc(this.projectRef(id));
    return snap.exists() ? normalizeProjectMeta({ ...snap.data(), id: snap.id }) : null;
  }

  /** 작품의 그림들 (저장 이름 → PNG) */
  async cels(projectId: string): Promise<Map<string, Uint8Array>> {
    const snap = await getDocs(this.celsRef(projectId));
    const out = new Map<string, Uint8Array>();
    for (const d of snap.docs) {
      const png: unknown = d.get('png');
      if (parseCelId(d.id) && png instanceof Bytes) out.set(d.id, png.toUint8Array());
    }
    return out;
  }

  /**
   * 바뀐 그림을 쓰고 작품 정보를 쓴 뒤 지울 그림을 지운다(정보가 아직 없는 그림을 가리키지 않게 이 순서).
   * 한 번에 다 못 넣으면 나눠 쓴다.
   */
  async write(meta: ProjectMeta, puts: readonly CelWrite[], removes: readonly string[]): Promise<void> {
    const ops: Op[] = [];
    for (const p of puts) {
      const cel = parseCelId(p.id);
      ops.push({
        kind: 'set',
        ref: doc(this.celsRef(meta.id), p.id),
        data: { layerId: cel?.layerId ?? 0, frameId: cel?.frameId ?? 0, png: Bytes.fromUint8Array(p.png) },
        bytes: p.png.length + 200,
      });
    }
    ops.push({ kind: 'set', ref: this.projectRef(meta.id), data: { ...meta }, bytes: 4096 });
    for (const id of removes) ops.push({ kind: 'delete', ref: doc(this.celsRef(meta.id), id), bytes: 100 });
    await this.commit(ops);
  }

  /** 작품과 그 그림을 모두 지운다. */
  async remove(id: string): Promise<void> {
    const snap = await getDocs(this.celsRef(id));
    const ops: Op[] = snap.docs.map((d) => ({ kind: 'delete', ref: d.ref, bytes: 100 }));
    ops.push({ kind: 'delete', ref: this.projectRef(id), bytes: 100 });
    await this.commit(ops);
  }

  private async commit(ops: readonly Op[]): Promise<void> {
    let batch = writeBatch(this.db);
    let count = 0;
    let bytes = 0;
    for (const op of ops) {
      if (count > 0 && (count >= BATCH_MAX_OPS || bytes + op.bytes > BATCH_MAX_BYTES)) {
        await batch.commit();
        batch = writeBatch(this.db);
        count = 0;
        bytes = 0;
      }
      if (op.kind === 'set') batch.set(op.ref, op.data);
      else batch.delete(op.ref);
      count++;
      bytes += op.bytes;
    }
    if (count > 0) await batch.commit();
  }
}

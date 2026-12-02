/** 브라우저 IndexedDB `pixel-forge`. 프로필(로그인 전), 설정, 작품 임시 저장을 둔다. */

const DB_NAME = 'pixel-forge';
/** 1: 프로필·설정 (1-c) · 2: 작품·그림 임시 저장 (1-f) */
const DB_VERSION = 2;
export const STORES = {
  profiles: 'profiles',
  settings: 'settings',
  projects: 'projects',
  cels: 'cels',
} as const;

export function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('저장을 마치지 못했습니다.'));
  });
}

export function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.profiles)) db.createObjectStore(STORES.profiles, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORES.settings)) db.createObjectStore(STORES.settings);
      // 작품은 주인(로그인 전 'local' 또는 uid)별로 나눠 둔다.
      if (!db.objectStoreNames.contains(STORES.projects)) db.createObjectStore(STORES.projects, { keyPath: ['owner', 'id'] });
      if (!db.objectStoreNames.contains(STORES.cels)) db.createObjectStore(STORES.cels, { keyPath: ['owner', 'projectId', 'id'] });
    };
    request.onsuccess = () => {
      const db = request.result;
      // 다른 탭이 새 버전으로 올리려 하면 닫아서 막지 않는다.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('다른 탭이 저장소를 쓰고 있습니다. 다른 pixel-forge 탭을 닫고 새로고침해 주세요.'));
  });
}

/** 설정 값 하나 읽기·쓰기. IndexedDB를 못 쓰면(null) 메모리에 둔다. */
export class Settings {
  private readonly db: IDBDatabase | null;
  private readonly memory = new Map<string, unknown>();

  constructor(db: IDBDatabase | null) {
    this.db = db;
  }

  async get(key: string): Promise<unknown> {
    if (!this.db) return this.memory.get(key);
    const tx = this.db.transaction(STORES.settings, 'readonly');
    return promisify(tx.objectStore(STORES.settings).get(key));
  }

  async getString(key: string): Promise<string | null> {
    const value = await this.get(key);
    return typeof value === 'string' ? value : null;
  }

  async set(key: string, value: unknown): Promise<void> {
    if (!this.db) {
      this.memory.set(key, value);
      return;
    }
    const tx = this.db.transaction(STORES.settings, 'readwrite');
    tx.objectStore(STORES.settings).put(value, key);
    await transactionDone(tx);
  }
}

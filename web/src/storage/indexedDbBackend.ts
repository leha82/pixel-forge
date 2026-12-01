import type { Profile } from '../core/profile';
import type { ProfileBackend } from './profileLibrary';

const DB_NAME = 'pixel-forge';
const DB_VERSION = 1;
const PROFILES = 'profiles';
const SETTINGS = 'settings';
const CURRENT_PROFILE_KEY = 'currentProfileId';

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PROFILES)) db.createObjectStore(PROFILES, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(SETTINGS)) db.createObjectStore(SETTINGS);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('다른 탭이 저장소를 쓰고 있습니다.'));
  });
}

/** 브라우저 IndexedDB에 프로필을 둔다(이 브라우저에서만 보임). */
export class IndexedDbBackend implements ProfileBackend {
  private readonly db: IDBDatabase;

  private constructor(db: IDBDatabase) {
    this.db = db;
  }

  static async open(): Promise<IndexedDbBackend> {
    return new IndexedDbBackend(await openDatabase());
  }

  private async run<T>(store: string, mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const tx = this.db.transaction(store, mode);
    const result = promisify(action(tx.objectStore(store)));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('저장을 마치지 못했습니다.'));
    });
    return result;
  }

  loadAll(): Promise<unknown[]> {
    return this.run(PROFILES, 'readonly', (s) => s.getAll());
  }

  async put(profile: Profile): Promise<void> {
    await this.run(PROFILES, 'readwrite', (s) => s.put(profile));
  }

  async remove(id: string): Promise<void> {
    await this.run(PROFILES, 'readwrite', (s) => s.delete(id));
  }

  async getCurrentId(): Promise<string | null> {
    const value = await this.run(SETTINGS, 'readonly', (s) => s.get(CURRENT_PROFILE_KEY));
    return typeof value === 'string' ? value : null;
  }

  async setCurrentId(id: string): Promise<void> {
    await this.run(SETTINGS, 'readwrite', (s) => s.put(id, CURRENT_PROFILE_KEY));
  }
}

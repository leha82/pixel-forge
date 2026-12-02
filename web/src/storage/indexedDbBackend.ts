import type { Profile } from '../core/profile';
import { STORES, Settings, promisify, transactionDone } from './db';
import type { ProfileBackend } from './profileLibrary';

const CURRENT_PROFILE_KEY = 'currentProfileId';

/** 로그인하지 않았을 때: 브라우저 IndexedDB에 프로필을 둔다(이 브라우저에서만 보임). */
export class IndexedDbBackend implements ProfileBackend {
  private readonly db: IDBDatabase;
  private readonly settings: Settings;

  constructor(db: IDBDatabase) {
    this.db = db;
    this.settings = new Settings(db);
  }

  private async run<T>(mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const tx = this.db.transaction(STORES.profiles, mode);
    const result = promisify(action(tx.objectStore(STORES.profiles)));
    await transactionDone(tx);
    return result;
  }

  loadAll(): Promise<unknown[]> {
    return this.run('readonly', (s) => s.getAll());
  }

  async put(profile: Profile): Promise<void> {
    await this.run('readwrite', (s) => s.put(profile));
  }

  async remove(id: string): Promise<void> {
    await this.run('readwrite', (s) => s.delete(id));
  }

  getCurrentId(): Promise<string | null> {
    return this.settings.getString(CURRENT_PROFILE_KEY);
  }

  setCurrentId(id: string): Promise<void> {
    return this.settings.set(CURRENT_PROFILE_KEY, id);
  }
}

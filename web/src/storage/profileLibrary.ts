import {
  ProfileError,
  defaultProfileData,
  normalizeProfileData,
  normalizeStoredProfile,
  profileFileName,
  profileFromJson,
  profileToJson,
  uniqueName,
  type Profile,
  type ProfileData,
} from '../core/profile';

/** 프로필을 담아 두는 곳. 1-c는 IndexedDB, 1-f에서 Firestore가 붙는다. */
export interface ProfileBackend {
  loadAll(): Promise<unknown[]>;
  put(profile: Profile): Promise<void>;
  remove(id: string): Promise<void>;
  getCurrentId(): Promise<string | null>;
  setCurrentId(id: string): Promise<void>;
}

/** 테스트용, 그리고 브라우저 저장소를 쓸 수 없을 때(새로고침하면 사라짐). */
export class MemoryBackend implements ProfileBackend {
  private readonly profiles = new Map<string, Profile>();
  private currentId: string | null = null;

  constructor(initial: unknown[] = []) {
    for (const p of initial) {
      const id = (p as { id?: unknown }).id;
      if (typeof id === 'string') this.profiles.set(id, p as Profile);
    }
  }

  async loadAll(): Promise<unknown[]> {
    return [...this.profiles.values()].map((p) => structuredClone(p));
  }
  async put(profile: Profile): Promise<void> {
    this.profiles.set(profile.id, structuredClone(profile));
  }
  async remove(id: string): Promise<void> {
    this.profiles.delete(id);
  }
  async getCurrentId(): Promise<string | null> {
    return this.currentId;
  }
  async setCurrentId(id: string): Promise<void> {
    this.currentId = id;
  }
}

const newId = (): string => crypto.randomUUID();

/**
 * 내 프로필 목록. 불러올 때 규격을 맞추고(빠진 항목은 기본값), 하나도 없으면 "기본" 프로필을 만든다.
 * 프로필은 늘 하나 이상 있고, 그중 하나가 현재 프로필이다.
 */
export class ProfileLibrary {
  private readonly backend: ProfileBackend;
  private list: Profile[];
  private currentId: string;

  private constructor(backend: ProfileBackend, list: Profile[], currentId: string) {
    this.backend = backend;
    this.list = list;
    this.currentId = currentId;
  }

  static async open(backend: ProfileBackend): Promise<ProfileLibrary> {
    const list: Profile[] = [];
    for (const raw of await backend.loadAll()) {
      try {
        const profile = normalizeStoredProfile(raw);
        list.push(profile);
        // 규격이 바뀌어 채워 넣은 값이 있으면 저장해 둔다.
        if (JSON.stringify(profile) !== JSON.stringify(raw)) await backend.put(profile);
      } catch (e) {
        console.warn('읽을 수 없는 프로필을 건너뜁니다.', e);
      }
    }
    if (list.length === 0) {
      const now = Date.now();
      const profile: Profile = { ...defaultProfileData(), id: newId(), createdAt: now, updatedAt: now };
      await backend.put(profile);
      list.push(profile);
    }
    list.sort((a, b) => a.createdAt - b.createdAt);

    const stored = await backend.getCurrentId();
    const currentId = list.some((p) => p.id === stored) ? stored! : list[0]!.id;
    if (currentId !== stored) await backend.setCurrentId(currentId);
    return new ProfileLibrary(backend, list, currentId);
  }

  get profiles(): readonly Profile[] {
    return this.list;
  }

  get current(): Profile {
    return this.list.find((p) => p.id === this.currentId) ?? this.list[0]!;
  }

  get canRemove(): boolean {
    return this.list.length > 1;
  }

  async setCurrent(id: string): Promise<boolean> {
    if (id === this.currentId || !this.list.some((p) => p.id === id)) return false;
    this.currentId = id;
    await this.backend.setCurrentId(id);
    return true;
  }

  /** 새 프로필을 만들어 현재 프로필로 삼는다. 이름이 겹치면 번호를 붙인다. */
  async create(data: ProfileData): Promise<Profile> {
    const clean = normalizeProfileData(data);
    const now = Date.now();
    const profile: Profile = {
      ...clean,
      name: uniqueName(clean.name, this.list.map((p) => p.name)),
      id: newId(),
      createdAt: now,
      updatedAt: now,
    };
    await this.backend.put(profile);
    this.list = [...this.list, profile];
    await this.setCurrent(profile.id);
    return profile;
  }

  async update(id: string, data: ProfileData): Promise<Profile> {
    const old = this.list.find((p) => p.id === id);
    if (!old) throw new ProfileError('프로필을 찾을 수 없습니다.');
    const clean = normalizeProfileData(data);
    const others = this.list.filter((p) => p.id !== id).map((p) => p.name);
    const profile: Profile = {
      ...clean,
      name: uniqueName(clean.name, others),
      id,
      createdAt: old.createdAt,
      updatedAt: Date.now(),
    };
    await this.backend.put(profile);
    this.list = this.list.map((p) => (p.id === id ? profile : p));
    return profile;
  }

  /** 마지막 하나는 지우지 않는다. 현재 프로필을 지우면 맨 앞 프로필이 현재 프로필이 된다. */
  async remove(id: string): Promise<boolean> {
    if (!this.canRemove || !this.list.some((p) => p.id === id)) return false;
    await this.backend.remove(id);
    this.list = this.list.filter((p) => p.id !== id);
    if (this.currentId === id) {
      this.currentId = this.list[0]!.id;
      await this.backend.setCurrentId(this.currentId);
    }
    return true;
  }

  /** JSON 파일 내용을 새 프로필로 가져와 현재 프로필로 삼는다. 읽을 수 없으면 ProfileError. */
  async importJson(json: string): Promise<Profile> {
    return this.create(profileFromJson(json));
  }

  exportJson(id: string): { fileName: string; json: string } {
    const profile = this.list.find((p) => p.id === id);
    if (!profile) throw new ProfileError('프로필을 찾을 수 없습니다.');
    return { fileName: profileFileName(profile.name), json: profileToJson(profile) };
  }
}

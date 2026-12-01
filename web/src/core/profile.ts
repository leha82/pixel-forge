import { MAX_CANVAS_SIZE, MIN_CANVAS_SIZE } from './resize';

/**
 * 작업 프로필. 규격은 shared/profile.schema.json.
 * 특정 작품의 내용(팔레트 값·세계관)은 코드에 넣지 않는다. 여기 있는 기본값은 범용 값이다.
 */
export const PROFILE_SCHEMA_VERSION = 1;
export const PROFILE_FILE_SUFFIX = '.pixelforge-profile.json';

export const LIMITS = {
  name: 60,
  description: 500,
  colors: 256,
  colorName: 40,
  presets: 12,
  presetLabel: 20,
  worldbook: 20000,
  promptAffix: 200,
  styleRefs: 3,
} as const;

export interface PaletteColor {
  /** 소문자 `#rrggbb` */
  hex: string;
  name: string;
}

export interface CanvasPreset {
  width: number;
  height: number;
  /** 비어 있으면 `가로×세로`로 보여 준다. */
  label: string;
}

export interface ExportSpec {
  sheetColumns: number;
  framePadding: number;
  jsonFormat: string;
  frameNamePattern: string;
}

/** 3단계부터 쓰는 항목. 1단계에서는 값을 보존만 한다. */
export interface AiSettings {
  worldbook: string;
  promptPrefix: string;
  promptSuffix: string;
  styleRefPaths: string[];
  loraId: string;
}

/** 파일로 주고받는 프로필 내용 */
export interface ProfileData {
  schemaVersion: typeof PROFILE_SCHEMA_VERSION;
  name: string;
  description: string;
  palette: { colors: PaletteColor[]; locked: boolean };
  canvasPresets: CanvasPreset[];
  export: ExportSpec;
  ai: AiSettings;
}

/** 저장소에 들어 있는 프로필 */
export interface Profile extends ProfileData {
  id: string;
  /** 1-c에서는 브라우저 시각(ms). 1-f에서 Firestore Timestamp로 옮긴다. */
  createdAt: number;
  updatedAt: number;
}

/** 프로필을 읽을 수 없을 때. 메시지는 사용자에게 그대로 보여 준다. */
export class ProfileError extends Error {}

/**
 * 기본 팔레트: DawnBringer 32 (DB32). 도트 작업에서 널리 쓰이는 공개 범용 팔레트.
 * https://lospec.com/palette-list/dawnbringer-32
 */
const DB32 = [
  '#000000', '#222034', '#45283c', '#663931', '#8f563b', '#df7126', '#d9a066', '#eec39a',
  '#fbf236', '#99e550', '#6abe30', '#37946e', '#4b692f', '#524b24', '#323c39', '#3f3f74',
  '#306082', '#5b6ee1', '#639bff', '#5fcde4', '#cbdbfc', '#ffffff', '#9badb7', '#847e87',
  '#696a6a', '#595652', '#76428a', '#ac3232', '#d95763', '#d77bba', '#8f974a', '#8a6f30',
];

const DEFAULT_PRESETS: CanvasPreset[] = [
  { width: 16, height: 24, label: '' },
  { width: 32, height: 48, label: '' },
  { width: 64, height: 96, label: '' },
  { width: 128, height: 192, label: '' },
  { width: 32, height: 32, label: '32×32 타일' },
];

const DEFAULT_EXPORT: ExportSpec = {
  sheetColumns: 8,
  framePadding: 0,
  jsonFormat: 'pixel-forge-v1',
  frameNamePattern: '{animation}_{index}',
};

/** 처음 쓰는 사람에게 만들어 주는 "기본" 프로필 내용. 팔레트 고정은 꺼져 있다. */
export function defaultProfileData(name = '기본'): ProfileData {
  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    name,
    description: '',
    palette: { colors: DB32.map((hex) => ({ hex, name: '' })), locked: false },
    canvasPresets: DEFAULT_PRESETS.map((p) => ({ ...p })),
    export: { ...DEFAULT_EXPORT },
    ai: { worldbook: '', promptPrefix: '', promptSuffix: '', styleRefPaths: [], loraId: '' },
  };
}

export function presetLabel(preset: CanvasPreset): string {
  return preset.label || `${preset.width}×${preset.height}`;
}

/** `#abc`, `abc`, `#AABBCC`, `aabbcc`을 소문자 `#rrggbb`로. 아니면 null. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let hex = value.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(hex)) hex = [...hex].map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/.test(hex) ? `#${hex}` : null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown, max: number, fallback = ''): string => (typeof v === 'string' ? v.slice(0, max) : fallback);
/** 앞뒤 공백을 지운 뒤 길이를 자른다. */
const trimmed = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const int = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(Math.round(v), min), max) : fallback;

/** 같은 색이 여러 번 있으면 처음 것만 남긴다. */
export function normalizeColors(value: unknown): PaletteColor[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const colors: PaletteColor[] = [];
  for (const item of value) {
    const hex = normalizeHex(isRecord(item) ? item.hex : item);
    if (!hex || seen.has(hex)) continue;
    seen.add(hex);
    colors.push({ hex, name: isRecord(item) ? trimmed(item.name, LIMITS.colorName) : '' });
    if (colors.length >= LIMITS.colors) break;
  }
  return colors;
}

function normalizePresets(value: unknown): CanvasPreset[] {
  if (!Array.isArray(value)) return DEFAULT_PRESETS.map((p) => ({ ...p }));
  const presets: CanvasPreset[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const width = int(item.width, MIN_CANVAS_SIZE, MAX_CANVAS_SIZE, NaN);
    const height = int(item.height, MIN_CANVAS_SIZE, MAX_CANVAS_SIZE, NaN);
    if (Number.isNaN(width) || Number.isNaN(height)) continue;
    presets.push({ width, height, label: trimmed(item.label, LIMITS.presetLabel) });
    if (presets.length >= LIMITS.presets) break;
  }
  return presets;
}

/**
 * 어디서 왔든(저장소, 가져온 파일) 프로필 내용을 규격에 맞춘다.
 * 빠진 항목은 기본값으로 채우고, 범위 밖 값은 자르거나 버린다. 읽을 수 없는 경우만 ProfileError.
 */
export function normalizeProfileData(raw: unknown): ProfileData {
  if (!isRecord(raw)) throw new ProfileError('프로필 형식이 아닙니다.');
  const version = raw.schemaVersion ?? PROFILE_SCHEMA_VERSION;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new ProfileError('프로필 버전(schemaVersion)을 읽을 수 없습니다.');
  }
  if (version > PROFILE_SCHEMA_VERSION) {
    throw new ProfileError('더 새로운 버전의 편집기에서 만든 프로필입니다. 편집기를 새로고침한 뒤 다시 시도해 주세요.');
  }

  const defaults = defaultProfileData();
  const palette = isRecord(raw.palette) ? raw.palette : {};
  const colors = 'colors' in palette ? normalizeColors(palette.colors) : defaults.palette.colors;
  const exp = isRecord(raw.export) ? raw.export : {};
  const ai = isRecord(raw.ai) ? raw.ai : {};

  return {
    schemaVersion: PROFILE_SCHEMA_VERSION,
    name: trimmed(raw.name, LIMITS.name) || '이름 없는 프로필',
    description: text(raw.description, LIMITS.description),
    // 색이 하나도 없으면 칠할 수 있는 색이 없으므로 고정하지 않는다.
    palette: { colors, locked: palette.locked === true && colors.length > 0 },
    canvasPresets: normalizePresets(raw.canvasPresets),
    export: {
      sheetColumns: int(exp.sheetColumns, 1, 64, DEFAULT_EXPORT.sheetColumns),
      framePadding: int(exp.framePadding, 0, 16, DEFAULT_EXPORT.framePadding),
      jsonFormat: trimmed(exp.jsonFormat, 40) || DEFAULT_EXPORT.jsonFormat,
      frameNamePattern: trimmed(exp.frameNamePattern, 80) || DEFAULT_EXPORT.frameNamePattern,
    },
    ai: {
      worldbook: text(ai.worldbook, LIMITS.worldbook),
      promptPrefix: text(ai.promptPrefix, LIMITS.promptAffix),
      promptSuffix: text(ai.promptSuffix, LIMITS.promptAffix),
      styleRefPaths: Array.isArray(ai.styleRefPaths)
        ? ai.styleRefPaths.filter((p): p is string => typeof p === 'string').slice(0, LIMITS.styleRefs)
        : [],
      loraId: text(ai.loraId, 200),
    },
  };
}

/** 저장소에서 읽은 값을 프로필로. id가 없으면 읽을 수 없는 것으로 본다. */
export function normalizeStoredProfile(raw: unknown): Profile {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '') throw new ProfileError('프로필 id가 없습니다.');
  const now = Date.now();
  return {
    ...normalizeProfileData(raw),
    id: raw.id,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
  };
}

/** 파일로 내보낼 내용(id·시각은 빼고, 사람이 읽기 좋게 들여쓰기). */
export function profileToJson(profile: ProfileData): string {
  const { schemaVersion, name, description, palette, canvasPresets, export: exp, ai } = profile;
  return `${JSON.stringify({ schemaVersion, name, description, palette, canvasPresets, export: exp, ai }, null, 2)}\n`;
}

export function profileFromJson(json: string): ProfileData {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ProfileError('JSON 파일을 읽을 수 없습니다.');
  }
  return normalizeProfileData(raw);
}

/** 파일 이름에 쓸 수 없는 글자를 `_`로 바꾼다. */
export function profileFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name);
  return `${safe || 'profile'}${PROFILE_FILE_SUFFIX}`;
}

/** 이미 있는 이름이면 ` (2)`, ` (3)`…을 붙인다. */
export function uniqueName(name: string, existing: readonly string[]): string {
  const taken = new Set(existing);
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = name.slice(0, LIMITS.name - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

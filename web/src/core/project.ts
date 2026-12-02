import {
  DEFAULT_ANIMATION,
  DEFAULT_FPS,
  MAX_ANIMATION_NAME_LENGTH,
  MAX_FPS,
  MAX_FRAMES,
  MAX_LAYERS,
  MAX_LAYER_NAME_LENGTH,
  MIN_FPS,
  type PixelDocument,
} from './document';
import type { PixelImage } from './pixelImage';
import { MAX_CANVAS_SIZE, MIN_CANVAS_SIZE } from './resize';

/**
 * 작품(project) 하나의 저장 형식.
 * 작품 정보 문서 하나 + 레이어 × 프레임마다 그림(PNG) 하나로 나눠 담는다(Firestore 문서 1MiB 제한).
 * 칠한 픽셀이 없는 그림은 저장하지 않는다(불러올 때 없으면 빈 그림).
 */
export const PROJECT_SCHEMA_VERSION = 1;
export const DEFAULT_PROJECT_NAME = '새 작품';
export const MAX_PROJECT_NAME_LENGTH = 40;

export class ProjectError extends Error {}

export interface LayerData {
  id: number;
  name: string;
  visible: boolean;
  /** AI 결과 레이어 (확정 전) */
  ai?: { jobId: string; candidate: number; targetLayerId: number };
}

export interface FrameData {
  id: number;
  animation: string;
}

/** 그림을 뺀 작품 구성 (크기·재생 속도·레이어·프레임 순서) */
export interface ProjectStructure {
  width: number;
  height: number;
  fps: number;
  /** 아래에서 위 순서 */
  layers: LayerData[];
  /** 재생 순서 */
  frames: FrameData[];
  /** 다음에 쓸 레이어·프레임 ID. 지운 것의 ID를 다시 쓰지 않아, 남은 그림이 엉뚱한 칸에 붙지 않는다. */
  nextLayerId: number;
  nextFrameId: number;
}

export interface ProjectMeta extends ProjectStructure {
  schemaVersion: number;
  id: string;
  name: string;
  /** 이 작품에 쓰는 작업 프로필 */
  profileId: string;
  /** 밀리초 */
  createdAt: number;
  updatedAt: number;
}

/** 그림 하나의 저장 이름. Firestore 문서 ID로도 쓴다. 예: `3_12` */
export const celId = (layerId: number, frameId: number): string => `${layerId}_${frameId}`;

/** 저장 이름에서 레이어·프레임 번호를 읽는다. 형식이 틀리면 null. */
export function parseCelId(id: string): { layerId: number; frameId: number } | null {
  const match = /^([1-9]\d{0,8})_([1-9]\d{0,8})$/.exec(id);
  return match ? { layerId: Number(match[1]), frameId: Number(match[2]) } : null;
}

/** 앞뒤 공백을 지우고 40자로 자른다. 비면 기본 이름. */
export function cleanProjectName(name: unknown): string {
  const clean = typeof name === 'string' ? name.trim().slice(0, MAX_PROJECT_NAME_LENGTH).trim() : '';
  return clean === '' ? DEFAULT_PROJECT_NAME : clean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const positiveId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) < 1e9;
const timeOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

function cleanText(v: unknown, max: number, fallback: string): string {
  const clean = typeof v === 'string' ? v.trim().slice(0, max).trim() : '';
  return clean === '' ? fallback : clean;
}

/**
 * 저장소에서 읽은 작품 정보를 검사하고 규격을 맞춘다. 읽을 수 없으면 ProjectError.
 * 레이어·프레임 ID가 겹치거나 개수가 범위를 벗어나면 읽지 않는다(그림과 짝이 맞지 않게 되므로).
 */
export function normalizeProjectMeta(raw: unknown): ProjectMeta {
  if (!isRecord(raw)) throw new ProjectError('작품 정보 형식이 올바르지 않습니다.');
  const version = raw.schemaVersion ?? PROJECT_SCHEMA_VERSION;
  if (typeof version !== 'number' || version > PROJECT_SCHEMA_VERSION) {
    throw new ProjectError('더 새로운 버전에서 저장한 작품입니다. 페이지를 새로고침해 주세요.');
  }
  if (typeof raw.id !== 'string' || raw.id === '') throw new ProjectError('작품 ID가 없습니다.');
  const size = (v: unknown) => Number.isInteger(v) && (v as number) >= MIN_CANVAS_SIZE && (v as number) <= MAX_CANVAS_SIZE;
  if (!size(raw.width) || !size(raw.height)) throw new ProjectError('작품 크기가 올바르지 않습니다.');

  if (!Array.isArray(raw.layers) || raw.layers.length < 1 || raw.layers.length > MAX_LAYERS) {
    throw new ProjectError('레이어 정보가 올바르지 않습니다.');
  }
  const layerIds = new Set<number>();
  const layers = raw.layers.map((l, i): LayerData => {
    if (!isRecord(l) || !positiveId(l.id) || layerIds.has(l.id)) throw new ProjectError('레이어 정보가 올바르지 않습니다.');
    layerIds.add(l.id);
    const layer: LayerData = { id: l.id, name: cleanText(l.name, MAX_LAYER_NAME_LENGTH, `레이어 ${i + 1}`), visible: l.visible !== false };
    const ai = l.ai;
    if (isRecord(ai) && typeof ai.jobId === 'string' && positiveId(ai.candidate) && positiveId(ai.targetLayerId)) {
      layer.ai = { jobId: ai.jobId.slice(0, 100), candidate: ai.candidate, targetLayerId: ai.targetLayerId };
    }
    return layer;
  });

  if (!Array.isArray(raw.frames) || raw.frames.length < 1 || raw.frames.length > MAX_FRAMES) {
    throw new ProjectError('프레임 정보가 올바르지 않습니다.');
  }
  const frameIds = new Set<number>();
  const frames = raw.frames.map((f): FrameData => {
    if (!isRecord(f) || !positiveId(f.id) || frameIds.has(f.id)) throw new ProjectError('프레임 정보가 올바르지 않습니다.');
    frameIds.add(f.id);
    return { id: f.id, animation: cleanText(f.animation, MAX_ANIMATION_NAME_LENGTH, DEFAULT_ANIMATION) };
  });

  const fps = Number.isInteger(raw.fps) ? Math.min(Math.max(raw.fps as number, MIN_FPS), MAX_FPS) : DEFAULT_FPS;
  const createdAt = timeOr(raw.createdAt, 0);
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: raw.id,
    name: cleanProjectName(raw.name),
    profileId: typeof raw.profileId === 'string' ? raw.profileId : '',
    createdAt,
    updatedAt: timeOr(raw.updatedAt, createdAt),
    width: raw.width as number,
    height: raw.height as number,
    fps,
    layers,
    frames,
    nextLayerId: nextId(raw.nextLayerId, layers),
    nextFrameId: nextId(raw.nextFrameId, frames),
  };
}

/** 저장된 다음 ID가 없거나 이미 쓰인 ID 이하이면 가장 큰 ID + 1 */
function nextId(raw: unknown, items: ReadonlyArray<{ id: number }>): number {
  const min = Math.max(...items.map((i) => i.id)) + 1;
  return positiveId(raw) && raw >= min ? raw : min;
}

/** 편집 중인 작품의 지금 구성 */
export function documentStructure(doc: PixelDocument): ProjectStructure {
  return {
    width: doc.width,
    height: doc.height,
    fps: doc.fps,
    layers: doc.layers.map((l) => ({ id: l.id, name: l.name, visible: l.visible, ...(l.ai ? { ai: { ...l.ai } } : {}) })),
    frames: doc.frames.map((f) => ({ id: f.id, animation: f.animation })),
    ...doc.idCounters,
  };
}

/** 저장할 그림 하나 (지금 있는 레이어 × 프레임) */
export interface CelRef {
  id: string;
  image: PixelImage;
}

export function documentCels(doc: PixelDocument): CelRef[] {
  return doc.frames.flatMap((f) => doc.layers.map((l) => ({ id: celId(l.id, f.id), image: doc.image(l.id, f.id) })));
}

/** 그림 저장 이름이 이 구성의 레이어·프레임 것인지 */
export function celBelongs(structure: ProjectStructure, id: string): boolean {
  const parsed = parseCelId(id);
  return (
    parsed !== null &&
    structure.layers.some((l) => l.id === parsed.layerId) &&
    structure.frames.some((f) => f.id === parsed.frameId)
  );
}

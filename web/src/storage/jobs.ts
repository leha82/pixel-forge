/**
 * AI 작업 큐 (Firestore `jobs/{jobId}`, 규격 shared/job.schema.json).
 * 웹은 작업 문서를 만들고 지켜보기만 하고, 연구실 GPU 워커가 가져가 처리한 뒤 결과 이미지 문서 경로를 적는다.
 * 실제 구현은 storage/cloud.ts(Firebase, 따로 불러옴). 여기에는 형식만 둔다.
 */

export type JobStatus = 'queued' | 'running' | 'done' | 'error';
/** 워커가 지금 하는 일 */
export type JobStage = 'expanding' | 'generating' | 'cleaning' | 'uploading';

/** 무엇을 그리는지: 인물·사물은 배경을 지운 스프라이트, 배경은 캔버스를 채운 장면 */
export type SubjectKind = 'character' | 'object' | 'scene';
export const SUBJECT_KIND_IDS: readonly SubjectKind[] = ['character', 'object', 'scene'];

/** 텍스트 생성 요청 (3단계) */
export interface GenerateRequest {
  kind: SubjectKind;
  /** 사용자 입력 (한국어 가능) */
  prompt: string;
  /** 프롬프트 보강(프로필 설정 반영) */
  expand: boolean;
  width: number;
  height: number;
  /** 후보 수 1~4 */
  count: number;
  profileId: string;
  seed: number;
}

export interface JobSnapshot {
  id: string;
  kind: SubjectKind;
  status: JobStatus;
  stage: JobStage | null;
  prompt: string;
  /** 실제로 모델에 들어간 영어 프롬프트 (워커가 적음) */
  promptExpanded: string | null;
  /** 결과 이미지 문서 경로 users/{uid}/images/{imageId} */
  resultPaths: string[];
  error: string | null;
  /** 요청 크기 */
  width: number;
  height: number;
  count: number;
  seed: number;
}

/** 연구실 GPU 상태 (워커가 `gpu/status`에 적음) */
export interface GpuStatus {
  /** 최근에 신호가 왔는지 */
  online: boolean;
  /** 대기 중인 작업 수 (모든 사용자) */
  queued: number;
  /** 지금 처리 중인지 */
  busy: boolean;
  model: string;
}

/** 워커 신호가 이보다 오래되면 꺼진 것으로 본다(ms). 워커는 2분마다 신호를 남긴다. */
export const GPU_OFFLINE_AFTER_MS = 5 * 60_000;
export const MAX_PROMPT_LENGTH = 500;
export const MAX_CANDIDATES = 4;

export interface JobService {
  submit(request: GenerateRequest): Promise<string>;
  /** 작업 문서를 지켜본다. 지워졌으면 null. */
  watch(id: string, onChange: (job: JobSnapshot | null) => void, onError: (error: unknown) => void): () => void;
  /** 아직 대기 중인 작업을 취소한다(문서 삭제). */
  cancel(id: string): Promise<void>;
  /** 결과 PNG들 */
  results(paths: readonly string[]): Promise<Uint8Array[]>;
  watchGpu(onChange: (status: GpuStatus) => void): () => void;
}

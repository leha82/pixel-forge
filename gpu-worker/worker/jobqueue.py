"""Firestore 작업 큐 (jobs/{jobId}, 규격 shared/job.schema.json).

- `status == 'queued'`인 작업을 지켜보다가 하나씩(만든 순서대로) 가져가 처리한다.
- 가져갈 때는 트랜잭션으로 'running'으로 바꿔 두 번 처리하지 않는다.
- 결과 PNG는 users/{uid}/images/{imageId} 문서에 담고(Storage 없음), 작업에 경로를 적는다.
- gpu/status에 온라인 신호·대기 건수를 남긴다(웹 상단 바 칩).
"""

from __future__ import annotations

import queue
import threading
import time
import traceback
from dataclasses import dataclass
from datetime import datetime, timezone

from . import config
from .pixels import clean, encode_png, parse_hex
from .prompting import KINDS, Expander, PromptRules, direct_prompt


class JobError(Exception):
    """사용자에게 보여 줄 실패 사유(한국어)"""


@dataclass
class GenerateJob:
    id: str
    uid: str
    prompt: str
    expand: bool
    width: int
    height: int
    count: int
    profile_id: str
    seed: int
    kind: str = "character"


def parse_job(job_id: str, data: dict) -> GenerateJob:
    """작업 문서를 검사한다. 규칙(firestore.rules)과 같은 한도를 한 번 더 확인한다."""
    if data.get("type") != "generate":
        raise JobError("이 워커가 아직 처리하지 못하는 작업 종류입니다.")
    params = data.get("params") or {}

    def integer(value, low, high, name):
        if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
            raise JobError(f"{name} 값이 올바르지 않습니다.")
        return value

    prompt = data.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > config.MAX_PROMPT:
        raise JobError("프롬프트가 비었거나 너무 깁니다.")
    kind = params.get("kind", "character")
    if kind not in KINDS:
        raise JobError("그릴 대상(인물·사물·배경) 값이 올바르지 않습니다.")
    uid = data.get("uid")
    if not isinstance(uid, str) or not uid:
        raise JobError("요청한 사용자가 없습니다.")
    return GenerateJob(
        id=job_id,
        uid=uid,
        prompt=prompt.strip(),
        expand=data.get("expand") is not False,
        width=integer(params.get("width"), config.MIN_SIZE, config.MAX_SIZE, "가로"),
        height=integer(params.get("height"), config.MIN_SIZE, config.MAX_SIZE, "세로"),
        count=integer(params.get("count"), 1, config.MAX_COUNT, "후보 수"),
        profile_id=str(params.get("profileId") or ""),
        seed=integer(params.get("seed", 0), 0, 2**31 - 1, "시드"),
        kind=kind,
    )


class Worker:
    def __init__(self, db, generator, expander: Expander):
        from google.cloud import firestore

        self.db = db
        self.fs = firestore
        self.generator = generator
        self.expander = expander
        self.pending: "queue.Queue[str]" = queue.Queue()
        self.queued_ids: set[str] = set()
        self.running = ""
        self.lock = threading.Lock()
        self.stop = threading.Event()

    # ── 상태 신호 ──

    def heartbeat(self, online: bool = True) -> None:
        with self.lock:
            queued = len(self.queued_ids)
            running = self.running
        try:
            self.db.collection("gpu").document("status").set(
                {
                    "online": online,
                    "lastSeen": self.fs.SERVER_TIMESTAMP,
                    "queued": queued,
                    "running": running,
                    "model": config.IMAGE_MODEL_LABEL,
                    "workerId": config.WORKER_ID,
                }
            )
        except Exception as e:  # noqa: BLE001
            print(f"[worker] 상태 신호를 남기지 못했습니다: {e}")

    def _heartbeat_loop(self) -> None:
        while not self.stop.wait(config.HEARTBEAT_SECONDS):
            self.heartbeat()

    # ── 큐 ──

    def _on_queued(self, snapshots, _changes, _read_time) -> None:
        """대기 중인 작업 목록이 바뀔 때 (Firestore 리스너 스레드)"""
        docs = sorted(snapshots, key=lambda d: (d.get("createdAt") or datetime.max.replace(tzinfo=timezone.utc)))
        with self.lock:
            fresh = [d.id for d in docs if d.id not in self.queued_ids]
            self.queued_ids = {d.id for d in docs}
        for job_id in fresh:
            self.pending.put(job_id)
        self.heartbeat()

    def _claim(self, job_id: str) -> dict | None:
        """아직 대기 중이면 'running'으로 바꾸고 문서 내용을 돌려준다."""
        ref = self.db.collection("jobs").document(job_id)
        transaction = self.db.transaction()

        @self.fs.transactional
        def claim(tx):
            snap = ref.get(transaction=tx)
            if not snap.exists or snap.get("status") != "queued":
                return None
            tx.update(ref, {"status": "running", "stage": "expanding", "workerId": config.WORKER_ID, "startedAt": self.fs.SERVER_TIMESTAMP})
            return snap.to_dict()

        return claim(transaction)

    def _count_today(self, uid: str) -> int:
        """사용자의 오늘(UTC) 작업 수를 하나 늘리고 늘린 값을 돌려준다."""
        day = datetime.now(timezone.utc).strftime("%Y%m%d")
        ref = self.db.collection("usage").document(f"{uid}_{day}")
        transaction = self.db.transaction()

        @self.fs.transactional
        def bump(tx):
            snap = ref.get(transaction=tx)
            count = (snap.get("jobs") if snap.exists else 0) or 0
            tx.set(ref, {"uid": uid, "day": day, "jobs": count + 1})
            return count + 1

        return bump(transaction)

    def _update(self, job_id: str, fields: dict) -> None:
        self.db.collection("jobs").document(job_id).update(fields)

    def _requeue_stale(self) -> None:
        """이 워커가 처리하다 꺼진 작업은 다시 대기열로 (워커가 하나뿐이라는 전제)."""
        stale = self.db.collection("jobs").where(filter=self.fs.FieldFilter("status", "==", "running")).stream()
        for doc in stale:
            if doc.get("workerId") == config.WORKER_ID:
                print(f"[worker] 끝내지 못한 작업을 다시 대기열에: {doc.id}")
                doc.reference.update({"status": "queued", "stage": self.fs.DELETE_FIELD})

    # ── 처리 ──

    def process(self, job_id: str) -> None:
        data = self._claim(job_id)
        if data is None:
            return  # 취소됐거나 다른 곳에서 가져감
        with self.lock:
            self.running = job_id
        self.heartbeat()
        started = time.time()
        print(f"[worker] 작업 {job_id} 시작: {data.get('prompt')!r}")
        try:
            job = parse_job(job_id, data)
            if self._count_today(job.uid) > config.DAILY_JOB_LIMIT:
                raise JobError(f"오늘 작업 한도({config.DAILY_JOB_LIMIT}건)를 넘었습니다. 내일 다시 해 주세요.")
            profile = self._profile(job.uid, job.profile_id)
            rules = PromptRules.from_profile(profile)
            palette = parse_hex([c.get("hex", "") for c in ((profile or {}).get("palette") or {}).get("colors") or [] if isinstance(c, dict)])

            # 1) 프롬프트 보강
            prompt = direct_prompt(job.prompt, rules, job.width, job.height, job.kind)
            if job.expand:
                try:
                    prompt = self.expander.expand(job.prompt, rules, job.width, job.height, job.kind)
                except Exception as e:  # noqa: BLE001 — 보강이 안 되면 보강 없이 간다
                    print(f"[worker] 프롬프트 보강 실패, 보강 없이 진행: {e}")
            self._update(job_id, {"promptExpanded": prompt, "stage": "generating"})
            t_prompt = time.time()

            # 2) 생성
            images = self.generator.generate(prompt, job.width, job.height, job.count, job.seed, job.kind)
            t_generate = time.time()

            # 3) 픽셀 정리 · 팔레트 고정
            self._update(job_id, {"stage": "cleaning"})
            cleaned = [clean(image, job.width, job.height, palette, job.kind) for image in images]
            t_clean = time.time()

            # 4) 결과 올리기 (이미지 문서, 1장에 1문서)
            self._update(job_id, {"stage": "uploading"})
            batch = self.db.batch()
            paths = []
            for i, rgba in enumerate(cleaned):
                ref = self.db.collection("users").document(job.uid).collection("images").document()
                batch.set(
                    ref,
                    {
                        "kind": "ai",
                        "subject": job.kind,
                        "jobId": job_id,
                        "candidate": i + 1,
                        "width": job.width,
                        "height": job.height,
                        "png": encode_png(rgba),
                        "createdAt": self.fs.SERVER_TIMESTAMP,
                    },
                )
                paths.append(ref.path)
            batch.commit()
            self._update(
                job_id,
                {
                    "status": "done",
                    "stage": self.fs.DELETE_FIELD,
                    "resultPaths": paths,
                    "finishedAt": self.fs.SERVER_TIMESTAMP,
                    "timings": {
                        "prompt": round(t_prompt - started, 2),
                        "generate": round(t_generate - t_prompt, 2),
                        "clean": round(t_clean - t_generate, 2),
                        "total": round(time.time() - started, 2),
                    },
                },
            )
            print(f"[worker] 작업 {job_id} 완료 ({time.time() - started:.1f}초): {prompt}")
        except JobError as e:
            print(f"[worker] 작업 {job_id} 거절: {e}")
            self._fail(job_id, str(e))
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._fail(job_id, f"워커 오류: {type(e).__name__}")
        finally:
            with self.lock:
                self.running = ""
            self.heartbeat()

    def _fail(self, job_id: str, message: str) -> None:
        try:
            self._update(job_id, {"status": "error", "stage": self.fs.DELETE_FIELD, "error": message, "finishedAt": self.fs.SERVER_TIMESTAMP})
        except Exception as e:  # noqa: BLE001
            print(f"[worker] 실패 상태를 적지 못했습니다: {e}")

    def _profile(self, uid: str, profile_id: str) -> dict | None:
        if not profile_id:
            return None
        snap = self.db.collection("users").document(uid).collection("profiles").document(profile_id).get()
        return snap.to_dict() if snap.exists else None

    # ── 실행 ──

    def run(self) -> None:
        self._requeue_stale()
        watch = (
            self.db.collection("jobs")
            .where(filter=self.fs.FieldFilter("status", "==", "queued"))
            .on_snapshot(self._on_queued)
        )
        threading.Thread(target=self._heartbeat_loop, daemon=True).start()
        self.heartbeat()
        print(f"[worker] 작업을 기다립니다 ({config.WORKER_ID}). 멈추려면 Ctrl+C")
        try:
            while not self.stop.is_set():
                try:
                    job_id = self.pending.get(timeout=1.0)
                except queue.Empty:
                    continue
                self.process(job_id)
        except KeyboardInterrupt:
            print("[worker] 멈춥니다.")
        finally:
            self.stop.set()
            watch.unsubscribe()
            self.heartbeat(online=False)


def connect():
    """서비스 계정 키로 Firestore에 연결한다."""
    import firebase_admin
    from firebase_admin import credentials, firestore

    if not config.CREDENTIALS.exists():
        raise SystemExit(
            f"서비스 계정 키가 없습니다: {config.CREDENTIALS}\n"
            "Firebase 콘솔 → 프로젝트 설정 → 서비스 계정 → 새 비공개 키 생성으로 받은 파일을 이 경로에 두세요.\n"
            "(이 파일은 절대 커밋하거나 다른 곳에 보내지 않습니다)"
        )
    firebase_admin.initialize_app(credentials.Certificate(str(config.CREDENTIALS)))
    return firestore.client()

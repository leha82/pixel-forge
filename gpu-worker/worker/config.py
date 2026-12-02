"""워커 설정. 값은 환경 변수로 바꿀 수 있다(PIXELFORGE_로 시작)."""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # gpu-worker/

# 모델·캐시는 레포 밖으로 나가지 않게 gpu-worker/models/ 아래에 둔다(git 무시).
MODELS_DIR = Path(os.environ.get("PIXELFORGE_MODELS_DIR", ROOT / "models"))
os.environ.setdefault("HF_HOME", str(MODELS_DIR / "huggingface"))
# transformers 5는 허브의 최적화 커널(liger 등)을 기본으로 불러오는데, triton이 필요해 Windows에서는 실패한다.
os.environ.setdefault("USE_HUB_KERNELS", "NO")
OUTPUTS_DIR = Path(os.environ.get("PIXELFORGE_OUTPUTS_DIR", ROOT / "outputs"))

# 서비스 계정 키: 이 PC에만 둔다. 레포에 커밋하지 않는다(.gitignore: gpu-worker/secrets/).
CREDENTIALS = Path(
    os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", ROOT / "secrets" / "service-account.json")
)

# 생성 모델 (상업 이용 가능한 것만: docs/PLAN.md "AI 모델·도구와 라이선스")
IMAGE_MODEL = os.environ.get("PIXELFORGE_IMAGE_MODEL", "black-forest-labs/FLUX.2-klein-4B")  # Apache 2.0
IMAGE_MODEL_LABEL = "FLUX.2 klein 4B"
PIXEL_LORA = os.environ.get("PIXELFORGE_PIXEL_LORA", "Limbicnation/pixel-art-lora")  # Apache 2.0
# 이 LoRA는 메타데이터에 rsLoRA(r 64, alpha 128)로 적혀 있어 diffusers가 alpha/√r = 16배로 적용하는데,
# 그대로 쓰면 결과가 검게 망가진다. 1/8(= 1/√64)로 낮추면 의도한 세기(alpha/r = 2)가 된다. (2026-12 확인)
PIXEL_LORA_SCALE = float(os.environ.get("PIXELFORGE_PIXEL_LORA_SCALE", "0.125"))
# 프롬프트 보강용 언어 모델
TEXT_MODEL = os.environ.get("PIXELFORGE_TEXT_MODEL", "Qwen/Qwen3-4B-Instruct-2507")  # Apache 2.0

# 생성 해상도: 긴 변 기준(LoRA가 512×512로 학습됨), 16의 배수
GENERATE_LONG_SIDE = int(os.environ.get("PIXELFORGE_GENERATE_LONG_SIDE", "512"))
GENERATE_STEPS = int(os.environ.get("PIXELFORGE_GENERATE_STEPS", "4"))
GENERATE_GUIDANCE = float(os.environ.get("PIXELFORGE_GENERATE_GUIDANCE", "1.0"))

# 사용자별 하루 작업 수 상한 (GPU 독점 방지)
DAILY_JOB_LIMIT = int(os.environ.get("PIXELFORGE_DAILY_JOB_LIMIT", "100"))
# 상태 신호 간격(초). 웹은 5분 넘게 신호가 없으면 오프라인으로 본다.
HEARTBEAT_SECONDS = int(os.environ.get("PIXELFORGE_HEARTBEAT_SECONDS", "120"))
WORKER_ID = os.environ.get("PIXELFORGE_WORKER_ID", "lab-gpu-1")

# 작업 문서 검사 한도 (firestore.rules와 같게)
MIN_SIZE = 8
MAX_SIZE = 256
MAX_COUNT = 4
MAX_PROMPT = 500

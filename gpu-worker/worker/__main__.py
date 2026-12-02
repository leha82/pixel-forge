"""실행

    .venv\\Scripts\\python -m worker              작업 큐를 지켜보며 처리 (서비스 계정 키 필요)
    .venv\\Scripts\\python -m worker try "요청"   Firestore 없이 이 PC에서 바로 생성해 outputs/에 저장 (점검용)
    .venv\\Scripts\\python -m worker download     모델을 미리 내려받기 (약 25GB)
"""

from __future__ import annotations

import argparse
import sys
import time

from . import config  # HF_HOME을 먼저 정한다


def cmd_try(args) -> None:
    from PIL import Image

    from .generation import ImageGenerator
    from .pixels import clean, parse_hex
    from .prompting import Expander, PromptRules, direct_prompt

    width, height = (int(v) for v in args.size.lower().split("x"))
    rules = PromptRules(worldbook=args.worldbook or "")
    palette = parse_hex(args.palette.split(",")) if args.palette else parse_hex(DB32)
    config.OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)

    started = time.time()
    if args.no_expand:
        prompt = direct_prompt(args.prompt, rules, width, height, args.kind)
    else:
        prompt = Expander(config.TEXT_MODEL).expand(args.prompt, rules, width, height, args.kind)
    print(f"프롬프트 ({time.time() - started:.1f}초): {prompt}")

    generator = ImageGenerator()
    t0 = time.time()
    generator.load()
    print(f"모델 준비 {time.time() - t0:.1f}초")
    t0 = time.time()
    images = generator.generate(prompt, width, height, args.count, args.seed, args.kind)
    print(f"생성 {len(images)}장 {time.time() - t0:.1f}초")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    for i, image in enumerate(images, start=1):
        image.save(config.OUTPUTS_DIR / f"{stamp}-{i}-raw.png")
        t0 = time.time()
        rgba = clean(image, width, height, palette, args.kind)
        scale = max(1, 256 // max(width, height))
        Image.fromarray(rgba, "RGBA").save(config.OUTPUTS_DIR / f"{stamp}-{i}.png")
        Image.fromarray(rgba, "RGBA").resize((width * scale, height * scale), Image.NEAREST).save(config.OUTPUTS_DIR / f"{stamp}-{i}-x{scale}.png")
        print(f"  후보 {i}: 정리 {time.time() - t0:.2f}초 → {config.OUTPUTS_DIR / f'{stamp}-{i}.png'}")


def cmd_download(_args) -> None:
    from huggingface_hub import snapshot_download

    for repo in (config.IMAGE_MODEL, config.PIXEL_LORA, config.TEXT_MODEL):
        # 단일 파일 체크포인트(flux-2-klein-4b.safetensors, 약 7.8GB)는 diffusers가 쓰지 않으므로 받지 않는다.
        print(f"내려받는 중: {repo}")
        snapshot_download(repo, ignore_patterns=["flux-2-klein-4b.safetensors", "*.comfyui.safetensors", "samples/*"])
    print(f"완료: {config.MODELS_DIR}")


def cmd_run(_args) -> None:
    from .generation import ImageGenerator
    from .jobqueue import Worker, connect
    from .prompting import Expander

    db = connect()
    generator = ImageGenerator()
    expander = Expander(config.TEXT_MODEL)
    print("[worker] 모델을 불러오는 중…")
    t0 = time.time()
    expander.load()
    generator.load()
    print(f"[worker] 모델 준비 {time.time() - t0:.1f}초")
    Worker(db, generator, expander).run()


# 점검용 기본 팔레트 (DawnBringer 32, 웹의 기본 프로필과 같음)
DB32 = (
    "#000000,#222034,#45283c,#663931,#8f563b,#df7126,#d9a066,#eec39a,#fbf236,#99e550,#6abe30,#37946e,#4b692f,"
    "#524b24,#323c39,#3f3f74,#306082,#5b6ee1,#639bff,#5fcde4,#cbdbfc,#ffffff,#9badb7,#847e87,#696a6a,#595652,"
    "#76428a,#ac3232,#d95763,#d77bba,#8f974a,#8a6f30"
).split(",")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")  # Windows 콘솔에서 한글이 깨지지 않게
    parser = argparse.ArgumentParser(prog="python -m worker", description="pixel-forge 연구실 GPU 워커")
    sub = parser.add_subparsers(dest="command")
    t = sub.add_parser("try", help="Firestore 없이 바로 생성해 보기")
    t.add_argument("prompt")
    t.add_argument("--size", default="32x48", help="출력 크기 (예: 16x24)")
    t.add_argument("--count", type=int, default=4)
    t.add_argument("--kind", choices=["character", "object", "scene"], default="character", help="인물·사물·배경")
    t.add_argument("--seed", type=int, default=0)
    t.add_argument("--no-expand", action="store_true", help="프롬프트 보강 끄기")
    t.add_argument("--worldbook", help="세계관 설정 (프로필 AI 설정 대신)")
    t.add_argument("--palette", help="팔레트 #rrggbb,#rrggbb,... (기본 DB32)")
    t.set_defaults(func=cmd_try)
    d = sub.add_parser("download", help="모델 미리 내려받기")
    d.set_defaults(func=cmd_download)
    args = parser.parse_args()
    (getattr(args, "func", None) or cmd_run)(args)


if __name__ == "__main__":
    main()

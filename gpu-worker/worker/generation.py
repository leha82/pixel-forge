"""이미지 생성: FLUX.2 [klein] 4B + 도트 LoRA (둘 다 Apache 2.0, 상업 이용 가능)."""

from __future__ import annotations

from PIL import Image

from . import config


def generate_size(width: int, height: int, long_side: int = config.GENERATE_LONG_SIDE) -> tuple[int, int]:
    """출력 비율에 맞춘 생성 해상도. 긴 변이 `long_side`, 16의 배수, 짧은 변은 256 이상."""
    if width >= height:
        gw = long_side
        gh = round(long_side * height / width / 16) * 16
    else:
        gh = long_side
        gw = round(long_side * width / height / 16) * 16
    return max(256, gw), max(256, gh)


class ImageGenerator:
    """처음 쓸 때 모델을 불러온다(약 16GB 내려받기, 약 13~16GB VRAM)."""

    def __init__(self, model_id: str = config.IMAGE_MODEL, lora_id: str = config.PIXEL_LORA):
        self.model_id = model_id
        self.lora_id = lora_id
        self._pipe = None

    def load(self) -> None:
        if self._pipe is not None:
            return
        import torch
        from diffusers import Flux2KleinPipeline

        pipe = Flux2KleinPipeline.from_pretrained(self.model_id, torch_dtype=torch.bfloat16)
        if self.lora_id:
            pipe.load_lora_weights(self.lora_id, adapter_name="pixel")
            pipe.set_adapters(["pixel"], adapter_weights=[config.PIXEL_LORA_SCALE])
        pipe.to("cuda")
        pipe.set_progress_bar_config(disable=True)
        self._pipe = pipe

    def generate(self, prompt: str, width: int, height: int, count: int, seed: int, kind: str = "character") -> list[Image.Image]:
        """후보 `count`장. 후보마다 시드를 하나씩 늘려 같은 요청이면 같은 결과가 나온다.

        도트 LoRA는 캐릭터 스프라이트로 학습되어 배경 장면(kind 'scene')에서는 끈다(기본 모델도 도트풍을 잘 그린다).
        """
        import torch

        self.load()
        if self.lora_id:
            self._pipe.set_adapters(["pixel"], adapter_weights=[0.0 if kind == "scene" else config.PIXEL_LORA_SCALE])
        gw, gh = generate_size(width, height)
        generators = [torch.Generator(device="cuda").manual_seed(seed + i) for i in range(count)]
        with torch.inference_mode():
            result = self._pipe(
                prompt=prompt,
                width=gw,
                height=gh,
                num_inference_steps=config.GENERATE_STEPS,
                guidance_scale=config.GENERATE_GUIDANCE,
                num_images_per_prompt=count,
                generator=generators,
            )
        return list(result.images)

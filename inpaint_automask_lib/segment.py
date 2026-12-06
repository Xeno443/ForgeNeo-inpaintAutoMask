"""Segmentation backend: image -> raw soft mask (PIL "L", same size as input).

One model is kept in RAM on the CPU (like sd-forge-rembg-inspyrenet) and
moved to the GPU only for a run; switching model drops the previous one.
Raw masks are cached per (image hash, model) so toggling character /
background or re-tuning in the canvas needs no re-run - post-processing
happens client-side.
"""

import hashlib
import os
import threading
from collections import OrderedDict

import numpy as np
import torch
from PIL import Image

from backend import memory_management

from . import models

VRAM_REQUIRED = 4 * 1024**3
CACHE_SIZE = 8

_lock = threading.Lock()
_runner = None
_runner_key = None
_cache = OrderedDict()


class InspyrenetRunner:
    """transparent-background library, weights in its default folder."""

    def __init__(self, mode):
        try:
            from transparent_background import Remover
        except ImportError as e:
            raise RuntimeError(f"could not load the transparent-background library ({e}). Restart the webui without --skip-install so the extension can install its packages.") from e

        self.remover = Remover(mode=mode, device="cpu")

    def predict(self, image, device):
        r = self.remover
        r.model.to(device)
        r.device = device
        try:
            return r.process(image, type="map").convert("L")
        finally:
            r.model.to("cpu")
            r.device = "cpu"


class BiRefNetRunner:
    """Vendored BiRefNet-V2 code, weights from HF into models/inpaint-automask/<key>/."""

    FILES = ["config.json", "model.safetensors", "LICENSE-DINOv3.md"]
    MEAN = torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1)
    STD = torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1)

    def __init__(self, key, repo):
        from safetensors.torch import load_file

        from .birefnet_v2.configuration_birefnet_v2 import BiRefNetV2Config
        from .birefnet_v2.modeling_birefnet_v2 import BiRefNetV2

        d = models.weights_dir(key)
        if not all(os.path.isfile(os.path.join(d, f)) for f in self.FILES):
            from huggingface_hub import snapshot_download

            print(f"[Inpaint Auto-Mask] downloading {repo} to {d}")
            snapshot_download(repo, allow_patterns=self.FILES, local_dir=d)

        config = BiRefNetV2Config.from_json_file(os.path.join(d, "config.json"))
        model = BiRefNetV2(config)
        model.load_state_dict(load_file(os.path.join(d, "model.safetensors")), strict=True)
        # Must stay float32: fp16 gives NaN, the model autocasts to bf16 on CUDA itself.
        self.model = model.float().eval()
        self.size = tuple(config.size)  # (W, H)

    def predict(self, image, device):
        x = torch.from_numpy(np.array(image.resize(self.size, Image.BILINEAR))).float()
        x = ((x.permute(2, 0, 1).unsqueeze(0) / 255.0) - self.MEAN) / self.STD

        self.model.to(device)
        try:
            with torch.inference_mode():
                pred = self.model(x.to(device))[-1].sigmoid()[0, 0].float().cpu().numpy()
        finally:
            self.model.to("cpu")

        mask = Image.fromarray((pred * 255).clip(0, 255).astype(np.uint8))
        return mask.resize(image.size, Image.BILINEAR)


def _get_runner(key):
    global _runner, _runner_key

    if _runner_key != key:
        _runner = None
        _runner_key = None

        m = models.MODELS[key]
        if m["kind"] == "inspyrenet":
            _runner = InspyrenetRunner(m["mode"])
        else:
            _runner = BiRefNetRunner(key, m["repo"])
        _runner_key = key

    return _runner


def unload():
    global _runner, _runner_key
    with _lock:
        _runner = None
        _runner_key = None
        _cache.clear()


def raw_mask(image_bytes, key):
    """image_bytes: encoded image (PNG). Returns (L mask, cached)."""
    if key not in models.MODELS:
        raise KeyError(key)

    cache_key = (hashlib.sha1(image_bytes).hexdigest(), key)

    with _lock:
        if cache_key in _cache:
            _cache.move_to_end(cache_key)
            return _cache[cache_key], True

        from io import BytesIO

        image = Image.open(BytesIO(image_bytes)).convert("RGB")
        runner = _get_runner(key)

        # Wait for a running generation to finish instead of competing for VRAM.
        from modules.call_queue import queue_lock

        with queue_lock:
            device = memory_management.get_torch_device()
            memory_management.free_memory(VRAM_REQUIRED, device)
            try:
                mask = runner.predict(image, device)
            finally:
                memory_management.soft_empty_cache()

        _cache[cache_key] = mask
        while len(_cache) > CACHE_SIZE:
            _cache.popitem(last=False)

        return mask, False

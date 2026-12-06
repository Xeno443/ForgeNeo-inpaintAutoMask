"""Segmentation models offered in the canvas dropdown.

InSPyReNet: transparent-background library, weights in its default folder
(~/.transparent-background, shared with sd-forge-rembg-inspyrenet/ComfyUI).
BiRefNet-V2: vendored model code, weights from HF into
<models_path>/inpaint-automask/<key>/. All weights download on first use.
"""

import os

from modules.paths_internal import models_path

MODELS = {
    "inspyrenet-base": {"label": "InSPyReNet base", "kind": "inspyrenet", "mode": "base"},
    "inspyrenet-fast": {"label": "InSPyReNet fast", "kind": "inspyrenet", "mode": "fast"},
    "birefnet-v2": {"label": "BiRefNet-V2 DIS5K", "kind": "birefnet-v2", "repo": "ZhengPeng7/BiRefNet-V2-DIS5K"},
    "birefnet-v2-lite": {"label": "BiRefNet-V2 lite", "kind": "birefnet-v2", "repo": "ZhengPeng7/BiRefNet-V2_lite-DIS5K"},
    "birefnet-v2-hrsod": {"label": "BiRefNet-V2 HRSOD", "kind": "birefnet-v2", "repo": "ZhengPeng7/BiRefNet-V2-HRSOD"},
}

DEFAULT_MODEL = "inspyrenet-base"
DEFAULT_VISIBLE = ["inspyrenet-base", "birefnet-v2"]

LABELS = {key: m["label"] for key, m in MODELS.items()}
KEYS_BY_LABEL = {m["label"]: key for key, m in MODELS.items()}


def weights_dir(key):
    """Folder for a BiRefNet-V2 model's weights (not used for InSPyReNet)."""
    return os.path.join(models_path, "inpaint-automask", key)

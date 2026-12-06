import base64
from io import BytesIO

import gradio as gr
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from modules import errors, script_callbacks, shared
from inpaint_automask_lib import models, segment

SECTION = ("inpaint_automask", "Inpaint Auto-Mask")
API = "/inpaint-automask"


class MaskRequest(BaseModel):
    image: str  # data URL or bare base64 of the canvas background PNG
    model: str


def on_ui_settings():
    labels = list(models.LABELS.values())

    shared.opts.add_option(
        "inpaint_automask_visible_models",
        shared.OptionInfo(
            [models.LABELS[k] for k in models.DEFAULT_VISIBLE],
            "Models in the inpaint canvas dropdown",
            gr.CheckboxGroup,
            {"choices": labels},
            section=SECTION,
            category_id="ui",
        ),
    )
    shared.opts.add_option(
        "inpaint_automask_default_model",
        shared.OptionInfo(
            models.LABELS[models.DEFAULT_MODEL],
            "Default model",
            gr.Dropdown,
            {"choices": labels},
            section=SECTION,
            category_id="ui",
        ),
    )


def visible_models():
    keys = [models.KEYS_BY_LABEL[label] for label in shared.opts.data.get("inpaint_automask_visible_models", []) if label in models.KEYS_BY_LABEL]
    if not keys:
        keys = list(models.DEFAULT_VISIBLE)

    default = models.KEYS_BY_LABEL.get(shared.opts.data.get("inpaint_automask_default_model", ""), models.DEFAULT_MODEL)
    if default not in keys:
        default = keys[0]

    return keys, default


def on_app_started(_demo, app: FastAPI):
    def get_models():
        keys, default = visible_models()
        return {"models": [{"key": k, "label": models.LABELS[k]} for k in keys], "default": default}

    def post_mask(req: MaskRequest):
        if req.model not in models.MODELS:
            return JSONResponse({"error": f"unknown model: {req.model}"}, status_code=400)

        data = req.image.split(",", 1)[1] if req.image.startswith("data:") else req.image
        try:
            image_bytes = base64.b64decode(data)
        except ValueError:
            return JSONResponse({"error": "image is not valid base64"}, status_code=400)

        try:
            mask, cached = segment.raw_mask(image_bytes, req.model)
        except Exception as e:
            errors.report(f"[Inpaint Auto-Mask] mask failed ({req.model})", exc_info=True)
            return JSONResponse({"error": f"{type(e).__name__}: {e}"}, status_code=500)

        buf = BytesIO()
        mask.save(buf, format="PNG")
        return {"mask": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode(), "cached": cached}

    app.add_api_route(f"{API}/models", get_models, methods=["GET"])
    app.add_api_route(f"{API}/mask", post_mask, methods=["POST"])


script_callbacks.on_ui_settings(on_ui_settings)
script_callbacks.on_app_started(on_app_started)
script_callbacks.on_script_unloaded(segment.unload)

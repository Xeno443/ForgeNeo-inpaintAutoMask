# ForgeNeo-inpaintAutoMask

One-click character / background masking for the inpaint canvas of **Forge Neo**.

The extension adds a bar below the inpaint canvas:

| Control | Effect |
|---|---|
| **Mask character** | Runs the selected model and replaces the drawing with a mask of the main subject |
| **Mask background** | The same, inverted: masks everything except the main subject |
| **Model** | Segmentation model to use (see below) |
| **Grow** | Grows (+) or shrinks (-) the masked area, -32 to 32 pixels |
| **Threshold** | How confident the model must be for a pixel to count as subject, 1 to 254 (default 128). Higher drops faint areas. |

- **Undo:** each auto-mask is one step of the canvas's undo history (Ctrl + Z or the undo
  button). Moving the sliders right after a run updates that same step. After manual strokes
  or an undo, moving them adds a new step.
- **Editing:** the result is ordinary brush paint. Paint or erase on top of it as usual.
- **Look:** the mask uses the brush's look: the high-contrast pattern, or the brush colour and
  mask alpha.
- **Hard edges:** the mask is binary because Forge Neo turns every inpaint mask into a hard
  black/white mask before generating anyway. Use Forge's own *Mask blur* to soften it.
- **Speed:** the model runs once per image and model. Switching between character and
  background, or moving the sliders, reuses that result and happens in the browser. If a
  generation is running, the mask request waits for it to finish.
- **Other canvases:** only the inpaint canvas gets the bar.

## Models

| Model | Notes |
|---|---|
| InSPyReNet base (default) | Good all-rounder. May leave faint grey on secondary objects; raise the threshold to drop it. |
| InSPyReNet fast | Faster, coarser |
| BiRefNet-V2 DIS5K | Sharp edges. Also masks prominent props (e.g. cars) as subject. |
| BiRefNet-V2 lite | Smaller, faster BiRefNet-V2 |
| BiRefNet-V2 HRSOD | BiRefNet-V2 trained for high-resolution salient objects |

These are salient-object models: they mask what stands out in the image, which is usually
(not always) the character.

*Settings → Inpaint Auto-Mask* chooses which models appear in the dropdown (by default
InSPyReNet base and BiRefNet-V2 DIS5K) and which one is preselected.

All weights are downloaded the first time a model is used:

- **InSPyReNet** (base: about 370 MB) goes to `~/.transparent-background/`, the
  `transparent-background` library's default folder. Other tools that use the library (e.g.
  `sd-forge-rembg-inspyrenet`) share these files.
- **BiRefNet-V2** goes to `models/inpaint-automask/<model>/` in the Forge folder, from
  Hugging Face (`ZhengPeng7/BiRefNet-V2-*`). `LICENSE-DINOv3.md` is stored next to the
  weights (see License).

The first InSPyReNet run after a start can take around 40 seconds while the library loads
and checks its weights file.

## Install

*Extensions → Install from URL* with `https://github.com/Xeno443/ForgeNeo-inpaintAutoMask`,
or clone / copy the folder into `extensions/`, then restart the UI.

On first start, `install.py` installs `transparent-background` 1.3.4, `albumentations`
2.0.8 and `albucore` 0.0.24 without their dependencies, so the webui's OpenCV is not
replaced. It also installs `timm`, `pymatting`, `easydict`, `gdown`, `wget`, `stringzilla`
and `simsimd` if they are missing. These are the same packages and pinned versions that
`sd-forge-rembg-inspyrenet` installs, so the two extensions don't overwrite each other's
packages.

The script hooks Forge Neo's own inpaint canvas (`ForgeCanvas.prototype.init`) without
changing it. Only tested with Forge Neo.

## License

The extension is MIT licensed, see [LICENSE](LICENSE).

- `inpaint_automask_lib/birefnet_v2/`: model code copied from
  [BiRefNet-V2](https://github.com/ZhengPeng7/BiRefNet-V2) by Peng Zheng, MIT. See the
  [LICENSE](inpaint_automask_lib/birefnet_v2/LICENSE) in that folder.
- BiRefNet-V2 weights: not included in this repository. They use a DINOv3 backbone, so the
  **DINOv3 License** applies to them (`LICENSE-DINOv3.md`, downloaded with the weights). It
  allows commercial use but has use restrictions and is not an OSI open-source license.
- InSPyReNet: through the
  [transparent-background](https://github.com/plemeri/transparent-background) library, MIT.

// Inpaint Auto-Mask - adds one-click character / background masking to Forge Neo's
// inpaint canvas (img2maskimg) by wrapping the original ForgeCanvas.
//
// The canvas stays Forge's: brush, upload, undo, send-to-inpaint all keep
// working. This script wraps ForgeCanvas.prototype.init (like the
// ForgeNeo-inpaintFill extension) and adds a bar below the inpaint canvas:
//   - "Mask character" / "Mask background" run the selected model on the
//     server (/inpaint-automask/mask) and replace the drawing with the result as
//     one normal undo step (fc.saveState()).
//   - Grow/shrink and threshold re-process the cached raw mask client-side
//     (binary only: Forge thresholds inpaint masks at 128 anyway). While the auto-mask step is still the
//     current undo step it is edited in place; after manual strokes (or an
//     undo) a change pushes a new step.

(function () {
    "use strict";

    const TAG = "[Inpaint Auto-Mask]";
    const API = "/inpaint-automask";

    // ---------- mask processing on Uint8Array (0-255, w*h) ----------

    // Van Herk / Gil-Werman running max/min along rows or columns, O(n) for any radius.
    function runFilter1D(src, dst, w, h, r, horizontal, isMax) {
        const len = horizontal ? w : h;
        const lines = horizontal ? h : w;
        const step = horizontal ? 1 : w;
        const k = 2 * r + 1;
        const padded = len + 2 * r;
        const line = new Uint8Array(padded);
        const g = new Uint8Array(padded);
        const hh = new Uint8Array(padded);
        const pad = isMax ? 0 : 255;
        const pick = isMax ? (a, b) => (a > b ? a : b) : (a, b) => (a < b ? a : b);

        for (let l = 0; l < lines; l++) {
            const base = horizontal ? l * w : l;
            line.fill(pad);
            for (let i = 0; i < len; i++) line[i + r] = src[base + i * step];

            for (let i = 0; i < padded; i++) g[i] = i % k === 0 ? line[i] : pick(g[i - 1], line[i]);
            for (let i = padded - 1; i >= 0; i--) hh[i] = (i % k === k - 1 || i === padded - 1) ? line[i] : pick(hh[i + 1], line[i]);

            for (let i = 0; i < len; i++) {
                // window [i, i + 2r] in padded coordinates
                dst[base + i * step] = pick(hh[i], g[i + 2 * r]);
            }
        }
    }

    function morph(mask, w, h, r, isMax) {
        if (r <= 0) return mask;
        const tmp = new Uint8Array(w * h);
        const out = new Uint8Array(w * h);
        runFilter1D(mask, tmp, w, h, r, true, isMax);
        runFilter1D(tmp, out, w, h, r, false, isMax);
        return out;
    }

    // Binary mask only: Forge Neo thresholds every inpaint mask at 128 before
    // generation (img2img.py), so soft edges / feathering never reach it -
    // softening is Forge's own "Mask blur".
    function processMask(raw, w, h, p) {
        const n = w * h;
        let m = new Uint8Array(n);
        const t = p.threshold;
        for (let i = 0; i < n; i++) {
            const v = p.invert ? 255 - raw[i] : raw[i];
            m[i] = v >= t ? 255 : 0;
        }
        if (p.grow > 0) m = morph(m, w, h, p.grow, true);
        else if (p.grow < 0) m = morph(m, w, h, -p.grow, false);
        return m;
    }

    // ---------- painting onto the ForgeCanvas drawing layer ----------

    // Replace the drawing with the mask, painted the way the canvas paints a brush stroke.
    function paintMask(fc, alpha, w, h) {
        const canvas = fc.drawingCanvas_ || document.getElementById(`drawingCanvas_${fc.uuid}`);
        const m = document.createElement("canvas");
        m.width = w;
        m.height = h;
        const mctx = m.getContext("2d");
        const data = mctx.createImageData(w, h);
        for (let i = 0; i < alpha.length; i++) data.data[i * 4 + 3] = alpha[i];
        mctx.putImageData(data, 0, 0);

        const f = document.createElement("canvas");
        f.width = w;
        f.height = h;
        const fctx = f.getContext("2d");
        let opacity = Number(fc.scribbleAlpha);
        if (fc.contrast_scribbles && fc.contrast_pattern) {
            fctx.fillStyle = fc.contrast_pattern; // high-contrast checkerboard brush
            opacity = 100;
        } else {
            fctx.fillStyle = fc.scribbleColor;
            if (fc.scribbleAlphaFixed) { // as handleDraw: opaque pixels, transparency on the element
                canvas.style.opacity = Number(fc.scribbleAlpha) / 100.0;
                opacity = 100;
            }
        }
        fctx.fillRect(0, 0, w, h);
        fctx.globalCompositeOperation = "destination-in";
        fctx.drawImage(m, 0, 0);

        const ctx = canvas.getContext("2d");
        ctx.save();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = Math.max(0, Math.min(1, opacity / 100.0));
        ctx.drawImage(f, 0, 0);
        ctx.restore();
    }

    function currentImageData(fc) {
        const canvas = fc.drawingCanvas_;
        return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    }

    // ---------- UI ----------

    function el(tag, attrs, children) {
        const e = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs || {})) {
            if (k === "text") e.textContent = v;
            else e.setAttribute(k, v);
        }
        for (const c of children || []) e.appendChild(c);
        return e;
    }

    function slider(label, min, max, step, value) {
        const input = el("input", { type: "range", min, max, step, value });
        const out = el("span", { class: "inpaint-automask-value", text: String(value) });
        const wrap = el("label", { class: "inpaint-automask-slider" }, [el("span", { text: label }), input, out]);
        // Filled part left of the thumb, like Gradio's slider (background-size of the gradient).
        const fill = () => { input.style.backgroundSize = `${((input.value - min) / (max - min)) * 100}% 100%`; };
        input.addEventListener("input", () => { out.textContent = input.value; fill(); });
        fill();
        return { wrap, input };
    }

    class InpaintAutoMask {
        constructor(fc) {
            this.fc = fc;
            this.raw = null;         // { img, model, w, h, data: Uint8Array }
            this.invert = false;
            this.autoEntry = null;   // history entry of the current auto-mask step
            this.pending = 0;
            this.busy = false;
            this.buildUi();
            this.loadModels();
        }

        buildUi() {
            const fc = this.fc;
            this.btnChar = el("button", { class: "inpaint-automask-btn", title: "Mask the main subject (replaces the drawing, undoable)", text: "Mask character" });
            this.btnBg = el("button", { class: "inpaint-automask-btn", title: "Mask everything except the main subject (replaces the drawing, undoable)", text: "Mask background" });
            this.model = el("select", { class: "inpaint-automask-select", title: "Segmentation model" });
            this.grow = slider("Grow", -32, 32, 1, 0);
            this.grow.wrap.title = "Grow (+) or shrink (-) the masked area in pixels";
            this.threshold = slider("Threshold", 1, 254, 1, 128);
            this.threshold.wrap.title = "Model confidence needed to count as subject: higher drops faint areas";
            this.status = el("span", { class: "inpaint-automask-status" });

            this.bar = el("div", { class: "inpaint-automask-bar", id: `inpaintAutoMaskBar_${fc.uuid}` }, [
                this.btnChar, this.btnBg, el("span", { class: "inpaint-automask-select-wrap" }, [this.model]), this.grow.wrap, this.threshold.wrap, this.status,
            ]);

            const container = document.getElementById(`container_${fc.uuid}`);
            container.insertAdjacentElement("afterend", this.bar);

            this.btnChar.addEventListener("click", (e) => { e.preventDefault(); this.run(false); });
            this.btnBg.addEventListener("click", (e) => { e.preventDefault(); this.run(true); });

            const live = () => this.schedulePreview();
            const commit = () => this.commit();
            for (const s of [this.grow, this.threshold]) {
                s.input.addEventListener("input", live);
                s.input.addEventListener("change", commit);
            }
        }

        async loadModels() {
            try {
                const res = await fetch(`${API}/models`);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const info = await res.json();
                this.model.replaceChildren(...info.models.map((m) => el("option", { value: m.key, text: m.label })));
                this.model.value = info.default;
            } catch (err) {
                this.setStatus(`model list failed: ${err.message}`, true);
            }
        }

        setStatus(text, error) {
            this.status.textContent = text || "";
            this.status.classList.toggle("inpaint-automask-error", !!error);
        }

        setBusy(busy) {
            this.busy = busy;
            this.btnChar.disabled = busy;
            this.btnBg.disabled = busy;
            this.model.disabled = busy;
        }

        params() {
            return {
                invert: this.invert,
                threshold: Number(this.threshold.input.value),
                grow: Number(this.grow.input.value),
            };
        }

        rawValid() {
            const r = this.raw;
            const canvas = this.fc.drawingCanvas_;
            return r && r.img === this.fc.img && r.w === canvas.width && r.h === canvas.height;
        }

        async fetchRaw(model) {
            const res = await fetch(`${API}/mask`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ image: this.fc.img, model }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);

            const img = new Image();
            await new Promise((resolve, reject) => {
                img.onload = resolve;
                img.onerror = () => reject(new Error("could not decode mask"));
                img.src = body.mask;
            });
            const c = document.createElement("canvas");
            c.width = img.width;
            c.height = img.height;
            const ctx = c.getContext("2d");
            ctx.drawImage(img, 0, 0);
            const px = ctx.getImageData(0, 0, c.width, c.height).data;
            const data = new Uint8Array(c.width * c.height);
            for (let i = 0; i < data.length; i++) data[i] = px[i * 4];
            return { w: c.width, h: c.height, data };
        }

        async run(invert) {
            const fc = this.fc;
            if (this.busy) return;
            if (!fc.img) {
                this.setStatus("load an image first", true);
                return;
            }
            const model = this.model.value;
            this.invert = invert;
            this.setBusy(true);
            try {
                if (!(this.rawValid() && this.raw.model === model)) {
                    this.setStatus("running model...");
                    const img = fc.img;
                    const r = await this.fetchRaw(model);
                    if (fc.img !== img) throw new Error("image changed while the model ran");
                    const canvas = fc.drawingCanvas_;
                    if (r.w !== canvas.width || r.h !== canvas.height) throw new Error(`mask size ${r.w}x${r.h} does not match canvas ${canvas.width}x${canvas.height}`);
                    this.raw = { img, model, ...r };
                }
                this.apply(true);
                this.setStatus("");
            } catch (err) {
                console.error(TAG, err);
                this.setStatus(err.message, true);
            } finally {
                this.setBusy(false);
            }
        }

        // Paint the processed mask; newStep forces a new undo step.
        apply(newStep) {
            const fc = this.fc;
            const r = this.raw;
            paintMask(fc, processMask(r.data, r.w, r.h, this.params()), r.w, r.h);

            const top = fc.history[fc.historyIndex];
            if (!newStep && this.autoEntry && top === this.autoEntry) {
                // still the current undo step: edit it in place
                const entry = currentImageData(fc);
                fc.history[fc.historyIndex] = entry;
                this.autoEntry = entry;
                fc.updateDrawingData();
            } else {
                fc.saveState();
                this.autoEntry = fc.history[fc.historyIndex];
            }
        }

        // Live preview while dragging: canvas only, no history / textarea writes.
        schedulePreview() {
            if (!this.rawValid() || this.busy || this.pending) return;
            this.pending = requestAnimationFrame(() => {
                this.pending = 0;
                if (!this.rawValid()) return;
                const r = this.raw;
                paintMask(this.fc, processMask(r.data, r.w, r.h, this.params()), r.w, r.h);
            });
        }

        // Slider released: write the result into history + the generation input.
        commit() {
            if (!this.rawValid() || this.busy) return;
            if (this.pending) {
                cancelAnimationFrame(this.pending);
                this.pending = 0;
            }
            this.apply(false);
        }
    }

    function attach(fc) {
        if (fc.no_scribbles || fc.__inpaintAutoMask) return;
        const container = document.getElementById(`container_${fc.uuid}`);
        if (!container || !container.closest("#img2maskimg")) return;
        fc.__inpaintAutoMask = new InpaintAutoMask(fc);
    }

    function patch() {
        if (typeof ForgeCanvas === "undefined") return false;
        if (ForgeCanvas.prototype.__inpaintAutoMaskPatched) return true;
        const init = ForgeCanvas.prototype.init;
        ForgeCanvas.prototype.init = function () {
            const result = init.apply(this, arguments);
            try {
                attach(this);
            } catch (err) {
                console.error(TAG, err);
            }
            return result;
        };
        ForgeCanvas.prototype.__inpaintAutoMaskPatched = true;
        return true;
    }

    // The canvas script may load after this one (extension load order): wait for ForgeCanvas.
    if (!patch()) {
        const timer = setInterval(() => { if (patch()) clearInterval(timer); }, 50);
        setTimeout(() => {
            clearInterval(timer);
            if (typeof ForgeCanvas === "undefined") console.warn(TAG, "ForgeCanvas not found - Inpaint Auto-Mask not available");
        }, 60000);
    }
})();

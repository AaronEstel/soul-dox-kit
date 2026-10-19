#!/usr/bin/env python3
"""
Caption service for Soul Dox — runs on a GPU machine (developed on Ubuntu with an RTX 3090).
Accepts base64 images via HTTP, runs Qwen2.5-VL captioning + WD14 tagging.

Setup:
  pip install flask requests pillow onnxruntime-gpu huggingface_hub numpy
  ollama pull qwen2.5vl:7b

Run:
  python3 scripts/caption_service.py

Then from Windows machine: node scripts/caption-images.js
"""

import base64
import csv
import json
import logging
import os
from io import BytesIO

import numpy as np
import requests
from flask import Flask, jsonify, request
from huggingface_hub import hf_hub_download
from PIL import Image
import onnxruntime as ort

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger(__name__)

OLLAMA_URL    = "http://localhost:11434/api/generate"
OLLAMA_MODEL  = os.environ.get("OLLAMA_MODEL", "qwen2.5vl:7b")
WD14_REPO     = os.environ.get("WD14_REPO", "SmilingWolf/wd-vit-tagger-v3")
WD14_THRESHOLD = float(os.environ.get("WD14_THRESHOLD", "0.35"))

app = Flask(__name__)

# ---------------------------------------------------------------------------
# WD14 tagger
# ---------------------------------------------------------------------------

wd14_session: ort.InferenceSession = None
wd14_tags: list[str] = []

def load_wd14():
    global wd14_session, wd14_tags
    log.info(f"Downloading WD14 model from {WD14_REPO} (cached after first run)...")
    model_path = hf_hub_download(WD14_REPO, "model.onnx")
    tags_path  = hf_hub_download(WD14_REPO, "selected_tags.csv")

    wd14_session = ort.InferenceSession(
        model_path,
        providers=['CUDAExecutionProvider', 'CPUExecutionProvider'],
    )

    with open(tags_path, 'r', encoding='utf-8') as f:
        wd14_tags = [row['name'] for row in csv.DictReader(f)]

    log.info(f"WD14 ready: {len(wd14_tags)} tags, providers: {wd14_session.get_providers()}")


def run_wd14(image_bytes: bytes) -> list[str]:
    img = Image.open(BytesIO(image_bytes)).convert('RGB')

    # Pad to square with white background, then resize to 448×448
    w, h = img.size
    max_dim = max(w, h)
    canvas = Image.new('RGB', (max_dim, max_dim), (255, 255, 255))
    canvas.paste(img, ((max_dim - w) // 2, (max_dim - h) // 2))
    canvas = canvas.resize((448, 448), Image.LANCZOS)

    arr = np.array(canvas, dtype=np.float32)
    arr = arr[:, :, ::-1]          # RGB → BGR (WD14 trained on BGR)
    arr = np.expand_dims(arr, 0)   # add batch dim

    input_name = wd14_session.get_inputs()[0].name
    probs = wd14_session.run(None, {input_name: arr})[0][0]

    return [tag for prob, tag in zip(probs, wd14_tags) if prob >= WD14_THRESHOLD]


# ---------------------------------------------------------------------------
# Qwen2.5-VL captioning via Ollama
# ---------------------------------------------------------------------------

def caption_with_qwen(image_bytes: bytes) -> str:
    b64 = base64.b64encode(image_bytes).decode()
    prompt = (
        "Describe this image for a personal life archive. Be specific about: "
        "the setting and location, what activity or moment is captured, "
        "the mood or emotion, any notable objects, and approximate time period "
        "if inferable from clothing, technology, or decor. "
        "Keep the description to 2–4 sentences."
    )
    try:
        resp = requests.post(OLLAMA_URL, json={
            "model": OLLAMA_MODEL,
            "prompt": prompt,
            "images": [b64],
            "stream": False,
        }, timeout=180)
        resp.raise_for_status()
        return resp.json().get("response", "").strip()
    except Exception as e:
        log.error(f"Ollama error: {e}")
        return f"[captioning error: {e}]"


# ---------------------------------------------------------------------------
# Flask routes
# ---------------------------------------------------------------------------

@app.route("/health", methods=["GET"])
def health():
    return jsonify({
        "status": "ok",
        "model": OLLAMA_MODEL,
        "wd14_repo": WD14_REPO,
        "wd14_tags": len(wd14_tags),
        "wd14_threshold": WD14_THRESHOLD,
    })


@app.route("/caption", methods=["POST"])
def caption():
    data = request.get_json()
    if not data or "image" not in data:
        return jsonify({"error": "missing 'image' (base64)"}), 400

    image_bytes = base64.b64decode(data["image"])

    caption_text = caption_with_qwen(image_bytes)
    tags = run_wd14(image_bytes)

    return jsonify({"caption": caption_text, "tags": tags})


# ---------------------------------------------------------------------------

if __name__ == "__main__":
    load_wd14()
    log.info("Starting caption service on :5555")
    app.run(host="0.0.0.0", port=5555, threaded=False)  # threaded=False: GPU not reentrant

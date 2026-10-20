"""Transcribe recordings locally with Whisper, writing "<file>.txt" beside each (skipping ones that have one).

Usage: python scripts/transcribe-audio.py <file or folder> [...] [--list files.txt] [--model medium] [--language en]

Needs the openai-whisper package (pip install openai-whisper) and ffmpeg, either on the PATH or the copy the
imageio-ffmpeg package ships. Uses the GPU when torch sees one. Nothing leaves the machine; the model downloads
once into ~/.cache/whisper.
"""
import argparse
import os
import shutil
import subprocess
import sys

import numpy as np

AUDIO = {'.amr', '.m4a', '.mp3', '.wav', '.ogg', '.opus', '.oga', '.aac', '.flac', '.3gp', '.wma', '.webm', '.mp4'}


def ffmpeg():
    exe = shutil.which('ffmpeg')
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        sys.exit('ffmpeg not found: install it or `pip install imageio-ffmpeg`')


def load(path, exe):
    """16 kHz mono float32, the way whisper.load_audio does it, with an explicit ffmpeg."""
    out = subprocess.run([exe, '-nostdin', '-i', path, '-f', 's16le', '-ac', '1', '-ar', '16000', '-'],
                         capture_output=True, check=True).stdout
    return np.frombuffer(out, np.int16).astype(np.float32) / 32768.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('paths', nargs='*')
    ap.add_argument('--list', help='a text file with one path per line')
    ap.add_argument('--model', default='medium')
    ap.add_argument('--language', default=None)
    args = ap.parse_args()
    files = []
    paths = list(args.paths)
    if args.list:
        with open(args.list, encoding='utf-8') as fh:
            paths += [line.strip() for line in fh if line.strip()]
    for p in paths:
        if os.path.isdir(p):
            for root, _, names in os.walk(p):
                files += [os.path.join(root, n) for n in sorted(names) if os.path.splitext(n)[1].lower() in AUDIO]
        elif os.path.splitext(p)[1].lower() in AUDIO:
            files.append(p)
    todo = [f for f in files if not os.path.exists(f + '.txt')]
    print(f'{len(files)} recordings, {len(todo)} to transcribe')
    if not todo:
        return
    exe = ffmpeg()
    # faster-whisper when installed: several times faster, and its voice-activity filter skips music and noise,
    # where plain Whisper invents words. Otherwise openai-whisper.
    try:
        # on Windows the CUDA libraries it needs (cuBLAS, cuDNN) usually come with PyTorch; let it find them there
        try:
            import torch
            lib = os.path.join(os.path.dirname(torch.__file__), 'lib')
            if os.name == 'nt' and os.path.isdir(lib):
                os.add_dll_directory(lib)
                os.environ['PATH'] = lib + os.pathsep + os.environ.get('PATH', '')
        except ImportError:
            pass
        from faster_whisper import WhisperModel
        try:
            model = WhisperModel(args.model, device='cuda', compute_type='float16')
        except Exception:
            model = WhisperModel(args.model, device='cpu', compute_type='int8')

        def run(audio):
            segments, info = model.transcribe(audio, language=args.language, vad_filter=True)
            return ' '.join(s.text.strip() for s in segments).strip(), info.language
    except ImportError:
        import torch
        import whisper
        model = whisper.load_model(args.model, device='cuda' if torch.cuda.is_available() else 'cpu')

        def run(audio):
            result = model.transcribe(audio, language=args.language, fp16=torch.cuda.is_available())
            return result['text'].strip(), result.get('language', '?')
    for f in todo:
        try:
            audio = load(f, exe)
        except subprocess.CalledProcessError as e:
            # a video with no sound at all (Twitter's GIFs are saved as silent .mp4s) makes ffmpeg fail with no output
            # stream: write an empty transcript so it counts as done, like a clip with no speech
            if b'does not contain any stream' in (e.stderr or b'') or b'matches no streams' in (e.stderr or b''):
                audio = np.zeros(0, np.float32)
            else:
                print(f'{os.path.basename(f)}: ffmpeg could not read it; skipped')
                continue
        if not len(audio):
            with open(f + '.txt', 'w', encoding='utf-8') as out:
                out.write('\n')
            print(f'{os.path.basename(f)}: no audio track')
            continue
        text, lang = run(audio)
        result = {'language': lang}
        with open(f + '.txt', 'w', encoding='utf-8') as out:
            out.write(text + '\n')
        print(f'{os.path.basename(f)}: {len(audio) / 16000:.0f} s, {len(text)} characters ({result.get("language", "?")})')


if __name__ == '__main__':
    main()

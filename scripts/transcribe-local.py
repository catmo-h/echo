#!/usr/bin/env python3
"""Local CPU transcription worker. JSON-lines on stdout are a machine protocol."""
import argparse
import json
import math
import os
import sys
from pathlib import Path


def emit(**event):
    print(json.dumps(event, ensure_ascii=False), flush=True)


def uncertain_word(text, probability):
    return probability < 0.3 and (len(''.join(c for c in text if c.isalpha())) > 3 or
                                  any('\u3040' <= c <= '\u30ff' or '\u3400' <= c <= '\u9fff' for c in text))


def bundled_model_path(model, directory):
    """Resolve a downloaded snapshot directly: running an app must not edit its bundle."""
    explicit = Path(model)
    if explicit.is_absolute() and explicit.is_dir():
        return str(explicit)
    root = Path(directory)
    for repository in sorted(root.glob('models--*--faster-whisper-' + model)):
        reference = repository / 'refs' / 'main'
        revisions = []
        if reference.is_file():
            revision = reference.read_text().strip()
            if revision and '/' not in revision and '..' not in revision:
                revisions.append(repository / 'snapshots' / revision)
        snapshots = repository / 'snapshots'
        if snapshots.is_dir():
            revisions.extend(sorted(snapshots.iterdir(), reverse=True))
        for snapshot in revisions:
            if (snapshot / 'model.bin').is_file() and (snapshot / 'config.json').is_file():
                return str(snapshot)
    return None


def audio_windows(filename, seconds=None):
    """Decode bounded PCM windows, preserving every resampled sample in order."""
    import av
    import numpy as np
    rate = 16000
    if seconds is None:
        # Streaming recognition needs cues just past each three-minute publication
        # boundary. A 180-second decode block can hold those cues for another 180 seconds.
        seconds = 45 if filename == '-' else 180
    capacity = int(seconds * rate)
    if capacity <= 0:
        raise ValueError('Invalid audio window size')
    buffer = np.empty(capacity, dtype=np.float32)
    filled = offset = 0

    def cut_position():
        # Prefer a quiet boundary near the end instead of cutting a spoken word.
        block = rate // 20
        first = max(0, filled - 5 * rate)
        tail = buffer[first:filled]
        blocks = len(tail) // block
        if blocks < 3:
            return filled
        energy = np.mean(tail[:blocks * block].reshape(blocks, block) ** 2, axis=1)
        for end in range(blocks, 2, -1):
            if np.all(energy[end - 3:end] < 0.00001):
                return first + (end - 1) * block
        return filled

    source = sys.stdin.buffer if filename == '-' else filename
    options = {'format': 's16le', 'options': {'sample_rate': '16000', 'channels': '1'}} if filename == '-' else {}
    with av.open(source, mode='r', metadata_errors='ignore', **options) as container:
        duration = float(container.duration or 0) / av.time_base
        resampler = av.audio.resampler.AudioResampler(format='s16', layout='mono', rate=rate)

        def frames():
            source = iter(container.decode(audio=0))
            while True:
                try:
                    frame = next(source)
                except StopIteration:
                    break
                except av.error.InvalidDataError:
                    continue
                frame.pts = None
                yield from resampler.resample(frame)
            yield from resampler.resample(None)

        for frame in frames():
            samples = frame.to_ndarray().reshape(-1)
            position = 0
            while position < len(samples):
                count = min(capacity - filled, len(samples) - position)
                buffer[filled:filled + count] = samples[position:position + count].astype(np.float32) / 32768.0
                filled += count
                position += count
                if filled == capacity:
                    cut = cut_position()
                    yield offset / rate, buffer[:cut].copy(), duration
                    offset += cut
                    buffer[:filled - cut] = buffer[cut:filled]
                    filled -= cut
        if filled:
            yield offset / rate, buffer[:filled].copy(), duration


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--input', required=True)
    p.add_argument('--output', required=True)
    p.add_argument('--model', default='tiny.en')
    p.add_argument('--language', choices=['en', 'ja', 'auto'], default='en')
    p.add_argument('--model-dir', required=True)
    p.add_argument('--model-cache-dir', help='Writable cache for models not bundled with the app')
    p.add_argument('--start-at', type=float, default=0, help='Skip recognition before the published source boundary')
    p.add_argument('--duration-file', help='Private numeric source-duration metadata from the media downloader')
    p.add_argument('--proofread', help='Path to private platform-word metadata for an absolute PCM range')
    p.add_argument('--check', action='store_true')
    args = p.parse_args()
    cache_dir = args.model_cache_dir or args.model_dir
    os.environ.setdefault('HF_HOME', str(Path(cache_dir).resolve()))
    os.environ.setdefault('HF_HUB_DISABLE_TELEMETRY', '1')
    from faster_whisper import WhisperModel
    local_model = bundled_model_path(args.model, args.model_dir) or bundled_model_path(args.model, cache_dir)
    # A bundled English verifier can handle short voices masked by music.
    # Preserve custom model choices and the standard no-track ASR configuration.
    if args.proofread and args.model in ('tiny.en', 'tiny') and args.language == 'en':
        local_model = bundled_model_path('small.en', args.model_dir) or local_model
    emit(stage='model', message='正在加载本地语音模型' if local_model else '正在准备语音模型；首次使用需要下载')
    model = WhisperModel(local_model or args.model, device='cpu', compute_type='int8',
                         download_root=cache_dir, cpu_threads=min(4 if args.proofread else 8, os.cpu_count() or 4))
    if args.check:
        emit(stage='ready')
        return
    if args.proofread:
        import runpy
        import numpy as np
        verify = runpy.run_path(str(Path(__file__).with_name('proofread.py')))['verify']
        job = json.loads(Path(args.proofread).read_text())
        start, end = job['start'], job['end']
        if not 0 <= start < end or end - start > 300:
            raise ValueError('Invalid acoustic window')
        first = round(start * 16000)
        audio = np.fromfile(args.input, dtype='<i2', offset=2 * first, count=round(end * 16000)-first)
        if not len(audio):
            raise ValueError('Missing PCM audio')
        result = verify(model, audio.astype(np.float32)/32768.0, job['words'], start, args.language, job['manual'])
        Path(args.output).write_text(json.dumps(result, ensure_ascii=False))
        return
    out, languages = [], {}
    if not math.isfinite(args.start_at) or args.start_at < 0:
        raise ValueError('Invalid recognition start')
    first_sample = math.ceil(args.start_at * 16000)
    duration, decoded_duration, detected_language, language_probability = 0, 0, None, 0
    for offset, audio, source_duration in audio_windows(args.input):
        known_duration = source_duration
        if args.duration_file:
            try:
                value = float(Path(args.duration_file).read_text()[:128].strip())
                if math.isfinite(value) and value > 0:
                    known_duration = max(known_duration, value)
            except (OSError, ValueError):
                pass
        decoded_duration = offset + len(audio) / 16000
        duration = max(duration, known_duration, decoded_duration)
        skip_samples = max(0, first_sample - round(offset * 16000))
        if skip_samples >= len(audio):
            continue
        if skip_samples:
            audio = audio[skip_samples:]
            offset += skip_samples / 16000
        emit(stage='decode', windowStart=offset, windowDuration=len(audio) / 16000,
             message='正在分段解码音频')
        segments, info = model.transcribe(audio, language=None if args.language == 'auto' else args.language,
                                         beam_size=5, vad_filter=True, word_timestamps=True,
                                         condition_on_previous_text=False)
        if detected_language is None:
            detected_language, language_probability = info.language, info.language_probability
        languages[info.language] = languages.get(info.language, 0) + 1
        for seg in segments:
            if seg.no_speech_prob > 0.8 and seg.avg_logprob < -1:
                continue
            words = [dict(start=offset + w.start, end=offset + w.end, word=w.word, probability=w.probability)
                     for w in (seg.words or [])]
            low_confidence_word = any(uncertain_word(w.word, w.probability) for w in (seg.words or []))
            out.append(dict(start=offset + seg.start, end=offset + seg.end, text=seg.text.strip(), words=words,
                            uncertain=seg.avg_logprob < -1.0 or low_confidence_word))
            emit(stage='transcribe', progress=min(1.0, out[-1]['end'] / known_duration) if known_duration > 0 else 0,
                 segment=out[-1])
    Path(args.output).write_text(json.dumps({'segments': out, 'duration': duration, 'decodedDuration': decoded_duration, 'language': detected_language,
                                           'languageProbability': language_probability, 'languages': languages}, ensure_ascii=False))
    emit(stage='complete', count=len(out))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Paths and credentials are intentionally excluded from the protocol.
        emit(stage='error', error=type(exc).__name__)
        raise SystemExit(1)

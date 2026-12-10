"""Analyse d'un fichier audio pour DiscoBot : temps, temps forts et chroma moyen.

Usage : python analyze.py <fichier>
Sortie (stdout, une ligne JSON) : {"beats": [s...], "downbeats": [s...], "chroma": [12 floats], "duration": s,
"bar_energy": [dB...], "tracker": "beat_this" | "librosa"} (énergie RMS de chaque mesure, entre deux temps forts consécutifs)
Le calcul du tempo, de la tonalité et de la structure se fait côté TypeScript (src/audio/analysis.ts, structure.ts).
"""

import json
import os
import subprocess
import sys
import traceback

# Au-delà, on n'analyse que le début : un mix d'une heure prendrait plus que le délai accordé (3 min).
MAX_SECONDS = 20 * 60


def beats_beat_this(y, sr):
    from beat_this.inference import Audio2Beats

    a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    beats, downbeats = a2b(y, sr)
    return list(beats), list(downbeats)


def beats_librosa(y, sr):
    """Secours : temps de librosa, temps forts placés sur la phase (1 temps sur 4) où les basses frappent le plus."""
    import librosa
    import numpy as np

    hop = 512
    env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop, fmax=250, n_mels=16)
    _, frames = librosa.beat.beat_track(onset_envelope=env, sr=sr, hop_length=hop)
    frames = np.asarray(frames, dtype=int)
    if len(frames) < 8:
        return [], []
    strength = [float(env[frames[p::4]].mean()) for p in range(4)]
    phase = int(np.argmax(strength))
    times = librosa.frames_to_time(frames, sr=sr, hop_length=hop)
    return list(times), list(times[phase::4])


def main() -> None:
    if len(sys.argv) != 2:
        print("usage: analyze.py <fichier>", file=sys.stderr)
        sys.exit(2)
    path = sys.argv[1]
    # Les bibliothèques écrivent parfois sur stdout (« Downloading: … » au premier lancement) :
    # tout part sur stderr, seul le JSON final reste sur stdout.
    real_stdout, sys.stdout = sys.stdout, sys.stderr

    import librosa
    import numpy as np

    # beat_this ne lit pas WebM/Opus (format du cache) : ffmpeg décode une seule fois, en mémoire.
    sr = 22050
    ffmpeg = os.environ.get("FFMPEG_PATH", "ffmpeg")
    pcm = subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", path, "-t", str(MAX_SECONDS), "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "pipe:1"],
        check=True,
        capture_output=True,
    ).stdout
    y = np.frombuffer(pcm, dtype=np.float32)
    if len(y) < sr * 10:
        print("fichier trop court ou illisible", file=sys.stderr)
        sys.exit(3)

    tracker = "beat_this"
    try:
        beats, downbeats = beats_beat_this(y, sr)
        if len(beats) < 8 or len(downbeats) < 4:
            raise RuntimeError(f"trop peu de temps ({len(beats)})")
    except Exception:  # noqa: BLE001 - toute erreur du modèle bascule sur le secours
        traceback.print_exc()
        tracker = "librosa"
        beats, downbeats = beats_librosa(y, sr)

    # tuning=0 : pas d’estimation d’accordage (piptrack + numba, inutile pour la tonalité et qui plante sur certaines versions).
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, tuning=0.0)
    mean = chroma.mean(axis=1)

    # Énergie par mesure : sert à trouver phrases, intros, outros et l'énergie du morceau (côté TypeScript).
    bar_energy = []
    for a, b in zip(downbeats[:-1], downbeats[1:]):
        seg = y[int(a * sr) : int(b * sr)]
        rms = float(np.sqrt(np.mean(seg.astype(np.float64) ** 2))) if len(seg) else 0.0
        bar_energy.append(round(20 * np.log10(max(rms, 1e-6)), 2))

    out = {
        "beats": [round(float(b), 4) for b in beats],
        "downbeats": [round(float(b), 4) for b in downbeats],
        "chroma": [round(float(c), 5) for c in np.asarray(mean)],
        "duration": round(float(len(y) / sr), 3),
        "bar_energy": bar_energy,
        "tracker": tracker,
    }
    real_stdout.write(json.dumps(out))


if __name__ == "__main__":
    main()

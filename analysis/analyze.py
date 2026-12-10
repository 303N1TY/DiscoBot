"""Analyse d'un fichier audio pour DiscoBot : temps, temps forts et chroma moyen.

Usage : python analyze.py <fichier>
Sortie (stdout, une ligne JSON) : {"beats": [s...], "downbeats": [s...], "chroma": [12 floats], "duration": s,
"bar_energy": [dB...]} (énergie RMS de chaque mesure, entre deux temps forts consécutifs)
Le calcul du tempo et de la tonalité se fait côté TypeScript (src/audio/analysis.ts).
"""

import json
import os
import subprocess
import sys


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
    from beat_this.inference import Audio2Beats

    # beat_this ne lit pas WebM/Opus (format du cache) : ffmpeg décode une seule fois, en mémoire.
    sr = 22050
    ffmpeg = os.environ.get("FFMPEG_PATH", "ffmpeg")
    pcm = subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", path, "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "pipe:1"],
        check=True,
        capture_output=True,
    ).stdout
    y = np.frombuffer(pcm, dtype=np.float32)

    a2b = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)
    beats, downbeats = a2b(y, sr)

    # tuning=0 : pas d’estimation d’accordage (piptrack + numba, inutile pour la tonalité et qui plante sur certaines versions).
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, tuning=0.0)
    mean = chroma.mean(axis=1)

    # Énergie par mesure : sert à trouver refrains, drops, intros et outros (côté TypeScript).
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
    }
    real_stdout.write(json.dumps(out))


if __name__ == "__main__":
    main()

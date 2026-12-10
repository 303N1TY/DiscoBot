"""Séparation voix / instrumental (htdemucs) d'une tranche de morceau, pour DiscoBot.

Usage : python stems.py <fichier> <début s> <durée s, 0 = jusqu'à la fin> <dossier de sortie>
Écrit <dossier>/vocals.flac et <dossier>/no_vocals.flac (48 kHz stéreo, alignés sur le début de la tranche)
puis imprime une ligne JSON {"vocals": chemin, "no_vocals": chemin, "seconds": durée traitée}.
Le décodage et l'écriture passent par ffmpeg (aucune dépendance aux backends audio de torchaudio).
"""

import json
import os
import subprocess
import sys


def main() -> None:
    if len(sys.argv) != 5:
        print("usage: stems.py <fichier> <début> <durée> <dossier>", file=sys.stderr)
        sys.exit(2)
    path, start, dur, out = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
    # Les bibliothèques écrivent parfois sur stdout (« Downloading: … » au premier lancement) :
    # tout part sur stderr, seul le JSON final reste sur stdout.
    real_stdout, sys.stdout = sys.stdout, sys.stderr

    import numpy as np
    import torch
    from demucs.api import Separator

    torch.set_num_threads(max(1, (os.cpu_count() or 4) // 2))
    ffmpeg = os.environ.get("FFMPEG_PATH", "ffmpeg")
    sep = Separator(model="htdemucs", device="cpu", progress=False)
    sr = sep.samplerate

    cut = ["-ss", f"{start:.3f}"] + (["-t", f"{dur:.3f}"] if dur > 0 else [])
    pcm = subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", *cut, "-i", path, "-vn", "-ac", "2", "-ar", str(sr), "-f", "f32le", "pipe:1"],
        check=True,
        capture_output=True,
    ).stdout
    wav = torch.from_numpy(np.frombuffer(pcm, dtype=np.float32).reshape(-1, 2).T.copy())

    _, stems = sep.separate_tensor(wav, sr)
    vocals = stems["vocals"]
    no_vocals = sum(v for k, v in stems.items() if k != "vocals")

    os.makedirs(out, exist_ok=True)
    result = {"seconds": round(wav.shape[1] / sr, 3)}
    for name, t in (("vocals", vocals), ("no_vocals", no_vocals)):
        dest = os.path.join(out, f"{name}.flac")
        data = t.clamp(-1, 1).T.contiguous().numpy().astype(np.float32).tobytes()
        subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(sr), "-ac", "2", "-i", "pipe:0", "-ar", "48000", dest],
            input=data,
            check=True,
        )
        result[name] = dest
    real_stdout.write(json.dumps(result))


if __name__ == "__main__":
    main()

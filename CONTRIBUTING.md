# Contribuer

## Mise en place

```bash
nvm use            # Node 22 (voir .nvmrc)
npm ci
cp .env.example .env
npm run check      # typecheck + lint + tests
```

Outils externes pour lancer le bot (pas pour les tests) : ffmpeg, yt-dlp, Deno.

## Flux de travail

1. Créer une branche depuis `main` (`feat/…`, `fix/…`, `docs/…`).
2. Écrire le code **et** les tests correspondants (`test/*.test.ts`).
3. `npm run check` doit passer ; la CI GitHub le rejoue (plus le build de l'Activity et de l'image Docker).
4. Ouvrir une pull request avec une description courte : quoi, pourquoi, comment c'est testé.

## Messages de commit

Format [Conventional Commits](https://www.conventionalcommits.org/fr/) :
`feat: …`, `fix: …`, `docs: …`, `test: …`, `refactor: …`, `chore: …`. Message en français, à l'impératif.

## Qualité audio

Toute modification de `src/audio/` ou du choix de flux doit être vérifiée avec `npm run bench -- <lien>` :
la transmission directe doit rester à paquets identiques (erreur résiduelle ≈ −91 dB).

## Mettre à jour le CHANGELOG

Ajouter une ligne dans la section « Non publié » de `CHANGELOG.md` pour tout changement visible.

# DiscoBot : installation guidée pour Windows (lancée par installer.cmd).
# Vérifie Docker, construit l'image, lance l'assistant de configuration puis démarre le bot.
# Relançable à volonté : c'est aussi la façon de mettre à jour le bot après avoir remplacé les fichiers.

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Write-Title($text) { Write-Host ''; Write-Host "== $text ==" -ForegroundColor Cyan }
function Write-Ok($text) { Write-Host "  [OK] $text" -ForegroundColor Green }
function Write-Warn($text) { Write-Host "  [!] $text" -ForegroundColor Yellow }
function Write-Info($text) { Write-Host "  $text" }
function Exit-Install($text) {
  Write-Host ''
  Write-Host "  [X] $text" -ForegroundColor Red
  Write-Host ''
  Read-Host '  Appuie sur Entrée pour fermer'
  exit 1
}
function Confirm-Choice($question, $byDefault) {
  $suffix = if ($byDefault) { '[O/n]' } else { '[o/N]' }
  $answer = (Read-Host "  > $question $suffix").Trim().ToLower()
  if (-not $answer) { return $byDefault }
  return @('o', 'oui', 'y', 'yes') -contains $answer
}
function Test-DockerEngine { docker info *> $null; return $LASTEXITCODE -eq 0 }
function Get-EnvValue($name) {
  if (-not (Test-Path .env)) { return '' }
  $line = Get-Content .env -Encoding UTF8 | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -First 1
  if (-not $line) { return '' }
  return ($line -replace "^\s*$name\s*=", '').Trim().Trim("'", '"')
}
function Set-EnvValue($name, $value) {
  $lines = if (Test-Path .env) { @(Get-Content .env -Encoding UTF8) } else { @() }
  if ($lines | Where-Object { $_ -match "^\s*$name\s*=" }) {
    $lines = $lines | ForEach-Object { if ($_ -match "^\s*$name\s*=") { "$name=$value" } else { $_ } }
  } else {
    $lines += "$name=$value"
  }
  [IO.File]::WriteAllText((Join-Path (Get-Location) '.env'), (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
}

Write-Host ''
Write-Host '  DiscoBot - installation' -ForegroundColor Magenta
Write-Host '  ------------------------' -ForegroundColor Magenta

# --- 1. Docker ----------------------------------------------------------------------------------
Write-Title '1/4 Docker'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Warn 'Docker Desktop n''est pas installé. C''est le seul logiciel nécessaire : il contient tout le reste.'
  if ((Get-Command winget -ErrorAction SilentlyContinue) -and (Confirm-Choice 'L''installer maintenant ?' $true)) {
    winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements
    Write-Host ''
    Write-Info 'Docker Desktop est installé. Ensuite :'
    Write-Info '  1. Redémarre l''ordinateur si Windows le demande.'
    Write-Info '  2. Ouvre Docker Desktop une première fois et accepte les conditions (pas besoin de compte : « Skip »).'
    Write-Info '  3. Relance installer.cmd.'
    Read-Host '  Appuie sur Entrée pour fermer'
    exit 0
  }
  Start-Process 'https://www.docker.com/products/docker-desktop/'
  Exit-Install 'Installe Docker Desktop (la page vient de s''ouvrir), lance-le une fois, puis relance installer.cmd.'
}

if (-not (Test-DockerEngine)) {
  $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if (Test-Path $desktop) {
    Write-Info 'Démarrage de Docker Desktop (jusqu''à 3 minutes la première fois)...'
    Start-Process $desktop
  } else {
    Write-Info 'Lance Docker Desktop, j''attends qu''il soit prêt...'
  }
  $deadline = (Get-Date).AddMinutes(3)
  while (-not (Test-DockerEngine)) {
    if ((Get-Date) -gt $deadline) {
      Exit-Install 'Docker ne répond pas. Ouvre Docker Desktop, attends « Engine running » en bas à gauche, puis relance installer.cmd.'
    }
    Write-Host '.' -NoNewline
    Start-Sleep -Seconds 3
  }
  Write-Host ''
}
docker compose version *> $null
if ($LASTEXITCODE -ne 0) { Exit-Install 'Docker Compose est introuvable : mets Docker Desktop à jour puis relance installer.cmd.' }
Write-Ok 'Docker est prêt.'

# --- 2. Image ------------------------------------------------------------------------------------
Write-Title '2/4 Préparation du bot (5 à 10 minutes la première fois)'
if (-not (Get-EnvValue 'WITH_ANALYSIS')) {
  Write-Info 'Mode DJ : transitions calées sur le temps, radio qui apprend, /soiree, /battle, karaoké sans la voix.'
  Write-Info 'Il ajoute environ 2 Go et 5 minutes à la préparation. Sans lui, le bot marche normalement.'
  Set-EnvValue 'WITH_ANALYSIS' $(if (Confirm-Choice 'Activer le mode DJ ?' $true) { '1' } else { '0' })
}
docker compose build discobot
if ($LASTEXITCODE -ne 0) { Exit-Install 'La préparation a échoué (voir les messages ci-dessus). Vérifie la connexion Internet et réessaie.' }
Write-Ok 'Bot prêt.'

# --- 3. Configuration ----------------------------------------------------------------------------
Write-Title '3/4 Configuration'
$configure = $true
if (Get-EnvValue 'DISCORD_TOKEN') {
  Write-Ok 'Une configuration existe déjà.'
  $configure = Confirm-Choice 'La modifier ?' $false
}
if ($configure) {
  docker compose run --rm setup
  if ($LASTEXITCODE -ne 0) { Exit-Install 'Configuration interrompue : rien n''a été démarré. Relance installer.cmd quand tu veux.' }
}

# --- 4. Démarrage --------------------------------------------------------------------------------
Write-Title '4/4 Démarrage'
$activity = [bool](Get-EnvValue 'TS_AUTHKEY') -and [bool](Get-EnvValue 'DISCORD_CLIENT_SECRET')
if ($activity) {
  docker compose --profile activity up -d
} else {
  docker compose --profile activity rm --stop --force funnel *> $null
  docker compose up -d discobot
}
if ($LASTEXITCODE -ne 0) { Exit-Install 'Le démarrage a échoué (voir les messages ci-dessus).' }

Write-Info 'Connexion à Discord...'
$connected = $false
$deadline = (Get-Date).AddSeconds(90)
while ((Get-Date) -lt $deadline) {
  $logs = docker logs discobot 2>&1 | Out-String
  if ($logs -match 'Connecté en tant que') { $connected = $true; break }
  Start-Sleep -Seconds 3
}
if ($connected) {
  Write-Ok 'DiscoBot est en ligne !'
} else {
  Write-Warn 'Le bot ne s''est pas encore connecté. Dernières lignes du journal :'
  docker logs --tail 20 discobot
}

if ($activity) {
  $dns = ''
  $deadline = (Get-Date).AddSeconds(60)
  while (-not $dns -and (Get-Date) -lt $deadline) {
    $json = docker exec discobot-funnel tailscale status --json 2>$null | Out-String
    if ($json) { try { $dns = ((ConvertFrom-Json $json).Self.DNSName).TrimEnd('.') } catch { $dns = '' } }
    if (-not $dns) { Start-Sleep -Seconds 3 }
  }
  Write-Host ''
  if ($dns) {
    Write-Info 'Écran du salon : dans le portail Discord, Activities > URL Mappings, mets'
    Write-Host "      PREFIX  /      TARGET  $dns" -ForegroundColor Cyan
    Write-Info "  Vérification : https://$dns/healthz doit afficher {""ok"":true}"
  } else {
    Write-Warn 'Tailscale ne répond pas encore : regarde « docker logs discobot-funnel » (clé expirée ? Funnel autorisé ?).'
  }
}

Write-Host ''
Write-Info 'Dans Discord : rejoins un salon vocal et tape /play suivi d''un titre ou d''un lien.'
Write-Info 'Le bot redémarre tout seul avec Docker Desktop. Pour le gérer : Docker Desktop > Containers > discobot.'
Write-Info 'Aide et dépannage : docs\INSTALLATION.md'
Write-Host ''
Read-Host '  Appuie sur Entrée pour fermer'

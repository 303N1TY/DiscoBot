@echo off
rem DiscoBot : double-cliquer sur ce fichier pour ouvrir l'application.
title DiscoBot
chcp 65001 >nul
cd /d "%~dp0app"
"runtime\node.exe" --disable-warning=ExperimentalWarning --import tsx src\manager\main.ts %*
if errorlevel 1 (
  echo.
  echo DiscoBot s'est arrete sur une erreur ^(voir ci-dessus^).
  pause
)

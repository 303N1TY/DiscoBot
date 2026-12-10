@echo off
rem DiscoBot : double-cliquer sur ce fichier pour installer, configurer ou mettre a jour le bot.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install.ps1"

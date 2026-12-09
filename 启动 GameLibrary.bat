@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" "runtime\electron.exe" . --no-sandbox

@echo off
chcp 65001 >nul
cd /d "%~dp0"
"runtime\electron.exe" . --no-sandbox
echo.
echo Exit code: %errorlevel%
pause

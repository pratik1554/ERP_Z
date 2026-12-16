@echo off
cd /d "%~dp0"
node packages\testing\dist\local.js start
if errorlevel 1 (
  pause
  exit /b 1
)
start "" "http://127.0.0.1:5173/"

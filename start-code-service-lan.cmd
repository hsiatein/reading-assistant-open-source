@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-code-service.ps1" -BindAddress 0.0.0.0 %*
if errorlevel 1 pause

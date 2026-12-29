@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0voxcut-dev.ps1" %*
exit /b %ERRORLEVEL%

@echo off
setlocal
cd /d "%~dp0"

if "%~1"=="" (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-converter.ps1"
) else (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-converter.ps1" -InputPath "%~1"
)

set "result=%errorlevel%"
if not "%result%"=="0" (
  echo.
  echo Conversion failed. See the log shown above.
  pause
)
exit /b %result%

@echo off
setlocal
cd /d "%~dp0"
call "%~dp0convert-transparent-video.cmd" %*
exit /b %errorlevel%

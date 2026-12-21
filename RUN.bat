@echo off
title Ultra Compress
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org then run this again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing dependencies, this happens once...
  call npm install
  if errorlevel 1 ( pause & exit /b 1 )
)
echo Starting Ultra Compress...
call npm run dev
pause

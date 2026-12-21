@echo off
title Build Ultra Compress EXE
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies, this happens once...
  call npm install
  if errorlevel 1 ( pause & exit /b 1 )
)
echo Building the Windows installer...
call npm run package
if errorlevel 1 ( echo Build failed. & pause & exit /b 1 )
echo Done. Look in the dist folder.
explorer dist
pause

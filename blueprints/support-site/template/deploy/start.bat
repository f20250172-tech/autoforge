@echo off
rem Starts the site on Windows: double-click this file.
rem The first start creates .env and shows the admin password once. Close the window or press Ctrl+C to stop.

title Website
cd /d "%~dp0.."
if errorlevel 1 goto failed

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed.
  echo Download the "LTS" version from https://nodejs.org , install it and double-click this file again.
  goto failed
)

node deploy\first-run.cjs
if errorlevel 1 goto failed

node server.js
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo The site is not running. Press a key to close this window.
pause >nul
exit /b 1

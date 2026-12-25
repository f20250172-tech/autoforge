@echo off
rem Starts AutoForge on Windows; made to be double-clicked. The first time, the setup runs before it.
rem Options are passed on to "forge start", for example: start.bat --port 8090
setlocal
title AutoForge
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto no_node

node -e "var v = process.versions.node.split('.'); process.exit(+v[0] > 22 || (+v[0] === 22 && +v[1] >= 13) ? 0 : 1)"
if errorlevel 1 goto old_node

set "DATA_DIR=%FORGE_HOME%"
if not defined DATA_DIR set "DATA_DIR=data"
if exist "%DATA_DIR%\" goto start

node bin\forge.js setup
if errorlevel 1 goto failed

:start
node bin\forge.js start %*
if errorlevel 1 goto failed
exit /b 0

:no_node
echo.
echo AutoForge needs Node.js 22.13 or newer, and Node.js was not found on this computer.
echo Download it from https://nodejs.org, install it, and start this file again.
goto failed

:old_node
echo.
echo AutoForge needs Node.js 22.13 or newer. This computer has:
node --version
echo Download the current version from https://nodejs.org, install it, and start this file again.
goto failed

:failed
echo.
echo AutoForge is not running. The reason is shown above.
pause
exit /b 1

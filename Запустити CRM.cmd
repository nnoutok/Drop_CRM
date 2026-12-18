@echo off
cd /d "%~dp0"
node setup.mjs
if errorlevel 1 goto failed
node --env-file=.env server.mjs --open
goto end
:failed
echo Node.js 24 is required. See README.md.
:end
pause
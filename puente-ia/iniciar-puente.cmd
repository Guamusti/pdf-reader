@echo off
title Puente de IA de Paper Reader
where node >nul 2>nul || (echo Falta Node.js: instalalo desde https://nodejs.org & pause & exit /b 1)
node "%~dp0puente.mjs" %*
pause

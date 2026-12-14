@echo off
title M.A.G.N.U.S. Launcher
taskkill /F /IM node.exe >nul 2>&1

start "MAGNUS Server" /min cmd /k "cd /d "%~dp0magnus-server" && node server.js"
timeout /t 2 /nobreak >nul
start "MAGNUS Web" /min cmd /k "cd /d "%~dp0magnus-web" && npm run dev"
timeout /t 3 /nobreak >nul
start https://localhost:5173/
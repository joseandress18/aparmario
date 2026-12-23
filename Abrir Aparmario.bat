@echo off
title Aparmario (no cierres esta ventana mientras lo uses)
cd /d "%~dp0"
echo Abriendo Aparmario en http://localhost:8000
echo Para apagarlo, cierra esta ventana.
start "" http://localhost:8000
python -m http.server 8000 --bind 127.0.0.1
pause

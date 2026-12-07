@echo off
rem Spusteni MCP brany (Windows). Potreba: Docker Desktop.
cd /d "%~dp0"
where docker >nul 2>nul || (echo Chybi Docker - nainstaluj Docker Desktop: https://www.docker.com/products/docker-desktop/ & pause & exit /b 1)
if not exist config mkdir config
if not exist data mkdir data
docker compose up -d --build || (pause & exit /b 1)
timeout /t 8 >nul
start http://localhost:8081
echo Hotovo. Pruvodce: http://localhost:8081
pause

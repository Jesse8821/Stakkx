@echo off
title Stakkx server
cd /d "%~dp0"
set NODE_NO_WARNINGS=1

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js is niet gevonden op deze computer.
  echo   Installeer Node.js 22 of nieuwer via https://nodejs.org
  echo   en start dit bestand daarna opnieuw.
  echo.
  pause
  exit /b 1
)

:: Opent de link direct in je standaardbrowser
start "" "http://localhost:3000/"

node server.js
echo.
echo   De server is gestopt.
pause

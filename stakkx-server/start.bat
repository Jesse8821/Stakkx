@echo off
setlocal enabledelayedexpansion
title Stakkx Server ^| Magazijnbeheer ^& Kassa
cd /d "%~dp0"
set NODE_NO_WARNINGS=1

cls
echo.
echo  =============================================================
echo     ____ _____ _    _  _  _  _  _  __  __
echo    / ___^|_   _/ \  ^| ^|/ /^| ^|/ /  \ \/ /
echo    \___ \ ^| ^|/ _ \ ^| ' / ^| ' /    \  / 
echo     ___) ^|^| / ___ \^| . \ ^| . \    /  \ 
echo    ^|____/ ^|_/_/   \_\_^|\_\_^|\_\  /_/\_\
echo.
echo     MAGAZIJNBEHEER  ^|  KASSA SYSTEEM
echo  =============================================================
echo.

:: Controleren op Node.js
where node >nul 2>nul
if errorlevel 1 (
    echo  [FOUT] Node.js is niet gevonden. Dit is vereist om Stakkx te draaien.
    set /p "INSTALL=  Wil je Node.js nu automatisch installeren? (J/N): "
    
    if /I "!INSTALL!"=="J" (
        echo.
        echo  [+] Node.js wordt op de achtergrond gedownload en geinstalleerd...
        echo      Dit kan 1 tot 2 minuten duren. Geef toestemming als Windows erom vraagt.
        
        winget install OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements
        
        if errorlevel 1 (
            echo.
            echo  [-] Automatische installatie is mislukt. 
            start "" "https://nodejs.org"
            pause
            exit /b 1
        ) else (
            echo.
            echo  [+] Installatie succesvol voltooid!
            echo  [!] Sluit dit venster en start dit bestand opnieuw.
            pause
            exit /b 0
        )
    ) else (
        echo.
        echo  [!] Installatie geannuleerd.
        pause
        exit /b 1
    )
)

echo  [+] Node.js gevonden.
echo  [+] Server opstarten... (Browser opent automatisch na 3 seconden)
echo.
echo  =============================================================
echo  STATUS: Server draait actief...
echo  Stoppen: Gebruik Ctrl + C in dit venster.
echo  =============================================================
echo.

:: Opent de browser
start /b cmd /c "timeout /t 3 >nul & start http://localhost:3000/"

:RUN_SERVER
:: Start de server. Bij Ctrl+C sluit de server af.
node server.js

:: Als je bij 'Terminate batch job' op 'N' drukt, gaat het script hier verder.
echo.
echo  =============================================================
echo  [STOP] De Stakkx server is gestopt (back-up voltooid).
echo  =============================================================
echo.

set /p "RESTART=  Wil je de Stakkx server opnieuw opstarten? (J/N): "
if /I "!RESTART!"=="J" (
    echo.
    echo  [+] Server wordt opnieuw gestart...
    echo.
    goto RUN_SERVER
)

exit /b 0
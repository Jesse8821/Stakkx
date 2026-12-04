@echo off
setlocal enabledelayedexpansion
title Stakkx - release maken
cd /d "%~dp0stakkx-server"

echo.
echo  =============================================================
echo     Stakkx - nieuwe versie uitbrengen
echo  =============================================================
echo.
for /f "delims=" %%V in ('node -p "require('./package.json').version"') do set "VERSIE=%%V"
echo  Huidige versie: !VERSIE!
echo.
set "NIEUW="
set /p "NIEUW=  Nieuwe versie (bijv. 2.5.1, Enter = !VERSIE! houden): "
if not "!NIEUW!"=="" (
    node ontwikkeling\release\zet-versie.js !NIEUW!
    if errorlevel 1 ( pause & exit /b 1 )
    set "VERSIE=!NIEUW!"
)
echo  Release wordt versie !VERSIE!
echo.
echo  Wat is er nieuw?
echo    1 = een korte zin typen
echo    2 = een langere tekst in Kladblok (meerdere regels, lijstjes met * )
set "KEUZE="
set /p "KEUZE=  Keuze (1/2, Enter = 2): "
if "!KEUZE!"=="1" goto KORT

:LANG
:: De notities staan in de map release, zodat je ze later nog terugvindt.
set "NLB=%~dp0release\notities-!VERSIE!-nl.txt"
set "ENB=%~dp0release\notities-!VERSIE!-en.txt"
node ontwikkeling\release\maak-release.js --sjabloon "!NLB!" --versie !VERSIE! --taal nl
echo.
echo  Kladblok gaat open. Schrijf wat er nieuw is en sla op (Ctrl + S).
start "" notepad "!NLB!"
echo  Klaar met schrijven en opgeslagen? Druk dan hier op een toets.
pause >nul
set "ENG="
set /p "ENG=  Ook een Engelse tekst schrijven? (J/N, Enter = N): "
if /I "!ENG!"=="J" (
    node ontwikkeling\release\maak-release.js --sjabloon "!ENB!" --versie !VERSIE! --taal en
    start "" notepad "!ENB!"
    echo  Engelse tekst opgeslagen? Druk dan hier op een toets.
    pause >nul
    node ontwikkeling\release\maak-release.js --nl-bestand "!NLB!" --en-bestand "!ENB!"
) else (
    node ontwikkeling\release\maak-release.js --nl-bestand "!NLB!"
)
if errorlevel 1 ( pause & exit /b 1 )
goto PUBLICEREN

:KORT
set /p "NL=  Wat is er nieuw (Nederlands): "
set /p "EN=  What's new (English, leeg = zelfde): "
if "!EN!"=="" set "EN=!NL!"
node ontwikkeling\release\maak-release.js --nl "!NL!" --en "!EN!"
if errorlevel 1 ( pause & exit /b 1 )

:PUBLICEREN

where gh >nul 2>nul
if errorlevel 1 (
    echo  [i] De GitHub-cli ^(gh^) is niet geinstalleerd. Zet de twee bestanden
    echo      uit de map release zelf als nieuwe release op github.com.
    pause
    exit /b 0
)

set /p "PUB=  Nu publiceren op GitHub als v!VERSIE!? (J/N): "
if /I "!PUB!"=="J" (
    gh release create v!VERSIE! "..\release\stakkx-!VERSIE!.zip" "..\release\latest.json" --title "Stakkx !VERSIE!" --notes-file "..\release\notities-!VERSIE!.md"
    if errorlevel 1 ( echo  [FOUT] Publiceren mislukt. & pause & exit /b 1 )
    echo.
    echo  [+] Gepubliceerd. Installaties zien de update binnen 12 uur,
    echo      of meteen via Instellingen ^> Mijn account ^> Nu controleren.
)
pause

@echo off
:: Navigeer naar de juiste map
cd /d "D:\Claude projects\Stakkx"

:: Eerst de nieuwste versie van GitHub ophalen (bv. wijzigingen van Claude)
git pull --no-edit
if %errorlevel% neq 0 goto error

:: Alles klaarzetten
git add .
if %errorlevel% neq 0 goto error

:: Niets gewijzigd? Dan is er niets te committen; dat is geen fout.
git diff --cached --quiet
if %errorlevel% equ 0 (
    echo.
    echo  [+] Er is niets gewijzigd. Alles staat al op GitHub.
    timeout /t 4 >nul
    exit
)

:: Vraag de gebruiker om een commit bericht
set /p commit_message="Typ hier wat je hebt gewijzigd: "

git commit -m "%commit_message%"
if %errorlevel% neq 0 goto error

git push
if %errorlevel% neq 0 goto error

:: Als alles goed gaat, sluit het venster direct
exit

:error
echo.
echo [FOUT] Er is iets misgegaan tijdens het Git proces.
echo Controleer de foutmelding hierboven.
pause

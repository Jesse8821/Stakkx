@echo off
:: Navigeer naar de juiste map
cd /d "C:\Users\Gebruiker\Desktop\Stakkx"

:: Vraag de gebruiker om een commit bericht
set /p commit_message="Typ hier wat je hebt gewijzigd: "

:: Voer de Git commando's uit en controleer op fouten
git add .
if %errorlevel% neq 0 goto error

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

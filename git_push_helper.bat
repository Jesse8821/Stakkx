@echo off
:: Navigeer naar de juiste map
cd /d "C:\Users\Gebruiker\Desktop\Stakkx"

:: Vraag de gebruiker om een commit bericht via een invulbox
set /p commit_message="Typ hier wat je hebt gewijzigd: "

:: Voer de Git commando's uit
git add .
git commit -m "%commit_message%"
git push

echo.
echo Wijzigingen succesvol gepusht!
pause

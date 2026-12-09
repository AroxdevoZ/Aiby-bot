@echo off
setlocal
cd /d "%~dp0"

rem Les commandes nssm ont besoin des droits administrateur : on les redemande si besoin
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

echo Redemarrage d'Aiby (sans mise a jour ni sauvegarde)...
nssm restart Aiby
echo.
echo Etat du service :
nssm status Aiby
pause

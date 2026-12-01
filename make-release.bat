@echo off
setlocal
set "DEST=%~1"
if "%DEST%"=="" set /p DEST=Destination, par exemple E:\ :

for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmm"') do set STAMP=%%i
set "OUT=%DEST%\aiby-release-%STAMP%"

echo Export du code vers %OUT% ...
robocopy "%~dp0." "%OUT%" /MIR /XD node_modules data backups logs .git /XF .env *.log make-release.bat /NFL /NDL /NJH /NJS
if errorlevel 8 (
  echo ERREUR pendant la copie.
  pause
  exit /b 1
)
echo.
echo Termine : %OUT%
pause
@echo off
cd /d "%~dp0"
if not exist config.json copy config.example.json config.json >nul
call npm install --omit=dev
echo.
echo Done. Now open config.json in Notepad, paste the token, save, then run login.bat.
notepad config.json
pause

@echo off
cd /d "%~dp0"

echo Demarrage de Studio Audio Local...
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:8000"

python app.py

pause
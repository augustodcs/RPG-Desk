@echo off
setlocal
cd /d "%~dp0"
set "PATH=C:\Program Files\nodejs;%PATH%"

if not exist "dist\client\index.html" (
  echo [RPG Desk] Compilando primeira execucao...
  call npm.cmd run build
) else if not exist "dist-electron\main.cjs" (
  echo [RPG Desk] Compilando servico Host...
  call npm.cmd run build
)

start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
endlocal

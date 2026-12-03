@echo off
setlocal EnableExtensions
title RPG Desk - Inicializador Local
cd /d "%~dp0"

REM Evita conflito caso aberto a partir de terminais baseados em Electron ou VS Code
set "ELECTRON_RUN_AS_NODE="

REM Adiciona caminhos comuns do Node.js no Windows ao PATH sem usar blocos com parenteses
if exist "C:\Program Files\nodejs\node.exe" set "PATH=%PATH%;C:\Program Files\nodejs"
if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%PATH%;%LOCALAPPDATA%\Programs\nodejs"
if defined NVM_SYMLINK if exist "%NVM_SYMLINK%\node.exe" set "PATH=%PATH%;%NVM_SYMLINK%"
if defined USERPROFILE if exist "%USERPROFILE%\scoop\apps\nodejs\current\node.exe" set "PATH=%PATH%;%USERPROFILE%\scoop\apps\nodejs\current"

where node >nul 2>&1
if errorlevel 1 goto :ERR_NO_NODE

REM 1. Verifica se node_modules precisa ser instalado (ex: clone/ZIP recem-baixado do GitHub)
if not exist "node_modules\fastify\package.json" goto :DO_INSTALL
if not exist "node_modules\vite\package.json" goto :DO_INSTALL
if not exist "node_modules\electron\package.json" goto :DO_INSTALL
if not exist "node_modules\esbuild\package.json" goto :DO_INSTALL
goto :CHECK_BUILD

:DO_INSTALL
echo ============================================================================
echo  [RPG Desk] Primeira execucao detectada!
echo  Instalando dependencias automaticamente - aguarde de 1 a 2 minutos...
echo ============================================================================
call npm.cmd install --no-audit --no-fund
if errorlevel 1 goto :ERR_INSTALL

:CHECK_BUILD
if not exist "dist\client\index.html" goto :DO_BUILD
if not exist "dist-server\server\index.js" goto :DO_BUILD
if not exist "dist-electron\main.cjs" goto :DO_BUILD
if not exist "node_modules\electron\dist\electron.exe" goto :DO_BUILD
goto :LAUNCH

:DO_BUILD
echo ============================================================================
echo  [RPG Desk] Compilando e preparando plataforma local...
echo ============================================================================
call npm.cmd run build
if errorlevel 1 goto :ERR_BUILD

:LAUNCH
if exist "%~dp0node_modules\electron\dist\electron.exe" goto :LAUNCH_ELECTRON

echo ============================================================================
echo  [RPG Desk] Binario do Electron indisponivel; iniciando em Modo Navegador!
echo  Mantenha esta janela aberta enquanto a mesa estiver em andamento.
echo  Abrindo http://localhost:3000 ...
echo ============================================================================
start "" "http://localhost:3000"
node --no-warnings "%~dp0dist-server\server\index.js"
pause
exit /b 0

:LAUNCH_ELECTRON
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
exit /b 0

:ERR_NO_NODE
echo ============================================================================
echo  [ERRO] Node.js nao encontrado neste computador!
echo  Instale o Node.js 22 LTS ou superior em: https://nodejs.org
echo  Apos instalar o Node.js, execute novamente "Iniciar RPG Desk.cmd".
echo ============================================================================
pause
exit /b 1

:ERR_INSTALL
echo.
echo ============================================================================
echo  [ERRO] Falha ao instalar dependencias via npm install.
echo  Verifique sua conexao com a internet e tente novamente.
echo ============================================================================
pause
exit /b 1

:ERR_BUILD
echo.
echo ============================================================================
echo  [ERRO] Falha durante a compilacao da plataforma.
echo  Revise as mensagens acima e tente executar novamente.
echo ============================================================================
pause
exit /b 1

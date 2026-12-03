@echo off
setlocal EnableExtensions
title RPG Desk - Inicializador Local
cd /d "%~dp0"

REM Evita conflito caso aberto a partir de terminais baseados em Electron/VS Code
set "ELECTRON_RUN_AS_NODE="

REM Garante que instalacoes padrao do Node.js no Windows estejam no PATH
if exist "C:\Program Files\nodejs\node.exe" set "PATH=%PATH%;C:\Program Files\nodejs"
if defined ProgramFiles if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%PATH%;%ProgramFiles%\nodejs"
if defined LOCALAPPDATA if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%PATH%;%LOCALAPPDATA%\Programs\nodejs"
if defined NVM_SYMLINK if exist "%NVM_SYMLINK%\node.exe" set "PATH=%PATH%;%NVM_SYMLINK%"
if defined USERPROFILE if exist "%USERPROFILE%\scoop\apps\nodejs\current\node.exe" set "PATH=%PATH%;%USERPROFILE%\scoop\apps\nodejs\current"

where node >nul 2>&1
if errorlevel 1 (
  echo ============================================================================
  echo  [ERRO] Node.js nao encontrado neste computador!
  echo  Instale o Node.js 22 LTS ou superior em: https://nodejs.org
  echo  Apos instalar o Node.js, execute novamente "Iniciar RPG Desk.cmd".
  echo ============================================================================
  pause
  exit /b 1
)

REM 1. Instalacao automatica das dependencias caso seja um clone/download novo do GitHub
set "NEEDS_INSTALL=0"
if not exist "node_modules\fastify\package.json" set "NEEDS_INSTALL=1"
if not exist "node_modules\vite\package.json" set "NEEDS_INSTALL=1"
if not exist "node_modules\electron\package.json" set "NEEDS_INSTALL=1"
if not exist "node_modules\esbuild\package.json" set "NEEDS_INSTALL=1"

if "%NEEDS_INSTALL%"=="1" (
  echo ============================================================================
  echo  [RPG Desk] Primeira execucao detectada!
  echo  Instalando dependencias do projeto (isso leva cerca de 1 a 2 minutos)...
  echo ============================================================================
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo ============================================================================
    echo  [ERRO] Falha ao instalar dependencias via "npm install".
    echo  Verifique sua conexao com a internet e tente novamente.
    echo ============================================================================
    pause
    exit /b 1
  )
)

REM 2. Compilacao automatica caso os artefatos ou o binario do Electron ainda nao existam
set "NEEDS_BUILD=0"
if not exist "dist\client\index.html" set "NEEDS_BUILD=1"
if not exist "dist-server\server\index.js" set "NEEDS_BUILD=1"
if not exist "dist-electron\main.cjs" set "NEEDS_BUILD=1"
if not exist "node_modules\electron\dist\electron.exe" set "NEEDS_BUILD=1"

if "%NEEDS_BUILD%"=="1" (
  echo ============================================================================
  echo  [RPG Desk] Preparando e compilando plataforma local...
  echo ============================================================================
  call npm.cmd run build
  if errorlevel 1 (
    echo.
    echo ============================================================================
    echo  [ERRO] Falha durante a compilacao ("npm run build").
    echo  Revise as mensagens acima e tente executar novamente.
    echo ============================================================================
    pause
    exit /b 1
  )
)

REM 3. Inicia pelo Console Host Electron (Bandeja do Windows 11) ou fallback direto no navegador
if exist "%~dp0node_modules\electron\dist\electron.exe" (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
  exit /b 0
)

echo ============================================================================
echo  [RPG Desk] Binario do Electron indisponivel; iniciando em Modo Navegador!
echo  Mantenha esta janela aberta enquanto a mesa estiver em andamento.
echo  Abrindo http://localhost:3000 ...
echo ============================================================================
start "" "http://localhost:3000"
node --no-warnings "%~dp0dist-server\server\index.js"
pause
endlocal

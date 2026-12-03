import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from 'electron';
import type { BackupInfo, LogEntry, ServiceState, ServiceStatus } from '../shared/types.js';

const rootDir = app.isPackaged ? path.dirname(app.getPath('exe')) : path.resolve(__dirname, '..');
const iconsDir = path.join(rootDir, 'assets', 'icons');
const dataDir = app.isPackaged
  ? path.join(app.getPath('userData'), 'data')
  : path.join(rootDir, 'data');

const DEFAULT_PORT = Number(process.env.PORT ?? 3000);
let activePort = DEFAULT_PORT;
let externalServerAttached = false;
const hostControlToken = crypto.randomBytes(24).toString('hex');

let tray: Tray | null = null;
let consoleWindow: BrowserWindow | null = null;
let serverChild: ChildProcess | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let isQuitting = false;
let hasShownTrayHint = false;

const hostLogs: LogEntry[] = [];
let currentStatus: ServiceStatus = createFallbackStatus('starting');

function addHostLog(level: LogEntry['level'], source: LogEntry['source'], message: string) {
  const entry: LogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    level,
    source,
    message,
  };
  hostLogs.unshift(entry);
  if (hostLogs.length > 60) hostLogs.pop();
}

function getLoginItemArgs(): string[] {
  return app.isPackaged ? ['--background'] : [rootDir, '--background'];
}

function getAutoStartSetting(): boolean {
  try {
    return app.getLoginItemSettings({
      path: process.execPath,
      args: getLoginItemArgs(),
    }).openAtLogin;
  } catch {
    return false;
  }
}

function createFallbackStatus(state: ServiceState): ServiceStatus {
  const cpus = os.cpus();
  return {
    state,
    port: activePort,
    startedAt: null,
    uptimeSeconds: 0,
    localUrl: `http://localhost:${activePort}`,
    primaryLanUrl: `http://localhost:${activePort}`,
    lanEndpoints: [],
    qrCodeDataUrl: currentStatus?.qrCodeDataUrl ?? null,
    connectedDevices: [],
    db: currentStatus?.db ?? {
      path: path.join(dataDir, 'rpgdesk.db'),
      sizeBytes: 0,
      journalMode: 'WAL',
      mmapBytes: 512 * 1024 * 1024,
      tablesCount: 0,
      bootstrappedSuperAdmin: false,
    },
    hardware: {
      cpuModel: cpus[0]?.model?.trim() ?? 'CPU x64',
      cpuCores: cpus.length,
      totalRamGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
      processRssMb: Math.round((process.memoryUsage().rss / 1024 ** 2) * 10) / 10,
      nodeVersion: process.version,
    },
    dataDir,
    lastBackup: currentStatus?.lastBackup ?? null,
    autoStartWindows: getAutoStartSetting(),
    recentLogs: hostLogs.slice(0, 40),
  };
}

function resolveNodeExecutable(): { command: string; env: NodeJS.ProcessEnv } {
  const candidates = [
    process.env.RPG_DESK_NODE_BIN,
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'nodejs', 'node.exe') : null,
    'C:\\Program Files\\nodejs\\node.exe',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe')
      : null,
    process.env.NVM_SYMLINK ? path.join(process.env.NVM_SYMLINK, 'node.exe') : null,
    process.env.USERPROFILE
      ? path.join(process.env.USERPROFILE, 'scoop', 'apps', 'nodejs', 'current', 'node.exe')
      : null,
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { command: candidate, env: { ...process.env } };
    }
  }

  if (process.platform === 'win32') {
    try {
      const out = execFileSync('where.exe', ['node'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2000,
      });
      const firstLine = out
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s.length > 0 && fs.existsSync(s));
      if (firstLine) {
        return { command: firstLine, env: { ...process.env } };
      }
    } catch {
      // Fallback to PATH lookup
    }
  }

  return {
    command: 'node',
    env: { ...process.env },
  };
}

async function probeRunningRpgDeskStatus(port: number): Promise<ServiceStatus | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`http://127.0.0.1:${port}/api/service/status`, {
      headers: { 'x-rpgdesk-host-token': hostControlToken },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const payload = (await res.json()) as ServiceStatus;
    if (payload && payload.state === 'running' && typeof payload.port === 'number') {
      return payload;
    }
    return null;
  } catch {
    return null;
  }
}

function isTcpPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '0.0.0.0');
  });
}

async function pickAvailablePort(preferredPort: number): Promise<number> {
  if (await isTcpPortFree(preferredPort)) return preferredPort;
  for (let p = preferredPort + 1; p <= preferredPort + 15; p++) {
    if (await isTcpPortFree(p)) return p;
  }
  return preferredPort;
}

function broadcastStatusToWindow() {
  currentStatus.autoStartWindows = getAutoStartSetting();
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    consoleWindow.webContents.send('host:status-updated', currentStatus);
  }
  refreshTrayAppearance();
}

async function pollServerStatus() {
  if ((!serverChild && !externalServerAttached) || currentStatus.state === 'paused') return;
  try {
    const res = await fetch(`http://127.0.0.1:${activePort}/api/service/status`, {
      headers: { 'x-rpgdesk-host-token': hostControlToken },
    });
    if (res.ok) {
      const remoteStatus = (await res.json()) as ServiceStatus;
      const mergedLogs = [...remoteStatus.recentLogs];
      for (const hLog of hostLogs) {
        if (!mergedLogs.some((item) => item.id === hLog.id)) {
          mergedLogs.push(hLog);
        }
      }
      mergedLogs.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

      currentStatus = {
        ...remoteStatus,
        autoStartWindows: getAutoStartSetting(),
        recentLogs: mergedLogs.slice(0, 45),
      };
      broadcastStatusToWindow();
    } else if (externalServerAttached) {
      externalServerAttached = false;
    }
  } catch {
    if (externalServerAttached) {
      externalServerAttached = false;
      void startServerProcess();
    }
  }
}

function ensurePollTimer() {
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      void pollServerStatus();
    }, 2500);
  }
}

async function startServerProcess(): Promise<ServiceStatus> {
  if (serverChild || externalServerAttached) {
    await pollServerStatus();
    return currentStatus;
  }

  currentStatus = {
    ...createFallbackStatus('starting'),
    recentLogs: hostLogs.slice(0, 40),
  };
  addHostLog('info', 'host', 'Iniciando motor local do RPG Desk...');
  broadcastStatusToWindow();

  // 1. Check if an instance of RPG Desk Server is already active on DEFAULT_PORT
  const alreadyRunning = await probeRunningRpgDeskStatus(DEFAULT_PORT);
  if (alreadyRunning) {
    activePort = alreadyRunning.port;
    externalServerAttached = true;
    addHostLog(
      'info',
      'host',
      `Conectado ao servidor RPG Desk já ativo na porta ${activePort}.`
    );
    currentStatus = {
      ...alreadyRunning,
      autoStartWindows: getAutoStartSetting(),
    };
    broadcastStatusToWindow();
    ensurePollTimer();
    return currentStatus;
  }

  // 2. Verify compiled server entry
  const serverEntry = path.join(rootDir, 'dist-server', 'server', 'index.js');
  if (!fs.existsSync(serverEntry)) {
    addHostLog(
      'error',
      'host',
      `Arquivo compilado do servidor não encontrado em ${serverEntry}. Execute "npm run build" ou use "Iniciar RPG Desk.cmd".`
    );
    currentStatus = { ...createFallbackStatus('error'), recentLogs: hostLogs.slice(0, 40) };
    broadcastStatusToWindow();
    return currentStatus;
  }

  // 3. Pick DEFAULT_PORT if free, or fallback cleanly if another third-party program holds port 3000
  const chosenPort = await pickAvailablePort(DEFAULT_PORT);
  if (chosenPort !== DEFAULT_PORT) {
    addHostLog(
      'warn',
      'host',
      `Porta ${DEFAULT_PORT} em uso por outro programa; iniciando RPG Desk na porta ${chosenPort}.`
    );
  }
  activePort = chosenPort;

  const { command, env } = resolveNodeExecutable();
  const cleanEnv: NodeJS.ProcessEnv = {
    ...env,
    PORT: String(activePort),
    RPG_DESK_DATA_DIR: dataDir,
    RPG_DESK_HOST_TOKEN: hostControlToken,
  };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    let child: ChildProcess;
    try {
      child = spawn(command, ['--no-warnings', serverEntry], {
        cwd: rootDir,
        env: cleanEnv,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addHostLog('error', 'host', `Falha ao iniciar Node.js (${command}): ${msg}`);
      currentStatus = { ...createFallbackStatus('error'), recentLogs: hostLogs.slice(0, 40) };
      broadcastStatusToWindow();
      finish();
      return;
    }

    serverChild = child;

    child.on('error', (err) => {
      serverChild = null;
      addHostLog(
        'error',
        'host',
        `Não foi possível executar o Node.js (${command}): ${err.message}. Verifique se o Node.js 22+ está instalado.`
      );
      currentStatus = { ...createFallbackStatus('error'), recentLogs: hostLogs.slice(0, 40) };
      broadcastStatusToWindow();
      finish();
    });

    child.on('message', (msg: unknown) => {
      if (typeof msg !== 'object' || msg === null) return;
      const typed = msg as { type?: string; payload?: unknown };
      if (typed.type === 'server-ready' && typed.payload) {
        currentStatus = {
          ...(typed.payload as ServiceStatus),
          autoStartWindows: getAutoStartSetting(),
        };
        broadcastStatusToWindow();
        finish();
      } else if (typed.type === 'server-log' && typed.payload) {
        const entry = typed.payload as LogEntry;
        hostLogs.unshift(entry);
        if (hostLogs.length > 60) hostLogs.pop();
        void pollServerStatus();
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8').trim();
      if (!line || line.includes('ExperimentalWarning')) return;
      addHostLog('error', 'server', line.slice(0, 240));
      broadcastStatusToWindow();
    });

    child.on('exit', (code) => {
      serverChild = null;
      if (!isQuitting && currentStatus.state !== 'paused') {
        addHostLog(
          'error',
          'host',
          `Processo do servidor encerrou inesperadamente (código ${code ?? -1}).`
        );
        currentStatus = { ...createFallbackStatus('error'), recentLogs: hostLogs.slice(0, 40) };
        broadcastStatusToWindow();
      }
      finish();
    });

    // Safety timeout in case IPC ready takes longer than 4.5s
    setTimeout(finish, 4500);
  });

  ensurePollTimer();
  await pollServerStatus();
  return currentStatus;
}

async function stopServerProcess(markPaused = true): Promise<ServiceStatus> {
  if (externalServerAttached && !serverChild) {
    externalServerAttached = false;
    if (markPaused) {
      addHostLog(
        'warn',
        'host',
        'Console desconectado do servidor externo; clique em Iniciar para subir instância própria.'
      );
      currentStatus = { ...createFallbackStatus('paused'), recentLogs: hostLogs.slice(0, 40) };
      broadcastStatusToWindow();
    }
    return currentStatus;
  }

  if (!serverChild) {
    if (markPaused) {
      currentStatus = { ...createFallbackStatus('paused'), recentLogs: hostLogs.slice(0, 40) };
      broadcastStatusToWindow();
    }
    return currentStatus;
  }

  if (markPaused) {
    currentStatus.state = 'paused';
    addHostLog('warn', 'host', 'Serviço pausado manualmente pelo Mini Console.');
  }

  const child = serverChild;
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 3000);

    child.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });

    if (child.connected) {
      child.send({ cmd: 'shutdown' });
    } else {
      child.kill('SIGTERM');
    }
  });

  serverChild = null;
  if (markPaused) {
    currentStatus = { ...createFallbackStatus('paused'), recentLogs: hostLogs.slice(0, 40) };
    broadcastStatusToWindow();
  }
  return currentStatus;
}

function getTrayIconPath(state: ServiceState): string {
  const iconFile =
    state === 'running' || state === 'starting'
      ? 'tray-running.ico'
      : state === 'paused'
        ? 'tray-stopped.ico'
        : 'tray-error.ico';
  return path.join(iconsDir, iconFile);
}

function refreshTrayAppearance() {
  if (!tray) return;

  const iconPath = getTrayIconPath(currentStatus.state);
  if (fs.existsSync(iconPath)) {
    tray.setImage(nativeImage.createFromPath(iconPath));
  }

  const nonConsoleCount = currentStatus.connectedDevices.filter(
    (d) => d.deviceType !== 'console'
  ).length;

  const stateLabel =
    currentStatus.state === 'running'
      ? `Ativo • ${currentStatus.primaryLanUrl} (${nonConsoleCount} na mesa)`
      : currentStatus.state === 'paused'
        ? 'Pausado em segundo plano'
        : currentStatus.state === 'starting'
          ? 'Iniciando serviço...'
          : 'Erro no serviço — clique para verificar';

  tray.setToolTip(`RPG Desk — ${stateLabel}`);

  const contextMenu = Menu.buildFromTemplate([
    {
      label: `RPG Desk (${currentStatus.state === 'running' ? 'Ativo' : currentStatus.state === 'paused' ? 'Pausado' : 'Atenção'})`,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Abrir Mini Console de Status',
      click: () => showConsoleWindow(),
    },
    {
      label: 'Abrir RPG Desk no Navegador',
      enabled: currentStatus.state === 'running',
      click: () => {
        void shell.openExternal(currentStatus.localUrl);
      },
    },
    {
      label: `Copiar Link Wi-Fi (${currentStatus.primaryLanUrl})`,
      click: () => {
        clipboard.writeText(currentStatus.primaryLanUrl);
      },
    },
    { type: 'separator' },
    currentStatus.state === 'running'
      ? {
          label: 'Pausar Serviço Local',
          click: () => {
            void stopServerProcess(true);
          },
        }
      : {
          label: 'Iniciar Serviço Local',
          click: () => {
            void startServerProcess();
          },
        },
    {
      label: 'Reiniciar Serviço',
      click: () => {
        void stopServerProcess(true).then(() => startServerProcess());
      },
    },
    {
      label: 'Criar Backup Agora (.zip)',
      enabled: currentStatus.state === 'running',
      click: () => {
        void triggerBackupViaHttp();
      },
    },
    {
      label: 'Abrir Pasta de Dados Locais',
      click: () => {
        fs.mkdirSync(dataDir, { recursive: true });
        void shell.openPath(dataDir);
      },
    },
    { type: 'separator' },
    {
      label: 'Iniciar junto com o Windows',
      type: 'checkbox',
      checked: getAutoStartSetting(),
      click: (menuItem) => {
        app.setLoginItemSettings({
          openAtLogin: menuItem.checked,
          path: process.execPath,
          args: getLoginItemArgs(),
        });
        broadcastStatusToWindow();
      },
    },
    { type: 'separator' },
    {
      label: 'Encerrar Serviço RPG Desk',
      click: () => {
        void quitCompletely();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
}

function setupSystemTray() {
  const iconPath = getTrayIconPath(currentStatus.state);
  tray = new Tray(
    fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  );

  tray.on('click', () => {
    showConsoleWindow();
  });
  tray.on('double-click', () => {
    showConsoleWindow();
  });

  refreshTrayAppearance();
}

function createOrShowConsoleWindow(startHidden = false) {
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    if (!startHidden) {
      if (consoleWindow.isMinimized()) consoleWindow.restore();
      consoleWindow.show();
      consoleWindow.focus();
    }
    return;
  }

  const appIconPath = path.join(iconsDir, 'app.ico');
  consoleWindow = new BrowserWindow({
    width: 560,
    height: 720,
    minWidth: 480,
    minHeight: 600,
    show: false,
    title: 'RPG Desk — Console do Serviço',
    backgroundColor: '#111318',
    icon: fs.existsSync(appIconPath) ? appIconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  consoleWindow.setMenuBarVisibility(false);

  const devUrl = process.env.RPG_DESK_VITE_DEV_URL;
  if (devUrl) {
    void consoleWindow.loadURL(`${devUrl}/#/console`);
  } else {
    const clientHtmlPath = path.join(rootDir, 'dist', 'client', 'index.html');
    void consoleWindow.loadFile(clientHtmlPath, { hash: '/console' });
  }

  consoleWindow.once('ready-to-show', () => {
    if (!startHidden && consoleWindow && !consoleWindow.isDestroyed()) {
      consoleWindow.show();
      consoleWindow.focus();
    }
    broadcastStatusToWindow();
  });

  // Intercept window close ('X') -> keep running in Windows 11 System Tray!
  consoleWindow.on('close', (event) => {
    if (!isQuitting && consoleWindow && !consoleWindow.isDestroyed()) {
      event.preventDefault();
      consoleWindow.hide();

      if (!hasShownTrayHint && tray) {
        hasShownTrayHint = true;
        tray.displayBalloon({
          iconType: 'info',
          title: 'RPG Desk segue ativo em segundo plano',
          content:
            'O serviço da mesa continua disponível no Wi-Fi. Clique no ícone do RPG Desk na bandeja do Windows para reabrir o console.',
        });
      }
    }
  });
}

function showConsoleWindow() {
  createOrShowConsoleWindow(false);
}

async function triggerBackupViaHttp(): Promise<BackupInfo> {
  const res = await fetch(`http://127.0.0.1:${activePort}/api/service/backup`, {
    method: 'POST',
    headers: { 'x-rpgdesk-host-token': hostControlToken },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? 'Não foi possível criar o backup agora.');
  }
  const info = (await res.json()) as BackupInfo;
  await pollServerStatus();
  return info;
}

async function quitCompletely() {
  if (isQuitting) return;
  isQuitting = true;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  await stopServerProcess(false);
  if (tray) {
    tray.destroy();
    tray = null;
  }
  app.quit();
}

// Ensure only a single RPG Desk Host runs on Windows 11
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showConsoleWindow();
    if (!serverChild && !externalServerAttached && currentStatus.state === 'error') {
      void startServerProcess();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.rpgdesk.host');

    // Register IPC handlers for the Mini Console UI
    ipcMain.handle('host:get-status', async () => {
      await pollServerStatus();
      return currentStatus;
    });
    ipcMain.handle('host:start-service', async () => startServerProcess());
    ipcMain.handle('host:pause-service', async () => stopServerProcess(true));
    ipcMain.handle('host:restart-service', async () => {
      await stopServerProcess(true);
      return startServerProcess();
    });
    ipcMain.handle('host:trigger-backup', async () => triggerBackupViaHttp());
    ipcMain.handle('host:open-web', async (_e, url?: string) => {
      await shell.openExternal(url || currentStatus.localUrl);
    });
    ipcMain.handle('host:open-data-folder', async () => {
      fs.mkdirSync(dataDir, { recursive: true });
      await shell.openPath(dataDir);
    });
    ipcMain.handle('host:copy-clipboard', async (_e, text: string) => {
      clipboard.writeText(text);
    });
    ipcMain.handle('host:set-autostart', async (_e, enabled: boolean) => {
      app.setLoginItemSettings({
        openAtLogin: Boolean(enabled),
        path: process.execPath,
        args: getLoginItemArgs(),
      });
      broadcastStatusToWindow();
      return getAutoStartSetting();
    });
    ipcMain.handle('host:hide-to-tray', async () => {
      if (consoleWindow && !consoleWindow.isDestroyed()) {
        consoleWindow.hide();
      }
    });
    ipcMain.handle('host:quit-completely', async () => {
      await quitCompletely();
    });

    setupSystemTray();

    const startInBackground = process.argv.includes('--background');
    createOrShowConsoleWindow(startInBackground);

    await startServerProcess();
  });

  // Prevent Electron from quitting when all windows are closed/hidden!
  app.on('window-all-closed', () => {
    // Keep alive in Windows 11 System Tray
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });
}

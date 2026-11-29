import { contextBridge, ipcRenderer } from 'electron';
import type { BackupInfo, ServiceStatus } from '../shared/types.js';

export interface RpgDeskHostBridge {
  isElectronHost: true;
  getStatus: () => Promise<ServiceStatus>;
  startService: () => Promise<ServiceStatus>;
  pauseService: () => Promise<ServiceStatus>;
  restartService: () => Promise<ServiceStatus>;
  triggerBackup: () => Promise<BackupInfo>;
  openWebApp: (url?: string) => Promise<void>;
  openDataFolder: () => Promise<void>;
  copyToClipboard: (text: string) => Promise<void>;
  setAutoStartWindows: (enabled: boolean) => Promise<boolean>;
  hideToTray: () => Promise<void>;
  quitServiceCompletely: () => Promise<void>;
  onStatusUpdate: (listener: (status: ServiceStatus) => void) => () => void;
}

const bridge: RpgDeskHostBridge = {
  isElectronHost: true,
  getStatus: () => ipcRenderer.invoke('host:get-status'),
  startService: () => ipcRenderer.invoke('host:start-service'),
  pauseService: () => ipcRenderer.invoke('host:pause-service'),
  restartService: () => ipcRenderer.invoke('host:restart-service'),
  triggerBackup: () => ipcRenderer.invoke('host:trigger-backup'),
  openWebApp: (url?: string) => ipcRenderer.invoke('host:open-web', url),
  openDataFolder: () => ipcRenderer.invoke('host:open-data-folder'),
  copyToClipboard: (text: string) => ipcRenderer.invoke('host:copy-clipboard', text),
  setAutoStartWindows: (enabled: boolean) => ipcRenderer.invoke('host:set-autostart', enabled),
  hideToTray: () => ipcRenderer.invoke('host:hide-to-tray'),
  quitServiceCompletely: () => ipcRenderer.invoke('host:quit-completely'),
  onStatusUpdate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, status: ServiceStatus) => listener(status);
    ipcRenderer.on('host:status-updated', handler);
    return () => {
      ipcRenderer.removeListener('host:status-updated', handler);
    };
  },
};

contextBridge.exposeInMainWorld('rpgDeskHost', bridge);

import type { RpgDeskHostBridge } from '../electron/preload.ts';

declare global {
  interface Window {
    rpgDeskHost?: RpgDeskHostBridge;
  }
}

export {};

export type ServiceState = 'starting' | 'running' | 'paused' | 'error';

export type PlatformRole = 'super_admin' | 'admin' | 'user';
export type CampaignRole = 'gm' | 'co_gm' | 'player';
export type VisibilityScope = 'gm_only' | 'public' | 'restricted';
export type ClockScale =
  | 'combat_seconds'
  | 'exploration_minutes'
  | 'social_hours'
  | 'travel_days'
  | 'custom';
export type ActionCategory =
  | 'combat'
  | 'movement'
  | 'investigation'
  | 'interaction'
  | 'perception'
  | 'general';
export type DieType = 'd4' | 'd6' | 'd8' | 'd10' | 'd12' | 'd20' | 'd100';
export type RollSource = 'physical' | 'digital';
export type GraphicsProfile = 'ultra_gpu' | 'balanced' | 'eco_mobile';

export interface NetworkEndpoint {
  interfaceName: string;
  address: string;
  url: string;
  isPreferredWifi: boolean;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: 'host' | 'server' | 'db' | 'ws' | 'backup';
  message: string;
}

export interface ConnectedDevice {
  socketId: string;
  label: string;
  deviceType: 'desktop' | 'mobile' | 'console';
  ip: string;
  connectedAt: string;
}

export interface DatabaseTelemetry {
  path: string;
  sizeBytes: number;
  journalMode: string;
  mmapBytes: number;
  tablesCount: number;
  bootstrappedSuperAdmin: boolean;
}

export interface HardwareTelemetry {
  cpuModel: string;
  cpuCores: number;
  totalRamGb: number;
  processRssMb: number;
  nodeVersion: string;
}

export interface BackupInfo {
  fileName: string;
  filePath: string;
  sizeBytes: number;
  createdAt: string;
}

export interface ServiceStatus {
  state: ServiceState;
  port: number;
  startedAt: string | null;
  uptimeSeconds: number;
  localUrl: string;
  primaryLanUrl: string;
  lanEndpoints: NetworkEndpoint[];
  qrCodeDataUrl: string | null;
  connectedDevices: ConnectedDevice[];
  db: DatabaseTelemetry;
  hardware: HardwareTelemetry;
  dataDir: string;
  lastBackup: BackupInfo | null;
  autoStartWindows: boolean;
  recentLogs: LogEntry[];
}

export interface ModifierBreakdownItem {
  label: string;
  value: number;
  source: 'attribute' | 'environment' | 'effect' | 'custom';
}

export interface HybridRollEvent {
  id: string;
  actorName: string;
  actionTitle: string;
  actionCategory: ActionCategory;
  die: DieType;
  rollSource: RollSource;
  rawDieValue: number;
  modifiers: ModifierBreakdownItem[];
  totalModifier: number;
  finalTotal: number;
  timestamp: string;
}

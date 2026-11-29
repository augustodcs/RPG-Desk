import type { CampaignRole } from './types.js';

export type AdventureSyncScope = 'workspace' | 'stage2' | 'stage3';

export interface AdventureSyncEventPayload {
  adventureId: string;
  scopes?: AdventureSyncScope[];
}

export interface AdventurePresenceMember {
  userId: string;
  displayName: string;
  username: string;
  role: CampaignRole;
  deviceTypes: Array<'desktop' | 'mobile'>;
  connectedAt: string;
}

export interface AdventurePresencePayload {
  adventureId: string;
  members: AdventurePresenceMember[];
}

export interface MapPingEmitPayload {
  adventureId: string;
  mapId: string;
  xPct: number;
  yPct: number;
  focusCamera?: boolean;
}

export interface MapPingBroadcastPayload {
  pingId: string;
  adventureId: string;
  mapId: string;
  senderUserId: string;
  senderName: string;
  senderRole: CampaignRole;
  color: string;
  xPct: number;
  yPct: number;
  focusCamera: boolean;
  createdAt: string;
}

export interface TokenDragPreviewEmitPayload {
  adventureId: string;
  mapId: string;
  tokenId: string;
  xCell: number;
  yCell: number;
  active: boolean;
}

export interface TokenDragPreviewBroadcastPayload {
  adventureId: string;
  mapId: string;
  tokenId: string;
  senderUserId: string;
  senderName: string;
  xCell: number;
  yCell: number;
  active: boolean;
}

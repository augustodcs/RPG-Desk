import type { CampaignRole, PlatformRole, VisibilityScope } from './types.ts';

// --- 1. IAM & Local Auth ---
export type AccountStatus = 'active' | 'suspended' | 'pending';
export type RoleRequestStatus = 'pending' | 'approved' | 'rejected';

export interface UserProfile {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  platformRole: PlatformRole;
  status: AccountStatus;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface IamRoleRequest {
  id: string;
  requesterId: string;
  requesterUsername: string;
  requesterDisplayName: string;
  requestedRole: 'admin';
  justification: string;
  status: RoleRequestStatus;
  reviewedBy: string | null;
  reviewerUsername: string | null;
  reviewNotes: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface IamAuditLog {
  id: string;
  actorId: string | null;
  actorUsername: string | null;
  action: string;
  targetUserId: string | null;
  targetUsername: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

// --- 2. Campaigns & Anti-Cheating Governance ---
export type MemberStatus = 'active' | 'left' | 'removed';
export type InviteStatus =
  | 'pending_gm_approval'
  | 'pending_invitee'
  | 'accepted'
  | 'rejected'
  | 'revoked';
export type CampaignRoleRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface CampaignSummary {
  id: string;
  name: string;
  description: string;
  systemName: string;
  loreNotes: string;
  coverImageUrl: string | null;
  ownerId: string;
  ownerDisplayName: string;
  myRole: CampaignRole | null;
  activeGmNames: string[];
  membersCount: number;
  adventuresCount: number;
  pendingConsentsCount: number;
  createdAt: string;
}

export interface CampaignMemberDetail {
  id: string;
  campaignId: string;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  role: CampaignRole;
  status: MemberStatus;
  isOwner: boolean;
  joinedAt: string;
}

export interface CampaignInvite {
  id: string;
  campaignId: string;
  campaignName: string;
  token: string;
  invitedUserId: string | null;
  invitedUsername: string | null;
  invitedDisplayName: string | null;
  proposedRole: CampaignRole;
  createdBy: string;
  createdByDisplayName: string;
  approvedByGmId: string | null;
  approvedByGmDisplayName: string | null;
  status: InviteStatus;
  expiresAt: string | null;
  createdAt: string;
}

export interface CampaignRoleChangeRequest {
  id: string;
  campaignId: string;
  targetUserId: string;
  targetUsername: string;
  targetDisplayName: string;
  requestedRole: CampaignRole;
  requestedBy: string;
  requestedByDisplayName: string;
  requiresGmApproval: boolean;
  requiresOwnerApproval: boolean;
  gmApprovedBy: string | null;
  ownerApprovedBy: string | null;
  targetAccepted: boolean;
  status: CampaignRoleRequestStatus;
  reason: string;
  createdAt: string;
}

export interface CampaignMembershipAuditEntry {
  id: string;
  campaignId: string;
  actorId: string;
  actorDisplayName: string;
  targetUserId: string;
  targetDisplayName: string;
  eventType: 'created' | 'invited' | 'joined' | 'left' | 'role_changed' | 'consent_approved';
  oldRole: string | null;
  newRole: string | null;
  notes: string | null;
  createdAt: string;
}

export interface CampaignDetail extends CampaignSummary {
  members: CampaignMemberDetail[];
  invites: CampaignInvite[];
  roleRequests: CampaignRoleChangeRequest[];
  auditTrail: CampaignMembershipAuditEntry[];
  adventures: AdventureSummary[];
}

// --- 3. Rule Templates & Adventures ---
export type SheetFieldType = 'number' | 'resource_bar' | 'text' | 'list' | 'formula';

export type SheetFieldValueJson =
  | { value: number }
  | { current: number; max: number }
  | { text: string }
  | { items: string[] }
  | { cached_value: number };

export interface SheetFieldConfig {
  unit?: string;
  min?: number;
  max?: number;
  barColor?: string;
  helperText?: string;
  widget?: 'boolean';
  itemSlotCategory?: 'weapon' | 'armor' | 'shield' | 'luggage' | 'general';
}

export interface TemplateFieldDef {
  id: string;
  templateId: string;
  section: string;
  fieldKey: string;
  label: string;
  fieldType: SheetFieldType;
  formulaExpr: string | null;
  defaultValue: SheetFieldValueJson;
  config: SheetFieldConfig;
  isMovementStat: boolean;
  isHpStat: boolean;
  isInitiativeStat?: boolean;
  isDefenseStat?: boolean;
  displayOrder: number;
}

export interface RuleTemplateSummary {
  id: string;
  campaignId: string | null;
  name: string;
  systemFamily: string;
  versionLabel: string;
  description: string;
  isSystemPreset: boolean;
  fieldsCount: number;
  fields?: TemplateFieldDef[];
}

export interface AdventureSummary {
  id: string;
  campaignId: string;
  name: string;
  description: string;
  status: 'active' | 'paused' | 'archived';
  sourceTemplateId: string | null;
  currentTick: number;
  clockScale: 'combat_seconds' | 'exploration_minutes' | 'social_hours' | 'travel_days';
  secondsPerStep: number;
  creaturesCount: number;
  itemsCount: number;
  createdAt: string;
}

export interface AdventureSheetField {
  id: string;
  adventureId: string;
  section: string;
  fieldKey: string;
  label: string;
  fieldType: SheetFieldType;
  formulaExpr: string | null;
  defaultValue: SheetFieldValueJson;
  config: SheetFieldConfig;
  isMovementStat: boolean;
  isHpStat: boolean;
  isInitiativeStat?: boolean;
  isDefenseStat?: boolean;
  visibilityScope: 'gm_only' | 'public';
  displayOrder: number;
}

// --- 4. Unified Creature & Links ---
export type CreatureKind =
  | 'pc'
  | 'npc'
  | 'monster_template'
  | 'monster_instance'
  | 'companion';

export type CreatureSizeCategory =
  | 'tiny'
  | 'small'
  | 'medium'
  | 'large'
  | 'huge'
  | 'gargantuan';

export interface CreatureSenses {
  normalMeters: number;
  infravisionMeters: number;
  notes?: string;
}

export interface CreatureLink {
  id: string;
  adventureId: string;
  parentCreatureId: string;
  parentCreatureName: string;
  childCreatureId: string;
  childCreatureName: string;
  childKind: CreatureKind;
  linkType: 'permanent' | 'temporary';
  previousControllerUserId: string | null;
  isMounted: boolean;
  isActive: boolean;
  notes: string | null;
  createdAt: string;
}

export interface CreatureRecord {
  id: string;
  adventureId: string;
  kind: CreatureKind;
  sourceCreatureId: string | null;
  name: string;
  avatarUrl: string | null;
  biography: string;
  sizeCategory: CreatureSizeCategory;
  senses: CreatureSenses;
  ownerUserId: string | null;
  ownerDisplayName: string | null;
  controllerUserId: string | null;
  controllerDisplayName: string | null;
  visibilityScope: VisibilityScope;
  grantedUserIds: string[];
  isArchived: boolean;
  fieldValues: Record<string, SheetFieldValueJson>; // keyed by field.id
  createdAt: string;
}

// --- 5. Container Inventory & Item History ---
export type ItemContainerType = 'creature' | 'map_pin' | 'lost_destroyed';

export interface ItemProperties {
  weightKg?: number;
  slots?: number;
  damageFormula?: string;
  armorBonus?: number;
  valueCoins?: number;
  tags?: string[];
}

export interface LightSourceConfig {
  brightMeters: number;
  dimMeters: number;
  durationSeconds: number | null;
  isLit: boolean;
}

export interface LootPinContainer {
  id: string;
  adventureId: string;
  title: string;
  description: string;
  pinType: 'location' | 'loot_container' | 'note' | 'portal';
  visibilityScope: VisibilityScope;
  createdAt: string;
}

export interface ItemRecord {
  id: string;
  adventureId: string;
  name: string;
  description: string;
  imageUrl: string | null;
  quantity: number;
  properties: ItemProperties;
  isLightSource: boolean;
  lightConfig: LightSourceConfig | null;
  containerType: ItemContainerType;
  containerCreatureId: string | null;
  containerCreatureName: string | null;
  containerPinId: string | null;
  containerPinTitle: string | null;
  lostReason: string | null;
  isEquipped: boolean;
  visibilityScope: VisibilityScope;
  grantedUserIds: string[];
  createdBy: string;
  createdAt: string;
}

export type ItemHistoryEventType =
  | 'created'
  | 'transferred'
  | 'dropped'
  | 'picked_up'
  | 'bought'
  | 'sold'
  | 'stolen'
  | 'lost'
  | 'destroyed';

export interface ItemHistoryRecord {
  id: string;
  itemId: string;
  adventureId: string;
  eventType: ItemHistoryEventType;
  fromLabel: string | null;
  toLabel: string | null;
  actorDisplayName: string;
  notes: string | null;
  inGameTick: number;
  createdAt: string;
}

export type VehicleKind =
  | 'wagon'
  | 'carriage'
  | 'boat'
  | 'ship'
  | 'train'
  | 'siege_other';

export type VehiclePropulsionType =
  | 'draft'
  | 'sail_row'
  | 'steam_engine'
  | 'mechanical_magic';

export type VehicleMemberRole = 'puller' | 'driver' | 'passenger';

export interface VehicleMemberRecord {
  id: string;
  vehicleId: string;
  creatureId: string;
  creatureName: string;
  creatureKind: CreatureKind;
  memberRole: VehicleMemberRole;
}

export interface VehicleRecord {
  id: string;
  adventureId: string;
  name: string;
  vehicleKind: VehicleKind;
  description: string;
  imageUrl: string | null;
  propulsionType: VehiclePropulsionType;
  baseMovementMeters: number;
  effectiveMovementMeters: number;
  minPullers: number;
  hullHpCurrent: number;
  hullHpMax: number;
  armorClass: number;
  maxPassengers: number;
  maxCargoKg: number;
  currentCargoKg: number;
  sizeCategory: 'medium' | 'large' | 'huge' | 'gargantuan';
  cargoPinId: string | null;
  helmUserId: string | null;
  visibilityScope: VisibilityScope;
  members: VehicleMemberRecord[];
  createdAt: string;
}

export interface AdventureWorkspacePayload {
  adventure: AdventureSummary;
  campaign: {
    id: string;
    name: string;
    myRole: CampaignRole;
    isGm: boolean;
    members: CampaignMemberDetail[];
  };
  sheetFields: AdventureSheetField[];
  creatures: CreatureRecord[];
  links: CreatureLink[];
  lootContainers: LootPinContainer[];
  items: ItemRecord[];
  vehicles?: VehicleRecord[];
}

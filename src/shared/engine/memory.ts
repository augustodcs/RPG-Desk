import type { ClockScale } from '../types.js';
import type { ImageBlurLevel } from '../etapa2-types.js';

export const CLOCK_SCALE_SECONDS: Record<ClockScale, number> = {
  combat_seconds: 6,
  exploration_minutes: 600,
  social_hours: 3600,
  travel_days: 86400,
  custom: 300,
};

export const CLOCK_SCALE_LABELS: Record<ClockScale, string> = {
  combat_seconds: 'Combate (6s)',
  exploration_minutes: 'Masmorra (10 min)',
  social_hours: 'Cidade / Social (1h)',
  travel_days: 'Viagem (1 dia)',
  custom: 'Personalizado',
};

export function formatClockStepDuration(secondsPerStep: number): string {
  const s = Math.max(1, Math.round(secondsPerStep));
  if (s % 86400 === 0) {
    const d = s / 86400;
    return d === 1 ? '1 dia' : `${d} dias`;
  }
  if (s % 3600 === 0) {
    return `${s / 3600}h`;
  }
  if (s % 60 === 0) {
    return `${s / 60} min`;
  }
  if (s > 60) {
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}m ${rem}s`;
  }
  return `${s}s`;
}

/**
 * Formats canonical `current_tick` (in-game seconds elapsed from start of adventure)
 * into a crisp tabletop timestamp: `Dia 1 — 08:20` or `Dia 1 — 08:20:06`.
 */
export function formatInGameTick(tickSeconds: number): string {
  const safe = Math.max(0, Math.floor(tickSeconds));
  // Start canonical clock at Day 1, 08:00 morning (offset +28800s for natural reading, or pure Day 1 00:00)
  // Using pure Day 1 — HH:MM(:SS) from tick 0 so +10m from 0 is Dia 1 — 00:10!
  const dayIndex = Math.floor(safe / 86400) + 1;
  const remDay = safe % 86400;
  const hours = Math.floor(remDay / 3600);
  const remHour = remDay % 3600;
  const minutes = Math.floor(remHour / 60);
  const seconds = remHour % 60;

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  if (seconds > 0) {
    const ss = String(seconds).padStart(2, '0');
    return `Dia ${dayIndex} — ${hh}:${mm}:${ss}`;
  }
  return `Dia ${dayIndex} — ${hh}:${mm}`;
}

export function formatRemainingDuration(seconds: number | null): string {
  if (seconds === null) return 'Ilimitado';
  if (seconds <= 0) return 'Expirado';
  if (seconds >= 86400) {
    const d = (seconds / 86400).toFixed(seconds % 86400 === 0 ? 0 : 1);
    return `${d}d`;
  }
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (seconds >= 60) {
    return `${Math.ceil(seconds / 60)} min`;
  }
  return `${seconds}s`;
}

export interface RawMemoryInput {
  id: string;
  originalContent: string;
  originalImageUrl: string | null;
  degradedSummary: string | null;
  decayHalfLifeTicks: number | null;
  lastRefreshedTick: number;
  manualFidelityOverride: number | null;
}

/**
 * Deterministic 32-bit FNV-1a hash so the exact same words blur consistently
 * across refreshes for a given memory ID without leaking original words!
 */
function hashSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function computeMemoryFidelity(mem: RawMemoryInput, currentTick: number): number {
  if (mem.manualFidelityOverride !== null && mem.manualFidelityOverride !== undefined) {
    return Math.max(0, Math.min(100, Math.round(mem.manualFidelityOverride)));
  }
  if (!mem.decayHalfLifeTicks || mem.decayHalfLifeTicks <= 0) {
    return 100;
  }
  const elapsed = Math.max(0, currentTick - mem.lastRefreshedTick);
  if (elapsed === 0) return 100;

  const raw = 100 * Math.pow(0.5, elapsed / mem.decayHalfLifeTicks);
  return Math.max(0, Math.min(100, Math.round(raw)));
}

/**
 * Produces the exact sanitized player view for a Memory at `currentTick`.
 * - F >= 80%: 100% crisp text & image
 * - 40% <= F < 80%: deterministic masked segments `[...trecho borrado...]` + medium image blur
 * - F < 40%: returns ONLY `degradedSummary` (or generic vague text) and hides crisp image!
 */
export function renderPlayerMemoryProjection(
  mem: RawMemoryInput,
  currentTick: number
): {
  fidelityPct: number;
  playerRenderedContent: string;
  playerImageUrl: string | null;
  imageBlurLevel: ImageBlurLevel;
} {
  const fidelityPct = computeMemoryFidelity(mem, currentTick);

  if (fidelityPct >= 80) {
    return {
      fidelityPct,
      playerRenderedContent: mem.originalContent,
      playerImageUrl: mem.originalImageUrl,
      imageBlurLevel: 'none',
    };
  }

  if (fidelityPct >= 40) {
    // Ratio of content words to mask increases smoothly as fidelity drops from 79 -> 40
    const maskProbability = (80 - fidelityPct) / 65; // ~0.015 at 79% up to ~0.615 at 40%
    const tokens = mem.originalContent.split(/(\s+)/);
    const out: string[] = [];
    let prevWasMasked = false;

    tokens.forEach((tok, idx) => {
      if (/^\s+$/.test(tok)) {
        if (!prevWasMasked) out.push(tok);
        return;
      }
      // Keep short prepositions intact for natural reading rhythm unless adjacent
      const cleanLen = tok.replace(/[^\p{L}\p{N}]/gu, '').length;
      if (cleanLen <= 3) {
        prevWasMasked = false;
        out.push(tok);
        return;
      }

      const unit = (hashSeed(`${mem.id}:${idx}:${tok}`) % 1000) / 1000;
      if (unit < maskProbability) {
        if (!prevWasMasked) {
          if (out.length > 0 && !out[out.length - 1]!.endsWith(' ')) out.push(' ');
          out.push('[...trecho borrado...]');
          out.push(' ');
        }
        prevWasMasked = true;
      } else {
        prevWasMasked = false;
        out.push(tok);
      }
    });

    return {
      fidelityPct,
      playerRenderedContent: out.join('').replace(/\s{2,}/g, ' ').trim(),
      playerImageUrl: mem.originalImageUrl,
      imageBlurLevel: 'medium',
    };
  }

  // F < 40%: Deeply faded memory — original content NEVER leaves the server!
  const vague =
    mem.degradedSummary?.trim() ||
    'A lembrança tornou-se nebulosa com o passar do tempo; restam apenas impressões vagas sem detalhes exatos.';

  return {
    fidelityPct,
    playerRenderedContent: vague,
    playerImageUrl: mem.originalImageUrl,
    imageBlurLevel: 'heavy',
  };
}

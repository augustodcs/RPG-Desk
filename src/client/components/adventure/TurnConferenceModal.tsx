import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react';
import {
  CLOCK_SCALE_LABELS,
  formatClockStepDuration,
  formatInGameTick,
} from '@shared/engine/memory.ts';
import type { ClockAdvancePreviewPayload } from '@shared/etapa2-types.ts';
import { apiFetch } from '../../lib/api.ts';
import { LightDismissDialog } from '../LightDismissDialog.tsx';

interface TurnConferenceModalProps {
  adventureId: string;
  open: boolean;
  initialSteps?: number;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}

export function TurnConferenceModal({
  adventureId,
  open,
  initialSteps = 1,
  onClose,
  onConfirmed,
}: TurnConferenceModalProps) {
  const [steps, setSteps] = useState(initialSteps);
  const [useCustomStepDuration, setUseCustomStepDuration] = useState(false);
  const [customAmount, setCustomAmount] = useState(5);
  const [customUnit, setCustomUnit] = useState<'s' | 'm' | 'h' | 'd'>('m');
  const [preview, setPreview] = useState<ClockAdvancePreviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [gmNarrativeNote, setGmNarrativeNote] = useState('');

  // Per-lock resolution state keyed by lockId
  const [lockDrafts, setLockDrafts] = useState<
    Record<string, { outcomeText: string; revealAndUnlock: boolean }>
  >({});

  function computeCustomSeconds(amt: number, unit: 's' | 'm' | 'h' | 'd'): number {
    const mult = unit === 'd' ? 86400 : unit === 'h' ? 3600 : unit === 'm' ? 60 : 1;
    return Math.max(1, Math.min(31536000, Math.round(amt * mult)));
  }

  const loadPreview = useCallback(
    async (targetSteps: number, overrideSecs?: number) => {
      if (!open) return;
      setLoading(true);
      try {
        const data = await apiFetch<ClockAdvancePreviewPayload>(
          `/api/adventures/${adventureId}/clock/preview`,
          {
            method: 'POST',
            json: {
              steps: targetSteps,
              secondsPerStepOverride: overrideSecs,
            },
          }
        );
        setPreview(data);

        const nextDrafts: Record<string, { outcomeText: string; revealAndUnlock: boolean }> = {};
        for (const lk of data.turnLocksProgress) {
          nextDrafts[lk.id] = {
            outcomeText: lk.pendingOutcomeText ?? '',
            revealAndUnlock: true,
          };
        }
        setLockDrafts(nextDrafts);
      } finally {
        setLoading(false);
      }
    },
    [adventureId, open]
  );

  useEffect(() => {
    if (open) {
      setSteps(initialSteps);
      setUseCustomStepDuration(false);
      setGmNarrativeNote('');
      void loadPreview(initialSteps, undefined);
    }
  }, [open, initialSteps, loadPreview]);

  async function handleConfirm() {
    if (!preview) return;
    setConfirming(true);
    try {
      const lockResolutions = Object.entries(lockDrafts).map(([lockId, cfg]) => ({
        lockId,
        outcomeText: cfg.outcomeText,
        revealAndUnlock: cfg.revealAndUnlock,
      }));
      const overrideSecs = useCustomStepDuration
        ? computeCustomSeconds(customAmount, customUnit)
        : undefined;

      await apiFetch(`/api/adventures/${adventureId}/clock/confirm`, {
        method: 'POST',
        json: {
          steps: preview.stepsAdvanced,
          secondsPerStepOverride: overrideSecs,
          gmNarrativeNote: gmNarrativeNote.trim() || undefined,
          lockResolutions,
        },
      });
      await onConfirmed();
      onClose();
    } finally {
      setConfirming(false);
    }
  }

  return (
    <LightDismissDialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Conferência de Virada de Turno"
      subtitle={
        preview
          ? `${preview.clockScale === 'custom' ? `Tempo Customizado (${formatClockStepDuration(preview.secondsPerStep)}/turno)` : CLOCK_SCALE_LABELS[preview.clockScale]}: ${formatInGameTick(preview.fromTick)} → ${formatInGameTick(preview.toTick)}`
          : 'Simulando efeitos, bloqueios e decaimento de lembranças...'
      }
    >
      <div className="flex flex-col gap-4 text-xs">
        {/* Step Count & Custom Turn Duration Selector */}
        <div
          className="rounded-xl border p-3 flex flex-col gap-2.5"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 font-semibold">
              <Clock size={16} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
              <span>Quantidade de turnos a avançar agora:</span>
            </div>

            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 6].map((presetStep) => (
                <button
                  key={presetStep}
                  type="button"
                  onClick={() => {
                    setSteps(presetStep);
                    const ov = useCustomStepDuration
                      ? computeCustomSeconds(customAmount, customUnit)
                      : undefined;
                    void loadPreview(presetStep, ov);
                  }}
                  className="px-2.5 py-1 rounded-lg border font-mono-tabular font-bold cursor-pointer"
                  style={{
                    background:
                      steps === presetStep ? 'var(--accent-amber)' : 'var(--bg-surface)',
                    borderColor:
                      steps === presetStep ? 'var(--accent-amber)' : 'var(--border-subtle)',
                    color:
                      steps === presetStep ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
                  }}
                >
                  +{presetStep}
                </button>
              ))}

              <input
                type="number"
                min={1}
                max={500}
                aria-label="Número customizado de turnos"
                value={steps}
                onChange={(e) => {
                  const v = Math.max(1, Math.min(500, Number(e.target.value) || 1));
                  setSteps(v);
                  const ov = useCustomStepDuration
                    ? computeCustomSeconds(customAmount, customUnit)
                    : undefined;
                  void loadPreview(v, ov);
                }}
                className="w-16 px-2 py-1 rounded-lg border text-center font-mono-tabular font-bold"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-strong)' }}
              />
            </div>
          </div>

          <div
            className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={useCustomStepDuration}
                onChange={(e) => {
                  const next = e.target.checked;
                  setUseCustomStepDuration(next);
                  const ov = next
                    ? computeCustomSeconds(customAmount, customUnit)
                    : undefined;
                  void loadPreview(steps, ov);
                }}
              />
              <span>Personalizar tempo de cada turno neste avanço</span>
            </label>

            {useCustomStepDuration ? (
              <div className="inline-flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={9999}
                  value={customAmount}
                  onChange={(e) => {
                    const v = Math.max(1, Number(e.target.value) || 1);
                    setCustomAmount(v);
                    void loadPreview(steps, computeCustomSeconds(v, customUnit));
                  }}
                  className="w-16 px-2 py-1 rounded-lg border font-mono-tabular font-bold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--accent-amber)' }}
                />
                <select
                  value={customUnit}
                  onChange={(e) => {
                    const u = e.target.value as 's' | 'm' | 'h' | 'd';
                    setCustomUnit(u);
                    void loadPreview(steps, computeCustomSeconds(customAmount, u));
                  }}
                  className="px-2 py-1 rounded-lg border font-semibold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--accent-amber)' }}
                >
                  <option value="s">segundos / turno</option>
                  <option value="m">minutos / turno</option>
                  <option value="h">horas / turno</option>
                  <option value="d">dias / turno</option>
                </select>
              </div>
            ) : (
              preview && (
                <span style={{ color: 'var(--fg-muted)' }}>
                  Passo atual: <strong>{formatClockStepDuration(preview.secondsPerStep)}</strong> por turno
                </span>
              )
            )}
          </div>
        </div>

        {loading || !preview ? (
          <div className="p-6 text-center" style={{ color: 'var(--fg-muted)' }}>
            Calculando prévia da virada...
          </div>
        ) : (
          <>
            {/* 1. Recent Changes */}
            <div className="flex flex-col gap-1.5">
              <strong className="font-semibold">1. Alterações Registradas Neste Turno</strong>
              <div
                className="rounded-xl border p-3 flex flex-col gap-1"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                {preview.recentTurnEvents.length === 0 ? (
                  <span style={{ color: 'var(--fg-muted)' }}>
                    Nenhuma movimentação de inventário registrada desde a última virada.
                  </span>
                ) : (
                  preview.recentTurnEvents.map((ev, i) => (
                    <div key={i}>• {ev.label}</div>
                  ))
                )}
              </div>
            </div>

            {/* 2. Expiring Effects, Progressive Exposure, Lights & Decaying Memories */}
            <div className="flex flex-col gap-1.5">
              <strong className="font-semibold">
                2. Efeitos, Exposição Climática, Tochas e Lembranças Afetados
              </strong>
              <div
                className="rounded-xl border p-3 flex flex-col gap-1.5"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                {preview.expiringEffects.length === 0 &&
                (preview.triggeredExposureEffects?.length ?? 0) === 0 &&
                preview.decayingMemories.length === 0 ? (
                  <span style={{ color: 'var(--fg-muted)' }}>
                    Nenhum efeito expira, agrava por exposição ou decai neste avanço.
                  </span>
                ) : (
                  <>
                    {(preview.triggeredExposureEffects ?? []).map((trig) => (
                      <div
                        key={`${trig.environmentId}-${trig.effectRuleId}`}
                        className="flex items-center gap-2 font-semibold"
                        style={{ color: 'var(--accent-amber)' }}
                      >
                        <AlertTriangle size={14} aria-hidden="true" />
                        <span>
                          Exposição ({trig.environmentName} • {trig.exposedHoursLabel}): aplica{' '}
                          <strong>{trig.effectName}</strong> em {trig.affectedCount} criatura(s)!
                        </span>
                      </div>
                    ))}
                    {preview.expiringEffects.map((eff) => (
                      <div
                        key={eff.id}
                        className="flex items-center gap-2 font-semibold"
                        style={{ color: 'var(--status-warn)' }}
                      >
                        <AlertTriangle size={14} aria-hidden="true" />
                        <span>
                          {eff.name}
                          {eff.targetName ? ` (${eff.targetName})` : ''} vai expirar neste passo!
                        </span>
                      </div>
                    ))}
                    {preview.decayingMemories.map((mem) => (
                      <div key={mem.id} style={{ color: 'var(--fg-secondary)' }}>
                        • Lembrança <strong>&ldquo;{mem.title}&rdquo;</strong> ({mem.creatureName})
                        decai de <strong>{mem.fromFidelity}%</strong> para{' '}
                        <strong style={{ color: 'var(--status-warn)' }}>{mem.toFidelity}%</strong>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>

            {/* 3. Turn Locks Progress & Completion */}
            {preview.turnLocksProgress.length > 0 && (
              <div className="flex flex-col gap-2">
                <strong className="font-semibold">
                  3. Bloqueios de Turno (Ações Prolongadas)
                </strong>
                {preview.turnLocksProgress.map((lk) => {
                  const draft = lockDrafts[lk.id] ?? {
                    outcomeText: lk.pendingOutcomeText ?? '',
                    revealAndUnlock: true,
                  };

                  return (
                    <div
                      key={lk.id}
                      className="rounded-xl border p-3.5 flex flex-col gap-2.5"
                      style={{
                        background: 'var(--bg-elevated)',
                        borderColor: lk.willCompleteNow
                          ? 'var(--accent-amber)'
                          : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className="font-bold flex items-center gap-1.5"
                          style={{
                            color: lk.willCompleteNow
                              ? 'var(--status-ok)'
                              : 'var(--fg-primary)',
                          }}
                        >
                          {lk.willCompleteNow && (
                            <CheckCircle2 size={15} aria-hidden="true" />
                          )}
                          {lk.creatureName} — &ldquo;{lk.title}&rdquo; ({lk.toCompleted}/
                          {lk.totalTurns} turnos
                          {lk.willCompleteNow ? ' CONCLUÍDO!' : ''})
                        </span>
                      </div>

                      {lk.willCompleteNow && (
                        <>
                          <label className="flex flex-col gap-1">
                            <span style={{ color: 'var(--fg-secondary)' }}>
                              Retorno entregue ao jogador:
                            </span>
                            <textarea
                              rows={2}
                              value={draft.outcomeText}
                              onChange={(e) =>
                                setLockDrafts((p) => ({
                                  ...p,
                                  [lk.id]: { ...draft, outcomeText: e.target.value },
                                }))
                              }
                              placeholder="Descreva o que o personagem descobriu ou concluiu..."
                              className="px-3 py-2 rounded-lg border"
                              style={{
                                background: 'var(--bg-inset)',
                                borderColor: 'var(--border-subtle)',
                              }}
                            />
                          </label>

                          <label className="flex items-center gap-2 cursor-pointer font-semibold">
                            <input
                              type="checkbox"
                              checked={draft.revealAndUnlock}
                              onChange={(e) =>
                                setLockDrafts((p) => ({
                                  ...p,
                                  [lk.id]: { ...draft, revealAndUnlock: e.target.checked },
                                }))
                              }
                            />
                            <span>
                              Entregar retorno ao jogador e remover bloqueio ao confirmar
                            </span>
                          </label>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 4. Optional Chronicle Note */}
            <label className="flex flex-col gap-1">
              <strong className="font-semibold">
                4. Nota Opcional para a Crônica (&ldquo;Descrição do Momento&rdquo;)
              </strong>
              <input
                placeholder="Ex: O grupo avançou pelo corredor gelado enquanto a tocha bruxuleava..."
                value={gmNarrativeNote}
                onChange={(e) => setGmNarrativeNote(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <div
              className="flex justify-end gap-2 pt-3 border-t"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={confirming}
                onClick={() => void handleConfirm()}
                className="px-5 py-2.5 rounded-xl font-bold cursor-pointer"
                style={{
                  background: 'var(--accent-amber)',
                  color: 'var(--accent-amber-fg)',
                }}
              >
                {confirming ? 'Consolidando...' : 'Confirmar Avanço de Turno'}
              </button>
            </div>
          </>
        )}
      </div>
    </LightDismissDialog>
  );
}

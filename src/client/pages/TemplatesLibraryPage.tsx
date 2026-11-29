import React, { useEffect, useState } from 'react';
import { BookOpen, Sparkles } from 'lucide-react';
import type { RuleTemplateSummary } from '@shared/etapa1-types.js';
import { AppShell } from '../components/AppShell.tsx';
import { apiFetch } from '../lib/api.ts';

export function TemplatesLibraryPage() {
  const [templates, setTemplates] = useState<RuleTemplateSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    void apiFetch<RuleTemplateSummary[]>('/api/templates').then((list) => {
      setTemplates(list);
      if (list[0]) setSelectedId(list[0].id);
    });
  }, []);

  const selected = templates.find((t) => t.id === selectedId) ?? templates[0] ?? null;

  return (
    <AppShell
      title="Biblioteca de Moldes de Sistema"
      subtitle="Presets prontos (Old Dragon) e moldes salvos a partir das suas aventuras customizadas"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left List */}
        <div className="lg:col-span-4 flex flex-col gap-3">
          {templates.map((tpl) => {
            const active = tpl.id === selected?.id;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setSelectedId(tpl.id)}
                className="p-4 rounded-2xl border text-left flex flex-col gap-1.5 cursor-pointer"
                style={{
                  background: active ? 'var(--accent-amber-soft)' : 'var(--bg-surface)',
                  borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <strong className="font-display text-sm">{tpl.name}</strong>
                  {tpl.isSystemPreset && (
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1"
                      style={{
                        background: 'var(--accent-amber)',
                        color: 'var(--accent-amber-fg)',
                      }}
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      <span>Preset Oficial</span>
                    </span>
                  )}
                </div>
                <p className="text-xs m-0" style={{ color: 'var(--fg-secondary)' }}>
                  {tpl.description}
                </p>
                <span className="text-[11px] font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                  {tpl.fieldsCount} campos configurados
                </span>
              </button>
            );
          })}
        </div>

        {/* Right Field Inspector */}
        <section
          className="lg:col-span-8 rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          {selected ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center gap-2">
                  <BookOpen size={18} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                  <h2 className="font-display text-base sm:text-lg font-bold m-0">
                    Estrutura do Molde: {selected.name}
                  </h2>
                </div>
                <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                  Copiado para cada aventura na criação e 100% editável ao vivo pelo Mestre
                </span>
              </div>

              <div className="cq-cards-grid text-xs">
                {(selected.fields ?? []).map((f) => (
                  <div
                    key={f.id}
                    className="rounded-xl border p-3 flex flex-col gap-1"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong>{f.label}</strong>
                      <code
                        className="font-mono-tabular text-[11px] px-1.5 py-0.5 rounded"
                        style={{ background: 'var(--bg-inset)', color: 'var(--accent-amber)' }}
                      >
                        @{f.fieldKey}
                      </code>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      <span>Seção: {f.section}</span>
                      <span>•</span>
                      <span>Tipo: {f.fieldType}</span>
                    </div>
                    {f.formulaExpr && (
                      <div
                        className="mt-1 px-2 py-1 rounded font-mono-tabular text-[11px]"
                        style={{ background: 'var(--bg-inset)', color: 'var(--fg-secondary)' }}
                      >
                        = {f.formulaExpr}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-xs" style={{ color: 'var(--fg-muted)' }}>
              Carregando moldes...
            </p>
          )}
        </section>
      </div>
    </AppShell>
  );
}

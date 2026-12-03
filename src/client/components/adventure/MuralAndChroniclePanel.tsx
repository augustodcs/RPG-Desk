import React, { useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, Edit3, ImagePlus, Pin, Plus, ScrollText, Trash2 } from 'lucide-react';
import { formatInGameTick } from '@shared/engine/memory.ts';
import type { AdventureWorkspacePayload } from '@shared/etapa1-types.ts';
import type {
  MuralPostRecord,
  SessionRecord,
  Stage2SupplementPayload,
} from '@shared/etapa2-types.ts';
import type { VisibilityScope } from '@shared/types.ts';
import { apiFetch, uploadMediaFile } from '../../lib/api.ts';
import { LightDismissDialog } from '../LightDismissDialog.tsx';

interface MuralAndChroniclePanelProps {
  mode: 'mural' | 'chronicle';
  workspace: AdventureWorkspacePayload;
  stage2: Stage2SupplementPayload;
  currentUserId: string;
  onRefresh: () => Promise<void>;
}

export function MuralAndChroniclePanel({
  mode,
  workspace,
  stage2,
  currentUserId,
  onRefresh,
}: MuralAndChroniclePanelProps) {
  const isGm = workspace.campaign.isGm;

  // Mural Modal State
  const [newPostOpen, setNewPostOpen] = useState(false);
  const [postType, setPostType] = useState<MuralPostRecord['postType']>('scene_image');
  const [postTitle, setPostTitle] = useState('');
  const [postContent, setPostContent] = useState('');
  const [postImageUrl, setPostImageUrl] = useState<string | null>(null);
  const [postPinned, setPostPinned] = useState(false);
  const [postScope, setPostScope] = useState<VisibilityScope>('public');
  const [postGrants, setPostGrants] = useState<string[]>([]);

  // Chronicle State
  const [momentText, setMomentText] = useState('');
  const [momentScope, setMomentScope] = useState<'public' | 'gm_only'>('public');
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [sessionTitle, setSessionTitle] = useState('');
  const [summaryDraft, setSummaryDraft] = useState(
    stage2.activeSession?.chronicleSummary ?? ''
  );
  const [summarySavedNotice, setSummarySavedNotice] = useState<string | null>(null);
  const [editingPastSession, setEditingPastSession] = useState<SessionRecord | null>(null);
  const [pastSummaryDraft, setPastSummaryDraft] = useState('');

  // Keep active session summary synced whenever activeSession changes or updates!
  useEffect(() => {
    setSummaryDraft(stage2.activeSession?.chronicleSummary ?? '');
  }, [stage2.activeSession?.id, stage2.activeSession?.chronicleSummary]);

  async function handleUploadMuralImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = await uploadMediaFile(file, workspace.campaign.id, 'cover');
    setPostImageUrl(url);
  }

  async function handleCreatePost(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/mural`, {
      method: 'POST',
      json: {
        postType,
        title: postTitle,
        content: postContent,
        imageUrl: postImageUrl,
        isPinned: postPinned || postType === 'house_rule',
        visibilityScope: isGm ? postScope : 'public',
        grantedUserIds: postGrants,
      },
    });
    setNewPostOpen(false);
    setPostTitle('');
    setPostContent('');
    setPostImageUrl(null);
    await onRefresh();
  }

  async function handleDeletePost(postId: string) {
    await apiFetch(`/api/mural/${postId}`, { method: 'DELETE' });
    await onRefresh();
  }

  async function handleAddMoment(e: React.FormEvent) {
    e.preventDefault();
    if (!momentText.trim()) return;
    await apiFetch(`/api/adventures/${workspace.adventure.id}/logs`, {
      method: 'POST',
      json: {
        content: momentText,
        visibilityScope: isGm ? momentScope : 'public',
      },
    });
    setMomentText('');
    await onRefresh();
  }

  async function handleStartSession(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/sessions`, {
      method: 'POST',
      json: { title: sessionTitle },
    });
    setNewSessionOpen(false);
    setSessionTitle('');
    await onRefresh();
  }

  async function handleSaveOrEndSession(endSession: boolean) {
    if (!stage2.activeSession) return;
    await apiFetch(`/api/sessions/${stage2.activeSession.id}`, {
      method: 'PATCH',
      json: {
        chronicleSummary: summaryDraft,
        endSession,
      },
    });
    setSummarySavedNotice(
      endSession
        ? 'Sessão encerrada e resumo registrado permanentemente na Crônica!'
        : 'Resumo salvo e publicado nos Momentos Registrados da Crônica!'
    );
    window.setTimeout(() => setSummarySavedNotice(null), 4000);
    await onRefresh();
  }

  async function handleSavePastSessionSummary(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPastSession) return;
    await apiFetch(`/api/sessions/${editingPastSession.id}`, {
      method: 'PATCH',
      json: { chronicleSummary: pastSummaryDraft },
    });
    setEditingPastSession(null);
    await onRefresh();
  }

  async function handleDeleteSession(sessionId: string) {
    await apiFetch(`/api/sessions/${sessionId}`, { method: 'DELETE' });
    await onRefresh();
  }

  async function handleDeleteMoment(logId: string) {
    await apiFetch(`/api/logs/${logId}`, { method: 'DELETE' });
    await onRefresh();
  }

  if (mode === 'mural') {
    const pinnedRules = stage2.muralPosts.filter((p) => p.isPinned);
    const galleryPosts = stage2.muralPosts.filter((p) => !p.isPinned);

    return (
      <section
        className="cq-panel rounded-2xl border p-5 flex flex-col gap-5 text-xs"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h2 className="font-display text-lg font-bold m-0">
              Mural da Aventura &amp; Regras da Casa
            </h2>
            <p className="m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
              Galeria de cenas marcantes, documentos visuais e alinhamentos fixos do grupo.
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setPostType(isGm ? 'house_rule' : 'scene_image');
              setNewPostOpen(true);
            }}
            className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Publicar no Mural</span>
          </button>
        </div>

        {/* Pinned House Rules / Alignments */}
        {pinnedRules.length > 0 && (
          <div className="flex flex-col gap-2.5">
            <div
              className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[11px]"
              style={{ color: 'var(--accent-amber)' }}
            >
              <Pin size={13} aria-hidden="true" />
              <span>Fixados: Alinhamentos &amp; Regras da Casa</span>
            </div>

            <div className="cq-cards-grid">
              {pinnedRules.map((post) => (
                <div
                  key={post.id}
                  className="rounded-xl border p-4 flex flex-col gap-2"
                  style={{
                    background: 'var(--accent-amber-soft)',
                    borderColor: 'var(--accent-amber)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <strong className="font-display text-sm">{post.title}</strong>
                    {(isGm || post.authorUserId === currentUserId) && (
                      <button
                        type="button"
                        aria-label="Excluir publicação"
                        onClick={() => void handleDeletePost(post.id)}
                        className="p-1 rounded cursor-pointer"
                        style={{ color: 'var(--fg-muted)' }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <p className="m-0 whitespace-pre-line leading-relaxed" style={{ color: 'var(--fg-primary)' }}>
                    {post.content}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Scene Gallery */}
        {galleryPosts.length === 0 && pinnedRules.length === 0 ? (
          <div
            className="rounded-xl border p-8 text-center"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
          >
            Nenhuma publicação no mural ainda. Fixe regras da casa ou compartilhe artes de cenas e itens!
          </div>
        ) : (
          <div className="cq-cards-grid">
            {galleryPosts.map((post) => (
              <div
                key={post.id}
                className="rounded-xl border overflow-hidden flex flex-col"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                {post.imageUrl && (
                  <img
                    src={post.imageUrl}
                    alt={post.title}
                    className="w-full aspect-video object-cover border-b"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                )}
                <div className="p-3.5 flex flex-col gap-2 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <strong className="text-sm">{post.title}</strong>
                    <span
                      className="text-[10px] px-2 py-0.5 rounded-full font-bold border shrink-0"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {post.visibilityScope === 'gm_only'
                        ? 'GM'
                        : post.visibilityScope === 'restricted'
                          ? 'Restrito'
                          : 'Público'}
                    </span>
                  </div>
                  {post.content && (
                    <p className="m-0 whitespace-pre-line" style={{ color: 'var(--fg-secondary)' }}>
                      {post.content}
                    </p>
                  )}
                  <div className="mt-auto pt-2 flex items-center justify-between text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                    <span>Por {post.authorDisplayName}</span>
                    {(isGm || post.authorUserId === currentUserId) && (
                      <button
                        type="button"
                        aria-label="Remover post"
                        onClick={() => void handleDeletePost(post.id)}
                        className="cursor-pointer"
                        style={{ color: 'var(--status-err)' }}
                      >
                        Excluir
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Create Mural Post Modal */}
        <LightDismissDialog
          open={newPostOpen}
          onClose={() => setNewPostOpen(false)}
          size="md"
          title="Nova Publicação no Mural"
          subtitle="Compartilhe artes de cenas, itens ou fixe Regras da Casa para o grupo."
        >
          <form onSubmit={(e) => void handleCreatePost(e)} className="flex flex-col gap-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Tipo</span>
                <select
                  value={postType}
                  onChange={(e) => setPostType(e.target.value as MuralPostRecord['postType'])}
                  className="px-3 py-2 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="scene_image">Cena / Arte Visual</option>
                  <option value="house_rule">Alinhamento / Regra da Casa</option>
                  <option value="shared_item">Item / Documento</option>
                  <option value="announcement">Aviso da Mesa</option>
                </select>
              </label>

              {isGm && (
                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Visibilidade</span>
                  <select
                    value={postScope}
                    onChange={(e) => setPostScope(e.target.value as VisibilityScope)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="public">Público da Aventura</option>
                    <option value="gm_only">Privado do Mestre</option>
                    <option value="restricted">Restrito a Jogadores Específicos</option>
                  </select>
                </label>
              )}
            </div>

            {isGm && postScope === 'restricted' && (
              <div className="flex flex-wrap gap-2">
                {workspace.campaign.members
                  .filter((m) => m.role === 'player')
                  .map((m) => {
                    const checked = postGrants.includes(m.userId);
                    return (
                      <label
                        key={m.userId}
                        className="px-2.5 py-1 rounded-lg border flex items-center gap-1.5 cursor-pointer"
                        style={{
                          background: checked ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                          borderColor: checked ? 'var(--accent-amber)' : 'var(--border-subtle)',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setPostGrants((prev) =>
                              e.target.checked
                                ? [...prev, m.userId]
                                : prev.filter((id) => id !== m.userId)
                            )
                          }
                        />
                        <span>{m.displayName}</span>
                      </label>
                    );
                  })}
              </div>
            )}

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Título</span>
              <input
                required
                placeholder="Ex: Portão da Fortaleza Gelada ou Regra de Descanso"
                value={postTitle}
                onChange={(e) => setPostTitle(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Conteúdo / Descrição</span>
              <textarea
                rows={3}
                value={postContent}
                onChange={(e) => setPostContent(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {isGm && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={postPinned || postType === 'house_rule'}
                    onChange={(e) => setPostPinned(e.target.checked)}
                  />
                  <span>Fixar no topo do Mural</span>
                </label>
              )}

              <label
                className="px-3 py-1.5 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <ImagePlus size={14} aria-hidden="true" />
                <span>{postImageUrl ? '✓ Imagem Anexada' : 'Anexar Imagem'}</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleUploadMuralImage(e)}
                  className="hidden"
                />
              </label>
            </div>

            <button
              type="submit"
              className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Publicar
            </button>
          </form>
        </LightDismissDialog>
      </section>
    );
  }

  // MODE: CHRONICLE ("Descrição do Momento")
  return (
    <section
      className="cq-panel rounded-2xl border p-5 flex flex-col gap-5 text-xs"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <div className="flex items-center gap-2">
            <ScrollText size={18} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <h2 className="font-display text-lg font-bold m-0">
              Crônica — Descrição do Momento
            </h2>
          </div>
          <p className="m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
            Canal narrativo separado do log técnico de rolagens para eternizar a história da mesa.
          </p>
        </div>

        {isGm && (
          <button
            type="button"
            onClick={() => setNewSessionOpen(true)}
            className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            <BookOpen size={14} aria-hidden="true" />
            <span>
              {stage2.activeSession
                ? 'Iniciar Nova Sessão'
                : `Iniciar Sessão #${stage2.sessions.length + 1}`}
            </span>
          </button>
        )}
      </div>

      {summarySavedNotice && (
        <div
          role="status"
          className="px-3.5 py-2 rounded-xl border font-semibold flex items-center gap-2"
          style={{
            background: 'rgba(52, 211, 153, 0.14)',
            borderColor: 'var(--status-ok)',
            color: 'var(--status-ok)',
          }}
        >
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>{summarySavedNotice}</span>
        </div>
      )}

      {/* Active Session Summary Consolidator */}
      {stage2.activeSession && (
        <div
          className="rounded-xl border p-4 flex flex-col gap-2.5"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="font-display text-sm">
              ● Sessão #{stage2.activeSession.sessionNumber} Ao Vivo:{' '}
              {stage2.activeSession.title}
            </strong>
            <div className="flex items-center gap-2">
              <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                Início: {formatInGameTick(stage2.activeSession.inGameStartTick)}
              </span>
              {isGm && (
                <button
                  type="button"
                  onClick={() => void handleDeleteSession(stage2.activeSession!.id)}
                  aria-label="Excluir sessão"
                  className="p-1 rounded border cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                >
                  <Trash2 size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {isGm ? (
            <div className="flex flex-col gap-2">
              <textarea
                rows={3}
                placeholder="Escreva o resumo desta sessão (ao salvar ou encerrar, ele fica publicado e salvo abaixo nos Momentos da Campanha)..."
                value={summaryDraft}
                onChange={(e) => setSummaryDraft(e.target.value)}
                className="px-3 py-2 rounded-lg border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => void handleSaveOrEndSession(false)}
                  className="px-3 py-1.5 rounded-lg font-bold cursor-pointer"
                  style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                >
                  Salvar &amp; Publicar no Registro
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveOrEndSession(true)}
                  className="px-3 py-1.5 rounded-lg border font-bold cursor-pointer"
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--status-warn)',
                    color: 'var(--status-warn)',
                  }}
                >
                  Encerrar Sessão &amp; Arquivar
                </button>
              </div>
            </div>
          ) : (
            stage2.activeSession.chronicleSummary && (
              <p className="m-0 whitespace-pre-line" style={{ color: 'var(--fg-secondary)' }}>
                {stage2.activeSession.chronicleSummary}
              </p>
            )
          )}
        </div>
      )}

      {/* Add Narrative Moment Input */}
      <form onSubmit={(e) => void handleAddMoment(e)} className="flex flex-wrap gap-2">
        <input
          required
          placeholder="Registrar momento ou acontecimento marcante da campanha..."
          value={momentText}
          onChange={(e) => setMomentText(e.target.value)}
          className="flex-1 min-w-56 px-3.5 py-2.5 rounded-xl border"
          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
        />
        {isGm && (
          <select
            value={momentScope}
            onChange={(e) => setMomentScope(e.target.value as 'public' | 'gm_only')}
            aria-label="Visibilidade da nota narrativa"
            className="px-3 py-2.5 rounded-xl border"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
          >
            <option value="public">Público</option>
            <option value="gm_only">Nota GM</option>
          </select>
        )}
        <button
          type="submit"
          className="px-4 py-2.5 rounded-xl font-bold cursor-pointer"
          style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
        >
          Registrar Momento
        </button>
      </form>

      {/* Narrative Timeline (Momentos & Resumos Publicados) */}
      <div className="flex flex-col gap-2.5">
        <strong className="font-display text-sm" style={{ color: 'var(--fg-secondary)' }}>
          Registro de Momentos &amp; Resumos Publicados ({stage2.narrativeLogs.length})
        </strong>

        {stage2.narrativeLogs.length === 0 ? (
          <div
            className="rounded-xl border p-8 text-center"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
          >
            Nenhum momento ou resumo publicado ainda nesta aventura.
          </div>
        ) : (
          stage2.narrativeLogs.map((log) => {
            const isSessionSummary = log.payload?.['kind'] === 'session_summary';
            const sessNum = log.payload?.['sessionNumber'];
            const sessTitle = log.payload?.['sessionTitle'];

            return (
              <div
                key={log.id}
                className="rounded-xl border p-4 flex flex-col gap-1.5"
                style={{
                  background: isSessionSummary ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                  borderColor:
                    isSessionSummary || log.visibilityScope === 'gm_only'
                      ? 'var(--accent-amber)'
                      : 'var(--border-subtle)',
                }}
              >
                <div
                  className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  style={{ color: 'var(--fg-muted)' }}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-semibold" style={{ color: 'var(--accent-amber)' }}>
                      {formatInGameTick(log.inGameTick)}
                    </span>
                    {isSessionSummary && (
                      <span
                        className="px-2 py-0.5 rounded-full font-bold"
                        style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                      >
                        📜 Resumo da Sessão #{String(sessNum ?? '')}
                        {sessTitle ? `: ${String(sessTitle)}` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <span>
                      {log.authorDisplayName}
                      {log.visibilityScope === 'gm_only' ? ' • Nota GM' : ''}
                    </span>
                    {(isGm || log.authorUserId === currentUserId) && (
                      <button
                        type="button"
                        aria-label="Excluir registro da crônica"
                        onClick={() => void handleDeleteMoment(log.id)}
                        className="p-1 rounded cursor-pointer"
                        style={{ color: 'var(--status-err)' }}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="m-0 text-sm leading-relaxed whitespace-pre-line">{log.content}</p>
              </div>
            );
          })
        )}
      </div>

      {/* Past / Ended Sessions Archive (Never disappears when ending a session!) */}
      {stage2.sessions.filter((s) => s.status !== 'live').length > 0 && (
        <div className="flex flex-col gap-2.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <strong className="font-display text-sm" style={{ color: 'var(--fg-secondary)' }}>
            Sessões Concluídas ({stage2.sessions.filter((s) => s.status !== 'live').length})
          </strong>

          {stage2.sessions
            .filter((s) => s.status !== 'live')
            .map((sess) => (
              <div
                key={sess.id}
                className="rounded-xl border p-3.5 flex flex-col gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="font-display text-sm">
                      Sessão #{sess.sessionNumber} — {sess.title}
                    </strong>
                    <div className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {formatInGameTick(sess.inGameStartTick)}
                      {sess.inGameEndTick !== null
                        ? ` → ${formatInGameTick(sess.inGameEndTick)}`
                        : ''}
                    </div>
                  </div>

                  {isGm && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPastSession(sess);
                          setPastSummaryDraft(sess.chronicleSummary ?? '');
                        }}
                        className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                      >
                        <Edit3 size={12} aria-hidden="true" />
                        <span>Editar Resumo</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Excluir sessão ${sess.title}`}
                        onClick={() => void handleDeleteSession(sess.id)}
                        className="p-1.5 rounded-lg border cursor-pointer"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--status-err)',
                        }}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                {sess.chronicleSummary ? (
                  <p className="m-0 whitespace-pre-line leading-relaxed" style={{ color: 'var(--fg-primary)' }}>
                    {sess.chronicleSummary}
                  </p>
                ) : (
                  <span style={{ color: 'var(--fg-muted)' }}>
                    Sem resumo consolidado nesta sessão.
                  </span>
                )}
              </div>
            ))}
        </div>
      )}

      {/* Edit Past Session Summary Modal */}
      <LightDismissDialog
        open={Boolean(editingPastSession)}
        onClose={() => setEditingPastSession(null)}
        title={
          editingPastSession
            ? `Editar Resumo — Sessão #${editingPastSession.sessionNumber}: ${editingPastSession.title}`
            : 'Editar Resumo da Sessão'
        }
      >
        <form onSubmit={(e) => void handleSavePastSessionSummary(e)} className="flex flex-col gap-3 text-xs">
          <textarea
            rows={4}
            value={pastSummaryDraft}
            onChange={(e) => setPastSummaryDraft(e.target.value)}
            placeholder="Escreva ou atualize o resumo consolidado da sessão..."
            className="px-3 py-2.5 rounded-xl border"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingPastSession(null)}
              className="px-4 py-2 rounded-xl border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Salvar &amp; Atualizar Registro
            </button>
          </div>
        </form>
      </LightDismissDialog>

      {/* Start Session Modal */}
      <LightDismissDialog
        open={newSessionOpen}
        onClose={() => setNewSessionOpen(false)}
        title="Iniciar Nova Sessão ao Vivo"
        subtitle="Agrupa os acontecimentos, rolagens e a crônica do encontro de hoje."
      >
        <form onSubmit={(e) => void handleStartSession(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título da Sessão</span>
            <input
              required
              placeholder="Ex: A Travessia da Ponte Congelada"
              value={sessionTitle}
              onChange={(e) => setSessionTitle(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Abrir Sessão ao Vivo
          </button>
        </form>
      </LightDismissDialog>
    </section>
  );
}

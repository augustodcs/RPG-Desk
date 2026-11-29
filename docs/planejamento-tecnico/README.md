# RPG Desk — Planejamento Técnico e Guia de Handoff para Desenvolvimento

Esta pasta consolida o **Planejamento Técnico** do **RPG Desk**, derivado de [01-conceitos.md](../01-conceitos.md) e atualizado para a arquitetura definitiva de **Serviço Local Windows 11 em Rede Wi-Fi (LAN) com Aceleração de Hardware Sob Demanda**. Utilize estes documentos como fonte única de verdade durante todas as etapas de implementação.

---

## 1. Documentos de Referência

| Arquivo | Escopo |
| :--- | :--- |
| **[01-conceitos.md](../01-conceitos.md)** | Visão do produto, pilares conceituais e roadmap geral. |
| **[02-modelo-dados.md](./02-modelo-dados.md)** | Schema relacional SQLite (modo WAL + RAM `mmap`), segurança no servidor, IAM local, governança Dono vs. Mestre e preset *Old Dragon*. |
| **[03-stack-arquitetura.md](./03-stack-arquitetura.md)** | Stack (Serviço Windows 11 Electron + System Tray, Fastify + Socket.IO + SQLite, Workers/`sharp` multi-core, React + Vite + Tailwind + Konva/WebGL2 GPU) e Design System (*Mesa Tática & Grimório Moderno*). |
| **[04-telas-fluxos.md](./04-telas-fluxos.md)** | Mini Console da Bandeja do Sistema, rotas web, layouts Desktop/Mobile, Visão do Mestre vs. Jogador vs. Admin IAM e fluxos críticos. |

---

## 2. Decisões Arquiteturais e Regras Inegociáveis

Ao implementar migrations, serviços de backend, eventos WebSocket ou componentes React, respeite sempre estas invariantes:

1. **Serviço Local Windows 11 + Bandeja do Sistema (System Tray) & LAN Wi-Fi:**
   - A plataforma roda como um serviço local hospedado no Laptop do Mestre (Windows 11), acessível via navegador na mesma rede Wi-Fi (100% offline-first, sem depender de internet externa ou Docker).
   - Ao abrir o aplicativo Host, um **Mini Console de Status** exibe o estado do servidor, IP local + **QR Code**, conexões ativas, logs e atalho de backup. Fechar a janela (`X`) **não encerra o serviço**: ele permanece ativo no **menu de tarefas em segundo plano do Windows 11 (System Tray)**.
2. **Aproveitamento Inteligente de Hardware (Sob Demanda, Zero Desperdício Ocioso):**
   - **Banco em RAM/WAL:** SQLite (`better-sqlite3`) com `journal_mode = WAL` e `mmap_size` em RAM para leituras em microssegundos e zero uso de CPU quando ocioso.
   - **CPU Multi-Core (`Worker Threads` + `sharp`):** Processamento paralelo de imagens pesadas (versão 4K para o Mestre + WebP leve para o Wi-Fi dos jogadores), raycasting/pathfinding em WebWorkers e backups compactados em background.
   - **GPU (`WebGL2` Adaptativo):** Iluminação suave, sombras 2D, partículas sutis de clima e dados 3D opcionais no modo *Ultra GPU* para máquinas potentes, com fallback automático *Leve/Econômico* para celulares na mesa.
3. **Autenticação Local & IAM da Plataforma (Com Bootstrap `super_admin`):**
   - Apenas credenciais locais (e-mail/usuário + hash seguro `scrypt`/`argon2`, sem provedores OAuth externos).
   - No primeiro boot do servidor (banco vazio), o fluxo de **Setup Inicial** cria a primeira conta Mestre como `super_admin`.
   - Qualquer auto-cadastro subsequente na rede nasce **sempre** com `platform_role = 'user'` (forçado no servidor). Promoção para `admin` ocorre somente mediante solicitação (`iam_role_requests`) aprovada por um `super_admin`.
4. **Governança Anti-Trapaça na Campanha (`owner_id` vs. `gm`):**
   - `campaigns.owner_id` nunca concede acesso de leitura `gm_only` nos guardas de autorização do servidor.
   - Um dono que joga como `player` **não pode** se autopromover a `gm`/`co_gm`. Mudanças para `gm`/`co_gm` exigem consentimento explícito (`campaign_role_requests` / `campaign_invites`) e geram auditoria visível em `campaign_membership_audit`.
5. **Sigilo Real no Servidor (Lembranças e Bloqueios de Turno):**
   - **Lembranças (`memories`):** Jogadores recebem apenas o payload processado no servidor (sem `original_content` quando degradado). O Mestre recebe **ambas as visões** para alternar via ícone entre o conteúdo completo e a visão degradada atual do jogador.
   - **Bloqueios de Turno (`turn_locks`):** Jogadores veem apenas status público e progresso (`completed_turns / total_turns`). `gm_notes` e `pending_outcome_text` só trafegam quando `outcome_revealed = true`.
6. **Relógio Canônico e Conferência de Turno:**
   - `adventures.current_tick` armazena o tempo de jogo em **segundos** (`INTEGER` 64-bit), permitindo alternar entre combate (segundos), exploração (10 min), cidade (horas) e viagem (dias).
   - Avançar `1` ou `N` turnos segue o fluxo transacional `previewClockAdvance` -> **Janela de Resumo/Conferência** -> `confirmClockAdvance`, gravando em `turn_summaries`.
7. **Climas, Ambientes, Buffs/Debuffs por Ação e Rolagem Híbrida:**
   - `modifier_presets` + `environment_states` propagam efeitos obrigatórios (ex.: *Frio*), com `stat_modifiers` e `action_modifiers` (`combat`, `movement`, `investigation`, `interaction`, `perception`, `general`) **editáveis individualmente** por criatura.
   - Toda rolagem permite informar **dados físicos** da mesa ou usar o **rolador digital aleatório** (`d4`..`d100` via `crypto.getRandomValues()`).
8. **Mapas Editáveis:**
   - Ao subir uma imagem, o Mestre calibra o grid (`grid_size_px`, `grid_offset_x_px`, `grid_offset_y_px`) e pinta células bloqueadas (`map_cell_overrides.is_blocked`, ex.: paredes de castelo) e zonas ambientais.

---

## 3. Roteiro de Desenvolvimento (Concluído)

### Etapa 0.5 — Ambiente, GitHub, Design System, Serviço Host & System Tray
- [x] Inicializar repositório Git público (compatível com GitHub Desktop), `.gitignore` blindado para dados locais e monorepo TypeScript.
- [x] Criar Identidade Visual *"Mesa Tática & Grimório Moderno"* + Logo/Ícones oficiais **d20 sobre Mesa Tática** (`.svg`, `.ico` Windows 11, estados do System Tray e dados `d4–d100`).
- [x] Implementar Servidor Local (Fastify + Socket.IO + SQLite WAL em RAM + descoberta de IP LAN Wi-Fi + QR Code + backup `.zip`).
- [x] Implementar App Host Electron com **Mini Console de Status** e recolhimento para a **Bandeja do Sistema do Windows 11** ao fechar (`X`), mais prévia web viva da identidade visual.

### Etapa 1 — Fundação, IAM, Templates, Fichas e Inventário
- [x] Migrations/schema inicial SQLite: `users`/`profiles`, `iam_role_requests`, `iam_audit_logs`, `campaigns`, `campaign_members`, `campaign_invites`, `campaign_role_requests`, `campaign_membership_audit`.
- [x] Setup inicial `super_admin`, telas de Auth local, Hub de Campanhas, Consentimento de Papéis e Painel IAM.
- [x] Schema e APIs de `rule_templates`, `template_fields`, `adventures`, `adventure_sheet_fields`, `creatures`, `creature_field_values`, `creature_links`, `items`, `item_history` + seed do preset **Old Dragon**.
- [x] Motor de fórmulas AST (sem `eval`), editor ao vivo de campos da aventura, Ficha Única de Criatura e Inventário por contêineres com pipeline de imagem multi-core (`sharp` WebP) e mídia protegida por sessão.

### Etapa 2 — Sessão ao Vivo, Relógio, Clima, Ações e Lembranças
- [x] Schema e serviços transacionais de `sessions`, `session_logs`, `mural_posts`, `modifier_presets`, `environment_states`, `active_effects`, `turn_locks`, `turn_summaries`, `memories`, `interactions`, `custom_actions`, `roll_requests`.
- [x] Mural da Aventura, Crônica ("Descrição do Momento") e Interações com impersonação de NPC + trocas atômicas.
- [x] Relógio com escala variável, Janela de Resumo/Conferência de Turno e Bloqueios de Turno (`turn_locks`).
- [x] Climas/Ambientes e edição individual de buffs/debuffs por criatura e categoria de ação.
- [x] Lembranças com decaimento no servidor e toggle de visão dupla do Mestre + Rolador Híbrido (dado físico + rolador digital aleatório) e mini-tabelas.

### Etapa 3 — Mapas Multi-Perspectiva e Combate Tático
- [x] Schema de `maps`, `map_cell_overrides`, `map_pins`, `map_macro_knowledge`, `map_tokens`, `map_walls`, `map_light_sources`, `map_explored_cells`, `turn_trackers`, `turn_participants`.
- [x] Mapa Macro (pins + névoa individual) e Mapa Tático (calibrador de grid, Modo Jogo vs. Modo Edição, Tela Cheia, rotação de imagem, pincel/borracha universal, paredes bloqueantes vs. atravessáveis, portas e janelas com recorte automático de vão, construção estilo CAD/jogos de arestas com trava angular `90°/45°/30°/15°`, polilinha, cômodo retangular, imãs de vértices/arestas, modo de ocupação e montarias acopladas).
- [x] Camada GPU WebGL2 + WebWorker de Raycasting 2D para visão em 3 estados (Desconhecido, Memória Espacial, Visível Agora), partículas sutis de clima, auditoria "Visualizar como Jogador X" e iniciativa.

### Etapa 4 — Polimento Multiusuário em Tempo Real & Empacotamento
- [x] Sincronização fina via Socket.IO (eventos granulares por escopo da aventura, presença online ao vivo, pings/sinalizadores animados com foco de câmera opcional do Mestre e prévia de arraste protegida contra trapaça).
- [x] Otimização responsiva Mobile/PWA para jogadores na mesa presencial Wi-Fi (code-splitting de rotas/pacotes, Web App Manifest + Service Worker LAN) e empacotamento para distribuição no GitHub.
